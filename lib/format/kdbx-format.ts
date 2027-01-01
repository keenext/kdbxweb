import { gzipSync } from 'fflate';
import { Kdbx } from './kdbx';
import { CipherId, CompressionAlgorithm, Defaults, ErrorCodes } from '../defs/consts';
import { KdbxError } from '../errors/kdbx-error';
import { BinaryStream } from '../utils/binary-stream';
import { KdbxContext } from './kdbx-context';
import { KdbxHeader } from './kdbx-header';
import { KdbxTimes } from './kdbx-times';
import * as XmlNames from '../defs/xml-names';
import {
    arrayBufferEquals,
    arrayToBuffer,
    bytesToString,
    stringToBytes,
    zeroBuffer
} from '../utils/byte-utils';
import { ProtectSaltGenerator } from '../crypto/protect-salt-generator';
import * as XmlUtils from '../utils/xml-utils';
import * as HmacBlockTransform from '../crypto/hmac-block-transform';
import * as HashedBlockTransform from '../crypto/hashed-block-transform';
import * as CryptoEngine from '../crypto/crypto-engine';
import * as KeyEncryptorAes from '../crypto/key-encryptor-aes';
import * as KeyEncryptorKdf from '../crypto/key-encryptor-kdf';
import { Int64 } from '../utils/int64';
import { DecompressionBudget } from '../utils/gunzip';

/*
 * Every buffer holding key material (credential hash, derived keys, master and
 * HMAC keys) is zeroed in a `finally`, so a wrong key, a corrupt file or an
 * aborted derivation does not leave it behind.
 */
export class KdbxFormat {
    readonly kdbx: Kdbx;
    readonly ctx: KdbxContext;

    preserveXml = false;
    /** Stops key derivation when aborted; set by Kdbx.load. */
    signal: AbortSignal | undefined;
    /** Set by Kdbx.load and Kdbx.loadXml. */
    maxDecompressedBytes: number = Defaults.MaxDecompressedBytes;

    constructor(kdbx: Kdbx) {
        this.kdbx = kdbx;
        this.ctx = new KdbxContext({ kdbx });
    }

    async load(data: ArrayBuffer): Promise<Kdbx> {
        const stm = new BinaryStream(data);
        this.ctx.decompression = new DecompressionBudget(this.maxDecompressedBytes);
        await this.kdbx.credentials.ready;
        const header = KdbxHeader.read(stm, this.ctx);
        this.kdbx.header = header;
        if (header.versionMajor === 3) {
            return this.loadV3(stm, header);
        } else if (header.versionMajor === 4) {
            return this.loadV4(stm, header);
        } else {
            throw new KdbxError(ErrorCodes.InvalidVersion, `bad version: ${this.kdbx.versionMajor}`);
        }
    }

    private async loadV3(stm: BinaryStream, header: KdbxHeader): Promise<Kdbx> {
        const xmlStr = await this.decryptXmlV3(stm, header);
        this.kdbx.xml = XmlUtils.parse(xmlStr);
        await this.setProtectedValues(header);
        await this.kdbx.loadFromXml(this.ctx);
        await this.checkHeaderHashV3(stm, header);
        this.cleanXml();
        return this.kdbx;
    }

    private async loadV4(stm: BinaryStream, header: KdbxHeader): Promise<Kdbx> {
        const headerSha = await this.getHeaderHash(stm, header);
        const expectedHeaderSha = stm.readBytes(headerSha.byteLength);
        if (!arrayBufferEquals(expectedHeaderSha, headerSha)) {
            throw new KdbxError(ErrorCodes.FileCorrupt, 'header hash mismatch');
        }
        let data: ArrayBuffer;
        const keys = await this.computeKeysV4(header);
        try {
            const headerHmac = await this.getHeaderHmac(stm, keys.hmacKey, header);
            const expectedHeaderHmac = stm.readBytes(headerHmac.byteLength);
            if (!arrayBufferEquals(expectedHeaderHmac, headerHmac)) {
                throw new KdbxError(ErrorCodes.InvalidKey);
            }
            const encrypted = await HmacBlockTransform.decrypt(stm.readBytesToEnd(), keys.hmacKey);
            data = await this.decryptData(encrypted, keys.cipherKey, header);
        } finally {
            zeroBuffer(keys.cipherKey);
            zeroBuffer(keys.hmacKey);
        }
        if (header.compression === CompressionAlgorithm.GZip) {
            data = arrayToBuffer(this.ctx.decompression.gunzip(new Uint8Array(data)));
        }
        const innerStm = new BinaryStream(arrayToBuffer(data));
        header.readInnerHeader(innerStm, this.ctx);
        this.kdbx.xml = XmlUtils.parse(bytesToString(innerStm.readBytesToEnd()));
        await this.setProtectedValues(header);
        await this.kdbx.loadFromXml(this.ctx);
        this.cleanXml();
        return this.kdbx;
    }

    async loadXml(xmlStr: string): Promise<Kdbx> {
        this.ctx.decompression = new DecompressionBudget(this.maxDecompressedBytes);
        await this.kdbx.credentials.ready;
        this.kdbx.header = KdbxHeader.create();
        this.kdbx.xml = XmlUtils.parse(xmlStr);
        XmlUtils.protectPlainValues(this.kdbx.xml.documentElement);
        await this.kdbx.loadFromXml(this.ctx);
        this.cleanXml();
        return this.kdbx;
    }

    /**
     * Files become KDBX 4.1 when they hold values their version cannot store, instead of
     * losing them. KDBX 3 keeps its AES-KDF and rounds. Leaving KDBX 3 locks out clients
     * that only read KDBX 3, so a moved object (previous parent group) alone does not
     * justify it.
     */
    private raiseVersionIfNeeded(): void {
        const { major, minor } = this.kdbx.versionForSave();
        if (major === this.kdbx.versionMajor && minor === this.kdbx.versionMinor) {
            return;
        }
        if (this.kdbx.versionMajor === 3) {
            this.kdbx.header.upgradeToKdbx4KeepingAesKdf();
            this.kdbx.meta.headerHash = undefined;
            this.kdbx.meta.settingsChanged = KdbxTimes.now();
        }
        this.kdbx.header.versionMinor = minor;
    }

    /**
     * The header is read back from what was written, and the XML is built before the key is
     * derived, in one step with the header; in KDBX 4 also with the attachments, which the XML
     * refers to by their index in the pool. Changes made while the key is derived, and other
     * saves or XML exports of the same database, therefore reach only the next save.
     */
    async save(): Promise<ArrayBuffer> {
        await this.kdbx.credentials.ready;
        const stm = new BinaryStream();
        this.raiseVersionIfNeeded();
        this.kdbx.header.generateSalts();
        this.kdbx.header.write(stm);
        const header = KdbxHeader.read(new BinaryStream(stm.getWrittenBytes()), this.ctx);
        header.protectedStreamKey = this.kdbx.header.protectedStreamKey;
        header.crsAlgorithm = this.kdbx.header.crsAlgorithm;
        if (header.versionMajor === 3) {
            return this.saveV3(stm, header);
        } else if (header.versionMajor === 4) {
            return this.saveV4(stm, header);
        } else {
            throw new KdbxError(ErrorCodes.InvalidVersion, `bad version: ${header.versionMajor}`);
        }
    }

    private async saveV3(stm: BinaryStream, header: KdbxHeader): Promise<ArrayBuffer> {
        // Before the first await: the writers pick the KDBX 3 or 4 form by the version of `kdbx`,
        // which another save may raise. The header hash is filled in once it is known.
        const xmlDoc = this.takeXml();
        const headerHash = await this.getHeaderHash(stm, header);
        this.kdbx.meta.headerHash = headerHash;
        const metaNode = XmlUtils.getChildNode(xmlDoc.documentElement, XmlNames.Elem.Meta);
        XmlUtils.setBytes(
            XmlUtils.getChildNode(metaNode, XmlNames.Elem.HeaderHash, 'no header hash node'),
            headerHash
        );
        const gen = await this.getProtectSaltGenerator(header);
        XmlUtils.updateProtectedValuesSalt(xmlDoc.documentElement, gen);
        const data = await this.encryptXmlV3(xmlDoc, header);
        stm.writeBytes(data);
        return stm.getWrittenBytes();
    }

    private async saveV4(stm: BinaryStream, header: KdbxHeader): Promise<ArrayBuffer> {
        const xmlDoc = this.takeXml();
        const innerHeaderStm = new BinaryStream();
        header.writeInnerHeader(innerHeaderStm, this.ctx);
        const innerHeaderData = innerHeaderStm.getWrittenBytes();
        try {
            stm.writeBytes(await this.getHeaderHash(stm, header));
            const keys = await this.computeKeysV4(header);
            try {
                stm.writeBytes(await this.getHeaderHmac(stm, keys.hmacKey, header));
                const gen = await this.getProtectSaltGenerator(header);
                XmlUtils.updateProtectedValuesSalt(xmlDoc.documentElement, gen);
                const xml = XmlUtils.serialize(xmlDoc);
                const xmlData = arrayToBuffer(stringToBytes(xml));
                let data = new ArrayBuffer(innerHeaderData.byteLength + xmlData.byteLength);
                const dataArr = new Uint8Array(data);
                dataArr.set(new Uint8Array(innerHeaderData));
                dataArr.set(new Uint8Array(xmlData), innerHeaderData.byteLength);
                zeroBuffer(xmlData);
                if (header.compression === CompressionAlgorithm.GZip) {
                    data = arrayToBuffer(gzipSync(new Uint8Array(data)));
                }
                const encrypted = await this.encryptData(data, keys.cipherKey, header);
                const blocks = await HmacBlockTransform.encrypt(encrypted, keys.hmacKey);
                stm.writeBytes(blocks);
                return stm.getWrittenBytes();
            } finally {
                zeroBuffer(keys.cipherKey);
                zeroBuffer(keys.hmacKey);
            }
        } finally {
            zeroBuffer(innerHeaderData);
        }
    }

    async saveXml(prettyPrint = false): Promise<string> {
        await this.kdbx.credentials.ready;
        this.raiseVersionIfNeeded();
        this.kdbx.header.generateSalts();
        this.ctx.exportXml = true;
        const xmlDoc = this.takeXml();
        XmlUtils.unprotectValues(xmlDoc.documentElement);
        const xml = XmlUtils.serialize(xmlDoc, prettyPrint);
        XmlUtils.protectUnprotectedValues(xmlDoc.documentElement);
        return xml;
    }

    /** Builds the XML for this save alone and clears `kdbx.xml`, which every save and load shares. */
    private takeXml(): Document {
        this.kdbx.buildXml(this.ctx);
        const xmlDoc = this.requireXml();
        this.kdbx.xml = undefined;
        return xmlDoc;
    }

    private async decryptXmlV3(stm: BinaryStream, header: KdbxHeader): Promise<string> {
        const encrypted = stm.readBytesToEnd();
        let data: ArrayBuffer;
        const masterKey = await this.getMasterKeyV3(header);
        try {
            data = await this.decryptData(encrypted, masterKey, header);
        } finally {
            zeroBuffer(masterKey);
        }
        data = this.trimStartBytesV3(data, header);
        data = await HashedBlockTransform.decrypt(data);
        if (header.compression === CompressionAlgorithm.GZip) {
            data = arrayToBuffer(this.ctx.decompression.gunzip(new Uint8Array(data)));
        }
        return bytesToString(data);
    }

    private async encryptXmlV3(xmlDoc: Document, header: KdbxHeader): Promise<ArrayBuffer> {
        const xml = XmlUtils.serialize(xmlDoc);
        let data = arrayToBuffer(stringToBytes(xml));
        if (header.compression === CompressionAlgorithm.GZip) {
            data = arrayToBuffer(gzipSync(new Uint8Array(data)));
        }
        const blocks = await HashedBlockTransform.encrypt(data);
        if (!header.streamStartBytes) {
            throw new KdbxError(ErrorCodes.InvalidState, 'no header start bytes');
        }
        const ssb = new Uint8Array(header.streamStartBytes);
        const withStartBytes = new Uint8Array(blocks.byteLength + ssb.length);
        withStartBytes.set(ssb);
        withStartBytes.set(new Uint8Array(blocks), ssb.length);
        const masterKey = await this.getMasterKeyV3(header);
        try {
            return await this.encryptData(arrayToBuffer(withStartBytes), masterKey, header);
        } finally {
            zeroBuffer(masterKey);
        }
    }

    private async getMasterKeyV3(header: KdbxHeader): Promise<ArrayBuffer> {
        const { transformSeed, keyEncryptionRounds, masterSeed } = header;
        if (!transformSeed || !keyEncryptionRounds || !masterSeed) {
            throw new KdbxError(ErrorCodes.FileCorrupt, 'no header transform parameters');
        }
        const credHash = await this.kdbx.credentials.getHash();
        let chalResp: ArrayBuffer | Uint8Array | null = null;
        let encKey: Uint8Array | undefined;
        let keyHash: ArrayBuffer | undefined;
        let all: Uint8Array | undefined;
        try {
            chalResp = await this.kdbx.credentials.getChallengeResponse(masterSeed);
            encKey = await KeyEncryptorAes.encrypt(
                new Uint8Array(credHash),
                transformSeed,
                keyEncryptionRounds,
                this.signal
            );
            keyHash = await CryptoEngine.sha256(arrayToBuffer(encKey));

            const chalRespLength = chalResp ? chalResp.byteLength : 0;
            all = new Uint8Array(masterSeed.byteLength + keyHash.byteLength + chalRespLength);
            all.set(new Uint8Array(masterSeed), 0);
            if (chalResp) {
                all.set(new Uint8Array(chalResp), masterSeed.byteLength);
            }
            all.set(new Uint8Array(keyHash), masterSeed.byteLength + chalRespLength);
            return await CryptoEngine.sha256(arrayToBuffer(all));
        } finally {
            for (const buffer of [credHash, chalResp, encKey, keyHash, all]) {
                if (buffer) {
                    zeroBuffer(buffer);
                }
            }
        }
    }

    private trimStartBytesV3(data: ArrayBuffer, header: KdbxHeader): ArrayBuffer {
        if (!header.streamStartBytes) {
            throw new KdbxError(ErrorCodes.FileCorrupt, 'no stream start bytes');
        }
        const ssb = header.streamStartBytes;
        if (data.byteLength < ssb.byteLength) {
            throw new KdbxError(ErrorCodes.FileCorrupt, 'short start bytes');
        }
        if (!arrayBufferEquals(data.slice(0, header.streamStartBytes.byteLength), ssb)) {
            throw new KdbxError(ErrorCodes.InvalidKey);
        }
        return data.slice(ssb.byteLength);
    }

    private async setProtectedValues(header: KdbxHeader): Promise<void> {
        const gen = await this.getProtectSaltGenerator(header);
        XmlUtils.setProtectedValues(this.requireXml().documentElement, gen);
    }

    private getProtectSaltGenerator(header: KdbxHeader): Promise<ProtectSaltGenerator> {
        if (!header.protectedStreamKey || !header.crsAlgorithm) {
            throw new KdbxError(ErrorCodes.InvalidState, 'bad header parameters');
        }
        return ProtectSaltGenerator.create(
            header.protectedStreamKey,
            header.crsAlgorithm
        );
    }

    private getHeaderHash(stm: BinaryStream, header: KdbxHeader): Promise<ArrayBuffer> {
        if (!header.endPos) {
            throw new KdbxError(ErrorCodes.InvalidState, 'no end pos');
        }
        const src = stm.readBytesNoAdvance(0, header.endPos);
        return CryptoEngine.sha256(src);
    }

    private async getHeaderHmac(
        stm: BinaryStream,
        key: ArrayBuffer,
        header: KdbxHeader
    ): Promise<ArrayBuffer> {
        if (!header.endPos) {
            throw new KdbxError(ErrorCodes.InvalidState, 'no end pos');
        }
        const src = stm.readBytesNoAdvance(0, header.endPos);
        const keySha = await HmacBlockTransform.getHmacKey(key, new Int64(0xffffffff, 0xffffffff));
        try {
            return await CryptoEngine.hmacSha256(keySha, src);
        } finally {
            zeroBuffer(keySha);
        }
    }

    private async checkHeaderHashV3(stm: BinaryStream, header: KdbxHeader): Promise<void> {
        const metaHash = this.kdbx.meta.headerHash;
        if (metaHash) {
            const actualHash = await this.getHeaderHash(stm, header);
            if (!arrayBufferEquals(metaHash, actualHash)) {
                throw new KdbxError(ErrorCodes.FileCorrupt, 'header hash mismatch');
            }
        }
    }

    private async computeKeysV4(
        header: KdbxHeader
    ): Promise<{ cipherKey: ArrayBuffer; hmacKey: ArrayBuffer }> {
        const masterSeed = header.masterSeed;
        if (!masterSeed || masterSeed.byteLength !== 32) {
            throw new KdbxError(ErrorCodes.FileCorrupt, 'bad master seed');
        }
        const kdfParams = header.kdfParameters;
        if (!kdfParams) {
            throw new KdbxError(ErrorCodes.FileCorrupt, 'no kdf params');
        }
        const kdfSalt = kdfParams.get('S');
        if (!(kdfSalt instanceof ArrayBuffer)) {
            throw new KdbxError(ErrorCodes.FileCorrupt, 'no salt');
        }
        const credHash = await this.kdbx.credentials.getHash(kdfSalt);
        let encKey: ArrayBuffer | undefined;
        const keyWithSeed = new Uint8Array(65);
        let cipherKeySource: ArrayBuffer | undefined;
        try {
            encKey = await KeyEncryptorKdf.encrypt(credHash, kdfParams, this.signal);
            if (!encKey || encKey.byteLength !== 32) {
                throw new KdbxError(ErrorCodes.Unsupported, 'bad derived key');
            }
            keyWithSeed.set(new Uint8Array(masterSeed), 0);
            keyWithSeed.set(new Uint8Array(encKey), masterSeed.byteLength);
            keyWithSeed[64] = 1;
            cipherKeySource = keyWithSeed.buffer.slice(0, 64);
            const [cipherKey, hmacKey] = await Promise.all([
                CryptoEngine.sha256(cipherKeySource),
                CryptoEngine.sha512(keyWithSeed.buffer)
            ]);
            return { cipherKey, hmacKey };
        } finally {
            for (const buffer of [credHash, encKey, keyWithSeed, cipherKeySource]) {
                if (buffer) {
                    zeroBuffer(buffer);
                }
            }
        }
    }

    private decryptData(
        data: ArrayBuffer,
        cipherKey: ArrayBuffer,
        header: KdbxHeader
    ): Promise<ArrayBuffer> {
        const cipherId = header.dataCipherUuid;
        if (!cipherId) {
            throw new KdbxError(ErrorCodes.FileCorrupt, 'no cipher id');
        }
        switch (cipherId.toString()) {
            case CipherId.Aes:
                return this.transformDataV4Aes(data, cipherKey, header, false);
            case CipherId.ChaCha20:
                return this.transformDataV4ChaCha20(data, cipherKey, header);
            case CipherId.Twofish:
                return this.transformDataTwofish(data, cipherKey, header, false);
            default:
                return Promise.reject(new KdbxError(ErrorCodes.Unsupported, 'unsupported cipher'));
        }
    }

    private encryptData(
        data: ArrayBuffer,
        cipherKey: ArrayBuffer,
        header: KdbxHeader
    ): Promise<ArrayBuffer> {
        const cipherId = header.dataCipherUuid;
        if (!cipherId) {
            throw new KdbxError(ErrorCodes.FileCorrupt, 'no cipher id');
        }
        switch (cipherId.toString()) {
            case CipherId.Aes:
                return this.transformDataV4Aes(data, cipherKey, header, true);
            case CipherId.ChaCha20:
                return this.transformDataV4ChaCha20(data, cipherKey, header);
            case CipherId.Twofish:
                return this.transformDataTwofish(data, cipherKey, header, true);
            default:
                return Promise.reject(new KdbxError(ErrorCodes.Unsupported, 'unsupported cipher'));
        }
    }

    private getEncryptionIV(header: KdbxHeader, length: number): ArrayBuffer {
        const iv = header.encryptionIV;
        if (!iv) {
            throw new KdbxError(ErrorCodes.FileCorrupt, 'no encryption IV');
        }
        if (iv.byteLength !== length) {
            throw new KdbxError(ErrorCodes.FileCorrupt, `bad encryption IV length: ${iv.byteLength}`);
        }
        return iv;
    }

    private transformDataTwofish(
        data: ArrayBuffer,
        cipherKey: ArrayBuffer,
        header: KdbxHeader,
        encrypt: boolean
    ): Promise<ArrayBuffer> {
        const iv = this.getEncryptionIV(header, 16);
        return CryptoEngine.twofishCbc(data, cipherKey, iv, encrypt);
    }

    private transformDataV4Aes(
        data: ArrayBuffer,
        cipherKey: ArrayBuffer,
        header: KdbxHeader,
        encrypt: boolean
    ): Promise<ArrayBuffer> {
        const aesCbc = CryptoEngine.createAesCbc();
        const iv = this.getEncryptionIV(header, 16);
        return aesCbc.importKey(cipherKey).then(() => {
            return encrypt ? aesCbc.encrypt(data, iv) : aesCbc.decrypt(data, iv);
        });
    }

    private transformDataV4ChaCha20(
        data: ArrayBuffer,
        cipherKey: ArrayBuffer,
        header: KdbxHeader
    ): Promise<ArrayBuffer> {
        const iv = this.getEncryptionIV(header, 12);
        return CryptoEngine.chacha20(data, cipherKey, iv);
    }

    private requireXml(): Document {
        if (!this.kdbx.xml) {
            throw new KdbxError(ErrorCodes.InvalidState, 'no xml');
        }
        return this.kdbx.xml;
    }

    private cleanXml() {
        if (!this.preserveXml) {
            this.kdbx.xml = undefined;
        }
    }
}

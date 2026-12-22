import expect from 'expect.js';
import { gzipSync } from 'fflate';
import * as kdbxweb from '../../lib';
import { argon2 } from '../test-support/argon2';

const MiB = 1024 * 1024;

describe('Kdbx decompression limit', () => {
    before(() => {
        kdbxweb.CryptoEngine.setArgon2Impl(argon2);
    });

    const credentials = () => new kdbxweb.Credentials(kdbxweb.ProtectedValue.fromString('test'));

    /** A file of a few KB whose GZip payload expands to more than `size` bytes. */
    async function bomb(version: 3 | 4, size: number): Promise<ArrayBuffer> {
        const db = kdbxweb.Kdbx.create(credentials(), 'bomb');
        db.setVersion(version);
        if (version === 4) {
            db.setKdf(kdbxweb.Consts.KdfId.Aes);
        }
        const entry = db.createEntry(db.getDefaultGroup());
        entry.binaries.set('zeros.bin', await db.createBinary(new Uint8Array(size)));
        return db.save();
    }

    /** XML with `count` binaries, each GZip-compressed `size` zeros. */
    async function xmlBomb(count: number, size: number): Promise<string> {
        const db = kdbxweb.Kdbx.create(credentials(), 'bomb');
        db.setVersion(3);
        const compressed = kdbxweb.ByteUtils.bytesToBase64(gzipSync(new Uint8Array(size)));
        const ids = Array.from({ length: count }, (_, id) => id);
        for (const id of ids) {
            const entry = db.createEntry(db.getDefaultGroup());
            entry.binaries.set('zeros.bin', await db.createBinary(new Uint8Array([id])));
        }
        const xml = await db.saveXml();
        return xml.replace(
            /<Binaries>[\s\S]*?<\/Binaries>/,
            `<Binaries>${ids.map((id) => `<Binary ID="${id}" Compressed="True">${compressed}</Binary>`).join('')}</Binaries>`
        );
    }

    async function rejection(promise: Promise<unknown>): Promise<kdbxweb.KdbxError> {
        try {
            await promise;
        } catch (e) {
            return e as kdbxweb.KdbxError;
        }
        throw new Error('Not expected to load');
    }

    for (const version of [3, 4] as const) {
        it(`refuses a KDBX ${version} payload that expands beyond the limit`, async () => {
            const file = await bomb(version, 8 * MiB);
            expect(file.byteLength).to.be.lessThan(MiB);
            const error = await rejection(
                kdbxweb.Kdbx.load(file, credentials(), { maxDecompressedBytes: 4 * MiB })
            );
            expect(error).to.be.a(kdbxweb.KdbxError);
            expect(error.code).to.be(kdbxweb.Consts.ErrorCodes.Unsupported);
            expect(error.message).to.contain('decompressed data exceeds');
        });

        it(`loads a KDBX ${version} payload within the default limit`, async () => {
            const db = await kdbxweb.Kdbx.load(await bomb(version, 8 * MiB), credentials());
            const entry = db.getDefaultGroup().entries[0];
            const binary = entry.binaries.get('zeros.bin') as kdbxweb.KdbxBinaryWithHash;
            expect(binary.value.byteLength).to.be(8 * MiB);
        });
    }

    it('refuses compressed binaries in XML, which needs no key', async () => {
        const error = await rejection(
            kdbxweb.Kdbx.loadXml(await xmlBomb(1, 8 * MiB), credentials(), {
                maxDecompressedBytes: 4 * MiB
            })
        );
        expect(error.code).to.be(kdbxweb.Consts.ErrorCodes.Unsupported);
    });

    it('counts all binaries of one load against the same limit', async () => {
        const xml = await xmlBomb(3, 2 * MiB);
        const options = { maxDecompressedBytes: 5 * MiB };
        expect((await rejection(kdbxweb.Kdbx.loadXml(xml, credentials(), options))).code).to.be(
            kdbxweb.Consts.ErrorCodes.Unsupported
        );
        const db = await kdbxweb.Kdbx.loadXml(xml, credentials(), { maxDecompressedBytes: 6 * MiB });
        expect(db.binaries.getAll()).to.have.length(1);
    });

    it('applies no limit with Infinity', async () => {
        const db = await kdbxweb.Kdbx.load(await bomb(3, 8 * MiB), credentials(), {
            maxDecompressedBytes: Infinity
        });
        expect(db.getDefaultGroup().entries).to.have.length(1);
    });

    it('reports broken GZip data as a corrupt file', async () => {
        const xml = (await xmlBomb(1, 1024)).replace(/Compressed="True">[^<]*/, 'Compressed="True">AAAAAAAA');
        const error = await rejection(kdbxweb.Kdbx.loadXml(xml, credentials()));
        expect(error).to.be.a(kdbxweb.KdbxError);
        expect(error.code).to.be(kdbxweb.Consts.ErrorCodes.FileCorrupt);
    });

    it('refuses a limit that is not a number from 0 up', async () => {
        for (const maxDecompressedBytes of [-1, NaN, '1000' as unknown as number]) {
            const error = await rejection(
                kdbxweb.Kdbx.load(new ArrayBuffer(0), credentials(), { maxDecompressedBytes })
            );
            expect(error.code).to.be(kdbxweb.Consts.ErrorCodes.InvalidArg);
            expect(
                (await rejection(kdbxweb.Kdbx.loadXml('', credentials(), { maxDecompressedBytes })))
                    .code
            ).to.be(kdbxweb.Consts.ErrorCodes.InvalidArg);
        }
    });
});

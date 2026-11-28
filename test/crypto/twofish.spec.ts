import { describe, expect, it } from 'vitest';
import { ByteUtils, Consts, CryptoEngine, KdbxError } from '../../lib';
import { Q0, Q1, Twofish } from '../../lib/crypto/twofish';

const hex = (bytes: Uint8Array) => ByteUtils.bytesToHex(bytes).toUpperCase();
const bytes = (value: string) => new Uint8Array(ByteUtils.hexToBytes(value));

function encryptBlock(key: string, plaintext: string): string {
    const block = bytes(plaintext);
    new Twofish(bytes(key)).encryptBlock(block);
    return hex(block);
}

describe('Twofish', () => {
    it('builds the q permutations of the specification', () => {
        expect(hex(Q0.subarray(0, 8))).toBe('A967B3E804FDA376');
        expect(hex(Q1.subarray(0, 8))).toBe('75F3C6F4DB7BFBC8');
        expect(new Set(Q0).size).toBe(256);
        expect(new Set(Q1).size).toBe(256);
    });

    // Known-answer tests from the Twofish submission (ecb_tbl.txt, I=1 for each key size).
    it.each([
        ['00000000000000000000000000000000', '9F589F5CF6122C32B6BFEC2F2AE8C35A'],
        ['000000000000000000000000000000000000000000000000', 'EFA71F788965BD4453F860178FC19101'],
        ['0000000000000000000000000000000000000000000000000000000000000000', '57FF739D4DC92C1BD7FC01700CC8216F']
    ])('encrypts the zero block with key %s', (key, expected) => {
        expect(encryptBlock(key, '00000000000000000000000000000000')).toBe(expected);
    });

    // The iterated chain of ecb_tbl.txt: each step encrypts the previous ciphertext; the next
    // key is the previous plaintext followed by the previous key, cut to the key size. From
    // I=3 on the key is not zero, so the key bytes of every stage of h() count, including
    // the two stages only 192- and 256-bit keys have. KDBX uses 256-bit keys.
    function chain(keyBits: number, steps: number): string[] {
        let key = new Uint8Array(keyBits / 8);
        let plaintext = new Uint8Array(16);
        const ciphertexts: string[] = [];
        for (let i = 0; i < steps; i++) {
            const block = plaintext.slice();
            new Twofish(key).encryptBlock(block);
            ciphertexts.push(hex(block));
            const nextKey = new Uint8Array(key.length + 16);
            nextKey.set(plaintext, 0);
            nextKey.set(key, 16);
            key = nextKey.slice(0, key.length);
            plaintext = block;
        }
        return ciphertexts;
    }

    // I=2 to I=5 and the last entry, I=49, of ecb_tbl.txt for each key size.
    it.each([
        [
            128,
            [
                'D491DB16E7B1C39E86CB086B789F5419',
                '019F9809DE1711858FAAC3A3BA20FBC3',
                '6363977DE839486297E661C6C9D668EB',
                '816D5BD0FAE35342BF2A7412C246F752'
            ],
            '5D9D4EEFFA9151575524F115815A12E0'
        ],
        [
            192,
            [
                '88B2B2706B105E36B446BB6D731A1E88',
                '39DA69D6BA4997D585B6DC073CA341B2',
                '182B02D81497EA45F9DAACDC29193A65',
                '7AFF7A70CA2FF28AC31DD8AE5DAAAB63'
            ],
            'E75449212BEEF9F4A390BD860A640941'
        ],
        [
            256,
            [
                'D43BB7556EA32E46F2A282B7D45B4E0D',
                '90AFE91BB288544F2C32DC239B2635E6',
                '6CB4561C40BF0A9705931CB6D408E7FA',
                '3059D6D61753B958D92F4781C8640E58'
            ],
            '37FE26FF1CF66175F5DDF4C33B97A205'
        ]
    ])('follows the iterated %i-bit chain', (keyBits, firstSteps, last) => {
        const ciphertexts = chain(keyBits, 49);
        expect(ciphertexts.slice(1, 5)).toEqual(firstSteps);
        expect(ciphertexts[48]).toBe(last);
    });

    it('decrypts the iterated 256-bit chain', () => {
        const key = bytes('248A7F3528B168ACFDD1386E3F51E30C2E2158BC3E5FC714C1EEECA0EA696D48');
        const block = bytes('37FE26FF1CF66175F5DDF4C33B97A205');
        new Twofish(key).decryptBlock(block);
        expect(hex(block)).toBe('431058F4DBC7F734DA4F02F04CC4F459');
    });

    it('decrypts what it encrypts', () => {
        const key = CryptoEngine.random(32);
        const block = CryptoEngine.random(16);
        const copy = block.slice();
        const cipher = new Twofish(key);
        cipher.encryptBlock(block);
        expect(hex(block)).not.toBe(hex(copy));
        cipher.decryptBlock(block);
        expect(hex(block)).toBe(hex(copy));
    });

    describe('CBC with PKCS#7', () => {
        const key = bytes('0123456789ABCDEFFEDCBA987654321000112233445566778899AABBCCDDEEFF');
        const iv = bytes('000102030405060708090A0B0C0D0E0F');

        it.each([0, 1, 15, 16, 17, 1000])('round-trips %i bytes', (length) => {
            const data = CryptoEngine.random(length);
            const encrypted = new Twofish(key).encryptCbc(data, iv);
            expect(encrypted.length).toBe((Math.floor(length / 16) + 1) * 16);
            expect(hex(new Twofish(key).decryptCbc(encrypted, iv))).toBe(hex(data));
        });

        it('chains blocks', () => {
            const encrypted = new Twofish(key).encryptCbc(new Uint8Array(32), iv);
            expect(hex(encrypted.subarray(0, 16))).not.toBe(hex(encrypted.subarray(16, 32)));
        });

        it('reports a wrong key as InvalidKey', () => {
            const encrypted = new Twofish(key).encryptCbc(new TextEncoder().encode('secret data'), iv);
            const wrongKey = key.slice();
            wrongKey[0] ^= 1;
            expect(() => new Twofish(wrongKey).decryptCbc(encrypted, iv)).toThrow(
                expect.objectContaining({ code: Consts.ErrorCodes.InvalidKey })
            );
        });

        it('rejects data that is not whole blocks', () => {
            expect(() => new Twofish(key).decryptCbc(new Uint8Array(17), iv)).toThrow(KdbxError);
            expect(() => new Twofish(key).decryptCbc(new Uint8Array(0), iv)).toThrow(KdbxError);
        });

        it('is exposed through CryptoEngine', async () => {
            const data = new TextEncoder().encode('via crypto engine');
            const encrypted = await CryptoEngine.twofishCbc(
                ByteUtils.arrayToBuffer(data),
                ByteUtils.arrayToBuffer(key),
                ByteUtils.arrayToBuffer(iv),
                true
            );
            const decrypted = await CryptoEngine.twofishCbc(
                encrypted,
                ByteUtils.arrayToBuffer(key),
                ByteUtils.arrayToBuffer(iv),
                false
            );
            expect(new TextDecoder().decode(decrypted)).toBe('via crypto engine');
        });
    });

    it('rejects unsupported key sizes', () => {
        expect(() => new Twofish(new Uint8Array(20))).toThrow(KdbxError);
    });
});

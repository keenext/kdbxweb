import { Gunzip } from 'fflate';
import { ErrorCodes } from '../defs/consts';
import { KdbxError } from '../errors/kdbx-error';

// fflate inflates everything one push gets before it hands the result over. Deflate expands at
// most about 1032-fold, so a piece of this size yields at most ~66 MiB before the next check.
const PieceSize = 64 * 1024;

/**
 * What one load may still decompress: the GZip payload and every `Compressed` binary count
 * against the same budget, so a small file cannot expand to gigabytes in memory.
 */
export class DecompressionBudget {
    private remaining: number;

    constructor(readonly limit: number) {
        this.remaining = limit;
    }

    gunzip(data: Uint8Array): Uint8Array {
        const pieces: Uint8Array[] = [];
        let size = 0;
        const stream = new Gunzip((piece) => {
            size += piece.byteLength;
            if (size > this.remaining) {
                throw new KdbxError(
                    ErrorCodes.Unsupported,
                    `decompressed data exceeds the limit of ${this.limit} bytes`
                );
            }
            pieces.push(piece);
        });
        try {
            let offset = 0;
            do {
                stream.push(
                    data.subarray(offset, offset + PieceSize),
                    offset + PieceSize >= data.byteLength
                );
                offset += PieceSize;
            } while (offset < data.byteLength);
        } catch (e) {
            if (e instanceof KdbxError) {
                throw e;
            }
            throw new KdbxError(ErrorCodes.FileCorrupt, `bad GZip data: ${(e as Error).message}`);
        }
        this.remaining -= size;
        const result = new Uint8Array(size);
        let position = 0;
        for (const piece of pieces) {
            result.set(piece, position);
            position += piece.byteLength;
        }
        return result;
    }
}

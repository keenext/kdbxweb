import { ErrorCodes } from '../defs/consts';
import { KdbxError } from '../errors/kdbx-error';

class Int64 {
    public readonly lo: number;
    public readonly hi: number;

    constructor(lo = 0, hi = 0) {
        this.lo = lo;
        this.hi = hi;
    }

    get value(): number {
        if (this.hi) {
            if (this.hi >= 0x200000) {
                throw new KdbxError(ErrorCodes.Unsupported, 'number of 2^53 or more');
            }
            return this.hi * 0x100000000 + this.lo;
        }
        return this.lo;
    }

    valueOf(): number {
        return this.value;
    }

    static from(value: number): Int64 {
        if (value > 0x1fffffffffffff) {
            throw new KdbxError(ErrorCodes.InvalidArg, 'number of 2^53 or more');
        }
        const lo = value >>> 0;
        const hi = ((value - lo) / 0x100000000) >>> 0;
        return new Int64(lo, hi);
    }
}

export { Int64 };

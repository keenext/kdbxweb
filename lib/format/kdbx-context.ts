import * as XmlUtils from './../utils/xml-utils';
import { Kdbx } from './kdbx';
import { Defaults } from '../defs/consts';
import { DecompressionBudget } from '../utils/gunzip';

export class KdbxContext {
    readonly kdbx: Kdbx;
    exportXml: boolean;
    /** Replaced by `KdbxFormat` at the start of every load. */
    decompression = new DecompressionBudget(Defaults.MaxDecompressedBytes);

    constructor(opts: { kdbx: Kdbx; exportXml?: boolean }) {
        this.kdbx = opts.kdbx;
        this.exportXml = !!opts.exportXml;
    }

    setXmlDate(node: Node, dt: Date | undefined): void {
        const isBinary = this.kdbx.versionMajor >= 4 && !this.exportXml;
        XmlUtils.setDate(node, dt, isBinary);
    }
}

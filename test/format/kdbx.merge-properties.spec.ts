import expect from 'expect.js';
import * as fc from 'fast-check';
import { afterEach, beforeEach, vi } from 'vitest';
import * as kdbxweb from '../../lib/index';

// Random concurrent edits on several copies of one database, synced the way an app does it
// against one shared file: with local changes merge and write, without take the file.
// KDBX_PROPERTY_RUNS raises the number of generated cases (default 100).
const numRuns = Number(process.env.KDBX_PROPERTY_RUNS) || 100;

const cred = new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString('demo'));
const t0 = new Date(2024, 0, 1).getTime();

type Item = kdbxweb.KdbxEntry | kdbxweb.KdbxGroup;

type Op =
    | { kind: 'addEntry' | 'addGroup'; group: number; text: string }
    | { kind: 'edit'; entry: number; field: number; text: string }
    | { kind: 'renameGroup'; group: number; text: string }
    | { kind: 'moveEntry'; entry: number; group: number }
    | { kind: 'moveGroup'; from: number; group: number }
    | { kind: 'removeEntry'; entry: number }
    | { kind: 'removeGroup'; group: number }
    | { kind: 'removeHistory'; entry: number; index: number };

const FIELDS = ['Title', 'UserName', 'Password'];

const opArb: fc.Arbitrary<Op> = fc.oneof(
    fc.record({
        kind: fc.constantFrom('addEntry' as const, 'addGroup' as const),
        group: fc.nat(),
        text: fc.string({ maxLength: 6 })
    }),
    fc.record({
        kind: fc.constant('edit' as const),
        entry: fc.nat(),
        field: fc.nat(),
        text: fc.string({ maxLength: 6 })
    }),
    fc.record({
        kind: fc.constant('renameGroup' as const),
        group: fc.nat(),
        text: fc.string({ maxLength: 6 })
    }),
    fc.record({ kind: fc.constant('moveEntry' as const), entry: fc.nat(), group: fc.nat() }),
    fc.record({ kind: fc.constant('moveGroup' as const), from: fc.nat(), group: fc.nat() }),
    fc.record({ kind: fc.constant('removeEntry' as const), entry: fc.nat() }),
    fc.record({ kind: fc.constant('removeGroup' as const), group: fc.nat() }),
    fc.record({ kind: fc.constant('removeHistory' as const), entry: fc.nat(), index: fc.nat() })
);

/** What happened to each object, by time, over all devices */
interface Log {
    created: Set<string>;
    /** last edit or move per object */
    touched: Map<string, number>;
    /** permanent deletion per object, including the contents of a deleted group */
    deleted: Map<string, number>;
}

function setClock(seconds: number): void {
    vi.setSystemTime(t0 + seconds * 1000);
}

function entries(db: kdbxweb.Kdbx): kdbxweb.KdbxEntry[] {
    return [...db.getDefaultGroup().allEntries()];
}

/** Every group but the root */
function groups(db: kdbxweb.Kdbx): kdbxweb.KdbxGroup[] {
    return [...db.getDefaultGroup().allGroups()].slice(1);
}

function pick<T>(items: T[], index: number): T | undefined {
    return items.length ? items[index % items.length] : undefined;
}

function inRecycleBin(db: kdbxweb.Kdbx, item: Item): boolean {
    for (let group = item.parentGroup; group; group = group.parentGroup) {
        if (db.meta.recycleBinUuid?.equals(group.uuid)) {
            return true;
        }
    }
    return false;
}

function holdsRecycleBin(db: kdbxweb.Kdbx, group: kdbxweb.KdbxGroup): boolean {
    return [...group.allGroups()].some((g) => db.meta.recycleBinUuid?.equals(g.uuid));
}

/**
 * Applies `op` as an app would: an edit keeps the previous state in the history, trimmed to
 * the database's limit; deleting from the recycle bin deletes for good.
 */
function apply(db: kdbxweb.Kdbx, op: Op, now: number, log: Log): void {
    const touch = (item: Item) => log.touched.set(item.uuid.id, now);
    const allGroups = [db.getDefaultGroup(), ...groups(db)];
    switch (op.kind) {
        case 'addEntry': {
            const entry = db.createEntry(pick(allGroups, op.group)!);
            entry.fields.set('Title', op.text);
            log.created.add(entry.uuid.id);
            break;
        }
        case 'addGroup': {
            const group = db.createGroup(pick(allGroups, op.group)!, op.text);
            log.created.add(group.uuid.id);
            break;
        }
        case 'edit': {
            const entry = pick(entries(db), op.entry);
            if (!entry) {
                return;
            }
            entry.pushHistory();
            const field = FIELDS[op.field % FIELDS.length];
            entry.fields.set(
                field,
                field === 'Password' ? kdbxweb.ProtectedValue.fromString(op.text) : op.text
            );
            entry.times.update();
            const excess = entry.history.length - (db.meta.historyMaxItems ?? Infinity);
            if (excess > 0) {
                entry.removeHistory(0, excess);
            }
            touch(entry);
            break;
        }
        case 'renameGroup': {
            const group = pick(groups(db), op.group);
            if (group) {
                group.name = op.text;
                group.times.update();
                touch(group);
            }
            break;
        }
        case 'moveEntry': {
            const entry = pick(entries(db), op.entry);
            if (entry) {
                db.move(entry, pick(allGroups, op.group));
                touch(entry);
            }
            break;
        }
        case 'moveGroup': {
            const group = pick(groups(db), op.from);
            const target = pick(allGroups, op.group)!;
            if (group && ![...group.allGroups()].includes(target)) {
                db.move(group, target);
                touch(group);
            }
            break;
        }
        case 'removeEntry': {
            const entry = pick(entries(db), op.entry);
            if (!entry) {
                return;
            }
            if (inRecycleBin(db, entry)) {
                db.move(entry, null);
                log.deleted.set(entry.uuid.id, now);
            } else {
                db.remove(entry);
                touch(entry);
            }
            break;
        }
        case 'removeGroup': {
            const group = pick(groups(db), op.group);
            if (!group || holdsRecycleBin(db, group)) {
                return;
            }
            if (inRecycleBin(db, group)) {
                for (const item of group.allGroupsAndEntries()) {
                    log.deleted.set(item.uuid.id, now);
                }
                db.move(group, null);
            } else {
                db.remove(group);
                touch(group);
            }
            break;
        }
        case 'removeHistory': {
            const entry = pick(
                entries(db).filter((e) => e.history.length),
                op.entry
            );
            entry?.removeHistory(op.index % entry.history.length);
            break;
        }
    }
}

function load(xml: string): Promise<kdbxweb.Kdbx> {
    return kdbxweb.Kdbx.loadXml(xml, cred);
}

function fieldText(value: kdbxweb.KdbxEntryField | undefined): string {
    return value instanceof kdbxweb.ProtectedValue ? value.getText() : (value ?? '');
}

function state(entry: kdbxweb.KdbxEntry): string {
    const fields = [...entry.fields.keys()].sort().map((k) => `${k}=${fieldText(entry.fields.get(k))}`);
    return `${Math.floor(entry.lastModTime / 1000)}:${fields.join(',')}`;
}

/**
 * The database as text: the tree in order with each object's place, content and history,
 * then the tombstones. Times in whole seconds, as the file stores them.
 */
function snapshot(db: kdbxweb.Kdbx, { history = true, order = true } = {}): string {
    const lines: string[] = [];
    for (const item of db.getDefaultGroup().allGroupsAndEntries()) {
        const parent = item.parentGroup?.uuid.id ?? '-';
        if (item instanceof kdbxweb.KdbxGroup) {
            lines.push(`G ${item.uuid.id} in ${parent}: ${item.name}`);
        } else {
            const past = history ? ` | ${item.history.map(state).join(' | ')}` : '';
            lines.push(`E ${item.uuid.id} in ${parent}: ${state(item)}${past}`);
        }
    }
    if (!order) {
        lines.sort();
    }
    const tombstones = db.deletedObjects.map((d) => d.uuid!.id).sort();
    return [...lines, `deleted: ${tombstones.join(' ')}`].join('\n');
}

/** Each id once, and every object's parentGroup is the group that holds it */
function expectWellFormed(db: kdbxweb.Kdbx): void {
    const seen = new Set<string>();
    const visit = (group: kdbxweb.KdbxGroup) => {
        for (const item of [...group.groups, ...group.entries]) {
            expect(seen.has(item.uuid.id)).to.be(false);
            seen.add(item.uuid.id);
            expect(item.parentGroup).to.be(group);
        }
        group.groups.forEach(visit);
    };
    visit(db.getDefaultGroup());
    const tombstones = db.deletedObjects.map((d) => d.uuid!.id);
    expect(new Set(tombstones).size).to.be(tombstones.length);
    for (const id of tombstones) {
        expect(seen.has(id)).to.be(false);
    }
    const limit = db.meta.historyMaxItems ?? Infinity;
    for (const entry of entries(db)) {
        expect(entry.history.length).to.be.lessThan(limit + 1);
    }
}

async function baseDatabase(historyMaxItems: number): Promise<string> {
    setClock(0);
    const db = kdbxweb.Kdbx.create(cred, 'demo');
    db.meta.historyMaxItems = historyMaxItems;
    const root = db.getDefaultGroup();
    const g1 = db.createGroup(root, 'G1');
    const g2 = db.createGroup(g1, 'G2');
    for (const [group, title] of [
        [root, 'E1'],
        [g1, 'E2'],
        [g2, 'E3']
    ] as const) {
        db.createEntry(group).fields.set('Title', title);
    }
    return db.saveXml();
}

describe('Kdbx.merge, with random edits', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('devices syncing through one file', () => {
        interface Device {
            db: kdbxweb.Kdbx;
            version: number;
            dirty: boolean;
        }

        type Step = { device: number; op: Op | 'sync'; later: boolean };

        const stepArb = fc.record({
            device: fc.nat({ max: 2 }),
            op: fc.oneof({ weight: 4, arbitrary: opArb }, { weight: 1, arbitrary: fc.constant('sync' as const) }),
            // false: in the same second as the step before, maybe on another device
            later: fc.boolean()
        });

        async function run(steps: Step[], historyMaxItems: number) {
            const file = { xml: await baseDatabase(historyMaxItems), version: 0 };
            const log: Log = { created: new Set(), touched: new Map(), deleted: new Map() };
            for (const entry of entries(await load(file.xml))) {
                log.created.add(entry.uuid.id);
            }
            const devices: Device[] = [];
            for (let i = 0; i < 3; i++) {
                devices.push({ db: await load(file.xml), version: 0, dirty: false });
            }

            const sync = async (device: Device) => {
                if (device.version !== file.version) {
                    const remote = await load(file.xml);
                    if (device.dirty) {
                        device.db.merge(remote);
                    } else {
                        device.db = remote;
                    }
                    device.version = file.version;
                }
                if (device.dirty) {
                    file.xml = await device.db.saveXml();
                    file.version++;
                    device.version = file.version;
                    device.dirty = false;
                    device.db.removeLocalEditState();
                }
                expectWellFormed(device.db);
            };

            let now = 1;
            for (const step of steps) {
                now += step.later ? 1 : 0;
                setClock(now);
                const device = devices[step.device];
                if (step.op === 'sync') {
                    await sync(device);
                } else {
                    apply(device.db, step.op, now, log);
                    device.dirty = true;
                }
            }
            setClock(++now);
            for (const device of [...devices, ...devices]) {
                await sync(device);
            }
            return { file: await load(file.xml), devices, log };
        }

        const runs = fc.tuple(
            fc.array(stepArb, { minLength: 1, maxLength: 40 }),
            fc.integer({ min: 1, max: 4 })
        );

        it('end with the same database on every device', async () => {
            await fc.assert(
                fc.asyncProperty(runs, async ([steps, historyMaxItems]) => {
                    const { file, devices } = await run(steps, historyMaxItems);
                    expectWellFormed(file);
                    for (const device of devices) {
                        expect(snapshot(device.db)).to.be(snapshot(file));
                    }
                }),
                { numRuns }
            );
        });

        it('lose no entry that nobody deleted, and keep no entry deleted and left alone since', async () => {
            await fc.assert(
                fc.asyncProperty(runs, async ([steps, historyMaxItems]) => {
                    const { file, log } = await run(steps, historyMaxItems);
                    const present = new Set(
                        [...file.getDefaultGroup().allGroupsAndEntries()].map((item) => item.uuid.id)
                    );
                    const entryIds = new Set(entries(file).map((e) => e.uuid.id));
                    for (const id of log.created) {
                        const deletion = log.deleted.get(id);
                        const touchedLater = (log.touched.get(id) ?? -1) > (deletion ?? -1);
                        if (deletion === undefined) {
                            expect(present.has(id)).to.be(true);
                        } else if (!touchedLater) {
                            // A deleted group stays while something in it does.
                            expect(entryIds.has(id)).to.be(false);
                        }
                    }
                }),
                { numRuns }
            );
        });
    });

    describe('two copies', () => {
        /** Edits on two copies of one file; `a` acts in odd seconds, `b` in even ones */
        async function edited(opsA: Op[], opsB: Op[]) {
            const xml = await baseDatabase(10);
            const log: Log = { created: new Set(), touched: new Map(), deleted: new Map() };
            const [a, b] = [await load(xml), await load(xml)];
            opsA.forEach((op, i) => {
                setClock(2 * i + 1);
                apply(a, op, 2 * i + 1, log);
            });
            opsB.forEach((op, i) => {
                setClock(2 * i + 2);
                apply(b, op, 2 * i + 2, log);
            });
            setClock(2 * Math.max(opsA.length, opsB.length) + 3);
            return { a, b, savedA: await a.saveXml(), savedB: await b.saveXml() };
        }

        const ops = fc.array(opArb, { maxLength: 15 });

        it('change nothing when merged a second time', async () => {
            await fc.assert(
                fc.asyncProperty(ops, ops, async (opsA, opsB) => {
                    const { a, savedB } = await edited(opsA, opsB);
                    a.merge(await load(savedB));
                    expectWellFormed(a);
                    const once = snapshot(a);
                    a.merge(await load(savedB));
                    expect(snapshot(a)).to.be(once);
                }),
                { numRuns }
            );
        });

        it('hold the same entries and groups merged either way', async () => {
            await fc.assert(
                fc.asyncProperty(ops, ops, async (opsA, opsB) => {
                    const { a, b, savedA, savedB } = await edited(opsA, opsB);
                    a.merge(await load(savedB));
                    b.merge(await load(savedA));
                    // History states deleted on one side are known only there (local tombstones).
                    const view = { history: false, order: false };
                    expect(snapshot(a, view)).to.be(snapshot(b, view));
                }),
                { numRuns }
            );
        });

        it('save a merge result that loads unchanged', async () => {
            await fc.assert(
                fc.asyncProperty(ops, ops, async (opsA, opsB) => {
                    const { a, savedB } = await edited(opsA, opsB);
                    a.merge(await load(savedB));
                    expect(snapshot(await load(await a.saveXml()))).to.be(snapshot(a));
                }),
                { numRuns }
            );
        });
    });
});

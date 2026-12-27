import expect from 'expect.js';
import { afterEach, vi } from 'vitest';
import * as kdbxweb from '../../lib/index';

// Two devices start from the same file, change it and merge: moves, deletions and icons.
describe('Kdbx.merge between two copies', () => {
    const cred = new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString('demo'));
    const t0 = new Date(2024, 0, 1);
    const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);

    interface Base {
        db: kdbxweb.Kdbx;
        g1: kdbxweb.KdbxGroup;
        g2: kdbxweb.KdbxGroup;
        entry: kdbxweb.KdbxEntry;
    }

    /** Root with groups G1 and G2 (merged in that order) and an entry in G2, all dated t0 */
    function base(): Base {
        const db = kdbxweb.Kdbx.create(cred, 'demo');
        const root = db.getDefaultGroup();
        const g1 = db.createGroup(root, 'G1');
        const g2 = db.createGroup(root, 'G2');
        const entry = db.createEntry(g2);
        entry.fields.set('Title', 'E');
        for (const item of root.allGroupsAndEntries()) {
            item.times.lastModTime = t0;
            item.times.locationChanged = t0;
        }
        return { db, g1, g2, entry };
    }

    async function copies(db: kdbxweb.Kdbx): Promise<[kdbxweb.Kdbx, kdbxweb.Kdbx]> {
        const xml = await db.saveXml();
        return [await kdbxweb.Kdbx.loadXml(xml, cred), await kdbxweb.Kdbx.loadXml(xml, cred)];
    }

    function find(db: kdbxweb.Kdbx, uuid: kdbxweb.KdbxUuid): (kdbxweb.KdbxEntry | kdbxweb.KdbxGroup)[] {
        return [...db.getDefaultGroup().allGroupsAndEntries()].filter((item) =>
            item.uuid.equals(uuid)
        );
    }

    function entry(db: kdbxweb.Kdbx, uuid: kdbxweb.KdbxUuid): kdbxweb.KdbxEntry {
        const found = find(db, uuid);
        expect(found).to.have.length(1);
        return <kdbxweb.KdbxEntry>found[0];
    }

    function group(db: kdbxweb.Kdbx, uuid: kdbxweb.KdbxUuid): kdbxweb.KdbxGroup {
        return db.getGroup(uuid)!;
    }

    function isDeleted(db: kdbxweb.Kdbx, uuid: kdbxweb.KdbxUuid): boolean {
        return db.deletedObjects.some((d) => d.uuid?.equals(uuid));
    }

    describe('moves', () => {
        it('puts an entry moved and changed remotely into a group merged earlier only there', async () => {
            const b = base();
            const [local, remote] = await copies(b.db);
            const remoteEntry = entry(remote, b.entry.uuid);
            remote.move(remoteEntry, group(remote, b.g1.uuid));
            remoteEntry.times.locationChanged = at(5);
            remoteEntry.fields.set('Title', 'moved');
            remoteEntry.times.lastModTime = at(5);

            local.merge(remote);

            const merged = entry(local, b.entry.uuid);
            expect(merged.parentGroup!.uuid.equals(b.g1.uuid)).to.be(true);
            expect(merged.fields.get('Title')).to.be('moved');
            expect(merged.times.locationChanged).to.eql(at(5));
            const [again] = await copies(local);
            again.merge(remote);
            expect(find(again, b.entry.uuid)).to.have.length(1);
        });

        it('keeps an entry where it was moved locally later than remotely', async () => {
            const b = base();
            const [local, remote] = await copies(b.db);
            const localEntry = entry(local, b.entry.uuid);
            local.move(localEntry, group(local, b.g1.uuid));
            localEntry.times.locationChanged = at(10);
            const remoteEntry = entry(remote, b.entry.uuid);
            remote.move(remoteEntry, remote.getDefaultGroup());
            remoteEntry.times.locationChanged = at(5);
            remoteEntry.fields.set('Title', 'changed');
            remoteEntry.times.lastModTime = at(5);

            local.merge(remote);

            const merged = entry(local, b.entry.uuid);
            expect(merged.parentGroup!.uuid.equals(b.g1.uuid)).to.be(true);
            expect(merged.fields.get('Title')).to.be('changed');
            expect(merged.times.locationChanged).to.eql(at(10));
        });

        it('takes a local edit along when the remote side moved the entry into a new group', async () => {
            const b = base();
            const [local, remote] = await copies(b.db);
            const created = remote.createGroup(remote.getDefaultGroup(), 'New');
            const remoteEntry = entry(remote, b.entry.uuid);
            remote.move(remoteEntry, created);
            remoteEntry.times.locationChanged = at(5);
            const localEntry = entry(local, b.entry.uuid);
            localEntry.fields.set('Title', 'local edit');
            localEntry.times.lastModTime = at(10);

            local.merge(remote);

            const merged = entry(local, b.entry.uuid);
            expect(merged.parentGroup!.uuid.equals(created.uuid)).to.be(true);
            expect(merged.fields.get('Title')).to.be('local edit');
        });

        it('takes a remote edit to an entry moved locally into a new group', async () => {
            const b = base();
            const [local, remote] = await copies(b.db);
            const created = local.createGroup(local.getDefaultGroup(), 'New');
            const localEntry = entry(local, b.entry.uuid);
            local.move(localEntry, created);
            localEntry.times.locationChanged = at(5);
            const remoteEntry = entry(remote, b.entry.uuid);
            remoteEntry.fields.set('Title', 'remote edit');
            remoteEntry.times.lastModTime = at(10);

            local.merge(remote);

            const merged = entry(local, b.entry.uuid);
            expect(merged.parentGroup!.uuid.equals(created.uuid)).to.be(true);
            expect(merged.fields.get('Title')).to.be('remote edit');
        });

        it('keeps groups moved into each other on the two sides reachable', async () => {
            const b = base();
            const [local, remote] = await copies(b.db);
            const localG1 = group(local, b.g1.uuid);
            local.move(localG1, group(local, b.g2.uuid));
            localG1.times.locationChanged = at(5);
            const remoteG2 = group(remote, b.g2.uuid);
            remote.move(remoteG2, group(remote, b.g1.uuid));
            remoteG2.times.locationChanged = at(10);

            local.merge(remote);
            remote.merge((await copies(local))[0]);

            for (const db of [local, remote]) {
                expect(find(db, b.g1.uuid)).to.have.length(1);
                expect(find(db, b.g2.uuid)).to.have.length(1);
                expect(find(db, b.entry.uuid)).to.have.length(1);
            }
            // G1 was placed earlier, so it goes where the remote side has it: below G2 stays
            // out, G2 below G1 wins
            expect(group(local, b.g2.uuid).parentGroup!.uuid.equals(b.g1.uuid)).to.be(true);
            expect(group(local, b.g1.uuid).parentGroup).to.be(local.getDefaultGroup());
        });
    });

    describe('three groups moved into each other', () => {
        // X and G1 at the top, G2 in G1. Locally X goes into G2; remotely G2 and then G1 go
        // into X. Taking each newer move would form the loop X → G2 → G1 → X.
        async function crossed() {
            const db = kdbxweb.Kdbx.create(cred, 'demo');
            const root = db.getDefaultGroup();
            const x = db.createGroup(root, 'X');
            const g1 = db.createGroup(root, 'G1');
            const g2 = db.createGroup(g1, 'G2');
            for (const item of root.allGroupsAndEntries()) {
                item.times.lastModTime = t0;
                item.times.locationChanged = t0;
            }
            const [local, remote] = await copies(db);
            const moveTo = (on: kdbxweb.Kdbx, g: kdbxweb.KdbxGroup, to: kdbxweb.KdbxGroup, minutes: number) => {
                on.move(group(on, g.uuid), group(on, to.uuid));
                group(on, g.uuid).times.locationChanged = at(minutes);
            };
            moveTo(local, x, g2, 3);
            moveTo(remote, g2, x, 2);
            moveTo(remote, g1, x, 4);
            return { local, remote, ids: [x, g1, g2].map((g) => g.uuid) };
        }

        const parents = (db: kdbxweb.Kdbx, ids: kdbxweb.KdbxUuid[]) =>
            ids.map((id) => group(db, id).parentGroup!.name);

        it('places them the same when the same file is merged again', async () => {
            const { local, remote, ids } = await crossed();
            const [saved, savedAgain] = await copies(remote);

            local.merge(saved);
            const once = parents(local, ids);
            local.merge(savedAgain);

            expect(once).to.eql(['demo', 'X', 'G1']);
            expect(parents(local, ids)).to.eql(once);
        });

        it('places them the same on the other side when it merges the result', async () => {
            const { local, remote, ids } = await crossed();
            local.merge((await copies(remote))[0]);

            remote.merge((await copies(local))[0]);

            expect(parents(remote, ids)).to.eql(parents(local, ids));
        });
    });

    describe('deletions', () => {
        it('keeps an entry deleted on one side and changed later on the other', async () => {
            const b = base();
            const [local, remote] = await copies(b.db);
            local.move(entry(local, b.entry.uuid), null);
            local.deletedObjects[local.deletedObjects.length - 1].deletionTime = at(5);
            const remoteEntry = entry(remote, b.entry.uuid);
            remoteEntry.fields.set('Title', 'changed');
            remoteEntry.times.lastModTime = at(10);

            local.merge(remote);

            expect(entry(local, b.entry.uuid).fields.get('Title')).to.be('changed');
            expect(isDeleted(local, b.entry.uuid)).to.be(false);
        });

        it('deletes an entry the other side did not change since', async () => {
            const b = base();
            const [local, remote] = await copies(b.db);
            remote.move(entry(remote, b.entry.uuid), null);
            remote.deletedObjects[remote.deletedObjects.length - 1].deletionTime = at(5);

            local.merge(remote);

            expect(find(local, b.entry.uuid)).to.have.length(0);
            expect(isDeleted(local, b.entry.uuid)).to.be(true);
        });

        it('keeps a deleted group that got a new entry later, without its old entries', async () => {
            const b = base();
            const [local, remote] = await copies(b.db);
            local.move(group(local, b.g2.uuid), null);
            for (const d of local.deletedObjects) {
                d.deletionTime = at(5);
            }
            const added = remote.createEntry(group(remote, b.g2.uuid));
            added.times.lastModTime = at(10);
            added.times.locationChanged = at(10);

            local.merge(remote);

            expect(find(local, b.g2.uuid)).to.have.length(1);
            expect(find(local, added.uuid)).to.have.length(1);
            expect(find(local, b.entry.uuid)).to.have.length(0);
            expect(isDeleted(local, b.g2.uuid)).to.be(false);
            expect(isDeleted(local, b.entry.uuid)).to.be(true);
        });

        it('keeps one tombstone per object, with the later deletion time', async () => {
            const b = base();
            const [local, remote] = await copies(b.db);
            local.addDeletedObject(b.entry.uuid, at(5));
            remote.addDeletedObject(b.entry.uuid, at(7));
            local.move(entry(local, b.entry.uuid), null);
            local.deletedObjects.pop();

            local.merge(remote);

            const tombstones = local.deletedObjects.filter((d) => d.uuid?.equals(b.entry.uuid));
            expect(tombstones).to.have.length(1);
            expect(tombstones[0].deletionTime).to.eql(at(7));
        });
    });

    describe('custom icons', () => {
        const iconId = kdbxweb.KdbxUuid.random();
        const icon = (): kdbxweb.KdbxCustomIcon => ({
            data: kdbxweb.ByteUtils.stringToBytes('icon').buffer as ArrayBuffer,
            lastModified: t0
        });

        it('keeps icons that nothing uses', async () => {
            const b = base();
            b.db.meta.customIcons.set(iconId.id, icon());
            const [local, remote] = await copies(b.db);

            local.merge(remote);

            expect(local.meta.customIcons.has(iconId.id)).to.be(true);
            expect(isDeleted(local, iconId)).to.be(false);
        });

        it('deletes an icon the other side deleted and nobody used since', async () => {
            const b = base();
            b.db.meta.customIcons.set(iconId.id, icon());
            b.entry.customIcon = iconId;
            const [local, remote] = await copies(b.db);
            remote.meta.customIcons.delete(iconId.id);
            remote.addDeletedObject(iconId, at(5));
            entry(remote, b.entry.uuid).customIcon = undefined;

            local.merge(remote);

            expect(local.meta.customIcons.has(iconId.id)).to.be(false);
            expect(entry(local, b.entry.uuid).customIcon).to.be(undefined);
        });

        it('keeps a deleted icon that an entry started using later', async () => {
            const b = base();
            b.db.meta.customIcons.set(iconId.id, icon());
            const [local, remote] = await copies(b.db);
            remote.meta.customIcons.delete(iconId.id);
            remote.addDeletedObject(iconId, at(5));
            const localEntry = entry(local, b.entry.uuid);
            localEntry.customIcon = iconId;
            localEntry.times.lastModTime = at(10);

            local.merge(remote);

            expect(local.meta.customIcons.has(iconId.id)).to.be(true);
            expect(isDeleted(local, iconId)).to.be(false);
        });
    });

    describe('times created in memory', () => {
        afterEach(() => {
            vi.useRealTimers();
        });

        it('have whole seconds, as the file stores them', () => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(new Date(2024, 0, 1, 12, 0, 0, 500));
            const times = kdbxweb.KdbxTimes.create();
            expect(times.creationTime!.getMilliseconds()).to.be(0);
            vi.setSystemTime(new Date(2024, 0, 1, 12, 0, 1, 750));
            times.update();
            expect(times.lastModTime!.getTime()).to.be(new Date(2024, 0, 1, 12, 0, 1).getTime());
            expect(kdbxweb.Kdbx.create(cred, 'demo').meta.settingsChanged!.getMilliseconds()).to.be(0);
        });

        it('equal their saved copy, so merging adds no history state for an edited entry', async () => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(new Date(2024, 0, 1, 12, 0, 0, 500));
            const b = base();
            const [local] = await copies(b.db);
            const edited = entry(local, b.entry.uuid);
            edited.pushHistory();
            edited.fields.set('Title', 'edited');
            edited.fields.set('Password', kdbxweb.ProtectedValue.fromString('new'));
            edited.binaries.set('a.txt', await local.createBinary(new Uint8Array([1, 2]).buffer));
            edited.customData = new Map([['plugin', { value: 'on', lastModified: new Date() }]]);
            edited.times.expires = true;
            edited.times.expiryTime = new Date();
            edited.times.update();

            // The edit is saved; another device adds a group to that file.
            const [remote] = await copies(local);
            remote.createGroup(remote.getDefaultGroup(), 'elsewhere');
            local.merge(remote);

            expect(entry(local, b.entry.uuid).history).to.have.length(1);
            expect(entry(local, b.entry.uuid).lastModTime).to.be(new Date(2024, 0, 1, 12).getTime());
        });

        it('keep both states of an entry two devices edited in the same second', async () => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(new Date(2024, 0, 1, 12, 0, 0, 300));
            const b = base();
            const [alice, bob] = await copies(b.db);
            const edit = (db: kdbxweb.Kdbx, userName: string) => {
                const edited = entry(db, b.entry.uuid);
                edited.pushHistory();
                edited.fields.set('UserName', userName);
                edited.times.update();
            };
            const userNames = (db: kdbxweb.Kdbx) => {
                const merged = entry(db, b.entry.uuid);
                return [merged, ...merged.history].map((state) => state.fields.get('UserName'));
            };

            edit(alice, 'alice');
            const [savedByAlice] = await copies(alice);
            vi.setSystemTime(new Date(2024, 0, 1, 12, 0, 0, 700));
            edit(bob, 'bob');
            bob.merge(savedByAlice);
            expect(userNames(bob)[0]).to.be('bob');
            expect(userNames(bob)).to.contain('alice');

            // Alice takes that result once Bob saved it.
            const [savedByBob] = await copies(bob);
            alice.merge(savedByBob);
            expect(userNames(alice)[0]).to.be('bob');
            expect(userNames(alice)).to.contain('alice');
        });
    });

    describe('history', () => {
        it('keeps the other side’s state in the history when the same file is merged again', async () => {
            const b = base();
            const [local, remote] = await copies(b.db);
            const edit = (db: kdbxweb.Kdbx, userName: string, minutes: number) => {
                const edited = entry(db, b.entry.uuid);
                edited.pushHistory();
                edited.fields.set('UserName', userName);
                edited.times.lastModTime = at(minutes);
            };
            edit(remote, 'remote', 5);
            edit(local, 'local', 10);
            const [saved] = await copies(remote);
            const [savedAgain] = await copies(remote);

            local.merge(saved);
            local.merge(savedAgain);

            const merged = entry(local, b.entry.uuid);
            expect(merged.fields.get('UserName')).to.be('local');
            expect(merged.history.map((h) => h.fields.get('UserName'))).to.contain('remote');
        });
    });

    // An id held twice cannot be merged: tombstones and places are looked up by id.
    describe('ids held twice', () => {
        function expectDuplicate(fn: () => void): void {
            expect(fn).to.throwException((e) => {
                expect(e).to.be.a(kdbxweb.KdbxError);
                expect(e.code).to.be(kdbxweb.Consts.ErrorCodes.MergeError);
                expect(e.message).to.contain('duplicate');
            });
        }

        it('refuses two local entries with one id', async () => {
            const b = base();
            const [local, remote] = await copies(b.db);
            local.createEntry(group(local, b.g1.uuid)).uuid = b.entry.uuid;
            expectDuplicate(() => local.merge(remote));
        });

        it('refuses two local groups with one id', async () => {
            const b = base();
            const [local, remote] = await copies(b.db);
            group(local, b.g2.uuid).uuid = b.g1.uuid;
            expectDuplicate(() => local.merge(remote));
        });

        it('refuses two remote groups with one id', async () => {
            const b = base();
            const [local, remote] = await copies(b.db);
            group(remote, b.g2.uuid).uuid = b.g1.uuid;
            expectDuplicate(() => local.merge(remote));
        });

        it('refuses an entry with the id of a group', async () => {
            const b = base();
            const [local, remote] = await copies(b.db);
            entry(local, b.entry.uuid).uuid = b.g1.uuid;
            expectDuplicate(() => local.merge(remote));
        });

        it('refuses a group with the id of an entry', async () => {
            const b = base();
            const [local, remote] = await copies(b.db);
            // G1 comes before the entry in G2 when the tree is walked
            const second = local.createGroup(group(local, b.g2.uuid), 'G3');
            second.uuid = b.entry.uuid;
            expectDuplicate(() => local.merge(remote));
        });
    });

    it('refuses to move a group into its own subtree', () => {
        const b = base();
        const child = b.db.createGroup(b.g1, 'Child');
        expect(() => b.db.move(b.g1, child)).to.throwException((e) => {
            expect(e).to.be.a(kdbxweb.KdbxError);
            expect(e.code).to.be(kdbxweb.Consts.ErrorCodes.InvalidArg);
        });
        expect(() => b.db.move(b.g1, b.g1)).to.throwException();
        expect(child.parentGroup).to.be(b.g1);
        expect(b.g1.parentGroup).to.be(b.db.getDefaultGroup());
    });
});

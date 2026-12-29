import * as XmlNames from '../defs/xml-names';
import * as XmlUtils from './../utils/xml-utils';
import { KdbxBinaries, KdbxBinary, KdbxBinaryWithHash } from './kdbx-binaries';
import { KdbxDeletedObject } from './kdbx-deleted-object';
import { KdbxGroup } from './kdbx-group';
import { KdbxMeta, KdbxMetaEditState } from './kdbx-meta';
import { KdbxCredentials } from './kdbx-credentials';
import { KdbxHeader } from './kdbx-header';
import { KdbxError } from '../errors/kdbx-error';
import { Defaults, ErrorCodes, Icons } from '../defs/consts';
import { KdbxFormat } from './kdbx-format';
import { KdbxEntry, KdbxEntryEditState } from './kdbx-entry';
import { KdbxUuid } from './kdbx-uuid';
import { KdbxContext } from './kdbx-context';
import { KdbxCustomData, KdbxCustomDataMap } from './kdbx-custom-data';
import { KdbxTimes } from './kdbx-times';

export interface KdbxEditState {
    entries?: { [name: string]: KdbxEntryEditState };
    meta?: KdbxMetaEditState;
}

export interface MergeObjectMap {
    entries: Map<string, KdbxEntry>;
    groups: Map<string, KdbxGroup>;
    remoteEntries: Map<string, KdbxEntry>;
    remoteGroups: Map<string, KdbxGroup>;
    deleted: Map<string, Date>;
    /** Local objects that go where the remote side has them (see Kdbx.remotePlaces) */
    remotePlace: Set<string>;
    /** Move times of groups placed against the newer move to untangle a loop */
    placeTimes: Map<string, Date>;
}

export class Kdbx {
    header = new KdbxHeader();
    credentials = new KdbxCredentials(null);
    meta = new KdbxMeta();
    xml: Document | undefined;
    binaries = new KdbxBinaries();
    groups: KdbxGroup[] = [];
    deletedObjects: KdbxDeletedObject[] = [];

    get versionMajor(): number {
        return this.header.versionMajor;
    }

    get versionMinor(): number {
        return this.header.versionMinor;
    }

    /**
     * Creates a new database
     */
    static create(credentials: KdbxCredentials, name: string): Kdbx {
        if (!(credentials instanceof KdbxCredentials)) {
            throw new KdbxError(ErrorCodes.InvalidArg, 'credentials');
        }
        const kdbx = new Kdbx();
        kdbx.credentials = credentials;
        kdbx.header = KdbxHeader.create();
        kdbx.meta = KdbxMeta.create();
        kdbx.meta._name = name;
        kdbx.createDefaultGroup();
        kdbx.createRecycleBin();
        kdbx.meta._lastSelectedGroup = kdbx.getDefaultGroup().uuid;
        kdbx.meta._lastTopVisibleGroup = kdbx.getDefaultGroup().uuid;
        return kdbx;
    }

    /**
     * Load a kdbx file
     * If there was an error loading file, throws an exception
     * @param options.signal - aborting it stops the key derivation and rejects with its reason
     * @param options.maxDecompressedBytes - what the GZip payload and `Compressed` binaries may
     *   expand to in total (default `Consts.Defaults.MaxDecompressedBytes`, `Infinity` for no
     *   limit); beyond it the load fails with `Unsupported`. Anyone who can write the file can
     *   otherwise make a small file expand to gigabytes.
     */
    static load(
        data: ArrayBuffer,
        credentials: KdbxCredentials,
        options?: { preserveXml?: boolean; signal?: AbortSignal; maxDecompressedBytes?: number }
    ): Promise<Kdbx> {
        if (!(data instanceof ArrayBuffer)) {
            return Promise.reject(new KdbxError(ErrorCodes.InvalidArg, 'data'));
        }
        if (!(credentials instanceof KdbxCredentials)) {
            return Promise.reject(new KdbxError(ErrorCodes.InvalidArg, 'credentials'));
        }
        const format = Kdbx.formatForLoading(credentials, options?.maxDecompressedBytes);
        if (!format) {
            return Promise.reject(new KdbxError(ErrorCodes.InvalidArg, 'maxDecompressedBytes'));
        }
        format.preserveXml = options?.preserveXml || false;
        format.signal = options?.signal;
        return format.load(data);
    }

    /**
     * Import database from an xml file
     * If there was an error loading file, throws an exception
     * @param options.maxDecompressedBytes - as for `load`; XML needs no key, so the limit
     *   matters most here
     */
    static loadXml(
        data: string,
        credentials: KdbxCredentials,
        options?: { maxDecompressedBytes?: number }
    ): Promise<Kdbx> {
        if (typeof data !== 'string') {
            return Promise.reject(new KdbxError(ErrorCodes.InvalidArg, 'data'));
        }
        if (!(credentials instanceof KdbxCredentials)) {
            return Promise.reject(new KdbxError(ErrorCodes.InvalidArg, 'credentials'));
        }
        const format = Kdbx.formatForLoading(credentials, options?.maxDecompressedBytes);
        if (!format) {
            return Promise.reject(new KdbxError(ErrorCodes.InvalidArg, 'maxDecompressedBytes'));
        }
        return format.loadXml(data);
    }

    /** Undefined if `maxDecompressedBytes` is not a number from 0 to Infinity. */
    private static formatForLoading(
        credentials: KdbxCredentials,
        maxDecompressedBytes = Defaults.MaxDecompressedBytes
    ): KdbxFormat | undefined {
        if (typeof maxDecompressedBytes !== 'number' || !(maxDecompressedBytes >= 0)) {
            return undefined;
        }
        const kdbx = new Kdbx();
        kdbx.credentials = credentials;
        const format = new KdbxFormat(kdbx);
        format.maxDecompressedBytes = maxDecompressedBytes;
        return format;
    }

    /**
     * Save the db to ArrayBuffer
     */
    save(): Promise<ArrayBuffer> {
        const format = new KdbxFormat(this);
        return format.save();
    }

    /**
     * Save the db as XML string
     */
    saveXml(prettyPrint = false): Promise<string> {
        const format = new KdbxFormat(this);
        return format.saveXml(prettyPrint);
    }

    /**
     * Creates a default group, if it's not yet created
     */
    createDefaultGroup(): void {
        if (this.groups.length) {
            return;
        }
        const defaultGroup = KdbxGroup.create(this.meta.name || '');
        defaultGroup.icon = Icons.FolderOpen;
        defaultGroup.expanded = true;
        this.groups.push(defaultGroup);
    }

    /**
     * Creates a recycle bin group, if it's not yet created
     */
    createRecycleBin(): void {
        this.meta.recycleBinEnabled = true;
        if (this.meta.recycleBinUuid && this.getGroup(this.meta.recycleBinUuid)) {
            return;
        }
        const defGrp = this.getDefaultGroup();
        const recycleBin = KdbxGroup.create(Defaults.RecycleBinName, defGrp);
        recycleBin.icon = Icons.TrashBin;
        recycleBin.enableAutoType = false;
        recycleBin.enableSearching = false;
        this.meta.recycleBinUuid = recycleBin.uuid;
        defGrp.groups.push(recycleBin);
    }

    /**
     * Adds a new group to an existing group
     */
    createGroup(group: KdbxGroup, name: string): KdbxGroup {
        const subGroup = KdbxGroup.create(name, group);
        group.groups.push(subGroup);
        return subGroup;
    }

    /**
     * Adds a new entry to a group
     */
    createEntry(group: KdbxGroup): KdbxEntry {
        const entry = KdbxEntry.create(this.meta, group);
        group.entries.push(entry);
        return entry;
    }

    /**
     * Gets the default group
     */
    getDefaultGroup(): KdbxGroup {
        if (!this.groups[0]) {
            throw new KdbxError(ErrorCodes.InvalidState, 'empty default group');
        }
        return this.groups[0];
    }

    /**
     * Every group and entry in the file. A malformed file can have more than one root group;
     * the ones after the default group are saved too, so whatever counts what the file uses
     * walks them as well.
     */
    private *allGroupsAndEntries(): IterableIterator<KdbxGroup | KdbxEntry> {
        for (const group of this.groups) {
            yield* group.allGroupsAndEntries();
        }
    }

    private *allEntries(): IterableIterator<KdbxEntry> {
        for (const group of this.groups) {
            yield* group.allEntries();
        }
    }

    /**
     * Get a group by uuid, returns undefined if it's not found
     */
    getGroup(uuid: KdbxUuid | string, parentGroup?: KdbxGroup): KdbxGroup | undefined {
        const groups = parentGroup ? parentGroup.groups : this.groups;
        for (const group of groups) {
            if (group.uuid.equals(uuid)) {
                return group;
            }
            const res = this.getGroup(uuid, group);
            if (res) {
                return res;
            }
        }
    }

    /**
     * Move an object from one group to another
     * @param object - object to be moved
     * @param toGroup - target parent group
     * @param atIndex - index in target group (by default, insert to the end of the group)
     */
    move<T extends KdbxEntry | KdbxGroup>(
        object: T,
        toGroup: KdbxGroup | undefined | null,
        atIndex?: number
    ): void {
        // A group moved into its own subtree is cut off from the root and lost on saving,
        // e.g. remove() on a group that holds the recycle bin.
        for (let g = toGroup; g && object instanceof KdbxGroup; g = g.parentGroup) {
            if (g === object) {
                throw new KdbxError(ErrorCodes.InvalidArg, 'cannot move a group into itself');
            }
        }
        const containerProp = object instanceof KdbxGroup ? 'groups' : 'entries';
        const fromContainer = <T[]>object.parentGroup?.[containerProp];
        const ix = fromContainer?.indexOf(object);
        if (typeof ix !== 'number' || ix < 0) {
            return;
        }
        fromContainer.splice(ix, 1);
        if (toGroup) {
            const toContainer = <T[]>toGroup[containerProp];
            if (typeof atIndex === 'number' && atIndex >= 0) {
                toContainer.splice(atIndex, 0, object);
            } else {
                toContainer.push(object);
            }
        } else {
            const now = KdbxTimes.now();
            if (object instanceof KdbxGroup) {
                for (const item of object.allGroupsAndEntries()) {
                    const uuid = item.uuid;
                    this.addDeletedObject(uuid, now);
                }
            } else {
                if (object.uuid) {
                    this.addDeletedObject(object.uuid, now);
                }
            }
        }
        object.previousParentGroup = object.parentGroup?.uuid;
        object.parentGroup = toGroup ?? undefined;
        object.times.locationChanged = KdbxTimes.now();
    }

    /**
     * Adds a so-called deleted object, this is used to keep track of objects during merging
     * @param uuid - object uuid
     * @param dt - deletion date
     */
    addDeletedObject(uuid: KdbxUuid, dt: Date): void {
        const deletedObject = new KdbxDeletedObject();
        deletedObject.uuid = uuid;
        deletedObject.deletionTime = dt;
        this.deletedObjects.push(deletedObject);
    }

    /**
     * Delete an entry or a group
     * Depending on settings, removes either to trash, or completely
     */
    remove<T extends KdbxEntry | KdbxGroup>(object: T): void {
        let toGroup = undefined;
        if (this.meta.recycleBinEnabled && this.meta.recycleBinUuid) {
            this.createRecycleBin();
            toGroup = this.getGroup(this.meta.recycleBinUuid);
        }
        this.move(object, toGroup);
    }

    /**
     * Creates a binary in the db and returns an object that can be put to entry.binaries
     */
    createBinary(value: KdbxBinary): Promise<KdbxBinaryWithHash> {
        return this.binaries.add(value);
    }

    /**
     * Import an entry from another file
     * It's up to caller to decide what should happen to the original entry in the source file
     * Returns the new entry
     * @param entry - entry to be imported
     * @param group - target parent group
     * @param file - the source file containing the group
     */
    importEntry(entry: KdbxEntry, group: KdbxGroup, file: Kdbx): KdbxEntry {
        const newEntry = new KdbxEntry();
        const uuid = KdbxUuid.random();

        // previousParentGroup names a group of the source file
        newEntry.copyFrom(entry);
        newEntry.uuid = uuid;
        newEntry.previousParentGroup = undefined;

        for (const historyEntry of entry.history) {
            const newHistoryEntry = new KdbxEntry();
            newHistoryEntry.copyFrom(historyEntry);
            newHistoryEntry.uuid = uuid;
            newHistoryEntry.previousParentGroup = undefined;
            newEntry.history.push(newHistoryEntry);
        }

        const binaries = new Map<string, KdbxBinaryWithHash>();
        const customIcons = new Set<string>();
        for (const e of newEntry.history.concat(newEntry)) {
            if (e.customIcon) {
                customIcons.add(e.customIcon.id);
            }
            for (const binary of e.binaries.values()) {
                if (KdbxBinaries.isKdbxBinaryWithHash(binary)) {
                    binaries.set(binary.hash, binary);
                }
            }
        }

        for (const binary of binaries.values()) {
            const fileBinary = file.binaries.getValueByHash(binary.hash);
            if (fileBinary && !this.binaries.getValueByHash(binary.hash)) {
                this.binaries.addWithHash(binary);
            }
        }

        for (const customIconId of customIcons) {
            const customIcon = file.meta.customIcons.get(customIconId);
            if (customIcon) {
                this.meta.customIcons.set(customIconId, customIcon);
            }
        }

        group.entries.push(newEntry);

        newEntry.parentGroup = group;
        newEntry.times.update();

        return newEntry;
    }

    /**
     * Perform database cleanup
     * @param settings.historyRules - remove extra history, it it doesn't match defined rules, e.g. records number
     * @param settings.customIcons - remove unused custom icons
     * @param settings.binaries - remove unused binaries
     */
    cleanup(settings?: {
        historyRules?: boolean;
        customIcons?: boolean;
        binaries?: boolean;
    }): void {
        const now = KdbxTimes.now();
        const historyMaxItems =
            settings?.historyRules &&
            typeof this.meta.historyMaxItems === 'number' &&
            this.meta.historyMaxItems >= 0
                ? this.meta.historyMaxItems
                : Infinity;

        const usedCustomIcons = new Set<string>();
        const usedBinaries = new Set<string>();

        const processEntry = (entry: KdbxEntry) => {
            if (entry.customIcon) {
                usedCustomIcons.add(entry.customIcon.id);
            }
            for (const binary of entry.binaries.values()) {
                if (KdbxBinaries.isKdbxBinaryWithHash(binary)) {
                    usedBinaries.add(binary.hash);
                }
            }
        };
        for (const item of this.allGroupsAndEntries()) {
            if (item instanceof KdbxEntry) {
                if (item.history.length > historyMaxItems) {
                    item.removeHistory(0, item.history.length - historyMaxItems);
                }
                processEntry(item);
                if (item.history) {
                    for (const historyEntry of item.history) {
                        processEntry(historyEntry);
                    }
                }
            } else {
                if (item.customIcon) {
                    usedCustomIcons.add(item.customIcon.id);
                }
            }
        }

        if (settings?.customIcons) {
            for (const customIcon of this.meta.customIcons.keys()) {
                if (!usedCustomIcons.has(customIcon)) {
                    const uuid = new KdbxUuid(customIcon);
                    this.addDeletedObject(uuid, now);
                    this.meta.customIcons.delete(customIcon);
                }
            }
        }
        if (settings?.binaries) {
            for (const binary of this.binaries.getAllWithHashes()) {
                if (!usedBinaries.has(binary.hash)) {
                    this.binaries.deleteWithHash(binary.hash);
                }
            }
        }
    }

    /**
     * Merge the db with another db
     * Some parts of the remote DB are copied by reference, so it should NOT be modified after merge
     * Suggested use case:
     * - open the local db
     * - get a remote db somehow and open in
     * - merge the remote db into the local db: local.merge(remote)
     * - close the remote db
     * @param remote - database to merge in
     */
    merge(remote: Kdbx): void {
        const root = this.getDefaultGroup();
        const remoteRoot = remote.getDefaultGroup();

        if (!root || !remoteRoot) {
            throw new KdbxError(ErrorCodes.MergeError, 'no default group');
        }
        if (!root.uuid.equals(remoteRoot.uuid)) {
            throw new KdbxError(ErrorCodes.MergeError, 'default group is different');
        }

        const objectMap = this.getObjectMap();
        // One tombstone per object; the later deletion counts, as in KeePass 2.
        for (const rem of remote.deletedObjects) {
            if (!rem.uuid || !rem.deletionTime) {
                continue;
            }
            const local = objectMap.deleted.get(rem.uuid.id);
            if (!local || rem.deletionTime > local) {
                objectMap.deleted.set(rem.uuid.id, rem.deletionTime);
            }
        }
        for (const remoteBinary of remote.binaries.getAllWithHashes()) {
            if (!this.binaries.getValueByHash(remoteBinary.hash)) {
                this.binaries.addWithHash(remoteBinary);
            }
        }

        const remoteObjectMap = remote.getObjectMap();
        objectMap.remoteEntries = remoteObjectMap.entries;
        objectMap.remoteGroups = remoteObjectMap.groups;
        objectMap.remotePlace = Kdbx.remotePlaces(objectMap);

        this.meta.merge(remote.meta, objectMap);
        root.merge(objectMap);
        this.applyDeletions(root, objectMap.deleted);
        this.applyCustomIconDeletions(objectMap.deleted);
        this.deletedObjects = [...objectMap.deleted].map(([id, time]) => {
            const deletedObject = new KdbxDeletedObject();
            deletedObject.uuid = new KdbxUuid(id);
            deletedObject.deletionTime = time;
            return deletedObject;
        });

        // No custom icon cleanup: an icon unused right now may still be wanted by the other
        // side or kept as part of an icon collection. KeePass 2 and KeePassXC keep them too.
        this.cleanup({ historyRules: true, binaries: true });
    }

    /**
     * Ids of the local objects that go where the remote side has them, i.e. were moved
     * there later. Decided from the move times before merging: entry and group merges
     * copy the newer side's times, possibly before the group the object left is merged,
     * which then kept it as well (one object in two groups).
     * Groups the two sides moved into each other would form a loop unreachable from the
     * root; then the group whose place is older goes where the other side has it, which
     * both sides agree on. A group that ends up against its newer move is dated a second
     * after both moves (objectMap.placeTimes), so that merging again, on either side, keeps
     * it there.
     */
    private static remotePlaces(objectMap: MergeObjectMap): Set<string> {
        const remotePlace = new Set<string>();
        const compare = <T extends KdbxEntry | KdbxGroup>(
            local: Map<string, T>,
            remote: Map<string, T>
        ) => {
            for (const [id, item] of local) {
                const remoteItem = remote.get(id);
                if (remoteItem && remoteItem.locationChanged > item.locationChanged) {
                    remotePlace.add(id);
                }
            }
        };
        compare(objectMap.entries, objectMap.remoteEntries);
        compare(objectMap.groups, objectMap.remoteGroups);
        const newerPlace = new Set(remotePlace);

        const parentId = (id: string): string | undefined => {
            const local = objectMap.groups.get(id);
            const group = local && !remotePlace.has(id) ? local : objectMap.remoteGroups.get(id);
            return group?.parentGroup?.uuid.id;
        };
        const placed = (id: string) =>
            Math.max(
                objectMap.groups.get(id)?.locationChanged ?? 0,
                objectMap.remoteGroups.get(id)?.locationChanged ?? 0
            );
        const flipped = new Set<string>();
        for (
            let loop = Kdbx.findLoop(objectMap.groups.keys(), parentId);
            loop;
            loop = Kdbx.findLoop(objectMap.groups.keys(), parentId)
        ) {
            const both = loop.filter(
                (id) => objectMap.groups.has(id) && objectMap.remoteGroups.has(id)
            );
            const candidates = both.filter((id) => !flipped.has(id));
            if (!candidates.length) {
                // every group of the loop was flipped once: back to the local tree
                both.forEach((id) => remotePlace.delete(id));
                continue;
            }
            const oldest = candidates.reduce((x, y) =>
                placed(y) < placed(x) || (placed(y) === placed(x) && y < x) ? y : x
            );
            if (!remotePlace.delete(oldest)) {
                remotePlace.add(oldest);
            }
            flipped.add(oldest);
        }
        for (const id of flipped) {
            if (remotePlace.has(id) !== newerPlace.has(id)) {
                objectMap.placeTimes.set(id, new Date(placed(id) + 1000));
            }
        }
        return remotePlace;
    }

    /** Ids forming a loop in the parent relation, or undefined if every group reaches the root */
    private static findLoop(
        ids: Iterable<string>,
        parentId: (id: string) => string | undefined
    ): string[] | undefined {
        const reachesRoot = new Set<string>();
        for (const start of ids) {
            const path: string[] = [];
            let id: string | undefined = start;
            while (id !== undefined && !reachesRoot.has(id) && !path.includes(id)) {
                path.push(id);
                id = parentId(id);
            }
            if (id !== undefined && !reachesRoot.has(id)) {
                return path.slice(path.indexOf(id));
            }
            path.forEach((x) => reachesRoot.add(x));
        }
        return undefined;
    }

    /**
     * Applies the merged tombstones to the merged tree, children first. As in KeePass 2,
     * an object only goes if it was not changed after its deletion, and a group only once
     * it is empty; a move counts as a change (restoring from the recycle bin is one).
     * Whatever stays loses its tombstone, so the next merge does not delete it after all.
     */
    private applyDeletions(group: KdbxGroup, deleted: Map<string, Date>): void {
        for (const subGroup of group.groups) {
            this.applyDeletions(subGroup, deleted);
        }
        const stays = (item: KdbxEntry | KdbxGroup): boolean => {
            const deletionTime = deleted.get(item.uuid.id);
            if (!deletionTime) {
                return true;
            }
            const notEmpty =
                item instanceof KdbxGroup && (item.entries.length > 0 || item.groups.length > 0);
            if (
                notEmpty ||
                Kdbx.changedAfter(item.times.lastModTime, deletionTime) ||
                Kdbx.changedAfter(item.times.locationChanged, deletionTime)
            ) {
                deleted.delete(item.uuid.id);
                return true;
            }
            return false;
        };
        group.entries = group.entries.filter(stays);
        group.groups = group.groups.filter(stays);
    }

    /**
     * Tombstones of custom icons. An icon stays if it, or an entry or group using it, was
     * changed after the deletion (KDBX 4.0 has no icon times); otherwise it goes and
     * whatever still points to it, history included, falls back to its standard icon.
     */
    private applyCustomIconDeletions(deleted: Map<string, Date>): void {
        const lastUse = new Map<string, Date>();
        for (const item of this.allGroupsAndEntries()) {
            const id = item.customIcon?.id;
            const time = item.times.lastModTime;
            const known = id ? lastUse.get(id) : undefined;
            if (id && time && (!known || time > known)) {
                lastUse.set(id, time);
            }
        }
        for (const [id, icon] of [...this.meta.customIcons]) {
            const deletionTime = deleted.get(id);
            if (!deletionTime) {
                continue;
            }
            if (
                Kdbx.changedAfter(icon.lastModified, deletionTime) ||
                Kdbx.changedAfter(lastUse.get(id), deletionTime)
            ) {
                deleted.delete(id);
            } else {
                this.meta.customIcons.delete(id);
            }
        }
        for (const item of this.allGroupsAndEntries()) {
            const states = item instanceof KdbxEntry ? [item, ...item.history] : [item];
            for (const state of states) {
                const id = state.customIcon?.id;
                if (id && deleted.has(id) && !this.meta.customIcons.has(id)) {
                    state.customIcon = undefined;
                }
            }
        }
    }

    /** KDBX stores whole seconds; comparing those keeps in-memory and loaded times equal. */
    private static changedAfter(time: Date | undefined, deletionTime: Date): boolean {
        return (
            !!time &&
            Math.floor(time.getTime() / 1000) > Math.floor(deletionTime.getTime() / 1000)
        );
    }

    /**
     * Gets editing state tombstones (for successful merge)
     * The replica must save this state with the db, assign in on opening the db,
     * and call removeLocalEditState on successful upstream push.
     * This state is JSON serializable.
     */
    getLocalEditState(): KdbxEditState {
        const editingState: KdbxEditState = {
            entries: {}
        };
        for (const entry of this.allEntries()) {
            if (entry._editState && entry.uuid && editingState.entries) {
                editingState.entries[entry.uuid.id] = entry._editState;
            }
        }
        if (this.meta._editState) {
            editingState.meta = this.meta._editState;
        }
        return editingState;
    }

    /**
     * Sets editing state tombstones returned previously by getLocalEditState
     * The replica must call this method on opening the db to the state returned previously on getLocalEditState.
     * @param editingState - result of getLocalEditState invoked before on saving the db
     */
    setLocalEditState(editingState: KdbxEditState): void {
        for (const entry of this.allEntries()) {
            if (editingState.entries?.[entry.uuid.id]) {
                entry._editState = editingState.entries[entry.uuid.id];
            }
        }
        if (editingState.meta) {
            this.meta._editState = editingState.meta;
        }
    }

    /**
     * Removes editing state tombstones
     * Immediately after successful upstream push the replica must:
     * - call this method
     * - discard any previous state obtained by getLocalEditState call before
     */
    removeLocalEditState(): void {
        for (const entry of this.allEntries()) {
            entry._editState = undefined;
        }
        this.meta._editState = undefined;
    }

    /**
     * Upgrade the file to latest version
     */
    upgrade(): void {
        this.setVersion(KdbxHeader.MaxFileVersion);
    }

    /**
     * Set the file version to a specified number
     */
    setVersion(version: 3 | 4): void {
        this.meta.headerHash = undefined;
        this.meta.settingsChanged = KdbxTimes.now();
        this.header.setVersion(version);
    }

    /**
     * Set file key derivation function
     * @param kdf - KDF id, from KdfId
     */
    setKdf(kdf: string): void {
        this.meta.headerHash = undefined;
        this.meta.settingsChanged = KdbxTimes.now();
        this.header.setKdf(kdf);
    }

    private getObjectMap(): MergeObjectMap {
        const objectMap: MergeObjectMap = {
            entries: new Map<string, KdbxEntry>(),
            groups: new Map<string, KdbxGroup>(),
            remoteEntries: new Map<string, KdbxEntry>(),
            remoteGroups: new Map<string, KdbxGroup>(),
            deleted: new Map<string, Date>(),
            remotePlace: new Set<string>(),
            placeTimes: new Map<string, Date>()
        };
        // Only the default group's tree: merge matches the two default groups and places
        // remote items within it. Other root groups are not merged: the local ones stay as
        // they are, changes in the remote ones are not taken over.
        for (const item of this.getDefaultGroup().allGroupsAndEntries()) {
            // Entries and groups share one id space: tombstones name an object by id alone.
            if (objectMap.entries.has(item.uuid.id) || objectMap.groups.has(item.uuid.id)) {
                throw new KdbxError(ErrorCodes.MergeError, `duplicate: ${item.uuid}`);
            }
            if (item instanceof KdbxEntry) {
                objectMap.entries.set(item.uuid.id, item);
            } else {
                objectMap.groups.set(item.uuid.id, item);
            }
        }
        for (const deletedObject of this.deletedObjects) {
            if (deletedObject.uuid && deletedObject.deletionTime) {
                objectMap.deleted.set(deletedObject.uuid.id, deletedObject.deletionTime);
            }
        }
        return objectMap;
    }

    loadFromXml(ctx: KdbxContext): Promise<Kdbx> {
        if (!this.xml) {
            throw new KdbxError(ErrorCodes.InvalidState, 'xml is not set');
        }
        const doc = this.xml.documentElement;
        if (doc.tagName !== XmlNames.Elem.DocNode) {
            throw new KdbxError(ErrorCodes.FileCorrupt, 'bad xml root');
        }
        this.parseMeta(ctx);
        return this.binaries.computeHashes().then(() => {
            this.parseRoot(ctx);
            return this;
        });
    }

    private parseMeta(ctx: KdbxContext): void {
        if (!this.xml) {
            throw new KdbxError(ErrorCodes.InvalidState, 'xml is not set');
        }
        const node = XmlUtils.getChildNode(
            this.xml.documentElement,
            XmlNames.Elem.Meta,
            'no meta node'
        );
        this.meta = KdbxMeta.read(node, ctx);
    }

    private parseRoot(ctx: KdbxContext): void {
        if (!this.xml) {
            throw new KdbxError(ErrorCodes.InvalidState, 'xml is not set');
        }
        this.groups = [];
        this.deletedObjects = [];
        const node = XmlUtils.getChildNode(
            this.xml.documentElement,
            XmlNames.Elem.Root,
            'no root node'
        );
        for (let i = 0, cn = node.childNodes, len = cn.length; i < len; i++) {
            const childNode = <Element>cn[i];
            switch (childNode.tagName) {
                case XmlNames.Elem.Group:
                    this.readGroup(childNode, ctx);
                    break;
                case XmlNames.Elem.DeletedObjects:
                    this.readDeletedObjects(childNode);
                    break;
            }
        }
    }

    private readDeletedObjects(node: Node): void {
        for (let i = 0, cn = node.childNodes, len = cn.length; i < len; i++) {
            const childNode = <Element>cn[i];
            switch (childNode.tagName) {
                case XmlNames.Elem.DeletedObject:
                    this.deletedObjects.push(KdbxDeletedObject.read(childNode));
                    break;
            }
        }
    }

    private readGroup(node: Node, ctx: KdbxContext): void {
        this.groups.push(KdbxGroup.read(node, ctx));
    }

    buildXml(ctx: KdbxContext): void {
        const xml = XmlUtils.create(XmlNames.Elem.DocNode);
        this.meta.write(xml.documentElement, ctx);
        const rootNode = XmlUtils.addChildNode(xml.documentElement, XmlNames.Elem.Root);
        for (const g of this.groups) {
            g.write(rootNode, ctx);
        }
        const delObjNode = XmlUtils.addChildNode(rootNode, XmlNames.Elem.DeletedObjects);
        for (const d of this.deletedObjects) {
            d.write(delObjNode, ctx);
        }
        this.xml = xml;
    }

    /**
     * Whether the database holds values the writers store only in KDBX 4.1 files (each
     * `versionIsAtLeast(4, 1)` check); a quality check of true is the default and does not
     * count. KeePassXC raises files to 4.1 for the same values. With `ignoreMoves`, a
     * previous parent group (set by every move) does not count.
     */
    hasKdbx41Values(ignoreMoves = false): boolean {
        const hasTimes = (customData: KdbxCustomDataMap | undefined) =>
            !!customData &&
            [...customData.values()].some((item) => KdbxCustomData.isWritten(item) && item.lastModified);
        if (hasTimes(this.meta.customData)) {
            return true;
        }
        for (const icon of this.meta.customIcons.values()) {
            if (icon.name || icon.lastModified) {
                return true;
            }
        }
        for (const item of this.allGroupsAndEntries()) {
            const states = item instanceof KdbxEntry ? [item, ...item.history] : [item];
            for (const state of states) {
                const moved = !ignoreMoves && state.previousParentGroup !== undefined;
                if (moved || hasTimes(state.customData)) {
                    return true;
                }
                if (state instanceof KdbxGroup ? state.tags.length : state.qualityCheck === false) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * The KDBX version `save()` and `saveXml()` write, which they raise to 4.1 when the
     * database holds values its own version cannot store (see `hasKdbx41Values`). Leaving
     * KDBX 3 locks out clients that only read KDBX 3, so an application can ask before saving.
     */
    versionForSave(): { major: number; minor: number } {
        const raised =
            (this.versionMajor === 4 && this.versionMinor < 1 && this.hasKdbx41Values()) ||
            (this.versionMajor === 3 && this.hasKdbx41Values(true));
        return raised ? { major: 4, minor: 1 } : { major: this.versionMajor, minor: this.versionMinor };
    }

    versionIsAtLeast(major: number, minor: number): boolean {
        return (
            this.versionMajor > major || (this.versionMajor === major && this.versionMinor >= minor)
        );
    }
}

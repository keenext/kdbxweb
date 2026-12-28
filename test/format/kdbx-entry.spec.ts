import expect from 'expect.js';
import { KdbxEntry, KdbxTimes, KdbxUuid, ProtectedValue } from '../../lib';
import type { KdbxEntryField } from '../../lib';
import { copyProblems } from '../test-support/normalize';

describe('KdbxEntry', () => {
    function populatedEntry(): KdbxEntry {
        const entry = new KdbxEntry();
        entry.uuid = KdbxUuid.random();
        entry.icon = 5;
        entry.customIcon = KdbxUuid.random();
        entry.fgColor = '#ff0000';
        entry.bgColor = '#00ff00';
        entry.overrideUrl = 'cmd://{URL}';
        entry.tags = ['t1', 't2'];
        entry.times = KdbxTimes.create();
        entry.fields = new Map<string, KdbxEntryField>([
            ['Title', 'title'],
            ['Password', ProtectedValue.fromString('secret')]
        ]);
        entry.binaries = new Map([
            ['plain', new Uint8Array([1]).buffer],
            ['protected', ProtectedValue.fromBinary(new Uint8Array([2]).buffer)],
            ['pooled', { hash: 'abcd', value: new Uint8Array([3]).buffer }]
        ]);
        entry.autoType = {
            enabled: false,
            obfuscation: 1,
            defaultSequence: '{USERNAME}{TAB}{PASSWORD}',
            items: [{ window: 'Login*', keystrokeSequence: '{PASSWORD}' }]
        };
        entry.previousParentGroup = KdbxUuid.random();
        entry.customData = new Map([
            ['KeePassXC-Browser Settings', { value: '{}', lastModified: new Date() }]
        ]);
        entry.qualityCheck = false;
        return entry;
    }

    describe('copyFrom', () => {
        it('copies every property but history, parent group and edit state', () => {
            const fresh = new KdbxEntry();
            // Declared fields are own properties (ES2022 class fields); the check relies on it.
            expect(Object.keys(fresh)).to.contain('qualityCheck');
            const source = populatedEntry();
            const copy = new KdbxEntry();
            copy.copyFrom(source);
            expect(
                copyProblems(fresh, source, copy, ['history', 'parentGroup', '_editState'])
            ).to.eql([]);
        });

        it('does not share mutable state with the source', () => {
            const source = populatedEntry();
            const copy = new KdbxEntry();
            copy.copyFrom(source);
            expect(copy.tags).not.to.be(source.tags);
            expect(copy.times).not.to.be(source.times);
            expect(copy.fields).not.to.be(source.fields);
            expect(copy.fields.get('Password')).not.to.be(source.fields.get('Password'));
            expect(copy.binaries).not.to.be(source.binaries);
            expect(copy.autoType).not.to.be(source.autoType);
            expect(copy.customData).not.to.be(source.customData);
            expect(copy.customData!.get('KeePassXC-Browser Settings')).not.to.be(
                source.customData!.get('KeePassXC-Browser Settings')
            );
        });
    });

    describe('hasSameState', () => {
        const changes: Record<string, (entry: KdbxEntry) => void> = {
            icon: (entry) => (entry.icon = 6),
            customIcon: (entry) => (entry.customIcon = KdbxUuid.random()),
            fgColor: (entry) => (entry.fgColor = '#0000ff'),
            bgColor: (entry) => (entry.bgColor = undefined),
            overrideUrl: (entry) => (entry.overrideUrl = ''),
            tags: (entry) => entry.tags.push('t3'),
            times: (entry) => (entry.times.expires = true),
            fields: (entry) => entry.fields.set('Password', ProtectedValue.fromString('other')),
            binaries: (entry) => entry.binaries.set('plain', new Uint8Array([9]).buffer),
            autoType: (entry) => entry.autoType.items.pop(),
            customData: (entry) => entry.customData!.set('other', { value: '1' }),
            qualityCheck: (entry) => (entry.qualityCheck = true)
        };
        const notCompared = ['uuid', 'history', 'parentGroup', 'previousParentGroup', '_editState'];

        it('compares every property but uuid, history, places and edit state', () => {
            const compared = Object.keys(new KdbxEntry()).filter((key) => !notCompared.includes(key));
            expect(compared.sort()).to.eql(Object.keys(changes).sort());
        });

        it('takes a copy for the same state and tells each change apart', () => {
            const source = populatedEntry();
            const copy = new KdbxEntry();
            copy.copyFrom(source);
            expect(source.hasSameState(copy)).to.be(true);
            for (const [key, change] of Object.entries(changes)) {
                copy.copyFrom(source);
                change(copy);
                expect([key, source.hasSameState(copy)]).to.eql([key, false]);
            }
        });

        it('compares values as a file stores them', () => {
            const source = populatedEntry();
            source.times.expiryTime = new Date(2024, 0, 1, 12, 0, 0, 500);
            const copy = new KdbxEntry();
            copy.copyFrom(source);
            copy.fields.set('Password', ProtectedValue.fromString('secret'));
            copy.fields.set('Title', ProtectedValue.fromString('title'));
            copy.binaries.set('protected', new Uint8Array([2]).buffer);
            copy.times.expiryTime = new Date(2024, 0, 1, 12, 0, 0);
            copy.customData!.set('unset', { value: undefined });
            copy.customData!.set('null', { value: null as unknown as string });
            expect(source.hasSameState(copy)).to.be(true);
            copy.customData!.set('empty', { value: '' });
            expect(source.hasSameState(copy)).to.be(false);
        });
    });
});

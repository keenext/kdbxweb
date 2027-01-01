# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), the versions [Semantic Versioning](https://semver.org/) (see [FORK.md](FORK.md#versions)). Everything that differs from upstream kdbxweb is listed in [FORK.md](FORK.md).

The releases up to 2.1.1 are upstream's ([keeweb/kdbxweb](https://github.com/keeweb/kdbxweb)), taken from its release notes and numbered as its git tags are.

## 3.4.1 – 2027-01-01

### Fixed
- `cleanup({ binaries: true })`, which `merge` also calls, keeps the attachments of entries in root groups after the first one. A malformed file with more than one group in `<Root>` lost them on the next save; custom icons used there and the local edit state of their entries are kept too (#20).
- `save()` writes the database as it was before the key derivation. In KDBX 4 it wrote the attachments as they were after it, while the XML refers to them by their index: removing one in between, as `cleanup({ binaries: true })` and `merge` do, gave entries the attachment of another entry or none (keenext/keenext#100). A change to the header in between, such as the cipher, and a second `save()` or `saveXml()` at the same time produced files that did not open; `saveXml()` during a save made it fail with `InvalidState` `no xml`.

### Tests
- Attachments, custom icons and edit state of entries in a second root group, through `cleanup`, `merge` and a save and load.
- Removing an attachment and changing the cipher while the key is derived, and saves and XML exports that overlap, in KDBX 3 and 4.
- Overlapping saves and a later load with one `KdbxFormat`, and a KDBX 3 save during which another save raises the version to 4.1.

## 3.4.0 – 2026-12-28

### Added
- `KdbxCustomData.isWritten(item)`: whether saving stores an item of custom data (a value that is neither `undefined` nor `null`).

### Changed
- `Int64` throws `KdbxError` instead of a plain `Error` with the message `too large number`: `Unsupported` when `value` is read for a number of 2^53 or more, `InvalidArg` when `Int64.from` gets one.
- Updated the development dependencies' own dependencies within their ranges, among them vite to 8.4.6, rolldown to 1.6.0 and postcss to 8.5.35. They keep Node 20.19 as their lowest version.

### Fixed
- Malformed base64 in XML, such as in a UUID or an attachment, fails with `KdbxError` `FileCorrupt` instead of a `DOMException`.
- Text dates without a time, such as `2024-01-02`, are read as dates, in UTC also with spaces around them. They were taken for base64 and failed to load; a date value that is neither an ISO date, nor text with a colon, nor base64 reads as absent.
- Custom data items with an empty value, of the database, groups and entries, survive saving. They were read but left out when writing. An item set to `''` is therefore kept in the file and, in `hasSameState` and merging, differs from a missing one; `customData.delete(key)` removes an item, as does a value of `undefined` or `null`.
- An item of custom data whose value is unset no longer raises the file to KDBX 4.1 because of its modification time; it is not written.
- `header.masterSeed` keeps its value after loading and saving. Deriving the key zeroed it, although the header owns it and the file stores it in plain text.

### Tests
- Malformed base64 in XML values, binaries and a whole XML file, text dates without a time or with spaces around them, values that are neither date nor base64, and the error codes of `Int64`.
- Empty and unset custom data values through writing, reading back, `hasSameState`, the KDBX 4.1 check and a save and load.
- The master seed after saving and loading equals the one in the file, for KDBX 3 and 4.
- The tests run on Node 20.19 again: fast-check, used by the property-based merge tests, is held at 4, since 5 needs Node 22.12. `npm publish` runs the tests and failed on Node 20.

## 3.3.0 – 2026-12-27

### Security
- Loading limits what compressed content may expand to: the GZip payload and all `Compressed` binaries of one `Kdbx.load` or `Kdbx.loadXml` together, 512 MiB by default (`Consts.Defaults.MaxDecompressedBytes`). Beyond it loading fails with `Unsupported`; the option `maxDecompressedBytes` changes the limit (`Infinity` turns it off). A file of a few kilobytes could expand to gigabytes and crash the application: in a shared database anyone with write access could write one, and XML needs no key.

### Changed
- A database whose compressed content expands to more than 512 MiB no longer opens unless the caller passes a higher `maxDecompressedBytes`.
- Broken GZip data fails with `KdbxError` `FileCorrupt` instead of fflate's own error.
- Updated fflate to 0.8.4 (at least 0.8.4 required), with fixes for decompression into undersized buffers and faster streaming decompression in small pieces. It still checks neither CRC-32 nor length of GZip data.
- Updated the development dependencies hash-wasm to 4.13.0 and @types/node to 24.19.5.

### Fixed
- `merge` no longer drops the other side's state from an entry's history when the same file is merged a second time. The first merge put that state into the history; the second took it for deleted on the other side, because there it is the current state and not part of the history. An app that merges without saving in between, and then merges again, lost the other side's edit.
- Groups that the two sides moved into each other keep the place the first `merge` gave them. A group placed against its newer move, to keep the tree connected, kept its older move time, so the next `merge` with either side moved it again. It is now dated a second after both moves.

### Tests
- Property-based tests of `merge` with fast-check: random edits on up to three devices syncing through one file, and on two copies merged either way and twice (`test/format/kdbx.merge-properties.spec.ts`).
- Decompression limit for KDBX 3 and 4 payloads and for compressed binaries in XML, one budget for all of a load, `Infinity`, broken GZip data and invalid limits.
- `kdbx.merge.spec.ts` gives its test entry a fixed expiry time. It had the time of its creation, so a test whose two databases were built across a second boundary failed now and then.

## 3.2.0 – 2026-12-18

### Added
- `KdbxTimes.now()` returns the current time in whole seconds, the precision KDBX files store. Applications that set times used by `merge` themselves (`meta.settingsChanged`, `meta.keyChanged`, custom icon times) should take them from here.
- `KdbxEntry.hasSameState(other)` tells whether two entries hold the same values as a file stores them.

### Fixed
- Times the library sets (creating and updating entries and groups, moves, deletions, meta changes) have whole seconds. With milliseconds, an entry edited and saved counted as newer than its own saved copy, and the next `merge` with that file added the saved state to the entry's history once more.
- `merge` no longer drops a remote entry that has the same modification time as the local one but other values, as two edits made on two devices in the same second do. The remote values go into the history, and the local entry is dated a second later so that the other side takes the result.

## 3.1.0 – 2026-11-28

### Added
- `Kdbx.versionForSave()` returns the KDBX version the next `save()` writes, so an application can tell beforehand that a KDBX 3.1 or 4.0 file becomes 4.1.

### Changed
- `package.json` declares `engines.node` `>=20`. The README no longer describes scripts and a HexFiend template the fork does not have, and says that Node.js needs a DOM implementation installed by the caller.

### Fixed
- `Kdbx.merge` throws `MergeError: duplicate` for two groups with one id, and for a group and an entry sharing one, on either side. Only entries were checked; such groups were merged as one.
- AES-KDF rounds and Argon2 iterations or memory of 2^53 and more in a file's header reject with `KdbxError` `FileCorrupt` instead of a plain `Error`.
- KDBX 3 files whose header asks for 2^53 or more transform rounds reject with `FileCorrupt` instead of deriving the key with rounded rounds and reporting a wrong key.

## 3.0.0 – 2026-11-22

Breaking for callers that rely on upstream's merge results or on `move` accepting any target.

### Changed
- `Kdbx.merge` decides up front where each entry and group goes, so every object ends up in exactly one group. An entry the other side moved and changed was kept in two groups, saved twice, and every later merge failed with `MergeError: duplicate`. Groups only one side has are merged too; groups the two sides moved into each other no longer drop out of the tree.
- `Kdbx.merge` applies tombstones after merging, against the merged times, as KeePass 2 does: an object changed or moved after its deletion stays, a group goes only once it is empty. Custom icons the same way.
- `Kdbx.merge` no longer deletes custom icons that nothing uses.
- `Kdbx.move` throws `InvalidArg` for a group moved into itself or its subtree, which cut it off from the tree.

### Fixed
- CR in field values survives saving (written as `&#13;`).
- Missing group `IconID`, `IsExpanded`, `EnableAutoType`, `EnableSearching` and meta `RecycleBinEnabled` are written with KeePass' defaults; KeePassXC refused the empty elements or read the recycle bin as off.
- A 32-byte key file passed to `KdbxCredentials` is no longer masked in place.

## 2.2.0-keenext.3 – 2026-11-22

### Changed
- Published as `@keenext/kdbxweb` with repository metadata; `npm publish` builds and tests first.

### Fixed
- Tags are split at `;`, `,` and `:` alone and trimmed afterwards. The regular expression that took the whitespace around them with it needed quadratic time: 40,000 spaces in a tags field took seconds.

## 2.2.0-keenext.2 – 2026-10-11

First release of the fork, based on upstream master at 7601e45 (2024-12-23), which has no release after 2.1.1. Upstream's changes since 2.1.1 are the icon fix below and build tooling.

### Added
- Twofish-256-CBC as third data cipher (`CipherId.Twofish`).
- `Kdbx.load(data, credentials, { signal })`: aborting the `AbortSignal` stops the key derivation and rejects with its reason. AES-KDF checks it between chunks of 10,000 rounds; `Argon2Fn` implementations receive it as last argument.
- Saving raises KDBX 4.0 to 4.1 when the database holds values only 4.1 stores (group tags, a disabled quality check, a previous parent group, custom icon names or times, custom data times; `Kdbx.hasKdbx41Values`). KDBX 3.1 becomes 4.1 for the same values except a previous parent group, keeping its AES-KDF and rounds (`KdbxHeader.upgradeToKdbx4KeepingAesKdf`).
- Key files whose XML root is not `KeyFile`, and `KeyFile` documents without key data, are hashed as a whole, as KeePassXC does.

### Changed
- WebCrypto only: the Node `crypto` and `Buffer` fallbacks for SHA, HMAC, AES and random are removed.
- `@xmldom/xmldom` is no longer bundled; `DOMParser` and `XMLSerializer` come from `globalThis`. Node.js callers install a DOM implementation themselves.
- `createRandomKeyFile` takes its key from `CryptoEngine.random` alone, without `Math.random()`.
- Reads past the end of a `BinaryStream` throw `FileCorrupt`; the parsers of the header, inner header, `VarDictionary` and block streams get exactly the announced number of bytes or a `KdbxError`.
- Header: unknown field ids are skipped instead of crashing with `TypeError`; compression flags, transform rounds, inner random stream id and inner-header binaries are length-checked.
- The IV length is checked per cipher (AES and Twofish 16 bytes, ChaCha20 12), and ChaCha20 gets a 12-byte IV in KDBX 3 as well; KeePassXC rejected 16 bytes.
- `KdbxUuid.toBytes()` returns an `ArrayBuffer` as declared, `ProtectedValue.clone()` copies explicitly, and type-only names are exported with `export type`.
- The credential hash, derived key, master key, cipher and HMAC keys and the header and per-block HMAC keys are zeroed on every path, a wrong password included.
- Protected values of XML nodes are kept in a `WeakMap` instead of a property declared on the global `Node` interface.
- fflate 0.8, which rejects some malformed GZIP data that 0.7 accepted.

### Fixed
- The icon `DriveWindows` has id 38 (upstream master).
- The HMAC of the empty final block of the KDBX 4 block stream is verified; a stream cut at a block boundary followed by a forged final block was accepted.
- Tabs survive XML parsing.
- Binary dates after 9999-12-31 are clamped to it, and unparsable text dates and binary dates shorter than 8 bytes read as absent, so files written by KeePassDX open.
- KDBX 4.1 `LastModificationTime` of custom data and custom icons is written in binary, which KeePass accepts.
- An attachment whose binary is missing from the pool is skipped; the entry's other attachments are written.
- `KdbxBinaries.computeHashes` keeps file order, so the order of attachments in saved files no longer changes between saves.
- AES-KDF runs its chunks one after another instead of allocating one promise per 10,000 rounds up front, which froze the page for files asking for 2^50 rounds.
- `KdbxEntry.copyFrom` and `KdbxGroup.copyFrom` also copy custom data, quality check, tags and previous parent group, so merging, history snapshots and `importEntry` keep them; `importEntry` clears the previous parent group.

## 2.1.1 – 2021-09-06

### Changed
- Updated dependencies.

## 2.1.0 – 2021-06-17

### Changed
- `pako` replaced with `fflate` to reduce bundle size.

## 2.0.5 – 2021-05-25

### Added
- Writable `passwordHash` and `keyFileHash` credentials properties.

## 2.0.4 – 2021-05-19

### Fixed
- Saving KDBX 3 files without compression.

## 2.0.3 – 2021-05-14

### Fixed
- A crash in Electron when a KDBX 3 file contains large attachments.

## 2.0.2 – 2021-05-10

### Added
- `ProtectedValue.salt` and `ProtectedValue.value` are exposed.
- `ProtectedValue.fromBase64` and `ProtectedValue.prototype.toBase64`.

## 2.0.1 – 2021-05-08

### Added
- `passwordHash` and `keyFileHash` on credentials.

## 2.0.0 – 2021-05-08

### Added
- KDBX 4.1 support.
- Custom icons contain name and lastModified when possible.
- Files with too high a minor version are rejected with an error.

### Changed
- The library is rewritten in TypeScript; dist files are no longer in the repository.
- Browser support is limited to the two latest versions.
- Creating `KdbxUuid` with bad values produces an error.
- All library modules are exported, and some object exports are replaced with ES6 exports.
- The underscore is removed from "private" class methods.
- The binaries interface changed completely, see `kdbx-binary.js`.
- `forEach` is replaced with the generators `*allItems`, `*allGroups` and `*allEntries`.
- `object {}` became `Map<>` for `*.customData`, `meta.customIcons`, `entry.fields` and `entry.binaries`.

### Removed
- `Random`; use `CryptoEngine.random` instead.

## 1.14.4 – 2021-03-19

### Changed
- `kdbx.xml` is cleaned up after saving to save memory.

## 1.14.3 – 2021-03-19

### Changed
- `kdbx.xml` is cleaned up after loading to save memory.

## 1.14.2 – 2021-02-01

### Fixed
- Setting the KDF to Argon2id.

## 1.14.1 – 2020-12-31

### Fixed
- New lines were removed from non-encoded fields.

## 1.14.0 – 2020-12-30

### Fixed
- Parsing XML with bad characters.

## 1.13.0 – 2020-12-09

### Added
- A V2 key file can be generated.

### Changed
- `createRandomKeyFile` returns a promise.

## 1.12.1 – 2020-12-07

### Changed
- Key file version checking is relaxed.

## 1.12.0 – 2020-12-07

### Added
- V2 key file support.

## 1.11.0 – 2020-12-03

### Added
- Argon2id support.

## 1.10.0 – 2020-09-12

### Fixed
- Data type of the `KeyEncryptionRounds` header field.
- A missing polyfill for old Edge versions.

## 1.9.0 – 2020-06-04

### Added
- Development: eslint and prettier.

### Removed
- The text-encoding polyfill.

## 1.8.0 – 2020-06-02

### Changed
- The default format is KDBX 4.

## 1.7.1 – 2020-05-31

### Fixed
- An empty icon was not understood by other clients.

## 1.7.0 – 2020-05-31

### Fixed
- An empty auto-type obfuscation setting was not understood by other clients.

## 1.6.0 – 2020-04-10

### Added
- Challenge-response key support.

## 1.5.8 – 2020-03-15

### Fixed
- `historyMaxItems` for 0 and -1.

## 1.5.7 – 2019-12-01

### Fixed
- Minor version for KDBX 4 files.

## 1.5.6 – 2019-10-26

### Added
- Missing ids are generated while reading files.

## 1.5.5 – 2019-10-04

### Fixed
- Another bug in importing entries.

## 1.5.4 – 2019-10-04

### Fixed
- Importing entries.

## 1.5.3 – 2019-09-24

### Fixed
- Library usage issues in Node.js (#26).

## 1.5.2 – 2019-09-22

### Fixed
- A leaked dependency was removed.

## 1.5.1 – 2019-09-22

### Fixed
- A bug in importing attachments.

## 1.5.0 – 2019-09-22

### Added
- Importing entries from other files with `Kdbx.importEntry`.

### Changed
- Debug and release versions are provided: `kdbxweb.js` and `kdbxweb.min.js`.

## 1.4.2 – 2019-09-14

### Changed
- The default number of encryption rounds is 300000.

## 1.4.1 – 2019-09-14

### Added
- Setting the file KDF with `kdbx.setKdf`.

## 1.4.0 – 2019-09-14

### Added
- Setting the file version with `kdbx.setVersion`.

## 1.3.0 – 2019-09-08

### Added
- Pretty-printing option in `Kdbx.saveXml`.

## 1.2.7 – 2019-03-06

### Fixed
- The header after an upgrade to KDBX 4.

## 1.2.6 – 2018-12-19

### Changed
- Performance improvement.

## 1.2.5 – 2018-11-10

### Changed
- Usages of the obsolete `Buffer()` constructor removed.

## 1.2.4 – 2018-07-13

### Fixed
- Error with large attachments (keeweb/keeweb#922).

## 1.2.3 – 2018-03-29

### Changed
- An error is thrown if there is not enough data in a file.

## 1.2.2 – 2018-03-03

### Changed
- Copyright year updated.

## 1.2.1 – 2018-03-03

### Added
- AES KDF in KDBX 4.

## 1.2.0 – 2018-03-03

### Removed
- IE support.

## 1.1.0 – 2018-02-14

### Added
- ChaCha20 in KDBX 3.

## 1.0.2 – 2017-09-29

### Changed
- Decoding performance improved (#17).

## 1.0.1 – 2017-02-27

### Fixed
- Opening a database with empty binaries.

## 1.0.0 – 2017-02-01

Breaking: the API was updated.

### Added
- KDBX 4 support.

## 0.4.6 – 2016-08-23

### Fixed
- Key files with a BOM.

## 0.4.5 – 2016-08-21

### Added
- Raw 32-byte and hex 64-byte key files.

## 0.4.4 – 2016-08-16

### Fixed
- Key files with Unicode characters.

## 0.4.3 – 2016-07-30

### Fixed
- Index bug for v4.0.2.

## 0.4.2 – 2016-07-30

### Added
- Target index argument in the move function.

## 0.4.1 – 2016-04-21

### Fixed
- A bug in Firefox.

## 0.4.0 – 2016-04-21

Breaking: xmldom is an external dependency.

### Fixed
- xmldom updated to a patched version without the encoder bug.

## 0.3.11 – 2016-04-10

### Fixed
- The recycle bin is created if it is enabled but not yet created.

## 0.3.9 – 2016-04-03

### Fixed
- The random key file generator.

## 0.3.8 – 2016-03-04

### Added
- `Kdbx.Consts.Signatures` is exposed.

## 0.3.7 – 2016-03-04

### Fixed
- Empty fields in entries are preserved.

## 0.3.6 – 2016-03-01

### Added
- `Kdbx.loadXml`.

## 0.3.5 – 2016-02-26

### Added
- A database with an empty password and key file can be opened.
- A secure random generator is used if available.

## 0.3.4 – 2016-02-14

### Added
- `KdbxCredentials.createKeyFileWithHash`.

## 0.3.3 – 2015-12-17

### Added
- Binaries management.

## 0.3.2 – 2015-12-13

### Changed
- The dist files are ASCII-only.

## 0.3.1 – 2015-12-02

### Fixed
- Version number.

## 0.3.0 – 2015-12-02

### Added
- Merge: `Kdbx.merge`.
- `Kdbx.getLocalEditState`, `Kdbx.setLocalEditState`, `Kdbx.removeLocalEditState`.
- `KdbxEntry.removeHistory`.

### Changed
- `KdbxGroup.forEach` accepts `thisArg`.

## 0.2.7 – 2015-11-22

### Added
- Custom icons cleanup.

## 0.2.6 – 2015-11-21

### Added
- History cleanup method.

## 0.2.5 – 2015-11-10

### Fixed
- KeePassX compatibility bugs.

## 0.2.4 – 2015-11-09

### Added
- `Uuid` is exported.

### Fixed
- Writing of the entry history.

## 0.2.3 – 2015-11-07

### Added
- `DeletedObjects` support.

## 0.2.2 – 2015-11-06

### Fixed
- The build.
- Node.js install issues.

## 0.2.1 – 2015-11-04

Breaking: `Kdbx.move` and `Kdbx.remove` no longer require the parent group.

### Added
- `entry.parentGroup` and `group.parentGroup`.

## 0.2.0 – 2015-11-04

Breaking: `Kdbx.load`, `Kdbx.save` and `Kdbx.saveXml` are async.

### Added
- WebCrypto support.

## 0.1.12 – 2015-11-02

### Added
- Binary key files.

## 0.1.10 – 2015-10-24

### Added
- Password and key file can be changed.

## 0.1.9 – 2015-10-22

### Fixed
- Loading in Node.js.

## 0.1.8 – 2015-10-17

### Added
- Save as XML.

## 0.1.7 – 2015-10-17

### Fixed
- Entry creation bug.

## 0.1.6 – 2015-10-11

### Added
- Moving and deleting entries and groups.

## 0.1.5 – 2015-10-11

### Added
- Creating groups and entries.

## 0.1.4 – 2015-09-27

### Added
- Entry copy method.

## 0.1.3 – 2015-09-19

### Fixed
- Loader bug.

## 0.1.2 – 2015-09-19

### Changed
- Key processing is faster.

## 0.1.1 – 2015-09-06

### Added
- More exports.

## 0.1.0 – 2015-08-22

First public beta.

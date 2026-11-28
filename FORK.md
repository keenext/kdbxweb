# kdbxweb fork

Fork of [keeweb/kdbxweb](https://github.com/keeweb/kdbxweb) (MIT, see `LICENSE`) used by KeeNext.

Base: upstream `master` at `7601e45d2a437f35a7fa3d767164eab60bc05d42` (2024-12-23, after release 2.1.1; adds the `DriveWindows` icon fix and build tooling). The repository keeps upstream's history up to that commit, so `git diff 7601e45 -- lib test` shows every change listed here.

## Versions

Upstream is no longer maintained, so the fork is versioned on its own with [Semantic Versioning](https://semver.org/), starting at 3.0.0: a major version for changes that break callers or change how files are read, written or merged, a minor version for additions, a patch version for fixes. Releases are tagged `vX.Y.Z` and described in [CHANGELOG.md](CHANGELOG.md). The versions `2.2.0-keenext.N` on npm are earlier releases of this fork.

## Changes to `lib/`

| Change | Files | Why |
|---|---|---|
| Twofish-256-CBC (PKCS#7) as third data cipher, `CipherId.Twofish` | `crypto/twofish.ts` (new), `crypto/crypto-engine.ts`, `format/kdbx-format.ts`, `defs/consts.ts` | KeePassXC, KeePassDX and KeePass (plugin) offer Twofish; such files could not be opened. |
| WebCrypto only: removed the Node `crypto`/`Buffer` fallbacks for SHA, HMAC, AES and random | `crypto/crypto-engine.ts`, `utils/byte-utils.ts` | WebCrypto, `atob`/`btoa` are global in all browsers and Node ≥ 19. One code path to review instead of two; no `import 'crypto'` to stub in bundles. |
| No built-in `@xmldom/xmldom`; `DOMParser`/`XMLSerializer` come from `globalThis` | `utils/xml-utils.ts` | The bundled xmldom 0.8 had open advisories and was only reachable in Node. Node users install a DOM implementation themselves (`test/setup.ts`). |
| `KdbxBinaries.computeHashes` keeps file order | `format/kdbx-binaries.ts` | Hashes resolved in arbitrary order with WebCrypto, so the binary pool (and the order of attachments in saved files) changed between saves. |
| Explicit `ArrayBuffer` conversions where `Uint8Array`s were passed as `ArrayBuffer` | `format/kdbx-header.ts`, `format/kdbx-uuid.ts`, `format/kdbx-credentials.ts`, `format/kdbx-format.ts`, `crypto/key-encryptor-kdf.ts`, `crypto/protected-value.ts`, `utils/byte-utils.ts` | Older TypeScript accepted this; TypeScript ≥ 5.7 does not. `KdbxUuid.toBytes()` now really returns an `ArrayBuffer` as declared. `ProtectedValue.clone()` copies explicitly. |
| Type-only names exported with `export type` | `index.ts` | Per-file transpilers (Vite, Vitest) otherwise emit exports that are `undefined` at runtime. |
| Reads past the end of a `BinaryStream` throw `FileCorrupt` | `utils/binary-stream.ts` | Upstream shortens such reads silently or throws `RangeError`; parsers of the header, inner header, `VarDictionary` and block streams now get exactly the announced number of bytes or a `KdbxError`. |
| Header: unknown field ids are skipped; compression flags, transform rounds, inner random stream id and inner-header binaries are length-checked | `format/kdbx-header.ts` | Upstream crashes with `TypeError` on unknown ids; KeePass and KeePassXC skip them. |
| Encryption IV length checked per cipher (AES and Twofish 16 bytes, ChaCha20 12); ChaCha20 gets a 12-byte IV in KDBX 3 as well | `format/kdbx-format.ts`, `format/kdbx-header.ts` | Upstream writes a 16-byte IV for ChaCha20 in KDBX 3, which KeePassXC rejects. |
| The HMAC of the empty final block of the KDBX 4 block stream is verified | `crypto/hmac-block-transform.ts` | Upstream accepts a stream cut at a block boundary followed by a forged final block. |
| Tabs survive XML parsing | `utils/xml-utils.ts` | Upstream's control-character filter removes tabs from all unprotected fields. |
| Tags are split at `;`, `,` and `:` alone; the surrounding whitespace is trimmed afterwards | `utils/xml-utils.ts` | Upstream's `\s*[;,:]\s*` takes quadratic time on long runs of whitespace: 40,000 spaces in a tags field take seconds, a few hundred kilobytes block the page for minutes. |
| Binary dates after 9999-12-31 are clamped to it; unparsable text dates and binary dates shorter than 8 bytes read as absent | `utils/xml-utils.ts` | KeePassDX writes dates far beyond; upstream throws `too large number` and the file does not open (upstream issue #48). |
| KDBX 4.1 `LastModificationTime` of custom data and custom icons is written in binary | `format/kdbx-custom-data.ts`, `format/kdbx-meta.ts` | Upstream writes ISO text, which KeePass rejects (upstream issue #49, PR #62). |
| An attachment whose binary is missing from the pool is skipped; the entry's other attachments are written | `format/kdbx-entry.ts` | Upstream drops every attachment after the missing one. |
| `createRandomKeyFile` takes its key from `CryptoEngine.random` alone | `format/kdbx-credentials.ts` | Upstream mixes in `Math.random()`. |
| Saving raises KDBX 4.0 to 4.1 when the database holds values only 4.1 stores: group tags, a disabled quality check, a previous parent group, custom icon names or times, custom data times (`Kdbx.hasKdbx41Values`). KDBX 3.1 becomes 4.1 for the same values except a previous parent group, keeping its AES-KDF and rounds (`KdbxHeader.upgradeToKdbx4KeepingAesKdf`) | `format/kdbx.ts`, `format/kdbx-format.ts`, `format/kdbx-header.ts` | Upstream drops these values from older files. KeePassXC raises files to 4.1 for the same values, KDBX 3.1 already when an object was moved; here a move alone keeps 3.1, so clients that only read KDBX 3 keep working. |
| Key files: XML whose root is not `KeyFile`, and `KeyFile` documents without key data, are hashed as a whole | `format/kdbx-credentials.ts` | Upstream rejects them; KeePassXC hashes them, so databases created there with e.g. an SVG as key file did not open. |
| `KdbxFormat` uses `async`/`await`; the credential hash, derived key, master key, cipher and HMAC keys and the header and per-block HMAC keys are zeroed in `finally` | `format/kdbx-format.ts`, `crypto/hmac-block-transform.ts` | Upstream zeroes them only on the success path: a wrong password leaves the master key (KDBX 3) or the cipher and HMAC keys (KDBX 4) in memory, and the header and per-block HMAC keys are never zeroed. |
| Protected values of XML nodes are kept in a `WeakMap` (`XmlUtils.getNodeProtectedValue`, `setNodeProtectedValue`) | `utils/xml-utils.ts` | Upstream stores them as an expando property declared on the global `Node` interface, which leaks into the DOM types of every consumer. |
| fflate 0.8 | `package.json` | 0.8 rejects some malformed GZIP data that 0.7 accepted; the synchronous API used here is unchanged. |
| `Kdbx.load(data, credentials, { signal })`: aborting the `AbortSignal` stops the key derivation and rejects with its reason. AES-KDF checks it between chunks of 10,000 rounds; `Argon2Fn` implementations receive it as last argument | `format/kdbx.ts`, `format/kdbx-format.ts`, `crypto/key-encryptor-kdf.ts`, `crypto/key-encryptor-aes.ts`, `crypto/crypto-engine.ts` | The rounds come from the file; the application needs a way to cancel an unlock that would take hours. |
| AES-KDF runs its chunks one after another instead of building the whole promise chain up front | `crypto/key-encryptor-aes.ts` | Upstream allocates one promise per 10,000 rounds before the first one runs, so a file with 2^50 rounds freezes the page. |
| `KdbxEntry.copyFrom` also copies custom data, quality check and previous parent group; `KdbxGroup.copyFrom` also copies tags, custom data and previous parent group; `importEntry` clears the previous parent group | `format/kdbx-entry.ts`, `format/kdbx-group.ts`, `format/kdbx-custom-data.ts`, `format/kdbx.ts` | Merge, history snapshots and `importEntry` copy through `copyFrom`; upstream loses these properties there, e.g. KeePassXC's browser settings in entry custom data on every sync merge. |

| `Kdbx.merge` decides before merging which objects go where the remote side has them (moved there later, `Kdbx.remotePlaces`); each object keeps the move time of the place it ends up in. A group only one side has is merged as well. Groups the two sides moved into each other are untangled: the one whose place is older goes to its place on the other side | `format/kdbx.ts`, `format/kdbx-group.ts`, `format/kdbx-entry.ts` | Upstream compares move times group by group after the entry merge already copied the newer side's times: an entry moved and changed on the other side ended up in two groups, was saved twice, and every later merge failed with `duplicate`. Changes to entries inside a group only one side had were dropped. |
| Tombstones of both sides are merged (one per object, the later time) and applied after merging, children first: an object only goes if it was not changed or moved after its deletion, a group only once it is empty; whatever stays loses its tombstone. Custom icons the same way, against the icon's own time and the latest change of an entry or group using it | `format/kdbx.ts`, `format/kdbx-group.ts`, `format/kdbx-meta.ts` | Upstream skips every object with a tombstone before comparing times: an entry deleted for good on one device and changed later on the other was lost. KeePass 2 synchronizes the same way. |
| `Kdbx.merge` refuses a group id held twice, or shared by a group and an entry, with `MergeError: duplicate`, as it does for entries | `format/kdbx.ts` | Upstream looks only among the entries when it checks an id, for groups too: of two groups with one id the merge silently used the one found last, for the places and the remote group of both. |
| `merge` no longer purges unused custom icons | `format/kdbx.ts` | Upstream ends with `cleanup({ customIcons: true })`, deleting icons unused at that moment (including the other side's) and writing tombstones for them. KeePass 2 and KeePassXC keep them. |
| `Kdbx.move` refuses to put a group into itself or its subtree (`InvalidArg`) | `format/kdbx.ts` | Such a group is cut off from the root and lost on saving with everything in it, e.g. `remove()` on a group holding the recycle bin. |
| `XmlUtils.serialize` writes CR as `&#13;` | `utils/xml-utils.ts` | XML line-end normalization reads a raw CR LF back as LF, so values with CR LF (Windows tools, pykeepass) lost the CR on the first save. |
| Missing group `IconID`, `IsExpanded`, `EnableAutoType`, `EnableSearching` and meta `RecycleBinEnabled` are written with KeePass' defaults (folder icon, expanded, inherit, inherit, on) | `format/kdbx-group.ts`, `format/kdbx-meta.ts` | Upstream writes empty elements: KeePassXC refuses to open the file ("invalid EnableSearching value") and reads an empty `RecycleBinEnabled` as off. |
| A 32-byte key file is copied before it is masked | `format/kdbx-credentials.ts` | `ProtectedValue.fromBinary` masks the buffer it gets; upstream passed the caller's own, so the next credentials made from it used a different key. |

## Changes to `test/`

- Run with Vitest (`npm test`) instead of mocha; `test/setup.ts` maps mocha's `before`/`after` and installs xmldom 0.9 as the DOM.
- Tests of the removed Node fallbacks and the subtle mock are gone; `CryptoEngine.argon2` is set through `setArgon2Impl` (ES module exports are read-only).
- Argon2 in tests uses hash-wasm instead of upstream's prebuilt emscripten blob.
- Resources are read with `fs`; `KdbxUuid` byte assertions compare byte values.
- New: `test/crypto/twofish.spec.ts` (known-answer tests from the Twofish submission, CBC round trips, wrong-key handling). Interoperability with KeePassXC is covered by the app's `tests/compat` (files written by KeePassXC with Twofish, and files written here, opened by KeePassXC).
- Each `lib/` change in the table above that changes behaviour has a regression test next to the tests of the file it changes; `kdbx.spec.ts` covers the ones that need a save and load (attachments, tabs, KDBX 4.1 times and values, IV length, import, abort, zeroed keys after a wrong password), `kdbx.merge.spec.ts` the merge of custom data and tags, `kdbx.merge-sync.spec.ts` moves, deletions and custom icons between two copies of one file. The `WeakMap` and fflate changes are covered by the existing suite. The app's `tests/compat` checks the KDBX 4.1 values and the hashed key files against KeePassXC.
- `kdbx-entry.spec.ts` and `kdbx-group.spec.ts` check that `copyFrom` copies every own property of a fresh instance except an explicit list; a property added to the class fails there until the test populates it.
- Two upstream tests expected the lenient `BinaryStream`: `binary-stream.spec.ts` reads zero bytes at the end instead of five, and the bad-compression test in `kdbx-header.spec.ts` uses a complete 4-byte field.

## Build

`npm run build` writes an ESM bundle to `dist/index.js` (for Node scripts) and type declarations to `dist/types`. KeeNext bundles `dist/index.js`.

## Notes for a security review

- Untrusted input: the whole KDBX file (header fields, inner header, XML). Parsing entry points: `format/kdbx-format.ts` (`load`), `format/kdbx-header.ts`, `utils/var-dictionary.ts`, `utils/xml-utils.ts`.
- Key handling: `format/kdbx-credentials.ts`, `crypto/key-encryptor-*.ts`, `crypto/protected-value.ts` (XOR-masked in-memory values, not encryption).
- Integrity: KDBX 4 header HMAC and HMAC block stream (`crypto/hmac-block-transform.ts`); KDBX 3 relies on stream start bytes and the hashed block stream.
- KDF parameters (AES-KDF rounds, Argon2 memory, iterations, parallelism) come from the file without upper bounds and run before the key can be verified. The library offers cancellation (`signal`); limits belong to the application (KeeNext: `core/database.ts`, `DEFAULT_KDF_LIMITS`).
- Logic as in upstream and worth reviewing first: the XML handling of protected values (`XmlUtils.setProtectedValues`, `updateProtectedValuesSalt`, `getProtectedText`), the ChaCha20/Salsa20 implementations, the history merge (`KdbxEntry.mergeHistory`). The placement and tombstone logic of `merge` (`Kdbx.remotePlaces`, `applyDeletions`, `applyCustomIconDeletions`, `KdbxGroup.mergeCollection`) is the fork's own.

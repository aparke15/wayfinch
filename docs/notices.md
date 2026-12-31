# Rust notice inventories

A developer command lists the Rust crates behind each Windows DLL and points to their license and notice files. **It prepares material for a license review and does not complete one.** An SPDX expression records what a crate’s author declared. It is not legal clearance.

## Run it

Use Python 3.11 or later and an x64 MSVC Rust toolchain. Cargo’s cache must already hold the crates, as it does after building the kit.

```powershell
python windows/notices.py
python -m unittest discover -s windows -p test_notices.py
```

The command works offline with the locked dependencies. It compiles nothing, uploads nothing and leaves the kit alone. Reports go to the ignored `target/phase-notices` folder:

- `README.md` compares the DLLs.
- `base.md`, `blocking.md` and `recall.md` are the reports to read. Start with **Open gaps**.
- The matching JSON files add features, crate checksums and a digest of each notice file.
- `manifest.json` identifies files the command may replace next time.

A rerun replaces only an untouched earlier report. If anything in the folder was edited, added or removed, the command stops and changes nothing. Move that folder or pass `--output` with a new one. The same sources, lockfile and toolchain produce the same files. Reports omit dates and local paths.

## Notices for a kit

A second command writes the files that can travel with one built kit. It reads the staged browser and only the packages that kit contains.

```powershell
python windows/distribution_notices.py target/wayfinch-kit target/dist-notices/kit
python -m unittest discover -s windows -p test_distribution_notices.py
```

The destination must be new or empty. The output is flat UTF-8 `.txt` and `.html`:

| File | Contents |
| --- | --- |
| `readme.txt` | What is covered, source links, DLL hashes and versions |
| `release-check.txt` | Open points found in this kit. **It never reports a kit as cleared.** |
| `base-notices.txt`, `blocking-notices.txt`, `recall-notices.txt` | Crates and full license texts for each DLL present. Recall’s file also quotes the SQLite component notices. |
| `engine-credits.html` | The credits page copied from the kit’s own `resources.pak`, also at `chrome://credits` in the browser. Omitted if the build has only Chromium’s sample page. |
| `rust-standard-library.html` | The toolchain’s standard library notices |
| `wayfinch-license.txt`, `plus-jakarta-sans-license.txt` | Wayfinch’s license, which is the same text as Brave Core’s, and the wordmark font’s license |

Other scripts can call `write_notices(kit, destination)`. It raises `NoticeError` and writes nothing when an input is missing or does not match. In particular, it checks:

- each DLL against `catalog.json`, and the browser’s copy of the base
- the Rust compiler commit and crate versions named inside each DLL against the toolchain and lockfile
- Recall’s SQLite source ID against the cached source
- quoted crate files against the archives pinned by `Cargo.lock`, when Cargo still has those archives

Most crates leave no name in a DLL, so these checks support the crate list without proving it. Run the command with the checkout and toolchain that built the kit. Reading the engine credits needs Python’s `brotli` module or a `brotli` command on `PATH`.

The tests read `target/phase-build/work-secure/kit` when it exists. Set `WAYFINCH_NOTICE_KIT` to use another kit.

## How to read a report

[The command](../windows/notices.py) makes separate Cargo queries for the base, blocking and Recall, matching the selections in [packages.py](../windows/packages.py). Features never carry over from one DLL to another.

| Group | Meaning |
| --- | --- |
| Shipped Rust crates | Selected for linking. The linker may still drop unused code. |
| Bundled native code | C source compiled into the DLL. Recall’s SQLite belongs here even though Cargo calls its crate a build dependency. |
| Build-only crates | Build scripts, procedural macros and their dependencies. Macros can emit code into a DLL. |
| Dev-only crates | Used only by tests or examples. |

Notice paths are relative to the crate’s folder in Cargo’s registry cache. The command recognizes license texts by distinctive wording and does not check that they are complete.

## Remaining gaps

These come from the lockfile as of December 31, 2026. The generated reports are the current list.

- **Blocking.** `flatbuffers` and `seahash` include no license file. The kit notices add standard texts, which lack any copyright lines from upstream. Obtain the original files.
- **Blocking and Recall.** `psl` embeds rules from the Public Suffix List without a notice for that data. `regex-syntax` includes a Unicode data license that its declared expression omits.
- **Recall’s native code.** The SQLite3 Multiple Ciphers source combines SQLite with code from many authors. Its SHA-2 code has BSD-style terms missing from the crate’s declared expression and license files. The crate has no full CC0, Unlicense or Apache text. Its ChaCha20 code is labelled as libsodium but has no libsodium license text. The report gives a line number for each component.
- **Every DLL.** The Rust standard library is linked but absent from Cargo’s graph. Review the toolchain’s `COPYRIGHT-library.html`. Check separately which Microsoft runtime files the installer carries.

Source comments naming other authors are listed as leads. That search is not exhaustive. The inventory reports do not cover Chromium, Brave, browser artwork or the installer.

These gaps come from inspecting a kit on December 31, 2026. `release-check.txt` lists the current ones.

- **Vulkan developer files.** The kit includes the validation layer and a mock driver. The engine credits have no separate entry for either. Leave them out or add their notices.
- **Microsoft files.** Ten DLLs identify Microsoft as their publisher, including debugging libraries. Confirm that each may be redistributed.
- **FFmpeg.** It ships as a separate DLL under LGPL terms and contains H.264 and AAC names. Review its source conditions and codec patents separately.
- **Build paths.** The remapped preview build removed the local account paths in the Wayfinch DLLs. Two prebuilt engine files, `resources.pak` and the on-device model DLL, still contain the engine checkout path. Rebuild those files and check each new kit before sharing.
- **Source.** Neither command checks that the matching source, including changes to Brave files, is available to recipients.
- **Installer.** Files added after the kit need their own review.

## When dependencies change

Run the command again after changing `Cargo.lock`, features, the toolchain or [core/build.rs](../core/build.rs). The native-code findings apply to exact versions and to the current build script. Any change there reopens a gap. Read the new source before updating `NATIVE`, `SQLITE_PARTS` and their digests in the command.

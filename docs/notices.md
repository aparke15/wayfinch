# Notices and license inventories

A developer command lists the Rust crates behind each Windows DLL and points to their license and notice files. **It prepares material for a license review and does not complete one.** An SPDX expression records what a crate’s author declared. It is not legal clearance.

The [rights inventory](rights-inventory.md) covers the whole preview bundle, file by file, with the evidence for each open question.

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
| `file-inventory.txt` | Every kit file with its SHA-256, source, terms and notice. A file nobody has traced is marked **OPEN** and listed in `release-check.txt`. |
| `engine-additions.txt` | Notices the engine’s credits page leaves out, for the files in this kit |
| `engine-credits.html` | The credits page copied from the kit’s own `resources.pak`, also at `chrome://credits` in the browser. Omitted if the build has only Chromium’s sample page. |
| `rust-standard-library.html` | The toolchain’s standard library notices |
| `wayfinch-license.txt`, `plus-jakarta-sans-license.txt` | Wayfinch’s license, which is the same text as Brave Core’s, and the wordmark font’s license |

Other scripts can call `write_notices(kit, destination)`. It raises `NoticeError` and writes nothing when an input is missing or does not match. In particular, it checks:

- each DLL against `catalog.json`, and the browser’s copy of the base
- the Rust compiler commit and crate versions named inside each DLL against the toolchain and lockfile
- Recall’s SQLite source ID against the cached source
- quoted crate files against the archives pinned by `Cargo.lock`, when Cargo still has those archives

It also compares each engine file with the credits page and flags projects without a notice. Separate maps cover the [component preview](../windows/engine_files.tsv) and [optimized browser](../windows/engine_files_static.tsv). The optimized browser links more code into `chrome.dll`, including FFmpeg, OpenH264 and Dawn. A version mismatch appears in the release check. A matching version alone cannot establish that a later build contains the same projects. [Trace the new engine](#when-dependencies-change) before relying on the map.

Most crates leave no name in a DLL, so these checks support the crate list without proving it. Run the command with the checkout and toolchain that built the kit. Reading all the engine resources needs Python’s `brotli` module or a `brotli` command on `PATH`. The Python module avoids starting a separate process for each compressed entry.

The [portable test builder](offline-features.md) generates one set of notices covering the core and all separately offered modules. It does this before any feature is selected. The inventory distinguishes files that can be added later from the files in the core. For a separate copy of these notices, pass `--portable` to `distribution_notices.py` with the complete input kit.

The tests read `target/phase-build/work-secure/kit` when it exists. Set `WAYFINCH_NOTICE_KIT` to use another kit.

## Build paths in the optimized browser

The audit searches plain bytes and UTF-16LE for common Windows user directories and engine checkout paths. It checks each version 5 resource pack, including gzip and Brotli entries, and reports the file, resource number and encoding without copying the matched path. Aliases share one entry. A malformed table, a failed decode or a scan limit stops notice generation. The limits are 64 MiB for one decompressed entry and 256 MiB for a pack or its expanded contents. The search can miss other encodings, nested archives and different path shapes.

On January 1, 2027 the [optimized build](optimized-build.md) supplied all 29 browser files byte for byte from its own output. The graph traced 26 files. The inventory accounts separately for the Wayfinch core and two Visual C++ runtime libraries. The ten packs held 22,629 raw, 923 Brotli and 155 gzip entries.

The WebAssembly build in `prepare.py` remaps the local engine root to `/src` at compile time. This removed all 12 local checkout references in resource 32967. One other absolute path remained there. It also appeared in the prebuilt WebAssembly standard library from Chromium’s Rust toolchain. Keep it in the review along with that toolchain’s outstanding notices. Recheck a rebuilt toolchain before distributing anything. Never replace strings in a finished binary.

## How to read a report

[The command](../windows/notices.py) makes separate Cargo queries for the base, blocking and Recall, matching the selections in [packages.py](../windows/packages.py). Features never carry over from one DLL to another.

| Group | Meaning |
| --- | --- |
| Shipped Rust crates | Selected for linking. The linker may still drop unused code. |
| Bundled native code | C source compiled into the DLL. Recall’s SQLite belongs here even though Cargo calls its crate a build dependency. |
| Build-only crates | Build scripts, procedural macros and their dependencies. Macros can emit code into a DLL. |
| Dev-only crates | Used only by tests or examples. |

Notice paths are relative to the crate’s folder in Cargo’s registry cache. **Notices added or checked** lists points already settled for that exact version. The command recognizes license texts by distinctive wording and does not check that they are complete.

## Remaining gaps

These were open on December 31, 2026, for the 0.1.0.2 and 0.1.0.3 previews. `release-check.txt` lists what a new kit still has open. The owners are **proposed roles**. Someone still has to accept each one. The [rights inventory](rights-inventory.md#evidence-for-the-owner) holds the evidence for the owner’s questions.

### Needs the project owner

These need legal judgment. An agent or a script can’t close them.

| Gap | Proposed owner | Next action |
| --- | --- | --- |
| **Codec patents.** `ffmpeg.dll` decodes H.264 and AAC. OpenH264, compiled from source into two DLLs, encodes H.264. | Project owner, with counsel | Decide whether to license these codecs, use only what Windows supplies or build without them. |
| **FFmpeg under the LGPL.** It ships as a separate, replaceable DLL. No matching source is offered yet. | Project owner decides, release engineer (E7) carries it out | Agree how to offer the source, then publish the exact FFmpeg revision with its local changes and build configuration. |
| **Microsoft files.** Microsoft’s published lists name all ten. The license terms add conditions, including terms that recipients must accept. Setup shows none. | Project owner, with counsel | Decide whether Wayfinch meets the conditions, or have users install Microsoft’s runtime package. |
| **Brave names and artwork.** The kit has Brave’s images and services, and `wayfinch.exe` names Brave Software, Inc. as its company. | Project owner. Product identity (B1) makes the changes | Decide which names and images may stay as attribution. Replace the rest. |
| **MPL source.** Recipients need the source for the covered files, including changes to Brave files. | Project owner decides where. Release engineer (E7) publishes it | Publish the engine revision, the prepared changes and build recipe for each release, then link them from `readme.txt`. |

### Needs engineering

| Gap | Proposed owner | Next action |
| --- | --- | --- |
| **Rust in the engine.** 34 engine DLLs and `wayfinch.exe` include the standard library from Chromium’s Rust toolchain. The engine credits have no entry for it. | Engine integrator (A2) | Get `COPYRIGHT-library.html` for that toolchain’s commit and add it to the kit notices. |
| **Developer files.** The Vulkan validation layer and mock driver now have notices, but no shipped file links to them. Four Microsoft DLLs are also [candidates for removal](rights-inventory.md#microsoft-files). | Release engineer (E7) | Leave them out of staging, then test graphics, crash reports and startup. |
| **Build paths.** `resources.pak` and the on-device model DLL contain the engine checkout path. In `resources.pak` it is inside a WebAssembly module. | Release engineer (E7) | Rebuild from a neutral folder with path remapping and check the new kit. |
| **Engine trace.** The file map comes from a sibling build output. 584 of its 590 browser files are identical to the preview’s. | Engine integrator (A2) | Run `engine_files.py` on the output that produces the release, before it is cleaned. |
| **Header-only code.** Projects used only through header files are not traced to a file. | Engine integrator (A2) | Extend the trace to headers, or have the reviewer accept the credits page for them. |
| **Recall’s native code.** Its component list comes from reading one exact source file and may have missed a notice. | Recall maintainer (D6) | Have a second person read the SQLite3 Multiple Ciphers source against the list. |
| **Final download.** Nobody has reviewed a finished release bundle. | Distribution reviewer (F8) | Review the exact candidate, including Setup, against `file-inventory.txt`. |

### Closed in the generated notices

The next bundle picks these up. The existing 0.1.0.2 and 0.1.0.3 downloads still have the old notices. **A notice being present does not mean the license is satisfied.**

- **`flatbuffers` and `seahash`.** The kit now has each publisher’s own license file. SeaHash’s names no copyright holder.
- **`psl`.** The notices quote the Public Suffix List’s own MPL notice and link to its source.
- **`regex-syntax`.** The Unicode data license is in the crate and printed in full. Only the crate’s declared expression omits it.
- **SQLite3 Multiple Ciphers.** The notices add full CC0, Unlicense, Apache and libsodium texts and quote the BSD terms of the SHA-2 code.
- **Vulkan developer files.** The validation layer, its bundled libraries and the mock driver have full notices.
- **Engine projects missing from the credits page.** The trace found [more of these](rights-inventory.md#what-the-credits-page-leaves-out), and `engine-additions.txt` covers them.
- **Setup.** It is Wayfinch’s own source plus the Wayfinch icon and carries no third-party library.

Source comments naming other authors are listed as leads. That search is not exhaustive.

## When dependencies change

Run the command again after changing `Cargo.lock`, features, the toolchain or [core/build.rs](../core/build.rs). The native-code findings apply to exact versions and to the current build script. Any change there reopens a gap. Read the new source before updating `NATIVE`, `SQLITE_PARTS` and their digests in the command.

A new crate version drops its entries in `UPSTREAM` and `EXTRA_TERMS`, so the gap opens again. Get the new version’s own license file before adding an entry back.

After an engine upgrade, trace each build while its output still exists. The command reads the chosen build output and updates the corresponding map. For an optimized build it checks the runtime list and compares every staged file with its build output first. Use `--output` to inspect a new map separately.

```powershell
python windows/engine_files.py target/release-kit/browser "$src\out\Component"
python windows/engine_files.py target/portable-kit/browser "$src\out\WayfinchStatic"
python -m unittest discover -s windows -p test_engine_files.py
```

Then recheck `ENGINE_EXTRAS` in [distribution_notices.py](../windows/distribution_notices.py) and the texts in [windows/licenses](../windows/licenses) against the new sources.

# Rights inventory · Windows previews 0.1.0.2 and 0.1.0.3

Every file in both preview bundles traces to a source, a declared license and a notice, or to a gap with a proposed owner. **This is evidence for a review. It clears nothing for release**, and no lawyer has read it. The [remaining gaps](notices.md#remaining-gaps) list what happens next and who should do it.

## The answer so far

- **Files.** The offline preview (0.1.0.3) packs 603 files and the core-only preview (0.1.0.2) packs 599. None is without a known source.
- **Missing notices.** The engine’s own credits page left out projects that the build compiles in. The next bundle [adds notices for them](#what-the-credits-page-leaves-out). The two existing downloads don’t have them.
- **Still missing.** 34 engine DLLs and `wayfinch.exe` contain Chromium’s copy of the Rust standard library without a matching notice.
- **Owner decisions.** Codec patents, the FFmpeg source offer, Microsoft’s terms, Brave’s names and artwork, and where to publish source all need the project owner.

## What is in the bundle

The ZIP holds `WayfinchSetup.exe`, `Wayfinch.wfu` and `Start Here.txt`. The counts below are for the files inside the 0.1.0.3 `.wfu`. It also holds `manifest.json` and `manifest.sig`, which the packager writes.

| Files | Count | Source | Declared terms | Notice |
| --- | --- | --- | --- | --- |
| Engine DLLs | 562 | Brave Core 1.104.24 and Chromium 160.0.8195.60, with third-party projects | MPL-2.0, BSD-3-Clause and each project’s own | `engine-credits.html`, `engine-additions.txt`. **Gap:** Rust standard library |
| Microsoft DLLs | 10 | Visual Studio Build Tools and the Windows SDK | Microsoft license terms | **Gap:** owner decision |
| `wayfinch.exe` | 1 | Brave’s launcher with Wayfinch’s name and icon | MPL-2.0, BSD-3-Clause | `engine-credits.html`. **Gaps:** Rust standard library, company name |
| `wayfinch.dll` | 1 | [core](../core) and [bindings](../bindings), base selection | MPL-2.0 and each crate’s own | `base-notices.txt`, `rust-standard-library.html` |
| `blocking.dll`, `recall.dll` | 2 | The same source with one feature each | MPL-2.0 and each crate’s own | `blocking-notices.txt`, `recall-notices.txt`, `rust-standard-library.html` |
| Resource packs, including four for US English | 11 | Brave, Chromium and Wayfinch pages, images, text and fonts | MPL-2.0, BSD-3-Clause and each project’s own | `engine-credits.html`, `engine-additions.txt`. **Gap:** Brave artwork |
| `icudtl.dat` | 1 | ICU | Unicode and ICU terms | `engine-credits.html` |
| V8 snapshots, SwiftShader driver description, version manifest | 4 | Made by the engine build | BSD-3-Clause, Apache-2.0 | `engine-credits.html` |
| `WayfinchSetup.exe` | 1 | [windows/setup](../windows/setup) and the [Wayfinch icon](../windows/browser/wayfinch.ico) | MPL-2.0 | `wayfinch-license.txt` |
| `catalog.json` and nine notice files | 10 | Written by the Wayfinch build | MPL-2.0. Quoted texts keep their own | In each file |

From the next bundle on, `file-inventory.txt` gives each kit file its own entry with a SHA-256. Until then, [engine_files.tsv](../windows/engine_files.tsv) has a row for each traced engine file, naming its build target and the projects compiled or packed into it.

## Parts that people ask about

| Part | Finding |
| --- | --- |
| **Icons and wordmark** | The Wayfinch mark, palettes and icon are project artwork under [brand](../brand) and [windows/browser](../windows/browser). The wordmark is outlined Plus Jakarta Sans, whose OFL license ships as `plus-jakarta-sans-license.txt`. The repository doesn’t record who drew the mark. The owner should confirm that. |
| **Fonts** | `resources.pak` holds Inter, Manrope, Poppins and a cryptocurrency icon font (MIT). The credits print the OFL without the fonts’ copyright lines. The added notices take those lines from the shipped font files. Wayfinch’s pages and Setup bundle no fonts. |
| **Rust** | Each Wayfinch DLL has its own crate list, checked against names left in the DLL. The Wayfinch DLLs use Rust 1.100.1. The engine uses a separate Chromium build of Rust 1.102.0. |
| **SQLite** | Only `recall.dll` contains SQLite3 Multiple Ciphers 2.7.1 with SQLite 3.54.1. The engine has its own SQLite, which is in its credits. |
| **List data** | `blocking.dll` and `recall.dll` embed rules from the Public Suffix List (MPL-2.0) through `psl`. The engine embeds its own copy, also marked MPL-2.0, and its credits don’t mention the list. The credits name EasyList, but Brave’s notice says such lists arrive after installation. |
| **Setup** | It uses only the .NET Framework that Windows supplies. |
| **Widevine** | The build uses Google’s interface headers, but the bundle has no Widevine module. Whether the browser may download or offer it is a separate question for the owner. |

## What the credits page leaves out

The trace read the build graph and dependency log of a finished engine build and compared 370 project names with the page. It then checked the sources of anything missing. The notices are now in [windows/licenses](../windows/licenses).

| Project | In | Problem on the credits page |
| --- | --- | --- |
| Vulkan validation layer, with parallel-hashmap, Vulkan Memory Allocator and xxHash | `VkLayer_khronos_validation.dll` | No entry |
| Vulkan utility libraries | `VkLayer_khronos_validation.dll` | No entry |
| Vulkan mock driver | `VkICD_mock_icd.dll` | No entry |
| `ppv-lite86`, `rand_core` and `regex` | `chrome.dll` | No entry |
| `futures-retry` | `chrome.dll` | Entry without a license text |
| S2 CellId | `chrome.dll` | No entry, and its Apache `NOTICE` file is missing |
| DirectX Shader Compiler | `dxcompiler.dll` | Entry omits the project’s third-party notices |
| RenderDoc header | `dawn_native.dll` | No entry |
| OPAQUE sign-in module, 15 Rust crates | `resources.pak` | No entry for these crates |
| Catapult trace viewer, VS Code custom data | `resources.pak` | No entry |
| Rust standard library | 34 DLLs and `wayfinch.exe` | No entry. **Still open** |

`regex`, `ppv-lite86` and `rand_core` have entries of their own in the engine’s source, but the generated page drops them. Brave and Chromium may want to know. Nobody has contacted either project.

## Evidence for the owner

### Codecs and FFmpeg

- **Decoders.** The build’s configuration turns on H.264, AAC, MP3, FLAC, Vorbis, Opus and PCM in `ffmpeg.dll`. No HEVC decoder is compiled in. Brave adds one for Linux only.
- **Encoder.** OpenH264 is compiled from source into `media.dll` and `third_party_webrtc_overrides_webrtc_component.dll`. Cisco says it covers patent license fees [only for the binaries it distributes](https://www.openh264.org/faq.html).
- **License.** The DLL describes itself as “LGPL version 2.1 or later”, version `git-2026-10-02-bb6ce62622`. Its configuration has the GPL, version 3 and nonfree options off.
- **Linking.** Four shipped DLLs load `ffmpeg.dll` as a separate file. Its hash is in the signed package, so Setup rejects a package with a replaced copy. Whether a user can swap the file after installation, as the LGPL expects, has not been tested.
- **Source.** The engine checkout uses Chromium’s FFmpeg fork at `69fcec9338cdd9f1c48ee80851c2edbb337328b7`. Brave’s patches change two of its build files and six Linux configuration files.
- **Checklist.** The FFmpeg project publishes [its own compliance suggestions](https://ffmpeg.org/legal.html), including hosting the exact source beside the download.

### Microsoft files

All ten files are byte-identical to copies installed by Visual Studio Build Tools 18 or Windows SDK 10.0.28000. Both of Microsoft’s lists were read on December 31, 2026.

| File | Named in | Used by the preview |
| --- | --- | --- |
| `vcruntime140.dll` | [Visual Studio list](https://learn.microsoft.com/en-us/visualstudio/releases/2026/redistribution), `VC\Redist` | Almost every DLL, including all three Wayfinch DLLs |
| `vcruntime140_1.dll` | Visual Studio list, `VC\Redist` | 59 files |
| `msvcp140.dll` | Visual Studio list, `VC\Redist` | Only the next two files |
| `msvcp140_atomic_wait.dll`, `vccorlib140.dll` | Visual Studio list, `VC\Redist` | No file links to them |
| `msdia140.dll` | Visual Studio list, DIA SDK | Named inside `dbghelp.dll` and three engine DLLs |
| `dbghelp.dll` | [Windows SDK list](https://learn.microsoft.com/en-us/legal/windows-sdk/redist), Debugging Tools | Loaded on demand by five files |
| `symsrv.dll` | Windows SDK list, Debugging Tools | Named inside `dbghelp.dll`, `msdia140.dll` and `d3dcompiler_47.dll`. It downloads debugging symbols |
| `dbgcore.dll` | Windows SDK list, Debugging Tools | `dbghelp.dll` passes its crash-dump calls to it. Keep them together |
| `d3dcompiler_47.dll` | Windows SDK list, `Redist\D3D` | Named in three graphics DLLs |

**Candidates for removal:** `msvcp140.dll`, `msvcp140_atomic_wait.dll`, `vccorlib140.dll` and `symsrv.dll`. Nothing here proves the browser runs without them, so test it first.

The SDK license adds conditions to the lists. Distributors and end users must agree to terms that protect Microsoft’s code at least as much as the SDK agreement does. The files must also add to a program with significant functions of its own and stay unmodified. Setup shows no license terms today. The Visual Studio license needs the same reading.

### Brave names and artwork

- `wayfinch.exe` names Brave Software, Inc. as its company.
- `brave_100_percent.pak`, `brave_200_percent.pak`, `brave_resources.pak` and `resources.pak` hold Brave images and pages. The license on Brave’s code grants no trademark rights.
- [How much is Brave?](windows.md#how-much-is-brave) lists the names and services that remain.

### Source offer

The bundle’s `readme.txt` links to this repository, Brave Core and Chromium. It doesn’t give the exact engine revisions or link to the modified files as built. The hooks that change Brave and Chromium files are public in [windows](../windows). A recipient would still need the exact revisions and build recipe.

## How this was checked

1. Both ZIPs were unpacked into a separate folder, and every file matched its SHA-256 in the package manifest.
2. [engine_files.py](../windows/engine_files.py) followed each browser file through the engine’s build graph to the source compiled or packed into it.
3. Project names were compared with the 792 entries on the credits page inside the shipped `resources.pak`. License texts were compared separately.
4. The new notice command ran on both unpacked kits.

**What this doesn’t prove:**

- The preview’s own build output wasn’t among those available. The trace used a sibling output with 584 of 590 identical browser files. `chrome.dll`, `chrome_elf.dll`, `resources.pak`, `wayfinch.exe`, `wayfinch.dll` and the on-device model DLL differ or are absent there.
- Projects used only through header files are mostly untraced. RenderDoc and xxHash were found by hand.
- A matching name on the credits page doesn’t prove that its text is right or complete.
- Images and sounds were not traced one by one to their authors.
- No bundle has been built with the new notices yet.

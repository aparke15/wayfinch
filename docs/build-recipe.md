# Windows build recipe

This recipe rebuilds the Windows preview from public sources. On December 31, 2026 we followed it in a new folder with a fresh engine checkout and compared the result with the shipped 0.1.0.3 package.

**The rebuild matches.** Of the 590 browser files in the package, 584 are byte-identical and the other six differ only because the folders have different names. [Every difference](#differences-from-the-preview) is listed below. The three Rust DLLs are byte-identical.

**Only the historical preview needs [the patch](#the-patch).** For a current build, use the working tree's sources directly. The [toolbar generator](../windows/toolbar_art.py) now creates a `std::array` that works with Chromium's buffer checks.

For an optimized x64 build of the current sources, follow the [non-component build and verification steps](optimized-build.md). Those steps use a separate engine output and preserve the preview identity.

## What the preview is

The preview was not the output of one complete build. An earlier engine build was finished first. A local script then compiled 68 files with Wayfinch's changes, relinked the DLLs that use them, and copied the results over a staged browser. `chrome.dll` is the only engine file whose code changed in that last step. Four other files came from earlier partial builds of the same kind.

| Package file | Where it came from |
| --- | --- |
| 584 browser files | Unchanged from the earlier engine build |
| `chrome.dll`, `chrome_elf.dll`, `wayfinch.exe`, the on-device model DLL | Relinked by local scripts |
| `resources.pak` | Repacked by a local script after one Settings script changed |
| `wayfinch.dll`, `blocking.dll`, `recall.dll` | Built from this repository with Cargo |

The older engine tree also had uncommitted hooks from an unrelated experiment. They are in its own build output, but the preview's `chrome.dll` was relinked without them. We compared all 3,449 files that Brave's patches, its branding step or local edits touch in either tree. The clean tree differs only in Wayfinch's hooks, in branding files that the build script rewrites for each channel, and in the missing experiment. One local edit to a symbol script affects release builds only.

## Revisions

| Source | Revision |
| --- | --- |
| Wayfinch | `7e9d09d071f099aa7e04626e7bf3b724f1cddf13`. The C++, Rust and web files in the preview's own snapshot match it. |
| Brave Core | [`v1.104.24`](https://github.com/brave/brave-core/tree/v1.104.24), commit `15d44e3740adcdc6ebbc71a2186b5e576e50e42f` |
| Chromium | `160.0.8195.60`, commit `c63758ea9983d2ff472db32bdb71892d3cae06c5` |
| `depot_tools` | `5155865cca5e79641f6f1c731279a428e2aa1b63`. Brave does not pin this. The preview used `f16280dcfa3b87960a46ddd57f019f0f6a66c683`. |

Brave's own patches and dependency lists fix everything else in the engine checkout. [`engine.py`](../windows/engine.py) checks these commits. Wayfinch's engine changes are the hooks that [`prepare.py`](../windows/prepare.py) applies. It changed 53 files.

Use `7e9d09d0` to reproduce the preview. Later commits change Recall, so they give different DLL hashes and a different `chrome.dll`.

## Tools

You supply the first group. The engine checkout downloads the second.

| Tool | Version used |
| --- | --- |
| Windows | 11 x64 |
| Visual Studio Build Tools 2026 | 18.13.12514.329, MSVC 14.52.37025, with ATL and MFC |
| Windows SDK | 10.0.28000.0 with Debugging Tools |
| Git | 2.49.0 |
| Python | 3.11.9, with [the release requirements](../windows/requirements-release.txt) |
| Node.js | 26.15.0. Brave needs 26.13.1 or a later 26. |
| pnpm | 11.29.1. Brave needs 11.28.11 or later. |
| Rust, for the three Wayfinch DLLs | 1.100.1 (`20ddd0171`), x64 MSVC |
| .NET Framework compiler, for Setup | 14.8.10001.0, part of Windows |
| *Downloaded:* Clang | `llvmorg-24-init-22876-g87a9299d-2` |
| *Downloaded:* Rust for the engine | 1.102.0 (`b8794ab3b96c`) |
| *Downloaded:* GN and Siso | 2660 (`265bd2c1415c`) and 1.6.11 |

An older `pnpm` anywhere earlier on `PATH` makes a late step of the engine sync fail with `Unknown option: 'yes'`. The script checks for this first.

The PC had 24 cores (32 threads), 128 GB of memory and an NVMe drive. Fetching took 14 minutes. The build took 2 hours 5 minutes at 16 jobs while other work ran. Allow at least 200 GB, which is an estimate.

## Steps

Choose a short folder outside your home folder, because one engine file records the path. These commands use `D:\wf`. Put Node.js 26 and pnpm 11 first on `PATH`.

1. Get the preview's source, then add the script and patch from `main`.

   ```powershell
   git clone https://github.com/aparke15/wayfinch.git D:\wayfinch
   cd D:\wayfinch
   git worktree add D:\wayfinch-preview 7e9d09d0
   Copy-Item windows\engine.py, windows\engine-clean-build.patch D:\wayfinch-preview\windows
   cd D:\wayfinch-preview
   git apply windows\engine-clean-build.patch
   python -m pip install -r windows\requirements-release.txt
   ```

2. Build the Rust DLLs. The engine embeds their hashes, so they come first. Compare `target\release-kit\catalog.json` with [the hashes below](#hashes).

   ```powershell
   python windows\packages.py --kit target\release-kit build blocking recall
   ```

3. Fetch the engine. The folder must not contain an earlier checkout.

   ```powershell
   python windows\engine.py fetch D:\wf
   ```

4. Build it. Lower `--jobs` if you need the PC for something else. After a failure, run the same command again to continue.

   ```powershell
   python windows\engine.py build D:\wf --kit target\release-kit --jobs 16
   ```

5. Stage the browser and compare it with a shipped package.

   ```powershell
   python windows\packages.py --kit target\release-kit stage D:\wf\src\out\Wayfinch
   python windows\engine.py compare path\to\0.1.0.3\Wayfinch.wfu target\release-kit
   ```

6. [Create a key and build the bundle](distribution.md#build-a-bundle) if you need an installer. A new key makes a package that existing installations refuse.

The build script runs Brave's `Component` configuration with the `development` channel. It adds `symbol_level=0`, `blink_symbol_level=0` and `v8_symbol_level=0`, then imports the [lean preset](../windows/browser/lean.gni). The preview passed the same feature switches on the command line instead. The target is `wayfinch`. The preparation step follows Brave's branding step, and the script confirms afterwards that every hook is still in place.

### The patch

[`engine-clean-build.patch`](../windows/engine-clean-build.patch) marks five array lookups in `toolbar_theme.cc` as reviewed. Chromium treats unchecked array access as an error in its own source tree. The preview's script compiled Wayfinch's files from a folder outside that tree, where the check cannot run. Its compile log says so: `[unsafe-buffers] file '…/toolbar_theme.cc' bad test`.

The patch keeps the old generated code for the byte comparison. Apply it only to the `7e9d09d0` checkout in step 1. Current builds use `std::to_array` to infer the number of palettes and retain the Saffron fallback. All five lookups compile without `UNSAFE_BUFFERS`.

## Differences from the preview

| File | Difference | Cause |
| --- | --- | --- |
| `wayfinch.exe`, `chrome_elf.dll` | Link time, checksum or debug ID | Differs with each link folder |
| `chrome.dll` | Source file names in messages, and addresses that moved with them | The preview's script compiled some files from its own folder. All 477,056 functions have the same addresses and sizes. Every differing code byte belongs to an address that moved by 1 to 320 bytes. |
| On-device model DLL | Five source file names, and addresses that moved with them | The preview recorded full paths of its engine folder. The rebuild records relative paths. All 5,162 functions have the same addresses and sizes. |
| `brave_resources.pak` | 36 scripts | They contain the output folder's name, in source maps, comments and CSS names derived from paths. With those removed, all 36 are identical. |
| `resources.pak` | Two resources | One WebAssembly file contains the engine folder's path 12 times. The other resource names that file by its hash. We did not compare the WebAssembly instructions one by one. |
| 268 language files | Only in the rebuild | The preview was staged with English alone. The documented `stage` command copies every language, about 84 MB unpacked. All 272 files, including English, match the earlier engine build. |

The rebuilt browser also runs. It passed the feature page, sandbox and About checks in [`test-browser.mjs`](../windows/test-browser.mjs), in new test profiles. The other browser checks were not run on it.

The bundle ZIP grows from 583 MB to 604 MB with the extra languages. Setup, the package signature and the ZIP also change with each build:

- **Setup.** We compiled it from the merged source with the public key found in each shipped copy. Both versions matched the shipped files byte for byte after blanking the compiler's timestamp and module ID. Setup was built from slightly newer files than the browser. `7e9d09d0` has those newer files.
- **Package and ZIP.** They contain Setup and a signature from a private key. We used a throwaway key, so these hashes can never match. The rebuilt package passed Setup's `--verify`.

## Hashes

All values are SHA-256.

| Shipped file | 0.1.0.3, both features | 0.1.0.2, core only |
| --- | --- | --- |
| `Wayfinch-Windows-x64.zip` | `cae09ebe9cdde696eef79141b37cfc28dd44b058be262451bff584c11fe678bb` | `320f33498197ffc7e66b718e6d27ba3e50c6dd82d2ea69c6902d39bdee3b93b9` |
| `Wayfinch.wfu` | `663c6cc422b7cddee0414d9ca4f45a9a1425e7dd3a812e6fd1a8532ee3610d4c` | `2233ff433d416477ec2613d5851d0957e0f9f51e53ef0f97120cdff01160d039` |
| `WayfinchSetup.exe` | `f24ff4e2113e58fc3d09839a9d1934ed22acecbde2fd96a0264936a9fd158ffe` | `49107eb2a6bc7373ad026699fbf4766e1760cc9b5c7d84db5ad8037e53030e72` |
| `chrome.dll` | `23ba8ab867dcb182a3fecb3a1f47bb14809f00a1dd678e6720e2469ba533640c` | `50bcd17c4122003c0239b6597625ca524faecf957ed85c2ff20dcb3217ce53d8` |

The two packages share every other browser file.

| Rust DLL | Shipped and rebuilt |
| --- | --- |
| `wayfinch.dll` | `49db8686f414487dbf70dbca27acbabd996d2ef87c7a7bae8612835ccc7ede83` |
| `blocking.dll` | `504b87aca9e8072c81733e7d049196946306f420f1643a654990660a6e2c276b` |
| `recall.dll` | `074b1f448e5f7d5b36cc00dbe697bf855358e8412b5f8c71f438c97060093a97` |

| Browser file | Shipped in 0.1.0.3 | Rebuilt |
| --- | --- | --- |
| `wayfinch.exe` | `7824d92c5cc6892e0c8cf1e4f0ca4d7e7c8d979a864523f220182d704af3aa11` | `2cb638d02fbe392055219f1f2838ac6bb59158c0ceb27e59e40801910b5df899` |
| `chrome.dll` | `23ba8ab867dcb182a3fecb3a1f47bb14809f00a1dd678e6720e2469ba533640c` | `7ac76c6f34a37cf6d2b2ab0d09619c418ca9e6f50749eac6f66cbdbbbf3ac689` |
| `chrome_elf.dll` | `58fd5e1ce37e1e6a7b2d140bdd2b9ff4fae9536543d99daff77e0836d4a1b48d` | `34c8617c0da76caa348efc59b7b4e67f5aed8f1d0d7c16f321d64cced8f4cb3b` |
| `services_on_device_model_ml_ml_no_internal.dll` | `2e4fcdffc4080458dfe1968ef79a7840deb854ce4aabd26a812c739f0e3e04da` | `097663fd87ae324d8a36e653896716b559b71cf201933d3273307facf93a0645` |
| `resources.pak` | `ba0752c07af42760e5d179bdf8ed5b4318aeaa4df26be07d6cfb944482eeb6e0` | `029d1460da7a6f7309911eab62487086c843eb841ac2951c83aede032aaa08c9` |
| `brave_resources.pak` | `ccb7890188f4a9c392e7c8c5e008e8f8049315b7836095378c77855c62230c4d` | `f5d2d49993f90297ff4f2f77c8e7ed2afc4d0640a1939898d3c8efbb12cc3955` |

## Limits

- **One PC.** The checkout and toolchain folders were new, but the PC, Visual Studio, Windows SDK and stable Rust were the ones that built the preview. A second PC has not tried this. pnpm also reused packages from a shared cache, which it checks against Brave's lockfile.
- **Two runs of one build.** The first run stopped on the error above after 59,877 steps. The second run applied the patch and continued.
- **The core-only host.** We rebuilt 0.1.0.3. The 0.1.0.2 `chrome.dll` contains different package hashes and was not rebuilt.
- **The `depot_tools` pin.** The recorded build got this commit because it was the newest that day. We added the pin afterwards and tested that step on its own.
- **Later sources.** The hashes above apply to the historical component build. The [optimized build](optimized-build.md) has its own runtime and checks.

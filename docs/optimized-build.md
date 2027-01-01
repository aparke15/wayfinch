# Optimized Windows build

This is the internal x64 build for [A2](windows-mvp-work.md). It links Chromium and Brave in non-component mode. Wayfinch’s base, request blocking and Recall remain separate DLLs. The browser can run with neither optional feature installed.

**Use a disposable profile.** This build is unsigned and shares the preview’s Windows identity. Launching the executable directly without a user data directory can open an existing preview profile. The checks below supply their own paths. Do not use this build to update an installation or register a second browser.

The [offline feature test](offline-features.md) uses this build mode to deliver the core and two optional files separately. Choose that recipe before compiling the browser if you want to try **Choose file…** in Features.

## Build

Use the [pinned engine and Windows toolchain](build-recipe.md#tools) and a current Wayfinch checkout. Use a new kit folder. The first command is only for a new engine root. Skip it when reusing a checkout prepared with the same recipe. Run one build at a time per root because both modes stage their hooks under `src\wayfinch`.

```powershell
python -B windows/engine.py fetch D:\wf
python -B windows/packages.py --kit target/optimized-kit build blocking recall
python -B windows/engine.py build D:\wf --kit target/optimized-kit --static --jobs 12
python -B windows/packages.py --kit target/optimized-kit stage D:\wf\src\out\WayfinchStatic --static
```

To build only the core, leave off `blocking recall`. To offer one feature, name only that feature. The kit freezes package hashes before the engine build. After changing a feature binary, rebuild the engine with its new kit and stage into a fresh directory. A different catalog file alone cannot authorize the new DLL.

| Setting | Component preview | Optimized test |
| --- | --- | --- |
| Brave configuration | `Component` | `Static` |
| Output in `src\out` | `Wayfinch` | `WayfinchStatic` |
| `is_component_build` | true | false |
| `wayfinch_static_build` | false | true |
| Windows identity | Wayfinch Development | Wayfinch Development |

Both modes apply [the same feature exclusions](../windows/browser/lean.gni), keep the credits page and omit debug symbols from the runtime. The optimized build turns off `is_debug`, `dcheck_always_on`, signing and the upstream updater. It uses the normal Chromium compiler checks. The [historical patch](build-recipe.md#the-patch) has no place in a current build.

The [browser process loads the Rust core](security.md#browser-only-libraries) for regular profiles. Importing it from the shared engine DLL also made sandboxed renderers try to load it and broke startup in the optimized configuration. Keep the core out of the renderer and preserve Chromium’s code integrity checks.

## What staging checks

[The staging code](../windows/static_runtime.py) checks the generated arguments, the two expected imports in `args.gn`, one version manifest, the Windows x64 headers and selected preview names in three binaries. [The package tool](../windows/packages.py) also checks that `wayfinch.exe` matches the built `chrome.exe` when both are present, and that the base DLL matches the chosen kit. Embedded strings help catch a misconfigured build. They cannot prove publisher identity or runtime behavior.

The file list covers the browser executable and libraries, Wayfinch base, graphics and C runtime support, ICU, V8 snapshots, the resource packs and four US English locale packs. The source for the list is the pinned `chrome/installer/mini_installer/chrome.release` and the runtime dependencies of `//chrome:chrome`. Review both when updating the engine.

Keep the following out of the browser folder.

- Compiler output, symbols, debugger support files, Vulkan mock drivers and validation layers.
- Other launchers, registration helpers, installers, services and upstream update tools. Installed apps, notifications and elevation still need separate review.
- `blocking.dll` and `recall.dll`. A kit offers them from `packages`. Installation copies only the chosen DLL into `browser\wayfinch-modules`. Turning the feature on loads it.

## Development hooks

[The build guard](../windows/browser/BUILD.gn) requires Windows x64, the development channel, `is_official_build = false` and `is_brave_origin_branded = false`. Brave’s `Release` configuration would compile out the current profile safeguards. Keep that guard until [B2 supplies a distinct channel identity](windows-identity.md#the-main-risk-for-b2).

| Hook | Behavior retained in the optimized build | Required for a separate channel |
| --- | --- | --- |
| [Profile paths](../windows/profile_paths.py) | Wayfinch profile and early startup paths, including `chrome_elf.dll` | Select both paths together and check isolation before launch |
| [Shell identity](../windows/shell_identity.py) | Executable name and taskbar group | Give each channel an independent app ID, shortcut and launch path |
| [Default browser](../windows/default_browser_identity.py) | Read-only default checks and Wayfinch’s ProgID | Match the channel’s registration and leave selection to Windows |
| [Stability](../windows/stability_identity.py) | Wayfinch’s clean exit backup | Give each channel its own registry key |
| [Product strings](../windows/product_strings.py) | Wayfinch names in browser text | Select the channel’s labels and retain upstream attribution |
| [Version resources](../windows/version_identity.py) and [icons](../windows/identity.py) | Preview metadata, titles, menu and development artwork | Generate the executable metadata and artwork from the same channel choice |
| [Registration checks](../windows/browser/distribution.cc), [Setup and Settings](windows-identity.md#where-the-preview-name-is-written) | Only recognize the exact preview installation | Share channel and package identity, test coexistence and uninstall ownership |
| [Browser hooks](../windows/prepare.py) and [runtime](../windows/browser/packages.cc) | Startup, toolbar, Settings, local package pins and opt-in behavior use the same code in both modes | Keep the browser interfaces and replace the offline kit source when delivery is ready |

## Check the runtime

Run these from the repository root with the two-package kit. The sandbox check uses the supplied folder’s actual access rules. The other checks make temporary copies. No desktop session or Recall recording is required.

```powershell
$app = 'target/optimized-kit/browser'
node windows/test-browser.mjs $app sandbox
node windows/test-browser.mjs $app identity
node windows/test-browser.mjs $app integrity
node windows/test-browser.mjs $app catalog base
node windows/test-browser.mjs $app catalog blocking
node windows/test-browser.mjs $app catalog recall
node windows/test-browser.mjs $app catalog
node windows/test-browser.mjs $app blocking
node windows/test-browser.mjs $app rules
```

Each catalog run checks which features can be installed, restarts the browser, then turns on and removes the selected features. It checks loaded module paths in the browser, the absence of all three Wayfinch DLLs in live renderers, the Settings summary, network behavior and the absence of a Recall key or database before first use. The integrity run tests a changed core file, a missing file and recovery with the original one. The [blocking check](request-blocking.md#browser-check) exercises requests in a local fixture.

The [rules check](request-blocking.md#editor-and-exception-check) uses two Features windows to exercise stale edits. It also tests saved exceptions, invalid lists and the privacy of the site picker.

With both packages available, the [Shields check](request-blocking.md#wayfinch-and-shields-together) exercises the interaction between the two filters using synthetic rules. It records the default offline behavior separately from its controlled test of local lists.

These checks do not cover Setup, channel coexistence, production signing, updater delivery, a clean machine without build tools, physical graphics hardware or active recording. The [release plan](windows-mvp-work.md) tracks those separately.

## Recorded run

The checks above passed on January 1, 2027 (UTC) on Windows 11 Pro x64, build 26300. The run used the pinned A1 engine checkout, a fresh `WayfinchStatic` output and 12 build jobs. After the first launch exposed the renderer import problem, the corrected targets were rebuilt incrementally. This was one machine and one development identity.

The final runtime contained **29 files totaling 470,876,844 bytes**. The 3,409,408-byte blocking DLL and 6,081,536-byte Recall DLL stayed outside it. All four catalog selections used this same engine. Printing to PDF worked and the network service ran in an AppContainer at first start, restart and private start. In a separate test, changing a byte of the core or removing it prevented both features from loading. Restoring the file brought back the saved choices.

The executable reported `Wayfinch Development`, version `160.1.104.0`, original filename `wayfinch.exe` and `IsDebug` set to `false`. Import inspection found no Wayfinch DLL in the engine’s import table. The local Windows copy of `dbghelp.dll` exported every required function, so the SDK copy stayed out of the kit.

| File | SHA-256 for this test run |
| --- | --- |
| `wayfinch.exe` | `151c5afd82c96d5c792005a7ebeecfe392ad437d72ba1dd3f23a3481a978e7cf` |
| `chrome.dll` | `529f4221ef6961224c5d91528a9db44be0c9a10a7f1ac3b775348bd2bd60c8a2` |
| `wayfinch.dll` | `49db8686f414487dbf70dbca27acbabd996d2ef87c7a7bae8612835ccc7ede83` |
| `blocking.dll` | `5cdb95055a44119e23049311da92808bac93a21b803a5265aa7f982253e10c37` |
| `recall.dll` | `0be50dae4ca6f9f826628517e2322cb8f0b19b84391f17b1687c1ae4efed30fa` |

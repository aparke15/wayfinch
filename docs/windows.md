# Windows development build

This unsigned x64 development build runs independently with its own profile. Use synthetic data. You can run it as a portable kit or build an [offline installer](distribution.md) for one Windows account. There is no public package repository, publisher signature, hosted update service or automatic update.

## How much is Brave?

Wayfinch builds its Windows browser from Brave Core and Chromium. The kit runs its own `wayfinch.exe` and needs no separate Brave installation. Windows groups its regular windows under **Wayfinch Development**, with a suffix for the profile when applicable.

- **Engine and browser infrastructure.** The plan for desktop and Android keeps Chromium’s rendering, JavaScript, networking, sandbox and tab infrastructure through Brave’s integration. The planned iPhone and iPad host uses WebKit.
- **What you see today.** Wayfinch supplies the regular and private New Tab pages, Quick setup, Settings, Features, About, toolbar shortcuts, window colors, tab markers, the window title, the app icon and menu entries. Dragging, grouping, address suggestions, site information, private browsing, advanced settings and much of the menu still use Brave and Chromium controls. Internal addresses use `brave://`. Each window uses the configured search provider for its mode.
- **Product name.** The [name hook](../windows/product_strings.py) covers 110 individually reviewed messages about this application, such as profile, startup and default browser text. They say Wayfinch in place of Brave. Text about Brave services, data recipients, engine updates, legal terms and engine versions keeps Brave’s name. Other inherited pages and messages can still say Brave.
- **Windows registry.** Wayfinch Development keeps its [clean exit marker](../windows/stability_identity.py) under `HKCU\Software\Wayfinch\Development\StabilityMetrics`. The engine still shares some startup and settings-integrity records with local Brave development builds under `HKCU\Software\BraveSoftware\Brave-Browser-Development`. Profiles with the same folder name can share a registry entry even when their browsing data lives in different folders. These entries are separate from Windows browser registration and default app choices.
- **What’s left.** Brave Shields and other inherited services operate separately from the [Wayfinch packages](modules.md). The [startup checks](#startup-connections) cover a limited development configuration. Release onboarding, regional search choice, successful protection updates, background traffic during normal use, branding, distribution rights and installer identity still need review.

## Try the staged browser

These steps use the portable kit. An [installed copy](distribution.md#portable-kit-or-installed-copy) has its own shortcuts and profile. From the repository root, run [the launcher](../windows/launch.cmd). It uses `target/wayfinch-kit/dev-profile` and honors session restore. Press **Ctrl+T** to see the new tab. Press **/** to focus its address and search field, or choose **Appearance** to change the [palette and mode](appearance.md). The page submits a search only when you ask.

```powershell
.\windows\launch.cmd
```

### Windows profiles and shortcuts

Keep using the launcher to open the same development profile as earlier builds. If you pinned an older kit’s `brave.exe`, remove that pin, start Wayfinch with the launcher and pin its running window from the Windows taskbar. The relaunch command carries the resolved user data directory and profile. If a window was already open when you added a second profile, reopen it to refresh the name Windows shows. Staging a kit does not register it with Windows. [Setup](distribution.md#change-shortcuts-or-the-browser-listing) can list an installed copy as a browser. The browser’s own pinning command and web-app shortcuts still use upstream integration. Use the Windows taskbar for development pins.

Starting `wayfinch.exe` directly without `--user-data-dir` uses `%LOCALAPPDATA%\Wayfinch\Development\User Data` in a normal desktop session. Direct launches do not migrate data from Brave. A managed Brave `UserDataDir` policy can override both the launcher and the default. On a managed device, check **Profile Path** at `brave://version/` before using any test data.

Keep custom kit and profile paths short if you pin Wayfinch to the taskbar. Our Windows test machine stored relaunch commands of up to 255 characters. A longer command can prevent a pin from reopening the correct profile. Setup’s normal shortcuts use the default data folder and omit that path from the command.

### Quick setup and startup

On a fresh profile, the first visible regular new tab offers **Quick setup** inline. Every step is optional. A longer flow with bookmark import is a [prototype](first-run.md).

- **Appearance** sets the palette and color mode.
- **Search engine** lists providers for regular windows. Select one and choose **Set as default** to save it. **Keep current** or **Esc** closes the list without a change. If the choice is managed or no other provider is available, setup says so. **More search settings** opens Browsing settings, which has the [private window choice](#private-windows) and a link to the full engine list.
- **Manage features**, just below setup, opens the [optional packages](#optional-features).

**Done** closes setup and returns focus to search. Opening or dismissing setup installs nothing, activates nothing and writes no Wayfinch setup preference. The search list is a shortcut to the regular default. It isn’t a regional choice screen and doesn’t record one as completed.

To return to setup, choose **Quick setup** above **Wayfinch features** in a regular window’s app menu, which opens it in a new tab. You can also press **Ctrl+T** and choose **Quick setup** on the page. Use either on an existing profile or if your first session ended in Settings or a private window. Setup never adds a startup tab. Background and restored tabs skip the automatic invitation. Explicit addresses, saved startup pages and session restore continue to follow the browser’s startup settings.

The older `brave://welcome/` address opens Quick setup on a regular new tab. In a private window it opens the private new tab without setup controls.

### Private windows

Choose **Private window** on a regular new tab, press **Ctrl+Shift+N** with the default keyboard shortcuts, or run `.\windows\launch.cmd private`. New Tab shows the assigned shortcut when space allows. It hides the action when the window cannot run the command. The [private new tab](../windows/private_tab/index.html) uses a fixed dark Iris palette, a separate search field and a reminder of what stays on the device. Text typed on a regular new tab stays there.

To choose a private search engine, open **Settings → Browsing → Search engine for private windows** in a regular window. Select a provider and choose **Set for private windows**. This applies to open and future private windows, independently of the regular default. **Cancel** discards the proposal. If Wayfinch cannot display the list, **More private search settings** opens the browser’s own dialog. When private browsing is disabled, both the choice and that shortcut are unavailable.

Private tabs have no access to Wayfinch Settings, Features or Recall. Wayfinch request rules apply only in regular windows. Brave Shields operates separately. Private windows share a temporary browsing session. Closing the last one clears its cookies and site data. Saved bookmarks and downloaded files remain. Private windows do not hide visits from websites or network operators.

### Toolbar and Settings

Click the finch on the toolbar or choose **Settings** from the app menu. Both open the same Settings tab in the current regular window. You can also use **Settings** on a new tab or the Features page, go to `brave://wayfinch-settings/`, or run `.\windows\launch.cmd settings`.

- **Appearance** chooses the palette and mode. **Color the tabs and toolbar** applies them to regular windows by default. Websites can follow that light or dark mode. Turn the switch off to keep the palette on Wayfinch pages and leave window colors to the browser. [Existing themes and accessibility settings](appearance.md) take priority.
- **Tabs and toolbar** lets you switch between horizontal and vertical tabs, show or hide the tab search button and choose how much space the address field uses. **Always show full URLs** keeps details such as `https://` and `www.` visible when the field is at rest. **Ctrl+L** selects the address for editing. The browser still formats the URL and supplies site information and security warnings. The vertical layout option appears only in supported windows.
- The same section controls Home, the bookmark button and the bookmarks bar. **On new tabs only** hides an empty bar until you have a bookmark, folder or visible saved tab group. **Always** keeps the bar visible even when empty.
- **Sidebar** and **Sidebar button** start hidden. You can show the sidebar permanently, open it on hover, or keep just a toolbar shortcut. Turn on **Features shortcut** to put a grid button beside the finch. Pinning it installs nothing. When space is tight the shortcut can disappear. The finch and the app menu remain available.
- **Browsing** controls startup, search and download prompts. To change the regular search engine, select a provider and choose **Set as default**, here or in [Quick setup](#quick-setup-and-startup). **More search settings** opens the full engine list and custom search options. **Edit startup pages** opens the existing editor and keeps your URL list intact. This development build skips the upstream first-run experience and has no regional choice screen.
- **Privacy** controls search suggestions in the regular address bar. Sending text to the search provider as you type is off by default in every region. Local suggestions still work. Use **Clear browsing data** or **Security** to open the browser’s detailed controls.
- **Site permissions** lets you choose **Ask first** or **Block** for camera, microphone, location, notifications, devices on the local network and apps on this computer. These are defaults for this profile. Existing site rules stay intact, and managed settings stay locked. Use **Site exceptions and more permissions** to review individual sites. Network choices appear only when the engine can enforce them.
- **Brave data collection** shows product analytics and usage reporting for all profiles in this user data directory. Both default to off. If either is on and editable, you can turn it off here. **More privacy settings** opens the engine’s own controls. These values report preferences. This build omits the periodic usage updater with `enable_brave_stats_updater = false`.
- **Features** shows what is active in this profile. **Advanced browser settings** in Settings or the regular app menu opens the full upstream page, also available at `brave://settings/`.
- **Help → About Wayfinch** shows the engine versions reported by the running build. An installed copy also shows its Wayfinch version. **Browser components** opens the engine’s data and update list. **Browser engine licenses** opens the generated notices when available. Those notices may include dependencies absent from this build. **Help → Brave engine info** retains the upstream build and update page. There are no automatic Wayfinch updates. In an installed copy, **Manage installation** opens Setup, where you can [update from a file](distribution.md#update), [change shortcuts and the browser listing](distribution.md#change-shortcuts-or-the-browser-listing), go back or uninstall. If Wayfinch is listed as a browser in Windows, **Open Windows Settings** takes you to the default browser choice.

A saved choice or managed policy takes precedence over a changed default. If you never set a value, the new default applies on upgrade. Profile controls follow the current profile in other open windows and after restart. Changing the palette preserves a mode set in another window, and changing the mode preserves the palette. Managed settings stay locked. Tabs, the address bar and Settings require no optional packages. A red dot on the finch and its accessible name indicate an active Recall recording.

New Tab, Settings and Features show a palette-matched finch in their tabs. Settings and Features also show **Wayfinch** beside the internal address until you begin editing. The inactive Shields button is hidden on these local pages, including the private new tab. It returns when you visit a website.

### Optional features

Choose **Manage features** on a new tab or in Settings, or **Wayfinch features** in the app menu. You can also enter **`brave://wayfinch/`** in this build or launch with `.\windows\launch.cmd features`.

Wayfinch works with nothing installed. Before you install a feature, open **What request blocking sees and keeps** or **What Recall sees and keeps** on its card. Each explains what the feature can see, what it stores, how to stop it and what stays after removal.

Installing and turning on are separate steps. Choose **Install** to add a feature, which stays off. The browser copies that one package from the adjacent `packages` folder into its installation directory and adds it to the current profile. A second profile can choose **Add to profile** without another copy. **Turn on** starts the service in this profile, including after a restart. **Turn off** unloads it for that profile. **Remove** stops it and clears the profile registration. Neither deletes your filter list or Recall data. A shared package stays available to other profiles.

The separate [offline feature test](offline-features.md) adds **Choose file…** for supported packages omitted from the download. It works with the same build’s verified files. The installed preview still uses the packages supplied by Setup.

If a previously enabled package is missing at startup, Features shows **Paused**. Choose **Restore file** when a verified copy is available, then **Resume** when you want the feature to run again. Recall resumes with recording off. Choosing **Turn off** instead clears the pause and keeps your data.

### Request blocking

Enter one network filter per line before turning it on. For example, `||ads.example^$script` blocks script requests to a fictional host. Choose **Check rules** to validate up to 128 KiB of local text without saving. A line number takes you to the problem. **Turn on** checks again before saving. Reload pages that were already open when you turned it on.

**Latest block in this profile** shows which rule stopped the last request and its type. Choose **Refresh** after reproducing a problem, or **Edit rules** to jump to the matching line. The current list keeps working while you edit. **Save changes** replaces it only after validation. The browser keeps no request history here.

To turn off your rules on one site, leave its tab open and choose **Choose an open site** in Features. Check the full origin, including any port, then choose **Turn off rules** beside it. Reload the site. **Remove exception** undoes that choice even when the feature is off. The filter list and exceptions stay as plain text in this profile across removal and reinstallation. Changes to these rules leave Shields alone.

Wayfinch’s optional package uses Brave’s [adblock-rust](https://github.com/brave/adblock-rust) library with its own local rule list.

The [request hook](../windows/browser/filter.cc) uses the browser’s top-frame origin. It checks eligible HTTP(S) subresources, subframes and each redirect they follow. Tests distinguish scripts, frames, beacons, link pings and fetch requests. It skips top-level documents, opaque or missing origins, WebSockets and private profiles. On an engine error the host passes the request along. A dedicated worker handles verdicts independently of Recall searches. See the [blocking scope](request-blocking.md).

### Recall

Turning on **Recall** lets you search an existing index. It creates no key or database by itself. To try a known result, build the fixture once and launch the separate sample profile.

```powershell
cargo build --locked -p wayfinch-ffi --features recall --example windows_recall
.\windows\launch.cmd sample
```

Add **Recall**, turn it on and search for **saffron**. The expected hit is **Balcony garden**. The sample command seeds a new directory once.

To record test pages, choose **Review recording**. Review both lists, confirm and choose **Start recording**. Starting removes existing entries that match the lists. Eligible pages need five continuous seconds in the foreground of a focused, unlocked, active desktop. Private windows, excluded sites, source view, form text and detected password pages are skipped. Read the [extraction limits](../windows/recall/README.md#limits) before using it.

The finch, new tab, Settings and Features show whether recording is active. To stop from any regular tab, open the app menu and choose **Stop Recall recording**. You can also stop from Features. Turning off or removing Recall and closing the last regular window for that profile end approval too. The next session needs a new review. The index is encrypted. Windows protects the key and saved lists with [DPAPI for the current account](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata). Keep the wrapped key with the index.

Open a result or, with recording stopped, confirm **Forget** on one result or **Clear Recall history** for the profile. These actions remove Recall entries and leave ordinary browsing history intact. They cannot guarantee physical erasure. See [recording and deletion](core.md#windows-recording) for details.

## Startup connections

Wayfinch leaves component updates and Safe Browsing enabled. In fresh headless Windows profiles with no Wayfinch packages installed, regular and private new tabs tried to reach `https://go-updater.brave.com/extensions`. We saw checks for eight components and a retry for six of them after about a minute.

- Chromium requested File Type Policies and CRLSet.
- Brave requested the Malicious Extension List, User Agent Exceptions, Query Filter, Local Data Updater, Ad Block List Catalog and Ad Block Resources Library.

In a 35-minute regular session we also saw a request to `safebrowsing.brave.com` for threat-list updates, followed by a retry. The first check normally starts after a delay of one to five minutes. The browser kept running throughout the test.

These are engine services, listed with proposed keep, replace and disable decisions in the [service register](services.md). Shields can check for updates even if you never install Wayfinch’s request blocking package. The component updater does not update Wayfinch itself. Wayfinch no longer starts the upstream new-tab artwork service on its own or supplies a default URL for experiment seeds. An explicit experiment server override still works.

The [network test](../windows/test-network.mjs) blocks DNS, rejects connections at a local proxy and compares the attempted requests and component IDs on first use and restart. This measures attempts with missing components. Successful downloads, follow-up requests and ordinary browsing still need separate testing. See the [connected measurements](background-traffic.md).

## Build from source

To rebuild the shipped preview with exact revisions and tools, follow the [build recipe](build-recipe.md). For a smaller runtime from current sources, use the [optimized Windows build](optimized-build.md).

Use Python 3.11 or later, stable Rust with the x64 MSVC target, the Windows SDK, C++ build tools and a prepared Brave checkout. The hooks target Brave Core 1.104.24 on Chromium 160.0.8195.60. Use a dedicated checkout and its normal x64 development component build environment. The preparation script checks insertion points before writing.

Those are source versions. By default, Brave’s tooling sets the patch number to 0 in local non-release builds, so About reports Brave Core 1.104.0 and Chromium 160.0.8195.60. The file properties of `brave.exe` show 160.1.104.0, which joins the Chromium major version to that Brave version. It is not a Chromium release number.

1. Build the Rust base and any packages you want to offer. Each is a separate Cargo invocation. With no package names the kit contains the base alone. A kit with both packages still starts the browser with neither installed.

   ```powershell
   python windows/packages.py build blocking recall
   ```

   The command sets its own Rust flags to [keep local paths out of Rust code](#before-distribution). If it stops because of yours, see [custom Rust flags](#custom-rust-flags).

2. Point `$src` at the Chromium source root containing `brave`. Check the hooks first. The second command stages `src/wayfinch` and updates the browser, preference, window, tabs, address bar, toolbar, startup and WebUI hooks and their dependencies. It also applies [menu, window-title and development icon changes](../windows/identity.py), including the icon path in Chromium’s `chrome/app/chrome_dll.rc`. It sets the development [shell identity](../windows/shell_identity.py), [version resource](../windows/version_identity.py) and [default profile paths](../windows/profile_paths.py). It renames the [reviewed product messages](../windows/product_strings.py) and leaves [browser registration and the default choice](../windows/default_browser_identity.py) to Setup and Windows. The search settings hook skips an upstream preference observer in builds without Web Discovery. It also turns the [network sandbox](security.md#network-sandbox) on by default. Rerun after changing browser sources, UI resources or the kit, and after Brave reapplies its patches, which can remove the hooks. Rebuild the Recall package if the extractor changes.

   ```powershell
   $src = "D:\brave-browser\src"
   python windows/prepare.py $src --check
   python windows/prepare.py $src
   ```

3. In the Brave build environment, use an x64 component output with `brave_channel = "development"`, `is_official_build = false` and `is_brave_origin_branded = false`. Add this line **after** the generated arguments import in that output’s `args.gn`.

   ```gn
   import("//wayfinch/lean.gni")
   ```

   The [lean preset](../windows/browser/lean.gni) generates the engine license notices, leaves out several Brave features and skips Chromium’s automatic startup of the local model service and its delayed hardware benchmark. Some shared model code and diagnostics remain in the engine. Browser protections and WebRTC stay available. Package selection is independent. Regenerate and build the [Wayfinch target](../windows/browser/BUILD.gn) explicitly. Substitute your output directory throughout.

   ```powershell
   Push-Location $src
   gn gen out/Component
   autoninja -C out/Component wayfinch
   Pop-Location
   ```

   This target depends on the Brave build and copies the completed Windows executable to `wayfinch.exe`. Building only the default `brave` target can leave this copy missing or stale. Staging rejects a mismatch with `chrome.exe` in the build output. The browser links the base import library, bundles the UI and embeds the allowed package sizes and hashes. Changing package bytes requires rebuilding the matching host.

4. From Wayfinch, stage a fresh local copy of the component runtime. Substitute the actual build directory. The tool refuses to overwrite an existing destination. Keep the browser folder and the optional `packages` folder side by side. The default launcher expects `target/wayfinch-kit/browser`.

   ```powershell
   python windows/packages.py stage "$src\out\Component"
   ```

Use a trusted directory on NTFS. Staging gives two [Windows sandbox capabilities](security.md#windows-runtime) read and execute access under `browser`. Keep profiles and private files outside that folder. Restage older raw runtime copies to get these permissions. A missing grant can cause the browser to exit when a sandboxed service starts.

For a second build alongside an existing kit, pass the same alternate directory to both scripts. For example, use `python windows/packages.py --kit target/core-kit build`, `python windows/prepare.py $src --kit target/core-kit`, rebuild the browser, then run `python windows/packages.py --kit target/core-kit stage "$src\out\Component"`. The default launcher keeps using the original kit.

The package builder stages all Cargo outputs before publishing. It restores the previous files on ordinary replacement errors and refuses to overwrite an unrecognized package. Keep a fresh kit for changes to package selection. The development tool does not update an existing browser installation. To install or update with Setup, [build a bundle](distribution.md#build-a-bundle).

The offline source is `packages/<id>.dll` beside the browser folder. Only `browser/wayfinch-modules/<id>.dll` can be loaded. A missing or altered package stays unavailable. Profile files live in the browser profile’s `Wayfinch` directory. They never supply executable paths. See the [loader trust assumptions](security.md#optional-packages).

For development, you can also install or remove a shared binary while the browser is closed. Removing one affects every profile using that copy. These commands check the current kit and leave profile settings and personal files intact.

```powershell
python windows/packages.py install target/wayfinch-kit/browser blocking
python windows/packages.py remove target/wayfinch-kit/browser blocking
```

### Custom Rust flags

The package build passes flags through `CARGO_ENCODED_RUSTFLAGS`, which makes Cargo ignore flags from every other source. It keeps any you set in `RUSTFLAGS` or `CARGO_ENCODED_RUSTFLAGS` and adds its own. It stops if it finds `rustflags` in a Cargo configuration file, `CARGO_BUILD_RUSTFLAGS` or a target-specific variable.

Move the flags you need to `RUSTFLAGS` for that PowerShell session. To build without them, set it to a single space. Windows PowerShell removes a variable set to an empty string, so the build would stop again.

```powershell
$env:RUSTFLAGS = " "
python windows/packages.py build blocking recall
Remove-Item Env:RUSTFLAGS
```

### Before distribution

This workflow produces a development kit. Staging it does not make it ready to share. [Windows distribution](distribution.md) covers packing a clean kit into an installer and [what a public release still needs](distribution.md#before-a-public-release). After building the packages, inventory the Rust crates and notices behind each DLL. The command works offline from Cargo’s cache.

```powershell
python windows/notices.py
```

Use the same sources, `Cargo.lock` and toolchain as the package build. The reports describe the current checkout and do not identify the DLLs already in a kit. Cargo’s unpacked crate files are not checked against the lockfile checksums, so use a clean Cargo cache for a release review.

- **Notices.** Resolve the [open gaps](notices.md#remaining-gaps), including Recall’s native code and the Rust standard library. Review the engine licenses separately. A staged kit has no Rust notices. The bundle command [generates them](notices.md#notices-for-a-kit) and adds them to the signed package.
- **Toolchain.** Record the exact Rust, MSVC and Windows SDK versions. The repository does not pin a Rust toolchain. Check which Microsoft runtime files you would ship and their terms.
- **Embedded paths.** The package build replaces the home, Cargo, Rust toolchain, checkout and `target` folder paths in Rust code with neutral names. This does not cover Recall’s C code or the browser engine. The [bundle command](distribution.md#3-build-the-zip) refuses files that contain your home folder path. Its search reads plain text and misses compressed content. Paths from other locations can remain, such as a separate engine checkout. Inspect the binaries and rebuild from a neutral location where needed. Do not patch finished DLLs, because the browser pins their hashes.

## Verification

The [performance benchmark](performance.md) is a separate run.

The full Python run below needs the [release requirements](../windows/requirements-release.txt). The [packaging tests](../windows/test_tools.py) need only Python. They check staging, changed or unknown files and repeated application of the browser hooks. The [notice tests](../windows/test_notices.py) also need the Rust toolchain and a filled Cargo cache. They cover the inventory’s parsing and output safeguards. The [window color tests](../windows/test_window_colors.py) check text and focus contrast in all eight palettes and both modes. The [build path tests](../windows/test_package_paths.py) check path replacement and custom flags. The [product name tests](../windows/test_product_strings.py) and [default browser tests](../windows/test_default_browser_identity.py) check those source hooks. Setup, signed packages and upgrades between bundles have [their own tests](distribution.md#4-test-it).

```powershell
python -m unittest discover -s windows -v
node --test windows/new_tab/new-tab.test.mjs windows/private_tab/private-tab.test.mjs windows/settings/settings.test.mjs windows/recall/extract.test.mjs
```

For the [browser test](../windows/test-browser.mjs), use the lean preset and a kit built with both packages, the fixture above, a current Node.js installation and an interactive Windows desktop. The test stages a disposable runtime and profiles, controls the browser through a private pipe, isolates DNS and uses loopback sites. Windows UI Automation checks the child process’s [tab layout, titles, address and page identity](../windows/test-tabs.mjs), toolbar, recording indicator and menu. [Window mode tests](../windows/test-theme.mjs) check a website, menu and bookmark colors, new windows, an explicit browser color scheme, Windows contrast mode and a window without vertical tab support. The suite also covers [Settings](../windows/test-settings.mjs), [advanced settings and custom startup](../windows/test-settings-advanced.mjs), [provider selection](../windows/test-search.mjs), [feature descriptions](../windows/test-feature-details.mjs), installation, DLL loading and unloading, tampering, requests and redirects, approval, revocation, search, deletion and restart.

[Windows shell checks](../windows/test-shell.ps1) inspect the test window’s taskbar identity and parse the relaunch command to check the executable, profile and switches. [Site permission checks](../windows/test-permissions.mjs) exercise managed values using Chromium’s in-memory policy simulator, unsupported settings, two windows, and site exceptions before and after a restart. [Audio checks](../windows/test-media.mjs) use a synthetic microphone and two loopback WebRTC peers to verify that blocking prevents capture and that a temporary grant carries audio. No physical device is needed.

[Quick setup checks](../windows/test-welcome.mjs) cover hidden tabs, reopening a closed tab, existing profiles, narrow windows and section links. They include the [regular search choice](../windows/test-setup-search.mjs) with keyboard use, cancellation and restart. The [regional search checks](../windows/test-regional-search.mjs) compare the list order and default for the US, France, Japan and Germany in the engine’s Settings and both pickers. In Germany they also choose engines, restart, check the completion record and test a shared keyword. The [search choice note](search-choice.md#verification) lists the results and the remaining gaps, including Windows policy. [Startup checks](../windows/test-startup.mjs) compare the complete set of tabs after clean exits, custom launches and restore. [Default checks](../windows/test-defaults.mjs) distinguish registered defaults from explicit choices across restarts and simulate the regional search override. [Private browsing checks](../windows/test-private.mjs) exercise the button, keyboard shortcut, disabled availability and `--incognito`. They verify search changes in a live private window and after restart, temporary site storage, accessibility and the absence of regular WebUI commands. The suite also checks a private window while regular request filtering is enabled.

```powershell
node windows/test-browser.mjs target/wayfinch-kit/browser
```

Append `active` to run the timed foreground and refusal cases on an active, unlocked desktop. Append `idle` on a desktop with at least two minutes of inactivity to test the idle refusal. The shorter default run skips these time-dependent checks.

Append `identity` to check [how a portable copy identifies itself](../windows/test-distribution-identity.mjs). About should show Wayfinch, credit Brave Core and Chromium, and hide the installed version and management controls. The engine’s default browser page should explain that installation is required. The check leaves Windows default apps alone.

Append `sandbox` to check the [network sandbox default](security.md#network-sandbox) in the supplied runtime. The test uses disposable profiles and never asks for the sandbox. It covers a first start, a restart of the same profile and a private first start. Each must load a loopback page, print a PDF in memory and report the network service as type `Network` with an AppContainer in the data behind `brave://sandbox/`.

```powershell
node windows/test-browser.mjs target/wayfinch-kit/browser sandbox
```

Kits built before this default was added fail with type `Unsandboxed`. Prepare the source again, rebuild and restage. On a current kit, check the [requirements](security.md#network-sandbox) before treating a failure as a regression. The full suite repeats the check on a freshly staged copy. A separate launch checks that the lean preset skips the local model benchmark.

Three additional checks run independently of live Recall tests. They use loopback pages and disposable copies with their own profiles.

```powershell
node windows/test-browser.mjs target/wayfinch-kit/browser startup
node windows/test-browser.mjs target/wayfinch-kit/browser recovery
node windows/test-browser.mjs target/wayfinch-kit/browser permissions
```

- `startup` tests first run, custom startup URLs, command-line navigation, clean session restore and private-window exclusion.
- `recovery` interrupts its own headless browser after the regular session has had time to save. It checks the journal, reopens the lost window with **Ctrl+Shift+T** and verifies its tabs, history and a plain-text form draft. A unique private test value must be absent from session files and later requests. Two profiles retain their own bookmarks, palette and startup page. Making one appearance file read-only exercises a failed save and retry. This is a write failure test. Exhausting a test volume and checking the desktop recovery dialog still require a separate lab run.
- `permissions` interrupts the disposable browser’s connected network service, verifies the replacement and the next launch are sandboxed, then exercises permission defaults, managed settings, site exceptions, microphone denial and synthetic WebRTC audio. It never opens a physical microphone.

Append `network` for an extended [startup check](#startup-connections). It uses separate profiles for regular and private windows and checks each on first launch and restart. Each sample lasts at least 75 seconds. The first regular launch waits up to 320 seconds in total for the Safe Browsing list request. The full browser suite uses shorter samples. Temporary logs are removed when the test finishes.

The [daily-use pack](daily-use-tests.md) covers bookmarks, files, media, calls, permissions and sign-in with a local fixture site.

To check a kit with any selection of packages, including a base-only build, run `node windows/test-browser.mjs target/wayfinch-kit/browser catalog`. This mode checks Quick setup, the offered packages, live status in Settings, [loaded DLL paths](../windows/test-modules.ps1) and request behavior without the sample fixture. It restarts after installation to verify that packages stay off until you turn them on and that Recall has created neither a key nor a database.

Append `base`, `blocking` or `recall` after `catalog` to offer just that selection in a disposable copy. The original kit stays intact. The separate [blocking check](request-blocking.md#browser-check) exercises the first page after restart and counts decisions on redirects. Use `rules` for the [editor and site exceptions](request-blocking.md#editor-and-exception-check).

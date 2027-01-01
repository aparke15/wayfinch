# Windows distribution

Wayfinch Development can be packed into a ZIP that installs for one Windows account and works offline. **This is a developer preview for synthetic data.** Setup has no publisher signature, there is no public download and nothing updates itself. See [what a release still needs](#before-a-public-release).

## Install

You need 64-bit Windows and .NET Framework 4.8, which Windows 11 includes. Run Setup from your normal account. It refuses to run elevated.

1. Extract the whole ZIP to a folder. Keep `WayfinchSetup.exe` and `Wayfinch.wfu` together.
2. Open `WayfinchSetup.exe`. Windows may warn about it because it is unsigned. Continue only if you trust the person who gave it to you.
3. Choose your shortcuts and whether to list Wayfinch as a browser in Windows, then choose **Install**. The Start menu entries and browser listing are selected at first. The desktop shortcut is not.

Setup checks the package against the development key built into that copy of Setup. This confirms that the package matches the key. It does not identify a publisher or vouch for Setup itself.

The browser goes in `%LOCALAPPDATA%\Programs\Wayfinch Development`. Setup remembers your shortcut and listing choices for updates. You can [change them later](#change-shortcuts-or-the-browser-listing).

## Add features

You always get the base browser. A ZIP can also carry request blocking, Recall or both for offline use. Setup shows which ones are included. They start uninstalled and off.

Open **Manage features** on a new tab to read what a feature sees and keeps, then install it. Turning it on is a [separate step for each profile](windows.md#optional-features). Setup keeps installed features across updates. If a version lacks a feature whose shared file is installed, Setup stops before switching.

### Remove a feature

Use **Manage features → Remove** in each profile that no longer needs it. Other profiles can still use the shared file. If you want to switch to a version without that feature, remove its shared file too.

1. Remove the feature in every profile that uses it. Open **Settings → About → Manage installation**, then close all browser windows.
2. Under **Shared feature files**, choose **Review…** and select the feature to remove. Confirm the removal.

This removes the active file for all profiles. Your data and the offline package stay on disk. If you left the feature enabled in a profile, it may start again there when someone reinstalls it. Setup hides this section when there are no shared files.

## Change shortcuts or the browser listing

You can leave Wayfinch open for this.

1. Open **Settings → About → Manage installation** in Wayfinch. If you kept the Start menu entries, **Manage Wayfinch Development** opens the same window.
2. Next to **Shortcuts and browser listing**, choose **Change…**.
3. Pick what you want and choose **Save**. Nothing changes before that.

Your profile, features and saved earlier version stay as they are. If Wayfinch is your default browser, Setup warns you before removing it from the Windows list and offers to open Default apps so you can pick another browser first.

Clearing the Start menu choice also removes the **Manage Wayfinch Development** shortcut. Setup remains available from **Settings → About** and `WayfinchSetup.exe` in the install folder.

If a folder in the installation path is literally named after a Windows environment variable such as `%TEMP%`, Setup uses a generic shortcut icon. The shortcut still opens Wayfinch in that folder.

## Choose your default browser

Installing never changes your default. If you listed Wayfinch in Windows, open **Settings → About** in Wayfinch and choose **Open Windows Settings**. Setup has the same shortcut as **Open Default apps**. If you left Wayfinch off the list, [add it](#change-shortcuts-or-the-browser-listing) first. Make the choice in Windows.

Wayfinch uses the [documented Windows link to Default apps](https://learn.microsoft.com/en-us/windows/apps/develop/launch/launch-default-apps-settings). Windows versions that don't support opening an app's own page show the general one.

## Update

Use the Setup you already installed. You don't need to run the unsigned `WayfinchSetup.exe` from a newer ZIP.

1. Get the newer `Wayfinch.wfu`. If it came in a ZIP, extract it first.
2. In Wayfinch, open **Settings → About** and choose **Manage installation**. You can also open **Manage Wayfinch Development** from the Start menu.
3. Close every Wayfinch window. Setup won't close them for you.
4. Under **Update from a file**, select **Choose package…** and pick the new `.wfu`. Review the version and choose **Update**.

The package needs a higher build number and a signature from the same key as your installed copy. Setup never checks online. After updating, **Settings → About** shows the new version.

Each `.wfu` from the build command also carries a signed copy of its own Setup. Updating installs it for next time, so you don't need a separate Setup download. If the installed Setup file was changed or replaced, the update stops and leaves that file alone. The message explains how to continue.

If an update is interrupted, open Setup again. It finishes the cleanup if the new version was already in place. Otherwise it restores the version you had.

## Go back

Setup keeps one earlier version after an update. Close Wayfinch, open **Manage installation** and choose **Go back…**. Setup checks the saved copy's signature and files before switching, then keeps the version you left so you can return to it. The newer Setup stays installed when the browser goes back.

Going back also undoes browser fixes from the newer version. Your profile is not rolled back, and an older browser may not understand everything a newer one saved. Copy the profile folder first if it matters.

An older `.wfu` is refused as an update, even after you go back.

## Your profile

The installed browser normally keeps bookmarks, history, settings and feature data in this folder, separate from the program files.

```text
%LOCALAPPDATA%\Wayfinch\Development\User Data
```

Setup does not move, change or delete it when installing, updating, going back or uninstalling. A managed `UserDataDir` policy can put the profile elsewhere. Check **Profile Path** at `brave://version/` if you are unsure.

## Uninstall

Close Wayfinch. In Windows Settings, open **Apps → Installed apps** and uninstall **Wayfinch Development**. **Manage installation** also has an **Uninstall…** button.

This removes the browser, the saved earlier version, installed feature packages, and the shortcuts and Windows entries Setup created. Your profile stays, and a later install uses it again. Delete the profile folder yourself if you no longer want the data. Setup leaves the browser’s [startup and settings records](windows.md#how-much-is-brave) alone.

If uninstalling is interrupted, open Setup again. It either restores the installation so you can start over or offers **Finish uninstalling**. If Wayfinch is gone from Installed apps, run `WayfinchSetup.exe` from the install folder. If that file is gone too, use the one from the extracted ZIP.

## Portable kit or installed copy

| | Development kit | Installed copy |
| --- | --- | --- |
| **Start** | `.\windows\launch.cmd` from the repository | Start menu, desktop shortcut or Setup |
| **Program files** | `target/wayfinch-kit/browser` | `%LOCALAPPDATA%\Programs\Wayfinch Development` |
| **Profile** | `target/wayfinch-kit/dev-profile` | `%LOCALAPPDATA%\Wayfinch\Development\User Data` |
| **Updates** | Rebuild and stage a fresh kit | Choose a newer `.wfu` in Setup |
| **Earlier version** | Keep the old kit yourself | One saved by Setup |
| **Windows integration** | None added by staging | Shortcuts, browser listing and uninstall entry |

Setup does not import the kit's profile. Starting a kit's `wayfinch.exe` directly, without the launcher, uses the same default profile folder as an installed copy.

## Build a bundle

You need Windows with .NET Framework 4.8, Python 3.11 or later and everything in [Build from source](windows.md#build-from-source). The notices step also needs Python's `brotli` module or a `brotli` command on `PATH`. Run these commands from the repository root.

```powershell
python -m pip install -r windows/requirements-release.txt
```

### 1. Create a signing key once

```powershell
python windows/distribute.py key --key target/signing/development.key
```

The build reads the key from the ignored `target` folder, outside any kit. Windows protects it for your account, so a copy of the file won't open under another one. **Back up the protected key before running `cargo clean`.** That command removes `target/signing` along with the other build output. Keep the backup private. If you lose the key, existing installations cannot accept your next update.

### 2. Stage a clean kit

Use a new kit folder for each release. Packaging refuses a kit that contains a profile, installed features or unknown files, which rules out one you have used with the launcher. Name the features to include, or none for a base-only bundle. If the first command stops because of your Rust flags, see [custom Rust flags](windows.md#custom-rust-flags).

```powershell
$src = "D:\brave-browser\src"
python windows/packages.py --kit target/release-kit build blocking recall
python windows/prepare.py $src --kit target/release-kit
```

Rebuild the `wayfinch` target as described in [Build from source](windows.md#build-from-source), then stage it.

```powershell
python windows/packages.py --kit target/release-kit stage "$src\out\Component"
```

### 3. Build the ZIP

```powershell
python windows/distribute.py build --kit target/release-kit --key target/signing/development.key --build 1 --version 0.1.0.1 --output dist/0.1.0.1
```

Increase `--build` for every release, because Setup uses it to order updates. The version is the four-part number people see. The output folder must be new and inside `target`, `dist` or `artifacts`.

| File | Purpose |
| --- | --- |
| `Wayfinch-Windows-x64.zip` | The bundle to extract, containing the next three files |
| `WayfinchSetup.exe` | Setup, with the public key compiled in |
| `Wayfinch.wfu` | The signed package with the browser, optional features, notices and a copy of the same Setup |
| `Start Here.txt` | Short instructions with the version and build |
| `Wayfinch-Windows-x64.zip.sha256` | A checksum for spotting a damaged download |

The ZIP has the same name in every release, so keep each output folder. The command generates the [notices for that kit](notices.md#notices-for-a-kit) and installs or publishes nothing. Use the checkout and Rust toolchain that built the kit. The .NET Framework compiler stamps each Setup build, so repeated builds are not byte-for-byte identical.

The build stops if it finds your home folder path in Setup, the notices or any packaged file. It also refuses the checkout path in Setup, the notices and Wayfinch's own DLLs. If an engine file causes the refusal, rebuild the engine from a location outside your home folder. [Other build paths](windows.md#before-distribution) can remain.

To check a package without installing it, run its Setup with `--verify`. An exit code of 0 means the signature and every listed file match.

```powershell
.\dist\0.1.0.1\WayfinchSetup.exe --verify .\dist\0.1.0.1\Wayfinch.wfu | Out-Host
$LASTEXITCODE
```

### 4. Test it

```powershell
python -m unittest discover -s windows -p "test_distri*.py"
python -m unittest discover -s windows -p test_release_package.py
python windows/test-setup.py
python windows/test-distribution.py
python windows/test-distribution.py --real-kit target/release-kit
```

The [Setup tests](../windows/test-setup.py) compile and run each suite in [windows/setup/tests](../windows/setup/tests) with keys made for that run. They cover package checks, interrupted operations, Windows entries and the Setup window, which opens on a hidden desktop. Files stay under `target/setup-tests`. Add `--only DeploymentTests` to run one suite, or `--keep` to keep the files and window screenshots.

The [lifecycle test](../windows/test-distribution.py) compiles the setup code with a throwaway key and a fake Windows shell. It installs, updates, goes back and uninstalls inside a disposable folder under `target`. With `--real-kit` it also packs that kit and starts its browser, which needs Node.js. Add `--no-browser` to skip starting it.

Once you have two finished bundles signed with the same key, test the upgrade between them. Pass the older output folder or ZIP first.

```powershell
python windows/test-release-upgrade.py dist/0.1.0.1 dist/0.1.0.2
python windows/test-release-upgrade.py dist/0.1.0.1 dist/0.1.0.2 --browser
```

The [upgrade test](../windows/test-release-upgrade.py) checks both signatures and runs each shipped Setup only with `--verify`. A separate test program, built from this checkout's Setup code, then installs, updates, changes shortcuts and the browser listing, goes back, returns and uninstalls. It checks that the newer Setup stays after going back. This happens under `target/dist-release-upgrade` with a fake Windows shell. The second command also starts the browser with a disposable profile and needs Node.js. Add `--keep` to stop with the newer version in place and keep the files.

None of these tests cover real shortcuts, Windows registration or the default browser choice. Try those on a clean test computer.

## Before a public release

- **Signing.** Replace the development key with a protected release key and sign Setup, the `wayfinch.exe` launcher and the other browser files with a recognized publisher certificate. See [signing and hosting](signing-and-hosting.md) for the options.
- **Updates.** Build a hosted update service with authenticated metadata. The [update policy](update-policy.md) proposes the rules.
- **Key rotation.** Design a way to replace the update key. The build command requires the Setup in each package to trust the key that signed it, so updates can't move people to a new key.
- **Distribution rights and notices.** Get a licensing review of everything in the bundle. Resolve the [open gaps](notices.md#remaining-gaps) and read the bundle's `release-check.txt`. Generated notices are not legal clearance. The [rights inventory](rights-inventory.md) has the evidence.
- **Privacy.** Review the files that `release-check.txt` lists for build paths. The build command [refuses only certain paths](#3-build-the-zip).
- **Identity.** Give the beta its own [names, profile folder and registry keys](windows-identity.md) before it can run beside the preview.
- **Brave names and services.** Review the [remaining Brave names, pages and services](windows.md#how-much-is-brave) and the rights to use the branding.
- **Engine build.** The preview uses a development component build. The [optimized x64 build](optimized-build.md) retains the preview identity and is for internal tests. An official engine build would bypass the profile, product name and default browser hooks. Complete [channel separation](windows-identity.md#the-main-risk-for-b2) before distribution.
- **Testing.** Exercise install, update, going back and uninstall on clean Windows accounts with each feature combination. Finish the independent review and the other checks in the [roadmap](roadmap.md#phase-2--windows-under-development).

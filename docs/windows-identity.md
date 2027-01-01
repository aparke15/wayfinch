# Windows identity · Preview, beta and Brave

**Status: proposal.** The preview column describes today’s code. Every beta value waits for the owner to [confirm it](#decisions-for-the-owner). Nothing here changes a shipped build. Assignment B2 implements it.

The beta is a second application, installed beside the preview and beside Brave. It gets its own names, program folder, profile folder, registry keys and update identity. It never opens, moves or changes another application’s profile.

The values live in [identity_channels.json](../windows/identity_channels.json). The tables below are generated from it, and a [test](../windows/test_identity_channels.py) compares the preview column with the shipped source.

## The main risk for B2

Today’s identity hooks compile only when `OFFICIAL_BUILD` is **not** defined. In an official build they fall back to upstream code, where the default profile folder is `%LOCALAPPDATA%\BraveSoftware\Brave-Browser\User Data`. An official Wayfinch build with the current hooks would open the person’s real Brave profile. The [build file](../windows/browser/BUILD.gn) refuses that configuration for both the component preview and the [optimized x64 build](optimized-build.md). Both still use the same preview identity. B2 must separate the channels before any beta is installed.

1. Select identity with one explicit build argument, for example `wayfinch_channel = "beta"`. Never infer it from `is_official_build`.
2. Fail the build if the argument is missing or if any identity hook would compile its upstream branch.
3. Read the values from the table, so the browser, Setup and packaging cannot disagree. The [listed files](#where-the-preview-name-is-written) hold separate copies now.

## Names and identifiers

**Must differ** means the beta value has to differ from every other channel. **Shared** means the same value is safe, for the reason in the notes. A dagger (†) marks a preview value inherited from Brave’s development build. A dash means there is no such value or it was not checked. **Removed by** describes the beta.

### Names

<!-- table: names -->

| Row | Preview today | Beta proposal | Brave release | Must differ | Removed by |
| --- | --- | --- | --- | --- | --- |
| `product_id` | `Wayfinch.Development` | `Wayfinch.Beta` | — | Yes | none |
| `display_name` | `Wayfinch Development` | `Wayfinch Beta` | `Brave` | Yes | none |
| `spoken_name` | `Wayfinch` | `Wayfinch` | `Brave` | Shared | none |
| `executable` | `wayfinch.exe` | `wayfinch.exe` | `brave.exe` | Shared | Setup |
| `file_description` | `Wayfinch` | `Wayfinch Beta` | `Brave Browser` | Yes | none |
| `version_product_name` | `Wayfinch Development` | `Wayfinch Beta` | `Brave Browser` | Yes | none |
| `version_internal_name` | `wayfinch_exe` | `wayfinch_exe` | `brave_exe` | Shared | none |
| `version_company_name` | `Brave Software, Inc.` † | pending | `Brave Software, Inc.` | Shared | none |
| `listed_publisher` | `Wayfinch` | `Wayfinch` | — | Shared | Setup |
| `ui_scheme` | `brave://` † | `wayfinch://` | `brave://` | Shared | none |

- `product_id`: The product field in the signed package manifest. Setup refuses a package whose product differs.
- `spoken_name`: The name inside sentences, window titles and menus. The channel shows in About, Setup and Windows lists.
- `executable`: Same file name, different folder. Never identify a channel by process name.
- `file_description`: Task Manager and Open with show this.
- `version_company_name`: Waits for E2. Use the publisher on the signing certificate and keep the upstream copyright line.
- `listed_publisher`: Installed apps shows this. Change it if E2 selects a signer with another name.
- `ui_scheme`: Display alias of chrome://, never registered with Windows. The beta keeps accepting typed brave:// and chrome:// addresses.

<!-- end: names -->

### Installation

<!-- table: install -->

| Row | Preview today | Beta proposal | Brave release | Must differ | Removed by |
| --- | --- | --- | --- | --- | --- |
| `install_root` | `%LOCALAPPDATA%\Programs\Wayfinch Development` | `%LOCALAPPDATA%\Programs\Wayfinch Beta` | — | Yes | Setup |
| `setup_executable` | `WayfinchSetup.exe` | `WayfinchSetup.exe` | — | Shared | Setup |
| `package_file` | `Wayfinch.wfu` | `Wayfinch.wfu` | — | Shared | user |
| `bundle_zip` | `Wayfinch-Windows-x64.zip` | `Wayfinch-Beta-Windows-x64.zip` | — | Yes | user |
| `setup_app_user_model_id` | `Wayfinch.Development.Setup` | `Wayfinch.Beta.Setup` | — | Yes | Setup |
| `setup_mutex` | `Local\Wayfinch.Development.Setup` | `Local\Wayfinch.Beta.Setup` | — | Yes | none |
| `setup_temp_prefix` | `WayfinchSetup-` | `WayfinchBetaSetup-` | — | Yes | Setup |

- `install_root`: Holds Current, Previous, Next, Old, state.txt, setup.lock and WayfinchSetup.exe. The names inside stay the same.
- `package_file`: The signed product field decides the channel. The file name never does.
- `setup_app_user_model_id`: Also the assembly name in app.manifest.
- `setup_temp_prefix`: Setup clears folders with its own prefix, so one channel must not match the other's.

<!-- end: install -->

### Windows registration

<!-- table: windows -->

| Row | Preview today | Beta proposal | Brave release | Must differ | Removed by |
| --- | --- | --- | --- | --- | --- |
| `app_user_model_id` | `Wayfinch.Development` | `Wayfinch.Beta` | `Brave` | Yes | Setup |
| `start_menu_shortcut` | `Wayfinch Development.lnk` | `Wayfinch Beta.lnk` | — | Yes | Setup |
| `manage_shortcut` | `Manage Wayfinch Development.lnk` | `Manage Wayfinch Beta.lnk` | — | Yes | Setup |
| `ownership_marker` | `WayfinchInstall = Wayfinch.Development\|<install root>` | `WayfinchInstall = Wayfinch.Beta\|<install root>` | — | Yes | Setup |
| `uninstall_key` | `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Wayfinch.Development` | `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Wayfinch.Beta` | — | Yes | Setup, last |
| `registered_application` | `HKCU\Software\RegisteredApplications : Wayfinch Development` | `HKCU\Software\RegisteredApplications : Wayfinch Beta` | — | Yes | Setup |
| `client_key` | `HKCU\Software\Clients\StartMenuInternet\Wayfinch Development` | `HKCU\Software\Clients\StartMenuInternet\Wayfinch Beta` | — | Yes | Setup |
| `html_prog_id` | `WayfinchDevelopmentHTML` | `WayfinchBetaHTML` | `BraveHTML` | Yes | Setup |
| `class_key` | `HKCU\Software\Classes\WayfinchDevelopmentHTML` | `HKCU\Software\Classes\WayfinchBetaHTML` | — | Yes | Setup |
| `app_paths_key` | `HKCU\Software\Microsoft\Windows\CurrentVersion\App Paths\wayfinch.exe` | `HKCU\Software\Microsoft\Windows\CurrentVersion\App Paths\wayfinch-beta.exe` | — | Yes | Setup |

- `app_user_model_id`: The browser appends the user data and profile folder names for profiles other than the default one.
- `start_menu_shortcut`: The desktop shortcut has the same name.
- `ownership_marker`: A value on each of the four owned keys: uninstall, client, ProgID and App Paths.
- `registered_application`: Also the name in the Default apps link.
- `html_prog_id`: Handles http, https, .htm and .html. Also a value in the shared OpenWithProgids keys. At most 39 characters.
- `app_paths_key`: The beta key is an alias whose default value is the beta's wayfinch.exe. With the preview's name, either Setup would refuse to register beside the other.

<!-- end: windows -->

### Engine

The preview changes only the profile folder, the clean exit marker and the browser’s taskbar ID. The rest still comes from Brave’s development build. The beta replaces all of it.

<!-- table: engine -->

| Row | Preview today | Beta proposal | Brave release | Must differ | Removed by |
| --- | --- | --- | --- | --- | --- |
| `user_data_dir` | `%LOCALAPPDATA%\Wayfinch\Development\User Data` | `%LOCALAPPDATA%\Wayfinch\Beta\User Data` | `%LOCALAPPDATA%\BraveSoftware\Brave-Browser\User Data` | Yes | user |
| `profile_data_dir` | `<profile>\Wayfinch` | `<profile>\Wayfinch` | — | Shared | user |
| `engine_registry_key` | `HKCU\Software\BraveSoftware\Brave-Browser-Development` † | `HKCU\Software\Wayfinch\Beta` | `HKCU\Software\BraveSoftware\Brave-Browser` | Yes | user |
| `stability_key` | `HKCU\Software\Wayfinch\Development\StabilityMetrics` | `HKCU\Software\Wayfinch\Beta\StabilityMetrics` | `HKCU\Software\BraveSoftware\Brave-Browser\StabilityMetrics` | Yes | user |
| `update_state_key` | `HKCU\Software\Brave-Browser-Development` † | `HKCU\Software\Wayfinch\Beta\Update` | `HKCU\Software\BraveSoftware\Update\ClientState\{AFE6A462-C574-4B8A-AF43-4CC60DF4563B}` | Yes | user |
| `policy_key` | `Software\Policies\BraveSoftware\Brave` † | `Software\Policies\Wayfinch\Beta` | `Software\Policies\BraveSoftware\Brave` | Yes | administrator |
| `base_app_id` | `BraveDevelopment` † | `WayfinchBeta` | `Brave` | Yes | browser |
| `web_app_publisher` | `BraveSoftware\Brave-Browser-Development` † | `Wayfinch Beta` | `BraveSoftware\Brave-Browser` | Yes | browser |
| `engine_html_prog_id` | `BraveDevHTM` † | `WfBetaHTML` | `BraveHTML` | Yes | none |
| `engine_pdf_prog_id` | `BraveDevPDF` † | `WfBetaPDF` | `BravePDF` | Yes | none |
| `direct_launch_scheme` | `brave-browser-development` † | empty | `brave-browser` | Yes | none |
| `toast_activator_clsid` | `{EB41C6E8-BA35-4C06-96E8-6F30F18CA55C}` † | `{5EB41288-93CA-445A-8FEE-C09482E10D48}` | `{06C9646D-2807-44C0-97D2-6DA0DB623DB4}` | Yes | Setup |
| `elevator_clsid` | `{5693E62D-00D6-4421-AFE8-58F3C947436A}` † | `{D7E5B9A7-8195-419D-B902-2096D2350EE3}` | `{576B31AF-6369-4B6B-8560-E4B203A97A8B}` | Yes | none |
| `elevator_iid` | `{17239BF1-A1DC-4642-846C-1BAC85F96A10}` † | `{325B033E-744D-40DD-A868-94C76BB4AF55}` | `{F396861E-0C8E-4C71-8256-2FAE6D759CE9}` | Yes | none |
| `engine_app_guid` | empty † | `{99E1ED95-397C-463C-8AAB-22EE8D8FDAD6}` | `{AFE6A462-C574-4B8A-AF43-4CC60DF4563B}` | Yes | none |
| `active_setup_guid` | `{D6527C63-5CDD-4EF3-9299-1504E17CBD18}` † | `{99E1ED95-397C-463C-8AAB-22EE8D8FDAD6}` | `{AFE6A462-C574-4B8A-AF43-4CC60DF4563B}` | Yes | none |
| `sandbox_sid_prefix` | `S-1-15-2-3251537155-1984446955-2931258699-841473695-1938553385-934012148-` † | `S-1-15-2-2790914159-2878009739-2611121545-392511180-2840915418-780629190-` | `S-1-15-2-3251537155-1984446955-2931258699-841473695-1938553385-934012149-` | Yes | none |
| `event_log_source` | `Brave-Browser-Development` † | `Wayfinch Beta` | `Brave-Browser` | Yes | none |
| `launch_at_sign_in` | `GoogleChromeAutoLaunch_<hash of the Default profile path>` † | `GoogleChromeAutoLaunch_<hash of the Default profile path>` | `GoogleChromeAutoLaunch_<hash of the Default profile path>` | Shared | Setup, in the beta |

- `user_data_dir`: The roaming default uses the same subfolder. Crash dumps, the profile lock and the running-instance window all follow this folder.
- `profile_data_dir`: Relative to the profile, so it is separate already.
- `engine_registry_key`: Holds settings integrity values by profile folder name, startup beacons and blocklist state. The preview shares it with local Brave developer builds.
- `update_state_key`: The engine's Clients, ClientState and ClientStateMedium lookups. The beta must never read or write a Brave Update key. E1 decides what, if anything, lives here.
- `policy_key`: Under HKLM and HKCU. Two separate engine lookups must agree. The preview obeys Brave's policies, including UserDataDir.
- `base_app_id`: Prefix for installed web apps' taskbar IDs and ProgIDs. The ProgID hash covers only the profile folder name and app, so sharing this prefix would make two channels collide.
- `web_app_publisher`: Publisher that Installed apps shows for a web app. The key name is a hash of the full profile path, so it is separate already.
- `engine_html_prog_id`: Reserved. The engine allows 11 characters, so html_prog_id does not fit. The default browser hooks use html_prog_id and never register this one.
- `engine_pdf_prog_id`: Reserved. Setup does not offer Wayfinch for PDF files.
- `direct_launch_scheme`: Empty in the beta, which the engine's registration code accepts. Setup registers no custom scheme.
- `toast_activator_clsid`: Setup registers no notification server today. A beta that adds one uses this CLSID on the Start menu shortcut and under Software\Classes\CLSID, with the same marker.
- `elevator_clsid`: Reserved so a per-user beta can never reach Brave's elevation service.
- `elevator_iid`: Reserved, as above.
- `engine_app_guid`: Reserved. Keeps the engine's updater code away from Brave's registration. It is not the Wayfinch update channel, which E1 defines.
- `active_setup_guid`: Used only by all-users installs, which the beta does not offer. Equal to engine_app_guid, as upstream does.
- `sandbox_sid_prefix`: Six fixed random numbers. A7 should confirm the renderer sandbox with it.
- `launch_at_sign_in`: A value under HKCU\Software\Microsoft\Windows\CurrentVersion\Run. The hash separates channels. Today's Setup leaves it after uninstall. Beta Setup removes it only if its command starts this installation's wayfinch.exe.

<!-- end: engine -->

Setting the engine’s company and product path names to `Wayfinch` and `Beta` yields the profile folder and `engine_registry_key` together. Four values then need their own hook:

- `policy_key`. Brave’s override replaces the product part with `Brave`, which would give `Software\Policies\Wayfinch\Brave`. The generated policy source has a second copy of the key.
- `update_state_key`. Local builds use `Software\<product>`, which would be `Software\Beta`. Official builds use Brave’s update keys.
- `web_app_publisher`, which would show `Wayfinch\Beta`.
- `event_log_source`, which would be `Beta`.

## Coexistence rules

1. **No shared state.** Any combination of the preview, the beta, Brave and a Brave developer build can be installed and running together. Installing, updating, going back or uninstalling one leaves the others’ files, keys and shortcuts unchanged.
2. **Own by marker.** Setup changes or removes a key only when `ownership_marker` names its product and its own install root. It stops before writing if another owner holds a name it needs. This is the preview’s existing rule.
3. **Shared parent keys.** Windows keys such as `RegisteredApplications` and `OpenWithProgids` hold values from several programs. Each Setup removes its own values. It removes a parent only if it created that key and the key is empty. When channels are removed in a different order from their installation, an empty parent key can remain. That is harmless.
4. **Defaults stay with the person.** The beta never becomes the default because the preview was. Setup never writes a `UserChoice` value. Each channel has its own entry in Default apps.
5. **No cross-channel updates.** The preview cannot update to the beta. Each Setup refuses the other’s product and does not trust the other’s key. People install the beta separately and remove the preview when they choose.
6. **Policies do not carry over.** The beta ignores Brave’s policy key. Brave’s `UserDataDir` policy would otherwise send both browsers to one profile. An organization that manages Brave must set Wayfinch policies separately.
7. **No takeover through a path.** A command line or a policy can still point the beta at any folder, so the browser checks the folder itself.

### Profile folder check

The beta keeps a file named `Wayfinch Channel` in the user data folder. It contains the `product_id` in ASCII and one newline. After resolving the folder, before looking for a running instance and before reading `Local State`, the browser does this:

| `Wayfinch Channel` | `Local State` | Result |
| --- | --- | --- |
| Matches | Either | Continue |
| Missing | Missing | Write the file atomically, then continue |
| Missing | Present | Refuse |
| Different or unreadable | Either | Refuse |

Refusing means showing which folder was rejected and exiting without changing a profile file. There is no override. The check has to come before the running-instance lookup, because that lookup would otherwise hand the command to the preview or Brave.

Two limits remain. Crash reporting starts earlier and can create a `Crashpad` folder in the rejected location, which B2 should measure. The preview and Brave don’t know about this file, so they could still open a beta folder if someone points them at it.

## What uninstall removes

| Owner | What it covers | On beta uninstall |
| --- | --- | --- |
| **Setup** | Program folder, shortcuts and the marked registry keys | Removed. The uninstall entry goes last so an interrupted removal can restart. |
| **Browser** | Engine registry key, clean exit marker and web app entries | Left in place, as today. See below for web apps. They hold no pages or passwords, but a web app entry includes the site’s name. |
| **Browser, cleaned by Setup** | The launch at sign-in value | Removed if it starts this installation. The preview leaves it, so Windows can keep trying to start a missing file. |
| **Person** | The profile folder and downloaded packages | Kept. Setup shows the location. |
| **Windows** | The default browser choice | Never changed. Setup warns first if the beta is the default. |

Installed web apps outlive the browser today: their shortcuts and Installed apps entries point to a missing program. B2 should either warn before uninstalling or remove the entries whose command starts this installation.

## Importing from the preview

Importing is optional and starts only from the beta, in Quick setup or Settings. B4 designs the screens. The beta may check whether the preview’s default profile folder exists so it can show the option. It reads nothing inside until the person chooses **Import from Wayfinch Development**.

<!-- table: import -->

| Item | Import | Selected at first | How |
| --- | --- | --- | --- |
| `bookmarks` | Offer | Yes | The engine's Chromium bookmark importer, into a new folder named Imported from Wayfinch Development. |
| `appearance` | Offer | Yes | Load with the core's strict reader, then save through the beta's own setters. An unknown version or field skips the item. |
| `blocking_rules` | Offer | No | Apply the same text checks and 128 KiB limit as the editor. Write only if the beta profile has no list. Request blocking stays uninstalled and off. |
| `history` | Offer | No | The engine's Chromium history importer. State that it merges and can't be undone as one step. |
| `recall` | Not yet | — | Leave in place and say so. Same-account key protection makes a copy possible, but D6 and D8 must first settle recovery, deletion and a consent screen of its own. |
| `passwords` | No | — | The key is random per user data folder. Link to the preview's own password export and warn that the file is readable text. |
| `feature_choices` | No | — | Installing and turning on a feature are fresh choices in each channel. |
| `search_engine` | No | — | B3 and B5 own the choice screen. An import must not count as a recorded choice. |
| `site_permissions` | No | — | Each site asks again. |
| `cookies_and_sessions` | No | — | Sign in again. Open tabs stay in the preview. |
| `extensions_and_payments` | No | — | The engine importer can offer these. Turn both off for this source. |
| `settings` | No | — | Never copy these files. Integrity values depend on the engine registry key, and Local State holds the preview's own encryption key. |

<!-- end: import -->

1. Ask the person to choose one preview profile and one beta profile. Show each item, what it contains and what stays behind.
2. Require the preview to be closed. If its profile is in use, say so and stop. Never close it.
3. Refuse links and other redirected paths. Copy each selected file to a private temporary folder in the beta profile, read the copy and delete it afterwards.
4. Treat the contents as untrusted. Apply the same size and format checks as for any file the person supplies.
5. Import items independently. One failure leaves the others intact, and the result lists what was imported, skipped or failed.
6. Never write to the preview folder. Record only that an import finished, with counts. Do not store addresses or titles in the record.

Only the preview’s default folder is offered. The portable kit’s `dev-profile`, sample profiles and folders set by policy are not. The preview is meant for synthetic data, so skipping the import loses little.

**Engine work.** The engine’s importer has no Wayfinch source, so B2 needs a new source type with this folder. Bookmarks and history already work from copied files. Keep passwords off for the new type: the engine’s Windows check excludes only the types it names and allows any other.

## What B1 needs from E1

E1 owns the update channel, keys and policy. These are the identity fields where the two meet.

<!-- table: update -->

| Field | Today | Needed from E1 |
| --- | --- | --- |
| `product_id` | product in manifest.json | Confirm that one product string identifies one channel, or name a separate channel field and how the two are checked together. |
| `build_order` | build in manifest.json and high-water in state.txt | Confirm that build numbers are ordered within one product. The preview's numbers never apply to the beta. |
| `trusted_keys` | ReleaseKey compiled into Setup | Name the key identifiers for each channel. Beta Setup must not contain the preview's development key, and the reverse. |
| `feed_identity` | — | The channel name that signed feed metadata carries, checked against product_id before any download. |
| `update_state` | — | Whether the client stores state in update_state_key, in the install folder or nowhere. It must not use the profile. |
| `profile_floor` | — | The oldest browser version that may open a profile written by this release, if rollback needs one. |
| `signer` | — | The publisher name from E2, for version_company_name and listed_publisher. |

<!-- end: update -->

The development signing key format in [release_package.py](../windows/release_package.py) belongs to the preview. The beta gets no equivalent here. E1, E2 and E5 decide how its keys are held.

## Decisions for the owner

| Decision | Recommendation | Why it is needed first |
| --- | --- | --- |
| **Beta name** | Wayfinch Beta, keeping plain Wayfinch for a later stable release | It sets the folders, registry names and shortcuts. Changing it after release strands installed copies. |
| **IDs and GUIDs** | Accept `Wayfinch.Beta`, `WayfinchBetaHTML` and the generated GUIDs and sandbox numbers | These become permanent once a tester installs. |
| **Policies** | Use a Wayfinch key and ignore Brave’s | Organizations that manage only Brave would have no control over Wayfinch. |
| **Address scheme** | Show `wayfinch://` and keep accepting `brave://` | It touches many inherited pages. If B2 finds it too costly, keep `brave://` for the beta. It has no effect on profiles or Windows registration. |
| **Recall import** | Leave it out of the first beta | It copies browsing content and its key. It needs D6 and D8 first. |
| **History import** | Offer it, not selected | It cannot be undone as one step. |
| **Publisher name** | Follow the signing certificate from E2 | Installed apps, file properties and the signature should agree. |
| **Beta icon** | Mark the beta icon visibly | Both channels can sit on one taskbar with the same finch. No artwork exists yet. |

## Where the preview name is written

These files contain the preview’s name or folder and need the build’s channel instead. The test fails if another shipped file under `windows/` starts using it.

- **Setup:** [Contracts.cs](../windows/setup/Contracts.cs), [Payload.cs](../windows/setup/Payload.cs), [Program.cs](../windows/setup/Program.cs), [SetupFormActions.cs](../windows/setup/SetupFormActions.cs), [WindowsShell.cs](../windows/setup/WindowsShell.cs), [AssemblyInfo.cs](../windows/setup/AssemblyInfo.cs) and [app.manifest](../windows/setup/app.manifest)
- **Browser:** [distribution.cc](../windows/browser/distribution.cc), [settings/index.html](../windows/settings/index.html) and [settings.js](../windows/settings/settings.js)
- **Engine hooks:** [shell_identity.py](../windows/shell_identity.py), [default_browser_identity.py](../windows/default_browser_identity.py), [profile_paths.py](../windows/profile_paths.py) and [stability_identity.py](../windows/stability_identity.py). [version_identity.py](../windows/version_identity.py) takes its names from the first.
- **Packaging:** [distribute.py](../windows/distribute.py) and [release_package.py](../windows/release_package.py)

Setup’s About text and the “test build” and “unsigned” wording in Settings also describe the preview.

## Checks for B2 and F6

Use clean accounts and synthetic profiles.

- Install the preview then the beta, and the reverse. Repeat with Brave present. Update, go back and uninstall each while the others stay installed.
- Compare the registry, shortcuts and other profile folders before and after each step.
- Run all of them together. Check taskbar groups, pins, Task Manager names, Default apps and links opened from another program.
- Install the same web app from a `Default` profile in both channels. Check file handling and removal.
- Start the beta with the preview’s folder and with a synthetic Brave folder, by switch and by policy, with that browser open and closed. Compare the folders afterwards.
- Set Brave’s `UserDataDir` policy and confirm the beta ignores it.
- Give each Setup the other channel’s package and confirm the refusal.
- Import with the preview open, with damaged and oversized files, with links and with a full disk. Confirm the preview folder is byte-for-byte unchanged.
- Inspect an official build for `BraveSoftware`, `Brave-Browser` and `Wayfinch\Development`. Explain every match that remains.

## Keep the table current

Change [identity_channels.json](../windows/identity_channels.json), then refresh and test this page.

```powershell
python windows/identity_channels.py --write
python -m unittest discover -s windows -p test_identity_channels.py
```

To check the engine and Brave values too, point the test at a Chromium source root containing `brave`. It only reads.

```powershell
$env:WAYFINCH_ENGINE_SRC = "D:\brave-browser\src"
python -m unittest discover -s windows -p test_identity_channels.py
Remove-Item Env:WAYFINCH_ENGINE_SRC
```

The engine values were checked against Brave Core 1.104.24 on Chromium 160.0.8195.60. Brave’s own Setup entries that the source does not state in one place are left out.

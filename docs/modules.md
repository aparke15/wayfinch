# Core browser and optional features

**A new installation should work with no optional features.** People can install just the features they want and choose where to use them. A profile with only request blocking should never have to install a search database, create an encryption key or run a page extractor.

## What belongs where

The native browser owns navigation, tabs, profile isolation, private browsing, the sandbox, security updates, essential site protections, consent prompts and privileged dispatch. Every installation needs these responsibilities covered. The shared Rust base provides trusted document identity types, appearance and a small [profile registry](../core/src/modules.rs). Removing any add-on must leave these intact.

| Optional feature | Stable ID and Cargo feature | What it owns | Current host support |
| --- | --- | --- | --- |
| Request blocking | `blocking` | Network rules, compiled engine and exceptions | Windows package with a [checked editor, explanations and site exceptions](windows.md#request-blocking) |
| Recall | `recall` | Search, encrypted SQLite, index keys, extraction, capture rules and retention | Windows package with local search, separately approved recording and deletion |
| Saved sign-ins | `vault` | Fill tickets and save offers | Rust decisions only |
| User scripts | `scripts` | Reviewed code, match rules, grants and network checks | Rust decisions only |

The [Cargo manifest](../core/Cargo.toml) starts with empty defaults. Feature-specific dependencies and build tools are optional. Build a package separately so Cargo does not merge its features with those of another workspace member. The [Windows kit](windows.md) does this automatically. A platform can also select implementations at build time and use the same profile choices when its native packaging model differs.

The Windows base contains the trusted pages, package catalog and native adapters. The engine for Wayfinch’s custom request rules is in `blocking.dll`. A dedicated worker handles requests only while it runs. The page reader, encrypted database and recording code are in `recall.dll`. Only a reviewed session starts the browser’s document observer and timer. The regular new tab receives appearance, feature status, the default search provider’s name and the availability and shortcut of the private window command. Opening the search list in [Quick setup](windows.md#quick-setup-and-startup) also sends it the available providers’ names and opaque IDs. The page never receives recorded content. The private new tab has a separate navigation handler and no access to the Wayfinch profile or its packages.

The [Windows preset](../windows/browser/lean.gni) leaves out several upstream features, including Brave Chat, Wallet and Rewards. Brave Shields still runs independently of Wayfinch’s optional request rules. The browser checks for [protection and compatibility data](windows.md#startup-connections) even with no Wayfinch packages installed.

## Four separate decisions

The [offline feature test](offline-features.md) uses one development host across all four file combinations. It can import just the requested file after first launch.

The Windows [Features page](windows.md#optional-features) explains what each package sees, stores and keeps before you install it. Installing never turns a feature on.

1. **Available.** The host knows a first-party package and can verify it. A file in a directory cannot register a new feature. The proposed [module contract](module-contract.md) defines the entries.
2. **Installed.** The application has the package and the profile has chosen to add it. The implementation stays unloaded. Other profiles retain their own choices.
3. **Enabled.** Prepare the service before acknowledging activation. On restart, recheck the package and show a startup failure honestly. A saved preference alone cannot prove a service is running.
4. **Authorized.** The host checks each operation. For example, enabling search gives no consent to record pages. Script review, fill approval and the browser’s current document identity still apply.

Turning a feature off releases its service and stops dispatch to it. Removing it also clears the profile registration. Neither action erases personal data. A shared package may still serve other profiles. With the browser closed, [Setup can remove the shared file](distribution.md#remove-a-feature) for an installed copy. Use the Windows development tool for a portable kit. The proposed [feature manager design](feature-manager.md) covers downloads, pauses and failures.

`modules.json` stores a schema version and a list of `{id, enabled}` entries. An absent file means no features. Reading it has no write side effects. Keep paths, executable code, credentials and grants out of this file. The host serializes changes per profile. Duplicate IDs, unknown fields or versions and oversized files fail without overwriting the original.

At startup a missing shared file or a build that no longer supports an enabled package triggers a [pause](module-contract.md#pauses). The browser saves the registration as off before recording the reason in `module-pauses.json`. Both files are checked before any feature starts. A restored file stays inactive until the person chooses **Resume**. **Turn off** and **Remove** clear only that feature’s pause. A file that exists but fails verification gets a separate error and is left untouched.

## Adding a feature

- Start with a stable ID, a clear description of data access and the narrowest browser hook needed. Keep the implementation, dependencies, workers and migrations behind that feature. A missing package must leave basic browsing usable.
- Make activation explicit. Define how to reject stale work on disable, navigation and profile shutdown. Keep deletion a separate, deliberate choice.
- Test the base alone, the feature alone and the full combination. Exercise unavailable packages, a failed start, a fresh profile, a second profile, private mode, restart, disable and removal. Check the dependency tree and the installed files as well as the UI.
- Keep third-party code outside the native package mechanism. The current packages run with browser-process privileges. User scripts and future extensions need their own restricted interfaces.

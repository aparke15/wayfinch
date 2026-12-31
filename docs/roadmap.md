# Roadmap

## Design principle · Start small

Wayfinch should be useful with no optional features installed. A person can add just the features they want and decide independently which profiles use them. Keep essential browsing protections, identity and permission enforcement in the browser. Give each extra feature its own package, resources and lifecycle. The [module design](modules.md) describes how this affects new work.

## Phase 1 · Shared core

Build the features that can be tested without an engine. The native browser owns frames, committed origins, user prompts, operating-system key storage and network connections. Only the browser process can supply facts that affect a permission decision.

The first implementation includes [profile themes, encrypted Recall, network filtering and a native interface](core.md). The [sign-in and script checks](security.md) are ready for testing against browser signals. Remaining core work includes the other platforms’ key storage, refusal tests, persistence and the sync data model.

- **Recall** — Keep encrypted full-text search compatible with the early trials. Test capture exclusions, partial words, trails, closed tabs, storage limits, deletion and export. Aim for each search on 50,000 pages to take under 200 ms, including the first search.
- **Blocking** — Decide network requests locally. Keep list updates, trust and exceptions explicit. Choose one enforcement point for desktop and Android before integrating with the engine.
- **Saved sign-ins** — Keep secrets in the browser process. Bind fills to the committed origin and a user gesture. Recheck the destination document before releasing a value. Verify OS-wrapped keys survive reopening before writing a new store.
- **Scripts and permissions** — Bind capabilities to the document, navigation and isolated world. Review libraries and changes before activation. Recheck every network hop and resolved destination. Page scripts receive no privileged channel.
- **Settings** — Persist choices per profile. Disabling a feature must stop its side effects. Design the versioned data model before introducing sync.

Pair every positive test with a case the core should refuse. Browser integration tests must also cover sandboxed frames, cross-origin frames, navigation races, malicious scripts and private windows.

## Phase 2 · Windows (under development)

The [proposed Windows MVP plan](windows-mvp.md) breaks the remaining work into six milestones through a public beta. The [parallel work list](windows-mvp-work.md) identifies what can start now, the dependencies between assignments and the evidence needed to finish each one.

The [Windows host](windows.md) runs as `wayfinch.exe` with its own taskbar group and profile paths. It has Quick setup with an optional regular search choice and an app menu shortcut, regular and private new tabs with separate search choices, eight profile palettes, optional window colors that extend to native menus and the bookmarks bar, horizontal and vertical tabs, address and toolbar controls, site permission defaults, reporting controls, About, window titles, an app icon and native menu entries. The sidebar, its toolbar button, remote search suggestions, Brave product analytics and usage reporting default to off. The base browser works on its own. The offline kit offers separate request blocking and Recall packages. The Features page explains what each one sees and keeps before installation. A developer command [inventories Rust notices](notices.md) for each DLL. An [offline installer](distribution.md) for one Windows account covers updates from a signed file that also refresh Setup, one saved earlier version, uninstalling, and shortcuts and a Windows browser listing that can be changed later. It uses a development key and has no publisher signature.

The [browser tests](../windows/test-browser.mjs) cover first use, Windows relaunch properties, [startup connection attempts](windows.md#startup-connections), [permission overrides](../windows/test-permissions.mjs), saved preferences, startup pages, session restore, separate regular and private search, cookies and site storage, native tabs, bookmarks, keyboard navigation, address editing, installation, disabling and removal, redirects, approved recording and deletion. A separate catalog check runs with any combination of packages.

Next, decide how a release will meet regional search choice requirements. The Quick setup picker is a development convenience and [does not replace the engine’s choice screen](search-choice.md). Review release onboarding and the [remaining Brave names and inherited UI](windows.md#how-much-is-brave). Verify protection data delivery and inherited services over successful downloads, longer sessions and normal browsing. Choose the final filtering enforcement point. Extend Recall’s foreground timing and recovery tests. Resolve the [open notice gaps](notices.md#remaining-gaps), review the Rust and engine notices together and complete the [distribution checks](windows.md#before-distribution). Complete the distribution licensing review. Add publisher signing for Setup and the browser launcher, a hosted update service and a way to rotate the update key. Test installation, updates, changed shortcuts, default browser selection and uninstalling on clean Windows accounts. Validate sign-ins, passkeys, crash recovery, restore across upgrades and a four-week browsing trial before release. Exercise each package combination on clean installations.

## Later platforms and services

1. **iPhone and iPad.** Port the shared decisions to a WebKit host. Validate the content rules and passkey entitlements on a physical device.
2. **macOS and Linux.** Integrate the platform key stores, native UI and signed distribution.
3. **Android.** Connect the Rust core to Kotlin and the Brave Android shell. Measure on physical ARM hardware as well as emulators.
4. **Sync and optional assistance.** Review the trust model before exposing page content or granting actions to any service.

## What the early trials left open

- An encrypted Recall index and a local blocker worked behind C++ and Kotlin. A change to snippet retrieval brought repeated native x86_64 Android emulator searches within budget. One filtered first call still exceeded it. Translated ARM execution leaves phone performance open.
- Manual Windows site checks went well. A virtual authenticator completed a passkey flow. Windows Hello and physical-device tests remain open.
- The trial installer lacked the extra core library and filter data used by the unpacked test. The first page after enabling blocking could load before filtering took effect.
- The trial build could not fetch its dangerous-site warning list. Shipping requires working update and protection services, an audit of startup traffic, replacement branding, a review of redistribution rights, signing and independent security review.
- Time two real upstream upgrades including testing, signing and delivery. The target is a security update within 72 hours of the corresponding Chromium release.

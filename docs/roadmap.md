# Roadmap

## Phase 1 · Shared core

Build the features that can be tested without an engine. The native browser owns frames, committed origins, user prompts, operating-system key storage and network connections. Only the browser process can supply facts that affect a permission decision.

The first implementation includes [profile themes, encrypted Recall, network filtering and a native interface](core.md). The [sign-in and script checks](security.md) are ready for testing against browser signals. The rest of the phase includes native key protection, the remaining refusal tests, persistence and the sync data model.

- **Recall** — Keep encrypted full-text search compatible with the early trials. Test capture exclusions, partial words, trails, closed tabs, storage limits, deletion and export. Aim for each search on 50,000 pages to take under 200 ms, including the first search.
- **Blocking** — Decide network requests locally. Keep list updates, trust and exceptions explicit. Choose one enforcement point for desktop and Android before integrating with the engine.
- **Saved sign-ins** — Keep secrets in the browser process. Bind fills to the committed origin and a user gesture. Recheck the destination document before releasing a value. Verify OS-wrapped keys survive reopening before writing a new store.
- **Scripts and permissions** — Bind capabilities to the document, navigation and isolated world. Review libraries and changes before activation. Recheck every network hop and resolved destination. Page scripts receive no privileged channel.
- **Settings** — Persist choices per profile. Disabling a feature must stop its side effects. Design the versioned data model before introducing sync.

Pair every positive test with a case the core should refuse. Browser integration tests must also cover sandboxed frames, cross-origin frames, navigation races, malicious scripts and private windows.

## After the core

1. **Windows.** Integrate into a small set of hooks on the normal Brave build. Exercise real sign-ins, passkeys, session restore and a four-week browsing trial.
2. **iPhone and iPad.** Port the shared decisions to a WebKit host. Validate the content rules and passkey entitlements on a physical device.
3. **macOS and Linux.** Integrate the platform key stores, native UI and signed distribution.
4. **Android.** Connect the Rust core to Kotlin and the Brave Android shell. Measure on physical ARM hardware as well as emulators.
5. **Sync and optional assistance.** Review the trust model before exposing page content or granting actions to any service.

## What the early trials left open

- An encrypted Recall index and a local blocker worked behind C++ and Kotlin. A change to snippet retrieval brought repeated native x86_64 Android emulator searches within budget. One filtered first call still exceeded it. Translated ARM execution leaves phone performance open.
- Manual Windows site checks went well. A virtual authenticator completed a passkey flow. Windows Hello and physical-device tests remain open.
- The trial installer lacked the extra core library and filter data used by the unpacked test. The first page after enabling blocking could load before filtering took effect.
- The trial build could not fetch its dangerous-site warning list. Shipping requires working update and protection services, an audit of startup traffic, replacement branding, a review of redistribution rights, signing and independent security review.
- Time two real upstream upgrades including testing, signing and delivery. The target is a security update within 72 hours of the corresponding Chromium release.

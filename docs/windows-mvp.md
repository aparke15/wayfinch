# Wayfinch · From the Windows preview to a public beta

**Proposed MVP · Windows 11 x64, per-user installation, multiple browser profiles.** Someone can install Wayfinch on a clean PC, use it every day without a Wayfinch account or extra features, add exactly one feature later, and keep receiving browser fixes. They can stop using the feature without losing their browser or another profile’s choices.

The Windows 11 install report gives us a working starting point. The next question is whether we can keep that installation protected, understandable and up to date for someone who has never seen the repository.

[Full parallel work list](windows-mvp-work.md) · [First assignments](#first-assignments) · [Release decision](#release-decision)

## Where we are

The preview runs its own executable and uses Brave Core and Chromium. It already has tabs, an address bar, regular and private windows, Quick setup, Settings, profile appearance, permissions, a feature manager and a per-user installer. Setup verifies [local update files and keeps an earlier version](distribution.md#update). Isolated trials exercised upgrades, rollback, uninstall and all four feature combinations. The reported Windows 11 install adds a real first-run check. We still need clean-account coverage of Windows defaults, updates and removal.

Two facts determine the next build.

- **A protection check can succeed as a test while the browser receives no protection data.** The [startup test](windows.md#startup-connections) deliberately blocks connections and checks what the browser tries to contact. We need evidence that approved updates arrive, take effect and survive a restart.
- **The two ZIPs make different promises.** The core-only preview (0.1.0.2) omits the optional files and the hashes the host would need to recognize them. The offline preview (0.1.0.3) carries both files and installs neither feature by default. The proposed beta combines a core-only download with the ability to add either feature later.

## Six milestones within the Windows phase

The letters group results. Teams can start work in **all six** as soon as their inputs are available. The [work list](windows-mvp-work.md) gives the prerequisites for each assignment.

| Milestone | What the tester should be able to do | Evidence required to finish |
| --- | --- | --- |
| [2A · Core protections](windows-mvp-work.md#2a--core-protections) | Browse with zero features installed and know when protection data is stale. | A clean release build receives and uses updates. Every background destination has a purpose and an owner. Sandbox and recovery checks pass. |
| [2B · Everyday browsing](windows-mvp-work.md#2b--everyday-browsing) | Switch from another browser, choose search, sign in to sites, download files and recover a session. | The release configuration passes first-run, private browsing, site, accessibility, Windows Hello and recovery tests. |
| [2C · Install on demand](windows-mvp-work.md#2c--install-on-demand) | Add Request blocking without downloading Recall, or vice versa, without reinstalling Wayfinch. | Clean, upgraded and offline installations agree about the files present, the profiles using them and what is running. |
| [2D · Finish both features](windows-mvp-work.md#2d--finish-both-features) | Tell what blocked a request, or find and delete a page recorded with permission. | Each feature passes its own privacy, failure and performance checks alone and alongside the other. |
| [2E · Signed delivery](windows-mvp-work.md#2e--signed-delivery) | Receive a publisher-signed browser update and recover from an interrupted update. | Two versions move through a private staging service. Setup, the browser and selected packages stay compatible. Broken or untrusted updates leave a working copy. |
| [2F · Trial and public beta](windows-mvp-work.md#2f--trial-and-public-beta) | Use the signed build for four weeks, get help and receive a fix. | Independent review, distribution clearance, the Windows matrix, two real upstream upgrades and an explicit release decision are recorded against the build being shipped. |

## First assignments

I would give the first available engineering slots to these six jobs. Each can produce a useful result against the current preview or a fixture without waiting for another job.

| Start together | First handoff |
| --- | --- |
| **A1 · Release build** | A reproducible source snapshot and build recipe. Confirm a second machine can obtain the same inputs before moving native work there. |
| **A3 · Network evidence** | A regular/private test that can distinguish an attempted request from a downloaded and applied component. |
| **B1 · Windows identity** | One agreed set of names, profile locations, Windows IDs and coexistence rules for preview and beta. |
| **C1 · Module contract** | Example releases where both features are known, zero, one or two are supplied, and an incompatible package is rejected. |
| **E1 · Update contract** | A versioned release description shared by Setup, the downloader and module packaging, with examples of accepted and refused updates. |
| **F1 · [Clean Windows lab](windows-lab.md)** | A resettable Windows 11 x64 test environment with a standard account, separate from the working development install. |

With more capacity, start the other **Now** rows immediately. In particular, give blocking and Recall different owners. In parallel with engineering, start the service, region, signing and independent review decisions (A4, B3, E2, F2). Arrange physical test hardware through F1. Those inputs can take longer to obtain than the code takes to write.

**First demo.** Use a local test catalog and test keys. On a clean account, install the core, add only Request blocking, restart with it still off, enable one rule and show it working on the first page. Inspect the download record, loaded libraries and profile files to show that Recall was never fetched, loaded or initialized. Repeat with Recall alone and show that search works without starting recording. This lets us test the product promise while publisher signing is still in progress.

**Next demo.** Show a protection update taking effect on the core. Upgrade a browser with one feature from signed staging, verify that the feature still works, then repeat with its package unavailable. Check that the browser gets the fix, clearly explains the paused feature and preserves its data.

## When more work can start

These handoffs matter most for scheduling. The [full list](windows-mvp-work.md) includes every prerequisite. A team can begin the next available assignment while unrelated work continues.

| When this is ready | Work that can proceed together |
| --- | --- |
| C1 and E1 agree on module and browser versions | Package production, single-feature downloads, safe loading, upgrade behavior, staging servers and the update client. Connect the feature manager as soon as C2 is ready. |
| A2 produces a release build | Apply the beta identity, run the site and recovery tests, check the sandbox, verify protection delivery and remove unwanted traffic as their fixtures and decisions arrive. |
| C8 passes the four installation combinations | Qualify blocking and Recall separately as their own checks finish. The signed browser update rehearsal can proceed on its own schedule. |
| E9 proves update recovery | Begin timing real upstream upgrades. In parallel, finish the integrated candidate once daily browsing, protection and feature checks pass. |
| F5 freezes the candidate | Split clean Windows testing, independent review and distribution clearance across three owners. Start the four-week trial after all three pass. |
| F4 and F9 both pass | Reconcile the tested versions, recheck any changes and make one release decision before widening access. |

## Decisions that keep the work independent

### Three kinds of update

| What changes | When it should happen | Failure behavior |
| --- | --- | --- |
| Core protection data | Even with no features installed. Check component updates and dangerous-site lists separately. | Keep the last usable data where possible, show stale or unavailable status and retry. Test the first install with no cached data. |
| Wayfinch itself | The signed beta checks its own release channel. Explain download, restart and deferral behavior. Keep a verified file-based recovery path. | Preserve a working version. Never guess that an older browser can read a newer profile. |
| Optional feature code and data | Fetch code only after selection. Refresh compatible files for installed features during updates. Local blocking rules stay local. | If a compatible feature is unavailable, let an urgent browser fix proceed with that feature visibly paused. Preserve data and require a deliberate resume. |

The last row is a **proposed change**. Today Setup can refuse an update when a shared module is missing from the target package. A feature outage should never hold back a browser security fix.

### How a small core can add features later

Keep the first release limited to two trusted, first-party packages. Build and sign each module first. Give the host the exact supported versions, sizes and hashes, even when the installer contains neither DLL. Split the list of **supported** modules from the list of files **included** in a specific download. The [current loader](../windows/browser/packages.cc) and [Setup validator](../windows/setup/Payload.cs) must agree on the distinction. Keep the offline bundle as a second way to supply the same verified files.

The application can share one verified file across profiles. Each profile controls installation and activation. An enabled feature still needs permission for sensitive work. In particular, enabling Recall search never starts recording. Removing the last shared copy, forgetting a profile’s choice and deleting personal data are distinct actions. See the [module lifecycle](modules.md#four-separate-decisions).

### What belongs in the beta

- **Core.** Navigation, profiles, permissions, private browsing, essential protections, updates and feature management. Verify the inherited bookmark import, downloads, PDF, print, site storage and account flows before building replacements. Keep useful engine attribution and clearly identify services that still come from Brave.
- **Request blocking.** Ship understandable local network rules with clear scope, errors and site exceptions. Keep the current regular-window scope unless a separate private-mode design passes review. Explain how it interacts with Shields. Defer remote subscriptions and cosmetic filtering.
- **Recall.** Ship local encrypted search, explicit session recording, exclusions, clear stop controls, retention and deletion. Fix or hide filters the Windows host cannot support accurately. Defer full navigation replay, cross-device history and bulk export until their data handling is reviewed.
- **Later.** A Wayfinch credential vault, user scripts, third-party native packages, sync, assistance and other operating systems each need their own decision. Ordinary website sign-in and passkey compatibility remain Windows beta tests. The existing Rust sign-in and script checks do not constitute a shipped vault or script runtime.

## Release decision

**Internal testing can start now** with synthetic data. Use an isolated test account for changes to Windows defaults. Keep the working preview separate from the beta channel and offer an explicit import path for supported data. Decide the supported launch regions before finalizing search onboarding. The [Quick setup picker](search-choice.md) does not record completion of a regional choice screen.

**A private trial starts after** the signed candidate passes clean-account installation, update, recovery, privacy, independent security and distribution checks. Record the exact version, environment, expected result, observed result and owner of each failure. Use opt-in reports with sensitive content removed. The [draft trial pack](trial/README.md) covers consent, support and disclosures.

**Two clocks can run together.** The [project roadmap](roadmap.md#what-the-early-trials-left-open) calls for a four-week browsing trial and two real upstream upgrade exercises. Start timing qualifying upgrades once the signed staging path works. Measure from the corresponding Chromium release through integration, testing, signing and delivery, including time waiting for Brave. The target is 72 hours for a security update. Two rebuilds of one version do not qualify. The later of the trial and the upgrade evidence controls the earliest release decision.

**Hold public rollout** for a protection or update failure, unexpected sensitive traffic, private-data disclosure, silent activation, data loss, unresolved critical review findings or missing distribution permission. Fix and repeat the affected checks on the exact release candidate. A change to profile storage or consent needs fresh trial evidence for that behavior. Release first to a small opt-in group with a named person able to pause delivery. Expand only after installation, updates and recovery work in that group.

If either optional feature misses its checks, keep it unavailable and retest the reduced catalog. A core-only or single-feature preview can continue testing. Calling that the finished MVP would be a separate scope decision.

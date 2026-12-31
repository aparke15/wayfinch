# Windows MVP · Parallel work list

Use this with the [six milestones and release criteria](windows-mvp.md). Each row is a separate assignment. **Now** means the work can begin from the preview, a clean test fixture or a design brief. Other rows list the inputs they need. When those inputs exist, start the row without waiting for the rest of its phase.

These assignments describe future work. A decision, a device, an external review or a signed build can be an input. An agent can prepare the evidence. The responsible person still makes the decision. For work on the same files or machine, use the [integration rules](#integration-rules).

## What can start together

| Work area | Independent starts | Can proceed alongside them |
| --- | --- | --- |
| Core and infrastructure | A1 build recipe, A3 traffic measurement, A8 performance baseline | A4 service access and data-use decisions |
| Everyday browsing | B1 product identity, B4 first-run design, B6 site and migration fixtures | B3 region and search review |
| Feature delivery | C1 package format, C2 feature manager design | E1 browser update format, with one joint review of version and trust fields |
| Optional features | D1 filtering scope, D5 recording safety, D6 storage recovery, D7 search performance, D8 data controls | Separate fixtures let all five progress independently |
| Release operations | E6 dependency and source inventory, F1 clean Windows images, F3 support and trial design | E2 signing and hosting access, F2 independent review arrangements |

## What can overlap after kickoff

This is one possible grouping of all 55 assignments by dependency depth. Within a row, none requires another in the same row. **Start a task when its own inputs are ready.** For example, D2 and D3 can both start as soon as D1 settles the rules, even if the clean build is still in progress. The rows imply no fixed dates, equal durations or headcount.

| Group | Assignments that can run together | What happens |
| --- | --- | --- |
| 1 | The 21 starts above | Prepare the build, test environments, product decisions, feature checks and release contracts. |
| 2 | A2 · C3–C7 · D2–D3 · E3–E5 | Produce the release build. Develop package delivery, filtering, the update service, the client and signing independently against agreed examples. |
| 3 | A5–A7 · B2 · B7–B8 · C8 · E7 | Check protection, traffic, permissions, identity, everyday use, recovery, all four installations and the distribution bundle. |
| 4 | B5 · B9 · D4 · D9 · E8 | Finish first run, test physical sign-in devices, qualify each feature and connect the signed update path. |
| 5 | B10 · E9 | Test accessibility and rehearse update failures. |
| 6 | F4 · F5 | Start measuring real upstream upgrades while assembling the trial candidate. The upgrade work can continue through group 8. |
| 7 | F6 · F7 · F8 | Run the Windows matrix, independent assessment and distribution review on the same candidate. |
| 8 | F9 alongside any remaining F4 work | Run the four-week trial, fixing and retesting issues against recorded versions. |
| 9 | F10 after F4 and F9 | Review all the evidence and decide whether to release. |
| 10 | F11 after F10 | Roll out in stages and check the first group before expanding. |

## 2A · Core protections

Use the [network fixtures](../windows/test-network.mjs), [Windows build notes](windows.md#build-from-source) and [sandbox checks](security.md#network-sandbox). Keep the deterministic offline tests and add a separate approved connected test environment with synthetic profiles.

| ID | Assignment | Needs | Evidence to hand off |
| --- | --- | --- | --- |
| A1 | Reproduce the preview | Now | Record source revisions including local changes, engine patches, toolchains, flags, build steps and artifact hashes. Rebuild from an independent clean checkout and explain differences. |
| A2 | Build a release configuration | A1 | Produce a clean x64 browser without debug-only files. Inventory every development-only hook and decide how release builds retain each required behavior. Check the resulting binaries. |
| A3 | Measure background traffic | Now | Capture destination, purpose, trigger and result with sensitive values removed. Include fresh, returning, idle, offline, reconnected, regular and private sessions plus ordinary browsing. |
| A4 | Decide which services can ship | Now | For each known Brave or Chromium service, name the data sent, owner, access conditions, user control and keep, replace or disable decision. Escalate missing provider approval early. |
| A5 | Prove protection delivery | A2, A3, A4 | Show valid component and dangerous-site list versions advancing, loading and surviving restart. Use harmless provider test cases. Cover first-run failure, stale data, retry, recovery and user-visible status. |
| A6 | Reduce inherited background activity | A2, A3, A4 | Exercise successful responses and follow-up requests in both browsing modes. Remove unexplained calls. Verify analytics, suggestions, policy and consent changes take effect as described. |
| A7 | Check sandbox and permissions | A2, F1 | Verify the running network service on first start, restart, private start and upgraded profiles. Test failure recovery, managed policy, permission overrides and denied requests on supported hardware. |
| A8 | Set performance budgets | Now | Record startup, idle CPU and memory, many tabs, disk use and download size on named reference machines. Agree on tolerances for core, each feature and both together before comparing candidates. |

## 2B · Everyday browsing

Start from [Windows profiles and shortcuts](windows.md#windows-profiles-and-shortcuts), the [search review](search-choice.md) and [appearance behavior](appearance.md). Retest on a release build because some identity changes currently apply only to development builds.

| ID | Assignment | Needs | Evidence to hand off |
| --- | --- | --- | --- |
| B1 | Specify beta identity and migration | Now | Map preview, beta and Brave names, IDs, profile directories, defaults, update keys and uninstall ownership. Decide which preview data can be imported with consent. No automatic profile takeover. |
| B2 | Implement Windows identity | A2, B1 | Check executable metadata, helper processes, taskbar, registry ownership, shortcuts, notifications, internal URLs and labels. Test coexistence and preserve accurate engine, service and legal attribution. |
| B3 | Decide launch regions and search behavior | Now | Record the reviewed region list, required choice flow per region, cancellation behavior, policy constraints, existing-profile treatment and who signs off. Limit launch geography if unresolved. |
| B4 | Prototype first run and switching | Now | Review a skippable first-run flow, optional bookmark import, separate private search, clear feature explanations and a way to return later. Prototype managed and interrupted states. |
| B5 | Implement first run and search choice | B2, B3, B4 | Test actual installer launch flags, explicit links, restore, fallback versus saved choices, private search, managed defaults and regional completion records on new and upgraded profiles. |
| B6 | Prepare a daily-use test pack | Now | Supply synthetic accounts and repeatable cases for bookmarks, import and export, tabs, keyboard shortcuts, downloads, uploads, PDFs, printing, media, video calls, cookies, pop-ups and permissions. |
| B7 | Close everyday site failures | A2, B6, F1 | Run the pack in regular and private windows, including denied permissions and failed downloads. Fix broken essentials and record supported behavior for inherited features. |
| B8 | Recover sessions and preserve profiles | A2, F1 | Exercise a crash, forced restart, multiple profiles, unsaved state, disk pressure and restore. Exclude private tabs. Confirm bookmarks, appearance and explicit startup choices survive. |
| B9 | Validate sign-in and passkeys | B2, B6, F1 | Use test accounts on physical Windows Hello and security-key hardware. Check regular sign-in, passkeys, cancellation, switching accounts, redirects, logout and private isolation. |
| B10 | Check accessibility and visual consistency | B5, F1 | Walk Quick setup, tabs, address bar, Settings and permission prompts with keyboard and a screen reader. Check contrast themes, high DPI, narrow windows, multiple monitors and long translated labels. |

## 2C · Install on demand

The key boundary runs through [build-time package hashes](../windows/packages.py), the [native loader](../windows/browser/packages.cc), [Setup verification](../windows/setup/Payload.cs) and [the profile registry](../core/src/modules.rs). Keep the catalog first-party and closed to arbitrary native code.

| ID | Assignment | Needs | Evidence to hand off |
| --- | --- | --- | --- |
| C1 | Define the module contract | Now | Separate supported packages, supplied files and active profile choices. Specify stable IDs, exact hashes, sizes, host compatibility, privileges and version changes. Provide positive and refused examples. |
| C2 | Design the feature manager | Now | Show available, downloading, installed but off, active, paused, unavailable and failed states. Distinguish removal from one profile, shared-file removal and data deletion. Include offline and accessible states. |
| C3 | Build separate signed artifacts | C1, E1 | Produce the same trusted host with zero, one or both optional files supplied. Verify the core download contains no optional DLLs. Bind each permitted artifact and its notices to the release. Use test keys first. |
| C4 | Fetch only a chosen feature | C1, E1 | After explicit selection, fetch or import just that package. Exercise cancellation, low disk, interrupted download, retry, offline use and wrong or altered files. Capture which bytes were transferred. |
| C5 | Install and load safely | C1 | Check host compatibility and exact bytes before use. Test concurrent profile requests, atomic replacement, locked files and partial installs. No profile may supply executable paths. |
| C6 | Reconcile features during maintenance | C1, E1 | Update only installed features. Test rollback with changed module versions. A missing or incompatible feature pauses without data loss or silent reactivation while an urgent core update proceeds. |
| C7 | Connect profile actions to the UI | C1, C2 | Wire progress, retry, add to another profile, enable, disable, removal and separate deletion. Report actual running state. Reject stale clicks, private contexts and operations without fresh authorization. |
| C8 | Prove the four combinations | A2, C3, C4, C5, C6, C7 | Run core, blocking, Recall and both across clean install, add later, restart, two profiles, private windows, update, rollback and removal. Inspect requests, loaded libraries, workers, keys and data files. |

## 2D · Finish both features

The [request hook](../windows/browser/filter.cc) and [Recall capture](../windows/browser/capture.cc) have separate owners. They share only the lifecycle contract and final integration tests.

| ID | Assignment | Needs | Evidence to hand off |
| --- | --- | --- | --- |
| D1 | Set blocking scope | Now | Decide the single enforcement point for Wayfinch rules and document its relationship to Shields. Define supported requests, redirects, private behavior, rule errors and site exceptions. |
| D2 | Verify filtering on the first request | D1 | Test first navigation after enable and restart, redirects, frames, workers, unsupported requests, missing origins, slow rules and disable during navigation. Record latency and confirm no duplicate decisions. |
| D3 | Make rules understandable | D1 | Let a person validate and correct a local rule, understand why a request was blocked and undo a site exception. Keep explanations local and avoid collecting browsing history. |
| D4 | Qualify blocking | A6, C8, D2, D3 | Reproduce a blocked request and a working exception with Shields on and off, after an update and with Recall running. Verify private behavior, site compatibility and removal. |
| D5 | Verify recording boundaries | Now | Test five continuous foreground seconds, tab and window changes, idle and lock, navigation races, excluded frames, password fields, sensitive editors, private windows, stop and stale reports. Require fresh session approval. |
| D6 | Exercise encrypted storage and recovery | Now | Test missing or unreadable keys and lists, interrupted writes, low disk, corruption, version changes, retention, forgetting and clearing. Preserve unreadable data and avoid replacement or plaintext fallback. |
| D7 | Measure search on 50,000 pages | Now | Benchmark cold and repeat searches with and without filters on named hardware against the 200 ms project target. Verify ranking and snippets. Correct foreground-duration accounting or hide unsupported long-page filtering. |
| D8 | Finish Recall controls | Now | Prototype and test recording review, visible stop, exclusions, retention, per-result deletion and clearing with synthetic data. Explain what remains after disable, removal and uninstall. |
| D9 | Qualify Recall | C8, D5, D6, D7, D8 | Run active and idle desktop tests separately. Repeat with blocking enabled, after an upgrade and across profiles. Confirm no capture before consent, after stop or in private browsing. Report performance and deletion results. |

## 2E · Signed delivery

Build on the [offline installer](distribution.md) and its [existing tests](security.md#verification-notes). Keep publisher signing, package verification and release-channel authorization distinct. Keep development keys out of the public channel.

| ID | Assignment | Needs | Evidence to hand off |
| --- | --- | --- | --- |
| E1 | Define update and recovery policy | Now | Agree on channel identity, release ordering, authenticated metadata, expiry, key rotation and revocation, restart policy, safe rollback and emergency pause. Share version and compatibility fields with C1. |
| E2 | Arrange signing and hosting | Now | The owner selects the publisher, protected signing service, authorized signers, staging and production locations and recovery contacts. Start provider onboarding and document access boundaries. |
| E3 | Build the staging feed | E1 | Serve test releases, signed metadata and module artifacts from staging. Demonstrate channel separation, stale and incomplete publication handling, staged rollout and pause. |
| E4 | Implement the update client | E1 | With a fixture feed, check, download, verify, retry and hand off to Setup. Show version, progress, restart and failure in About. Test offline, metered, low-disk and interrupted cases. |
| E5 | Establish the signing sequence | C1, E1, E2 | Sign module binaries before pinning them. Sign the host and Setup before sealing the package. Verify all signatures and hashes on a clean PC. Demonstrate key rollover without accepting a development package. |
| E6 | Inventory rights and notices | Now | Trace sources, licenses and attribution for the engine, icons, fonts, Rust, SQLite, list data, codecs, Microsoft runtimes and Setup. Assign an owner to every [open gap](notices.md#remaining-gaps). |
| E7 | Produce a reviewable release bundle | A2, B1, E6 | Remove unnecessary developer binaries, rebuild paths from neutral locations, inspect compressed resources and assemble matching source, patches and notices for core and each optional payload. |
| E8 | Connect the release pipeline | B2, C3, C6, E3, E4, E5, E7 | Build two distinct signed staging versions including a changed feature binary. Verify the installed updater, Setup refresh, offline fallback and restore on the intended channel. |
| E9 | Rehearse failed updates | E8, F1 | Test bad signatures, obsolete metadata, interrupted replacement, locked files, missing optional packages, revoked keys, profile incompatibility and rollback. Confirm the browser remains usable and a recovery update can still arrive. |

## 2F · Trial and public beta

The lab, support plan and reviewer can start now. The two upstream upgrades and the browsing trial can overlap. Use a private delivery channel for drills and obtain permission before giving a build to testers.

| ID | Assignment | Needs | Evidence to hand off |
| --- | --- | --- | --- |
| F1 | Prepare clean Windows test environments | Now | Supply resettable Windows 11 x64 standard accounts, a coexistence image and a separate physical-device test plan. Keep personal profiles and real default-browser choices out of automated runs. |
| F2 | Arrange independent review | Now | Identify a reviewer outside the implementation team. Agree on scope for the browser boundary, permissions, package loading, protection data, Recall privacy, Setup, update keys and incident handling. |
| F3 | Prepare the trial and support process | Now | Define tester consent, supported tasks, a private reporting route, opt-in redacted diagnostics, severity rules, response owners, reproduction steps and withdrawal instructions. Draft release notes and privacy disclosures. |
| F4 | Time two real upstream upgrades | E9 | For each distinct upstream update, record Chromium release, Brave availability, integration, regression results, signing and delivery to staging. Document time lost, remediate misses and demonstrate the 72-hour security-update target. |
| F5 | Freeze a trial candidate | A5, A7, A8, B7, B8, B9, B10, D4, D9, E9 | Integrate the tested revisions. Record the build ID, hashes, source, toolchain and feature catalog. Rerun the core and browser suites, successful protection delivery and performance comparisons on those exact bytes. |
| F6 | Exercise real Windows installation | F5 | On clean accounts run all four configurations. Test defaults through Windows Settings, both listing choices, links and files cold and warm, taskbar, upgrade, go back, repair, interrupted removal and coexistence. Verify data retention. |
| F7 | Close independent review findings | F2, F5 | The reviewer assesses the release candidate, including real browser frames and permission refusals, the feature boundary and update recovery. Track fixes to verified builds and recheck affected behavior. |
| F8 | Clear the candidate for testers | B3, F3, F5 | Obtain the appropriate review of distribution rights, supported regions, services, privacy disclosures, installer, codecs and notices. Match the offered source and recovery guide to the signed candidate. |
| F9 | Run the four-week browsing trial | F6, F7, F8 | With consenting testers, log weekly results for everyday use, real site compatibility, feature changes, reliability, recovery and upgrades. Reproduce and verify fixes. Record the versions and exposure behind each result. |
| F10 | Make the public release decision | F4, F9 | Reconcile trial and upgrade builds. Rerun affected checks and renew review for changed files on the final signed candidate. Confirm support, publication rights, issue disposition, rollback and named owner approval. |
| F11 | Stage the public beta | F10 | Publish only the approved build and matching source. Expand from a small opt-in group after successful installs, protection updates and a recovery check. Pause on a [release blocker](windows-mvp.md#release-decision). |

## Integration rules

| Shared resource | How to keep work moving |
| --- | --- |
| Version and trust fields | C1 and E1 draft in parallel, then publish one set of examples. Use those examples to build the producer, consumer and refusal tests independently. |
| Native engine and generated files | Give one integrator ownership of [preparation](../windows/prepare.py), [the build file](../windows/browser/BUILD.gn) and generated pins. Use separate checkouts or output folders for concurrent builds. Share a recorded revision, including any local changes needed to reproduce it. |
| Settings and first run | B5 owns onboarding, C7 owns Features and E4 owns update behavior. Agree on messages and fixtures first. One owner integrates shared Settings markup, strings and native handlers. |
| Installer and updates | C6 owns module compatibility, E4 the updater and E8 the complete installation transaction. Review changes to the same deployment or receipt logic together. Serialize signing and publication per channel and build number. |
| Test machines | Split the four feature combinations across clean images. Run one interactive suite per desktop. Run active and idle Recall cases at different times. Keep real Windows association checks separate from traffic measurements. |
| Candidate changes | F6, F7 and F8 use the same immutable candidate. A fix produces a new build ID. Record which installer, module, privacy, licensing and trial checks must be repeated. |

## Work that can run outside the Windows MVP

With spare capacity, these investigations can run independently of the six milestones. Keep them off the release path and avoid changing shared interfaces until the Windows contracts settle.

- **iPhone and iPad** can prototype WebKit navigation, content-rule translation and physical-device passkey tests.
- **macOS and Linux** can each assess native key storage, sandbox integration, packaging and signing.
- **Android** can benchmark the Rust packages on physical ARM hardware and map the Kotlin host boundary.
- **Saved sign-ins and scripts** can each develop refusal tests and consent designs against the existing Rust interfaces. Neither needs a privileged browser bridge in this beta.
- **Sync and optional assistance** can each document what data would leave the device, how consent would work and how to revoke access. Keep both disconnected from trial profiles.

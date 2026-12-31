# Trial and support pack

**Draft. Awaiting owner approval and qualified legal and privacy review. Do not give it to testers yet.** Nobody has been invited, no reporting channel has been set up and no trial has run.

This pack covers a four-week browsing trial of Wayfinch on Windows with consenting adults. Its facts come from the source and guides as of December 31, 2026. No browser build was run or network traffic captured to write it.

| Document | Who uses it |
| --- | --- |
| [Consent form](consent.md) | Each tester, before receiving a build |
| [Tester guide](tester-guide.md) | Testers. Covers supported tasks, the weekly plan and withdrawal |
| [Reporting and response](reporting.md) | Everyone. Covers private reports, severity, owners and reproduction |
| [Diagnostics](diagnostics.md) | Testers and support. Lists what a report may contain and what stays on the PC |
| [Weekly log](weekly-log.md) | Testers and the trial coordinator |
| [Release notes](release-notes.md) | Testers |
| [Privacy disclosure](privacy.md) | Testers, before they consent |
| [Public bug form](bug-form.yml) | Nobody yet. An inactive draft awaiting the owner's approval |

## Before anyone is invited

The [release decision](../windows-mvp.md#release-decision) allows a private trial only after the signed candidate passes its installation, update, recovery, privacy, security and distribution checks. Until then, testing uses synthetic data only.

- [ ] The release owner has recorded the exact version, build number and hashes.
- [ ] The owner has filled every `[PLACEHOLDER]` and named someone for each [role](reporting.md#who-responds).
- [ ] The private channel works. A test report reached the right people and was then deleted.
- [ ] Every **PENDING A3** and **PENDING A4 sign-off** mark in the [privacy disclosure](privacy.md) and [release notes](release-notes.md) has been replaced with evidence or a signed decision.
- [ ] The candidate has no crash upload address, and crash and usage reporting are off. The [service register](../services.md#before-anyone-makes-a-release-build) explains how an official or beta build can turn them on (S29).
- [ ] The disclosure and tester guide have been checked again against the candidate. File locations, names, signing and update steps are expected to change.
- [ ] A qualified reviewer has approved the consent form, disclosure and supported regions.
- [ ] The trial coordinator has walked through withdrawal on a clean Windows account.

## Decisions for the owner

| Decision | Recommendation |
| --- | --- |
| Where security and privacy reports go | Turn on GitHub private vulnerability reporting. It was **off** when checked on December 31, 2026. Also offer a private route that needs no GitHub account. |
| Where weekly logs and other trial reports go | Use one restricted mailbox or form, separate from GitHub. Decide who can read it and check what the provider keeps. |
| Whether testers may use real sites and accounts | Allow low-risk browsing on the approved candidate only. Keep banking, health, work and irreplaceable data out for the whole trial. |
| How long trial records are kept | Delete individual records 30 days after the trial closes. Keep only totals that identify nobody. |
| Response times | The [proposed targets](reporting.md#severity) need someone available to meet them. Change them if nobody can. |
| Who can pause the trial | Name one person and a backup before the first invitation. |
| Whether a site's name can ever be reported | Keep the answer no. The cost is that some site-specific faults will stay unreproduced. |
| Whether to offer a public bug form | Approve the [drafted form](bug-form.yml) once a private route is open. Then move it to `.github/ISSUE_TEMPLATE/bug_report.yml` and remove its draft notice. GitHub offers it to the public once it reaches the default branch. |
| Which online services testers may use | Sign off the [service register](../services.md#decisions-for-the-owner). Until then, ask testers to [leave these services alone](tester-guide.md#online-services-to-leave-alone). |

## If something changes during the trial

Every fix gets a new build number. Tell testers what changed and record who moved to it and when. A change to profile storage, consent or what leaves the PC needs an updated disclosure, fresh consent and new trial evidence for that behavior. Don't count results from an earlier build towards it.

## What this pack could not establish

- What the browser actually sends after a successful connection, or during ordinary browsing. The [service register](../services.md) describes this from source and published terms. Measured traffic is **PENDING A3**.
- Which Brave and Chromium services will ship. The register recommends keeping, replacing or disabling each one. Those choices are **PENDING A4 sign-off**, and no provider has been asked for permission.
- Whether every destination is listed. The register notes that reading source can miss some.
- Whether the engine saves crash dumps on the PC. The register found no upload address in this build, but an official build adds Brave's (S29).
- Whether withdrawal works as written on a clean Windows account. The steps come from the Setup source and [distribution guide](../distribution.md).
- Which privacy laws, languages and notices apply. That depends on the regions chosen in B3 and on qualified review.

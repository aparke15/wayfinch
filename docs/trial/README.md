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

## Before anyone is invited

The [release decision](../windows-mvp.md#release-decision) allows a private trial only after the signed candidate passes its installation, update, recovery, privacy, security and distribution checks. Until then, testing uses synthetic data only.

- [ ] The release owner has recorded the exact version, build number and hashes.
- [ ] The owner has filled every `[PLACEHOLDER]` and named someone for each [role](reporting.md#who-responds).
- [ ] The private channel works. A test report reached the right people and was then deleted.
- [ ] Every **PENDING A3** and **PENDING A4** mark in the [privacy disclosure](privacy.md) has been replaced with evidence or a decision.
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
| Public issue form | Merge the [bug form](../../.github/ISSUE_TEMPLATE/bug_report.yml) with this pack. GitHub offers it to the public as soon as it reaches the default branch. |

## If something changes during the trial

Every fix gets a new build number. Tell testers what changed and record who moved to it and when. A change to profile storage, consent or what leaves the PC needs an updated disclosure, fresh consent and new trial evidence for that behavior. Don't count results from an earlier build towards it.

## What this pack could not establish

- What the browser sends after a successful connection, or during ordinary browsing. That is assignment A3.
- Which Brave and Chromium services will ship, on what terms and with what data handling. That is A4.
- Whether the engine sends crash or diagnostic reports in this configuration.
- Whether withdrawal works as written on a clean Windows account. The steps come from the Setup source and [distribution guide](../distribution.md).
- Which privacy laws, languages and notices apply. That depends on the regions chosen in B3 and on qualified review.

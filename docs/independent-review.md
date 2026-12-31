# Independent security review

This package lets the owner ask someone outside the implementation team to review Wayfinch for Windows. It sets the scope, the claims to test and the terms. **No reviewer has been chosen or contacted.** The owner picks and contacts them. An AI thread, including the one that wrote this page, cannot be the independent reviewer.

[Send this](#what-to-send) · [Scope](#scope) · [Eight review areas](#review-areas) · [Effort](#effort) · [Choosing a reviewer](#choosing-a-reviewer) · [Findings](#findings) · [Finding a reviewer](#where-to-find-a-reviewer) · [Draft invitation](#draft-invitation)

## Where the project stands

Wayfinch is a Windows browser built on Brave Core and Chromium. The preview is an unsigned development build for synthetic data. It has no public download, publisher signature or update service. Two features, request blocking and Recall, come as optional native packages.

The claims below were read against the source at commit `7e9d09d` on December 31, 2026. Later changes need a fresh check. No browser binary was built or run for this page, so claims about a running browser rest on source reading and the project's own tests.

| Suite run on that commit | Result |
| --- | --- |
| Rust workspace, all features | 61 passed |
| Page and extractor tests in Node.js, using a stand-in DOM | 69 passed |
| Setup component tests with throwaway keys and a fake shell | All suites passed |
| Python build and packaging tests | 214 run, 4 skipped, **2 tests failed** |
| Browser, sandbox, network, lifecycle and bundle upgrade tests | **Not run.** They need a compiled browser kit or finished bundles. |

The two Python failures come from the test machine. One test writes a file named `nul.x.dll`, which Windows 10 discards as a device name, and its later cases then fail too. The other expects a checkout outside the user's home folder. Use Windows 11 and a checkout outside the home folder.

## Scope

**Review in two stages.** Stage 1 covers the design and source, and can start on the preview. Stage 2 covers the exact signed release candidate from assignment [F5](windows-mvp-work.md#2f--trial-and-public-beta) and closes under F7. A Stage 1 result does not clear a release. The build file [rejects official engine builds](../windows/browser/BUILD.gn) today, so the release binary does not exist yet.

**In scope**

- Wayfinch's native code in [windows/browser](../windows/browser) and its [changes to the engine source](../windows/prepare.py)
- The Windows parts of the Rust [core](../core/src) and [bindings](../bindings/src)
- Setup, the packaging scripts and the signing design
- Whether inherited protections still work after Wayfinch's changes

**Out of scope**

- A general audit of Chromium, Brave Core, SQLite3 Multiple Ciphers or adblock-rust. How Wayfinch configures and calls them is in scope.
- The Rust `vault` and `scripts` modules. No browser code connects to them. Review them before either ships.
- Other operating systems, and Brave's or a search provider's servers
- License clearance, which [has its own review](notices.md#remaining-gaps)

### Who the attacker is

| Attacker | Expected protection |
| --- | --- |
| A website, frame or network attacker | Full. This is the main case. |
| A compromised renderer process | It should gain no Wayfinch command, recorded text or file access. This is untested. |
| Someone who supplies an altered update to an installed copy | Setup refuses it. |
| Someone who replaces the first download | **None yet.** Setup has no publisher signature. |
| Another Windows account | Relies on Windows file permissions and account-bound encryption. Test it. |
| Software running as the same person | **None claimed.** It can change program files, unwrap the Recall key and edit Setup's record. |

Report a same-account issue only if it crosses a boundary this table claims, lasts longer than expected or contradicts what the product tells people.

### Corrections to earlier claims

These points narrow or clarify [the security notes](security.md). Use this version for the review.

| Earlier wording | What the code does |
| --- | --- |
| Setup refuses to run with UAC elevation. | [It refuses a full elevated token](../windows/setup/Program.cs) before opening its window. Accounts with no split token, such as when UAC is off, can still run it with administrator rights. The `--verify` command returns before this check. |
| Setup refuses unlisted files. | This is strict for a package and a fresh copy. For an installed copy, [Setup tolerates](../windows/setup/Contracts.cs) a `debug.log` of up to 16 MiB and abandoned module copies with one exact name pattern of up to 64 MiB. It does not trust or load them. |
| Setup checks the signature before reading the manifest. | True for the manifest. The [ZIP listing is parsed first](../windows/setup/Payload.cs), so that parser handles unauthenticated input. |
| The request hook covers eligible HTTP(S) subresources and subframes. | [The hook](../windows/browser/filter.cc) wraps URL loader factories created while blocking is starting or on. WebSockets are skipped. WebRTC, WebTransport and preconnects do not appear in the hook, so treat them as uncovered until tested. Workers whose top frame is unknown are allowed. |
| The network service runs in an AppContainer by default. | The hook changes a default. An earlier launch failure, policy, a switch or an ARM64 PC [can turn it off](security.md#network-sandbox), and nothing in Wayfinch's own pages warns the person. |

## Review areas

Each pass condition applies to the build under review. "Pass" means the reviewer tried to break the claim and recorded how. Missing evidence is **not established**, never a pass.

### 1. Browser boundary

**Claims to test**

1. Web content cannot reach a Wayfinch command, file, package loader or native handle, including from a frame, pop-up or compromised renderer.
2. Commands work only from the committed internal page in the primary main frame. Changes also need a visible page and a fresh click, which is used up.
3. Pages supply fixed names, bounded values or a position in a list. They cannot supply a path, a preference name, a search provider URL or an address to delete. The search box is the exception, and accepts only text that resolves to HTTP(S) without credentials.
4. Private windows get a separate page with one command and no Wayfinch profile. Guest and other special profiles keep upstream pages.
5. The **Wayfinch** address label appears only on the real Settings and Features documents.
6. Page titles, search snippets and provider names are shown as text and never run.

**Start with** [page.cc](../windows/browser/page.cc), [home.cc](../windows/browser/home.cc), [settings.cc](../windows/browser/settings.cc), [search_settings.cc](../windows/browser/search_settings.cc), [profile.cc](../windows/browser/profile.cc), [the engine changes](../windows/prepare.py) and the [page scripts](../windows/ui/modules.js). Tests are in [test-browser.mjs](../windows/test-browser.mjs) and [test-private.mjs](../windows/test-private.mjs).

**Known gaps.** There are no compromised-renderer tests. Sandboxed frames, stale messages and the full set of engine checks [still need coverage](core.md#native-callers). The host cannot tell whether a page showed its confirmation prompt. It sees only the click.

**Pass.** Direct attempts from web pages, frames, private windows and a simulated compromised renderer reach no command. Stale, repeated, hidden-tab and mid-navigation messages are refused. Every engine change has been read, and none weakens an upstream check.

### 2. Permissions

**Claims to test**

1. Settings can set a site permission default only to **Ask** or **Block**. It cannot grant access to every site or change a site exception.
2. Managed, extension and supervised settings stay locked. A refused write is shown as refused.
3. Local network and loopback controls appear only when the engine enforces them.
4. Reporting can be turned off from this page and never on.
5. Turning on a package gives no other permission. Recording always needs its own approval.

**Start with** [permission_settings.cc](../windows/browser/permission_settings.cc), [settings.cc](../windows/browser/settings.cc), [modules.rs](../core/src/modules.rs) and [test-permissions.mjs](../windows/test-permissions.mjs).

**Known gaps.** Policy tests use Chromium's in-memory simulator, not real Windows policy. Camera, location and notifications have not been shown on supported physical hardware. Assignment A7 covers this work.

**Pass.** The enforced result matches the page after a change, a restart and a policy change, in regular and private windows. Denied requests stay denied with real frames.

### 3. Package loading

**Claims to test**

1. The browser loads only two fixed filenames, and only from its own program folder. A profile, web page or registry entry cannot name a DLL.
2. Size and SHA-256 are compiled into the browser. The file is held open against writing from the check until Windows loads it.
3. Dependencies come only from the Windows system folder. The library must report the expected interface version and exact feature.
4. A missing, altered, linked or wrong package stays unavailable, and ordinary browsing continues.
5. Installing leaves a feature off. Turning it off for one profile unloads that profile's use and leaves others alone.

**Start with** [packages.cc](../windows/browser/packages.cc), [packages.py](../windows/packages.py), [profile.cc](../windows/browser/profile.cc), [bindings/src](../bindings/src) and [wayfinch.h](../bindings/include/wayfinch.h).

**Known gaps.** Packages run with full browser privileges and are not sandboxed. Checks assume a trusted build and program folder. The base `wayfinch.dll` and engine DLLs are ordinary linked libraries, so these run-time checks do not cover them. On-demand download (C4) and separate signed packages (C3) are not built.

**Pass.** Replacement races, links, partial copies, two profiles installing at once and mismatched versions never run unapproved bytes. Memory ownership across the C interface has been reviewed, including failure paths.

### 4. Protection data

**Claims to test**

1. Component updates and Safe Browsing stay enabled with no Wayfinch packages installed.
2. Wayfinch's own rules are local, limited to 128 KiB and network-only. They never change Shields.
3. An enabled rule list applies to the first eligible request after a restart.
4. The network sandbox default takes effect on supported PCs.

**Start with** the [startup connection notes](windows.md#startup-connections), [prepare.py](../windows/prepare.py), [lean.gni](../windows/browser/lean.gni), [filter.cc](../windows/browser/filter.cc), [blocking.rs](../core/src/blocking.rs), the [blocking scope](request-blocking.md), [test-network.mjs](../windows/test-network.mjs) and [test-redirects.mjs](../windows/test-redirects.mjs).

**Known gaps.** **Nobody has shown that protection data arrives.** The network test blocks connections and records attempts only. Nothing tells the person when lists are stale. Wayfinch's filter lets a request through if its engine reports an error. Wayfinch also removes the default server for browser experiments. Upstream projects can use that channel to switch off a faulty feature remotely, so establish what is lost and what replaces it. Assignments A3 to A6 own these gaps. The [service register](services.md) recommends getting permission from Brave and settling Google's Safe Browsing terms before a beta.

**Pass.** On a connected test machine, valid lists arrive, load, block a harmless provider test address and survive a restart. Altered or stale data is refused or reported. The reviewer has an explained list of every background destination seen.

### 5. Recall privacy

**Claims to test**

1. Turning on Recall allows search only. It creates no key or database and records nothing.
2. Recording needs a fresh review of both site lists each session. Approval is never saved.
3. Stop, turning the feature off, removal and closing the profile's last regular window end approval. Reports still in the queue are discarded.
4. Private windows, listed sites, source view, error pages, sandboxed documents and pages with a detected password field are not recorded. An uncertain check means no recording.
5. The page needs five continuous seconds in front. Locking the PC, two idle minutes, navigation or changing tabs restarts the wait.
6. Form values and frame text are never collected.
7. The database is always encrypted with a random key protected for the Windows account. An unreadable key, list or database is never replaced.
8. Forget and clear remove entries from the page, visit, closed-tab, word and search tables. They do not promise physical erasure.

**Start with** [capture.cc](../windows/browser/capture.cc), [extract.js](../windows/recall/extract.js) and [its limits](../windows/recall/README.md#limits), [core/src/recall](../core/src/recall), [windows.rs](../bindings/src/windows.rs), [recall.rs](../bindings/src/recall.rs) and [test-recall.mjs](../windows/test-recall.mjs).

**Known gaps**

- The full address is stored, including its query and fragment. These can hold tokens or search terms. Site lists match only host and path.
- Password detection misses closed shadow roots, some custom editors and secrets printed as ordinary text. A password field that appears in a background tab goes unnoticed until the tab is active.
- The built-in sensitive list is mostly large US and global services.
- Software running as the same person can unwrap the key.
- Data, key and lists remain after the feature is removed or Wayfinch is uninstalled. Backups and freed disk space may keep traces.

**Pass.** Adversarial pages and timing races cause no capture before approval, after stop, in private windows or on excluded pages. Files on disk show no recorded plaintext, including temporary and journal files. The wording people see matches what is stored and what remains.

### 6. Setup

**Claims to test**

1. Setup accepts only a package signed by its built-in key, for this product and platform, containing exactly the listed files.
2. Paths, links, duplicate names, device names and oversized content are refused before they can write outside the install folder.
3. An older build is refused as an update. Going back is explicit and limited to one saved, verified version.
4. An interrupted operation returns to a working version, or finishes if it had already committed.
5. Setup changes only its own files and registry entries, never the default browser, and never deletes the profile.
6. The browser can start Setup only with one of two fixed actions.

**Start with** [Payload.cs](../windows/setup/Payload.cs), [Deployment.cs](../windows/setup/Deployment.cs) and the other `Deployment*.cs` files, [Program.cs](../windows/setup/Program.cs), [RuntimeAccess.cs](../windows/setup/RuntimeAccess.cs), [WindowsShell.cs](../windows/setup/WindowsShell.cs), [distribution.cc](../windows/browser/distribution.cc) and the [Setup tests](../windows/setup/tests).

**Known gaps.** The first download cannot be authenticated. Uninstalling erases the record of the highest accepted build. Lifecycle tests use a fake shell, so real shortcuts, registration and removal on clean accounts are unproven. The browser starts Setup without authenticating the file.

**Pass.** Malformed packages, fuzzed ZIP and manifest input, link and rename races, full disks and interruption at each step leave a verified version or a clear stop. Real registration matches the claims on a clean account.

### 7. Update keys

**Claims to test**

1. The private key is never in the repository, kit, package or Setup.
2. The build refuses a package whose Setup trusts a different key.
3. Packages use RSA with at least 3072 bits and SHA-256. Setup rejects a shorter key.

**Start with** [release_package.py](../windows/release_package.py), [distribute.py](../windows/distribute.py), the [trust notes](security.md#trust-in-setup-and-packages) and [the release list](distribution.md#before-a-public-release).

**Known gaps.** This is a development key on one builder's Windows account. Software running as the builder can sign with it. There is no rotation, revocation, expiry, second signer, signing log or publisher certificate. Losing the key strands installed copies. If it is stolen, installed copies have no way to stop trusting it. Setup never checks online, so it cannot report a newer or withdrawn version. Assignments E1, E2 and E5 own the replacement. The [signing and hosting options](signing-and-hosting.md) await the owner's decision.

**Pass for Stage 1.** The current claims hold and the reviewer accepts the E1 design, or lists what must change. The design must cover theft, loss, rollover, expired metadata and an emergency stop.

**Pass for Stage 2.** A test key can be rotated and revoked on installed copies. Development packages, replayed metadata and withdrawn builds are refused.

### 8. Incident handling

**Claims to test.** The process is a draft, so review it as a design. It says a private report reaches a named security lead, the release owner pauses before investigating a stop-level report, and testers hear what happened and what to do.

**Start with** the [release decision](windows-mvp.md#release-decision), the [roadmap's 72-hour target](roadmap.md#what-the-early-trials-left-open) for upstream security fixes, and the draft [reporting and response process](trial/reporting.md) from assignment F3.

**Known gaps.** On December 31, 2026, the repository had no security policy and GitHub's private vulnerability reporting was off. The draft defines roles and response times, but no one has been named or has accepted them. The 72-hour target has never been timed. People with a preview learn of a fix only if someone tells them.

**Pass.** In a tabletop exercise, named people receive a private report, rate it, pause delivery, ship a fixed test build and tell testers. Run three cases: a Chromium fix, a Recall privacy leak and a stolen signing key.

## Effort

These are planning estimates based on the amount of Wayfinch code and the tests each area needs. They are not quotes. One person-day is one experienced reviewer for one day. Ask each candidate to replace them.

| Area | Person-days | Main skill |
| --- | --- | --- |
| Browser boundary | 5–8 | Chromium browser process, WebUI and Mojo |
| Permissions | 2–3 | Chromium settings and policy |
| Package loading | 2–3 | Windows native code and Rust FFI |
| Protection data | 3–5 | Network testing and Chromium services |
| Recall privacy | 5–7 | Browser isolation, SQLite and privacy |
| Setup | 4–6 | Windows, .NET and installer attacks |
| Update keys, current design | 2–3 | Signing and update systems |
| Incident handling | 1 | Security operations |
| Kickoff, build access and report | 4–6 | |
| Retest | 2–4 | |
| **Total** | **30–46** | Usually two people with different skills |

Reviewing the future update service and key rollover needs roughly another 3–5 days once they exist. If money is short, fund **browser boundary, Recall and Setup** first, at 14–21 days plus reporting and retest. Record the other areas as unreviewed.

Allow calendar time for scheduling, fixes and retest. A new Chromium base or a change to a reviewed file can require part of the work again.

## Choosing a reviewer

**Required**

- Published or referenced work on Chromium, another browser or a comparable sandboxed desktop application
- Windows native code and installer experience, in one person or across the team
- Named people doing the work, with time to retest
- A written method, coverage notes and reproducible findings
- Agreement to publish at least a summary, including limits and unfixed issues

**Useful.** Rust FFI, .NET, SQLite encryption, update-system design and browser privacy research.

Ask for two sample reports and a short description of how they would attack areas 1 and 5. Compare candidates on those answers, the named people and retest terms before price.

### Conflicts of interest

- The reviewer has written no Wayfinch code, design or tests, and will not write the fixes they retest. Suggested fixes are fine.
- They disclose any job, contract, investment, close personal relationship or competing product involving the owner, Wayfinch, Brave or a selected signing or hosting provider. Disclosure lets the owner decide. A direct role in Wayfinch rules them out.
- Payment never depends on the result, severity, release date or a favorable statement. Agree on a fixed fee or day rate.
- The owner may correct facts and delay details until a fix ships. The owner may not remove a finding, change a rating or edit the conclusion. Record disagreements beside the finding.
- A funder may see the report. It gets no vote on the findings.
- The reviewer says which AI tools they use and does not send private findings to a service without permission. A named person verifies every finding and signs the report.

## Findings

### Severity

The reviewer sets the rating. Use [Chromium's severity guidelines](https://chromium.googlesource.com/chromium/src/+/main/docs/security/severity-guidelines.md) for engine-style bugs and this table for Wayfinch's own promises. A CVSS score is optional.

| Rating | Examples | Effect on release |
| --- | --- | --- |
| **Critical** | A website runs code outside the sandbox. Someone without the key installs code through an update. Recorded text leaves the PC. | Stop delivery. Fix and retest before any build goes out. |
| **High** | A website reaches a Wayfinch command. Recall records without approval, after stop or in a private window. Another Windows account reads the index. | Blocks the trial and public beta until fixed and retested. |
| **Medium** | A protection fails silently in a realistic case. A deletion leaves searchable entries. An attack needs unusual steps. | Fix before the public beta, or have the owner accept it in writing with a reason and date. |
| **Low** | Limited impact or a missing second layer of defense. | Track with an owner. |
| **Note** | An improvement or unclear wording with no shown security effect. | Optional. |

Blocking on High goes further than the current [release decision](windows-mvp.md#release-decision), which names critical findings. The owner needs to confirm it.

The trial's [S0 to S3 levels](trial/reporting.md#severity) set how fast the team responds. If testers hold an affected build, treat Critical and High findings as S0. Treat a Medium finding that would hold the public rollout as at least S1. The team can choose a faster response, but it cannot lower the reviewer's rating.

### Reporting

1. Before work starts, the owner and reviewer test one private channel. [GitHub private vulnerability reporting](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configure-for-a-repository) is a suitable default. It is free for a public repository and currently off. Use encrypted email or file transfer until it is on.
2. **Never use a public issue, pull request, commit message or chat for an unfixed finding.** Put fixes in a private advisory branch.
3. Send Critical and High findings the day they are confirmed. Send the rest at agreed checkpoints.
4. Include the build ID, area, claim, steps, impact, rating, suggested fix and any uncertainty. Use synthetic data in the proof.
5. Acknowledge within two working days, or within the faster [stop-level time](trial/reporting.md#severity) if testers hold the affected build. Agree on a disclosure date. A proposed default is after the fix ships, and no later than 90 days after the report.
6. Send an engine flaw to its maintainers under their policy. Use [Chromium's reporting page](https://www.chromium.org/Home/chromium-security/reporting-security-bugs/) or [Brave's security contact](https://brave.com/.well-known/security.txt). Agree who reports it.

Tester reports follow the [trial reporting process](trial/reporting.md). Its security lead sends suspected vulnerabilities to the reviewer through the private channel.

### Retest

- The reviewer tests the fix on a named build and runs the original proof again, plus close variants.
- Status is **fixed**, **partly fixed**, **not fixed**, **accepted by the owner** or **not retested**. The implementation team cannot mark its own fix as independently verified.
- Each Critical or High fix gets a regression test where one is practical.
- F7 records the reviewed build, finding, fixing commit, retested build and result. If a later candidate changes affected files, repeat that retest.

## What to send

- [ ] This page, the [security notes](security.md), [Windows notes](windows.md), [module design](modules.md) and [distribution guide](distribution.md)
- [ ] The exact commit, Brave and Chromium revisions, and generated source changes
- [ ] A browser kit, a signed test bundle and symbols, with hashes, sent privately. None is published today.
- [ ] A second signed bundle for update tests. Use a key made for the review and never the development or release key.
- [ ] Test results for that exact build, including failures and skipped suites
- [ ] Synthetic profiles and a clean Windows 11 x64 test environment from F1
- [ ] Any unfixed finding already known to the owner, through the private channel
- [ ] A technical contact, the private channel, written permission to test and agreed dates

The permission covers the supplied builds and test machines. It excludes Brave's, GitHub's and search providers' services, other people's data and denial-of-service testing.

## Where to find a reviewer

These pages were checked on December 31, 2026. Terms change, so confirm them before applying. Listing an option is not an endorsement. Nobody was contacted, and availability and prices are unknown.

### Independent firms

Hiring directly needs a budget but has no adoption test. The fit column reflects each firm's public pages. Ask every firm for comparable browser work.

| Firm | Why consider it |
| --- | --- |
| [Cure53](https://cure53.de/) | Publishes reports. Its [Tor audit](https://www.torproject.org/static/findoc/code_audits/Cure53_audit_jan_2024.pdf) included browser applications, though Tor Browser is based on Firefox. |
| [Trail of Bits](https://trailofbits.com/services/) | Application security reviews of code and design, with a large [public report library](https://github.com/trailofbits/publications). |
| [X41 D-Sec](https://www.x41-dsec.de/) | Source code audits, with published open source reports. |
| [Include Security](https://includesecurity.com/) | Lists client applications, reverse engineering and exploit development. |
| [Doyensec](https://doyensec.com/) | Lists desktop applications and reverse engineering. |
| [Radically Open Security](https://www.radicallyopensecurity.com/) | A nonprofit security consultancy. |

An independent researcher with published Chromium or Windows work is also reasonable for one area. The same conflict and reporting rules apply.

### Audit funds

**Wayfinch is unlikely to qualify for most of these now.** It is a new repository with no public release or measured use, and most funds look for adoption or critical importance.

| Program | What it offers | Eligibility and fit |
| --- | --- | --- |
| [OSTIF](https://ostif.org/get-an-audit/) | Scopes and manages audits, and helps find sponsors. It says first audits could range from $30,000 to $200,000. | A funded audit needs evidence of wide or critical use. Ask whether it would manage an audit the owner pays for. |
| [OTF Security Lab](https://www.opentech.fund/labs/security-lab/) | Free audits and design reviews by partner firms. | Open to internet freedom tools, including projects OTF has not funded. [Early-stage reviews are welcome](https://docs.opentech.fund/otf-application-guidebook/our-labs/security-lab), and findings are published after a disclosure period. **The best free option to try** if the owner can make an honest internet freedom case. |
| [NLnet Restack](https://nlnet.nl/restack/) | Grants of €5,000 to €50,000. [Security audits qualify](https://nlnet.nl/restack/eligibility/), and funded projects can get audit help. | Closes **January 3, 2027 at 12:00 CET**. More calls are expected until the budget is allocated. Research and development must be the main aim, with a strong European dimension. [Applications](https://nlnet.nl/propose/) should be written by people, and ask about AI use in both the proposal and the code. |
| [Sovereign Tech Resilience](https://www.sovereign.tech/programs/resilience) | Security audits and other support from partner firms. | For [foundational open source](https://www.sovereign.tech/programs/resilience/criteria), judged on relevance, prevalence and vulnerability. Poor fit today. |
| [Alpha-Omega](https://alpha-omega.dev/grants/how-to-apply/) | Security grants in quarterly rounds. The next opens January 1 and closes January 31, 2027. | For critical open source under an OSI-approved license. Poor fit today. |
| [GitHub Secure Open Source Fund](https://github.com/open-source/github-secure-open-source-fund) | $10,000 per project plus training and access to security experts. It does not provide an independent audit. | Current maintainers aged 18 or older, in a GitHub Sponsors region, with demonstrated adoption. Rolling applications. Poor fit until people use Wayfinch. |

The older NLnet NGI Zero Commons Fund [closed to new applications](https://nlnet.nl/commonsfund/) on June 1, 2026.

**Recommended order.** Ask two or three firms for a quote on the reduced scope now. Apply to OTF in parallel if the mission fits. Return to the adoption-based funds after a public beta. Do not hold the update-key design for a grant decision.

## Draft invitation

The owner should replace the bracketed text, check the facts and send this personally.

> **Subject: Security review of a Chromium-based Windows browser**
>
> Hello [name],
>
> I'm looking for an independent security reviewer for Wayfinch, an open source Windows browser built on Brave Core and Chromium. It is a preview tested with synthetic data and has not been released to the public.
>
> I'd like a review of the code we add to the engine, an optional feature that records and searches pages locally, and our Windows installer. A wider scope adds permissions, native package loading, protection updates, signing keys and incident handling. A general Chromium audit is out of scope.
>
> The claims, starting files, known gaps and pass conditions are here: [link to this page at a fixed commit]
>
> Our planning estimate is 30–46 person-days for everything, or 14–21 days plus reporting and retest for the first three areas. I'd value your own estimate.
>
> Could you tell me:
>
> - who would do the work, and what browser or Windows work they have published
> - which areas you would take, how you would test them and what you would leave out
> - your fee, earliest start date and retest terms
> - any connection to Wayfinch, its owner, Brave or a competing browser
> - whether you agree to private reporting and a published summary
>
> Payment would not depend on what you find. You would set the severity ratings, and I would not edit your conclusions. Please don't start testing or send vulnerability details until we have agreed on scope, written permission and a private channel.
>
> Thank you,
> [owner]

## Decisions for the owner

1. Choose the full or reduced first scope, a budget and a source for the reviewer.
2. Turn on private vulnerability reporting, or name another private channel, before sending the invitation.
3. Name the technical contact, security lead and release owner.
4. Confirm that High findings block the trial, along with the two-day acknowledgment and 90-day disclosure limit.
5. Decide whether the full report or a summary will be public.

**Not established here.** Reviewer availability, prices and funding acceptance are unknown. So is the behavior of a compiled browser at this commit. This page is a scope for review and gives no assurance that Wayfinch is secure.

# Reporting and response

**Draft. Awaiting owner approval and qualified review.** The private routes are not open yet. Response times are proposals until named people accept them.

## Send a private report

| Report | Route | Status |
| --- | --- | --- |
| Security flaw or privacy problem | GitHub private vulnerability reporting, under **Security → Report a vulnerability** | **Not available.** It was off on December 31, 2026. The owner needs to turn it on. |
| Security flaw or privacy problem, without a GitHub account | `[PRIVATE SECURITY CONTACT]` | Not set up |
| Weekly log or any other trial problem | `[PRIVATE TRIAL CONTACT]` | Not set up |
| Withdrawal | `[PRIVATE TRIAL CONTACT]` | Not set up |

Start an urgent subject line with `URGENT` and your tester code. Put no details in the subject. If a private route fails, don't use a public issue instead. Until one works, the trial can't start.

Use the [diagnostic form](diagnostics.md#diagnostic-form) and leave out everything on the [never-send list](diagnostics.md#never-leaves-the-pc). To report exposed data, describe its type, for example "a saved page appeared after I cleared Recall". Don't send the data.

Public issues suit bugs that anyone can reproduce with made-up data. Trial reports, security flaws and anything about a person belong in a private route.

## Severity

Support chooses the higher level when unsure. Only the release owner can lower S0 or S1, with a written reason. Times count from receipt.

| Level | Examples | First reply | Action |
| --- | --- | --- | --- |
| **S0 · Stop** | Private data disclosed, unexpected sensitive traffic, silent activation or recording, an exploitable flaw, widespread data loss, a harmful or untrusted update | `[4 hours]` | Pause the trial. Tell every affected tester what to do. |
| **S1 · Serious** | Missing protection updates or warnings, failed update with no recovery, data loss for one tester, a private window leaving data behind | `[1 working day]` | Hold new installs and updates. Resume only after a verified fix. |
| **S2 · Broken task** | Repeated crashes, a common site type or sign-in fails, a feature won't start, an accessibility barrier blocks a task | `[3 working days]` | Assign an owner and target build. Give a workaround if one exists. |
| **S3 · Minor** | Cosmetic fault, confusing text, a rare fault with an easy workaround | `[5 working days]` | Add to the weekly review. |

Every item that would [hold a public rollout](../windows-mvp.md#release-decision) is at least S1. An accessibility barrier is rated by the task it blocks.

## Who responds

Name a person and a backup for each role in the private trial records. One person can hold several, except that the independent reviewer must be outside the implementation team.

| Role | Owns |
| --- | --- |
| **Trial coordinator** | Consent, builds, tester contact, weekly totals, withdrawal |
| **Support lead** | Reading reports daily, first replies, severity, duplicates |
| **Security lead** | Security reports, containment, coordinated disclosure |
| **Privacy lead** | Exposure, excess data in reports, deletion, disclosure changes |
| **Engineering owner** | Reproduction, fixes, checks on the exact build |
| **Release owner** | Pausing and resuming, S0 and S1 closure, final release evidence |
| **Independent reviewer** | Assessment of security findings and affected fixes, arranged under F2 |

## From report to fix

1. **Acknowledge.** Give the report a private number. Remove excess data using the [handling steps](diagnostics.md#when-support-receives-too-much).
2. **Rate and route.** Choose a severity and one owner. Send security and privacy reports straight to their leads.
3. **Contain.** For S0, the release owner pauses first and investigates second. Today that means withholding files and messaging testers directly, because there is no hosted update service or remote switch.
4. **Reproduce.** Use the exact build with synthetic data.
5. **Fix.** Produce a new build number. List which checks have to run again.
6. **Verify.** Repeat the steps on the fixed build, ideally by someone other than its author. Ask the tester to confirm only if they're happy to.
7. **Close.** Tell the tester the result. Record the affected and fixed versions.

For S0 and S1, tell testers what happened, who is affected, what to do now and when they'll hear next. Say what isn't known yet. The privacy lead checks whether anyone else must be notified by law. This draft doesn't settle that question.

Resume after a pause only when the release owner records the cause, the fixed build, the repeated checks and the message sent to testers.

## Reproduction steps

Testers can fill this in without naming a site.

```text
Tester code, version and build:
Before the problem (window type, features on, first use or existing profile):
Steps:
1.
2.
3.
Expected:
Happened:
How often, and out of how many tries:
Also happens in another browser? (yes / no / not tried)
Also happens with Shields down? (yes / no / not tried)
Also happens with optional features off? (yes / no / not tried)
Workaround:
```

Skip any check that would mean visiting an unsafe page or repeating data loss.

**For engineering.**

1. Use a clean, separate Windows account and install the exact version and build. Record its package hash.
2. Create a fresh profile with synthetic data. Match the reported feature state and window type.
3. Follow the steps on a local or test-pack page of the same category. Try once more with no optional features.
4. Repeat enough times to match the reported frequency, or at least 10 times for an intermittent fault.
5. Record the environment, expected result, observed result, number of tries and owner.
6. Compare with the previous build if a regression is possible. Use another profile, because an older browser may not read newer data.
7. Mark the result **reproduced**, **not reproduced** or **needs hardware**. Not reproduced doesn't mean fixed.

Never copy a tester's profile to reproduce a problem.

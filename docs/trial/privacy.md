# Privacy disclosure · Wayfinch trial

**Draft. Awaiting owner approval and qualified legal and privacy review.** This describes the development source as of December 31, 2026, with engine hooks for Brave Core 1.104.24 and Chromium 160.0.8195.60. Recheck it against the trial candidate.

**PENDING A3** marks something that needs measured network traffic. **PENDING A4** marks an undecided service, provider or term. Testers must not be invited while either mark remains.

## In short

- Wayfinch needs no Wayfinch account. We found no Wayfinch-operated server, usage reporting or trial reporting in its own code.
- Recall data and blocking rules are kept on your PC. Wayfinch's own code has no function that uploads them.
- Websites, your search engine and some Brave or Chromium services do receive connections. We haven't finished measuring them.
- Nothing about the trial is sent automatically. You write and send each report yourself.

## What stays on your PC

The usual data folder is `%LOCALAPPDATA%\Wayfinch\Development\User Data`. Wayfinch keeps its own files in a `Wayfinch` folder inside each browser profile.

| Data | What it holds | Protection | How to remove it |
| --- | --- | --- | --- |
| Ordinary browser data | Bookmarks, history, cookies, site data, settings and anything else the engine saves | Managed by the Brave and Chromium engine. Not reviewed here. | **Clear browsing data**, or delete the profile |
| `appearance.json`, `modules.json` | Palette and mode. Which optional features are added and on | Plain text | Delete the profile |
| `blocking.txt` | Your request blocking rules | **Plain text** | Delete the profile. Turning off or removing the feature keeps it. |
| `recall.db` and related database files | Recorded pages and visits | Encrypted | **Forget** one page or **Clear Recall history**, or delete the profile |
| `recall.key` | The key to the Recall index | Protected by Windows for your account | Delete the profile |
| `recall.rules` | Your sensitive and excluded site lists | Protected by Windows for your account | Delete the profile |
| Setup records | Installed files, highest build accepted, shortcut choices and Windows app entries | Plain files and registry entries | Uninstall |
| Engine registry records | Startup, clean-exit and settings-integrity records | Windows registry | Uninstall leaves them |

Software running under your Windows account can read plain files and could ask Windows to unlock the protected ones. Deleting isn't a secure erase, and backups may keep copies. **Uninstalling Wayfinch keeps your profile.** See [Leave the trial](tester-guide.md#leave-the-trial).

### Request blocking

When it's on, request blocking sees the address, type and method of each request it checks, plus the site you're on. It doesn't receive page content, keeps no request log and doesn't run in private windows. It uses only the rules you enter and downloads no lists.

### Recall

Turning Recall on lets you search saved pages. It doesn't record anything. Each recording session starts only after you review two site lists and agree.

While recording, Recall reads pages kept in front for five seconds. It saves the **address, title, readable text of up to 200 KiB, visit time, time on the page and scroll position**. It also keeps a tab number for each visit, a word list, and a checksum and size of the text.

- **Skipped.** Private windows, form entries, sites on your lists and pages with a detected password field. If such a field appears later, Recall removes its saved copies of that page. Detection isn't perfect, so a sensitive page can still be recorded.
- **Kept.** Pages don't expire by age. When saved text passes 300 MiB in a profile, Recall removes the oldest text first and keeps the address, title and visit details. There is no setting for this limit.
- **Stopping.** Stopping, turning off or removing Recall keeps saved pages. Closing the profile's last regular window ends the session.
- **Clearing.** This removes saved pages and visits. The encrypted file, key and site lists stay.

### Private windows

Closing the last private window clears its cookies and site data. Downloads and bookmarks you saved remain. Websites, your network operator and your internet provider may still see your activity.

## What leaves your PC

Any server the browser contacts receives your network address and the technical details needed to connect.

| Connection | What we know today | Still open |
| --- | --- | --- |
| **Websites you visit** | The site and services on its pages receive your requests and whatever you submit | How Shields and other engine protections change this in the trial build. **PENDING A3** |
| **Your search engine** | Receives a search when you submit it. Text you type in the regular address bar is sent for suggestions only if you turn that on. It is off by default. | Default provider and terms in each region. **PENDING A4 and B3** |
| **Component updates** at `go-updater.brave.com` | Fresh regular and private profiles tried to check eight protection and compatibility components, even with no optional features | Exact data sent, download hosts, frequency and private-mode behavior after success. **PENDING A3.** Provider terms and access. **PENDING A4** |
| **Dangerous-site lists** at `safebrowsing.brave.com` | A longer test of a regular profile saw attempts to update threat lists | Whether page or download checks send further data, and what. **PENDING A3.** Provider terms and access. **PENDING A4** |
| **Crash and diagnostic reports** | Wayfinch adds no crash reporter. The engine has its own code, and Wayfinch Settings doesn't show its state. | Whether dumps are saved or sent, and the default. **PENDING A3 and A4** |
| **Other engine features** such as extensions, site notifications, sync, spelling, translation and secure DNS | Not measured. No claim is made that they are absent or inactive. | Data, trigger, recipient and decision for each. **PENDING A3 and A4** |

The [startup tests](../windows.md#startup-connections) behind the two update rows blocked all outside connections. They show what the browser tried to reach. They do **not** show what it sends once connected, or its traffic during normal browsing.

### Analytics and usage reporting

Brave product analytics and usage reporting default to off. An existing choice or a managed policy can override that. **Settings → Privacy → Brave data collection** shows both and lets you turn them off. The development configuration also leaves out the periodic usage updater. These are settings and build choices. Measured confirmation that no related traffic occurs is **PENDING A3**.

The same configuration omits Brave Ads, News, Rewards, Talk, VPN, Wallet, Playlist, Speedreader, Tor, Web Discovery and AI chat, and Chromium's local AI model service. A2 must confirm that the release build does too.

### Wayfinch updates and features

Setup never checks online. You choose an update file yourself. Optional features are copied from the installed package and are not downloaded. **This will change** if the signed beta adds a hosted update service or feature downloads. This section must be rewritten and approved first.

## What the trial collects

| Information | Why | Who sees it | Kept until |
| --- | --- | --- | --- |
| Name, contact and consent choices | Run the trial and send safety messages | Trial coordinator | `[30 days after the trial]` |
| Weekly logs | Measure use, reliability and compatibility | Coordinator, support and engineering, under a tester code | `[30 days after the trial]` |
| Problem reports and chosen [diagnostic fields](diagnostics.md#allowed-fields) | Reproduce and fix problems | People handling the report | `[30 days after the trial]` |
| Totals that identify nobody | Decide whether to release | May be public | Kept |

The mailbox, form or GitHub service carrying your message is another recipient with its own terms. `[NAME THE PROVIDER, ITS LOCATION AND TERMS]`

We don't ask for addresses, page text, titles, search terms, Recall data or rules. If you send them by mistake, we'll [delete them](diagnostics.md#when-support-receives-too-much) and tell you.

## Your choices

You can skip any log, report or optional feature, change your consent, ask for a copy or correction of your trial records, ask us to delete them, or leave. Contact `[PRIVATE TRIAL CONTACT]`. We can't delete information held by websites, search engines or Brave.

`[LEGAL IDENTITY OF THE ORGANIZER, LEGAL BASIS, REGIONS, INTERNATIONAL TRANSFERS, COMPLAINT ROUTE AND OTHER REQUIRED NOTICES, FROM QUALIFIED REVIEW]`

## Where these statements come from

| Statement | Source |
| --- | --- |
| Recall fields, limits and deletion | [Recording host](../../windows/browser/capture.cc), [schema](../../core/src/recall/schema.sql), [limits](../../core/src/recall/record.rs), [retention](../../core/src/recall/retention.rs), [Windows key and lists](../../bindings/src/windows.rs) |
| Rules and feature state | [Profile host](../../windows/browser/profile.cc), [request hook](../../windows/browser/filter.cc), [module registry](../../core/src/modules.rs) |
| Analytics defaults and omitted services | [Preparation hooks](../../windows/prepare.py), [build preset](../../windows/browser/lean.gni), [Settings handler](../../windows/browser/settings.cc) |
| Startup connections | [Network test](../../windows/test-network.mjs) and its [recorded results](../windows.md#startup-connections). Not rerun for this draft |
| Installation, updates and removal | [Setup source](../../windows/setup) and [distribution guide](../distribution.md) |

The finding that Wayfinch adds no server or upload code comes from reading and searching this repository. It doesn't cover the Brave and Chromium source or a compiled build.

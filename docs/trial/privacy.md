# Privacy disclosure · Wayfinch trial

**Draft. Awaiting owner approval and qualified legal and privacy review.** This describes the development source as of December 31, 2026, with engine hooks for Brave Core 1.104.24 and Chromium 160.0.8195.60. Recheck it against the trial candidate.

Descriptions of online services come from the [service register](../services.md), and **S** numbers refer to its rows. The register is based on source and published terms. It ran no build and captured no traffic.

- **PENDING A3** means nobody has measured this traffic yet.
- **PENDING A4 sign-off** means the choice to keep, replace or disable a service is a recommendation the owner hasn't approved. No provider has given permission.

Testers must not be invited while either mark remains.

## In short

- Wayfinch needs no Wayfinch account. We found no Wayfinch-operated server, usage reporting or trial reporting in its own code.
- Recall data and blocking rules are kept on your PC. Wayfinch's own code has no function that uploads them.
- Websites, your search engine and services run by Brave, Google and others can receive connections. Some start without being asked. None of this traffic has been fully measured.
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

Unless noted, any service below also receives your IP address and ordinary request headers. What happens in practice, including in private windows, is **PENDING A3** for every row. Each recommendation is **PENDING A4 sign-off**.

**Websites you visit** and the services on their pages receive your requests and whatever you submit.

### Connections that can start on their own

| Service | What the source says is sent | Your control | Recommendation, PENDING A4 sign-off |
| --- | --- | --- | --- |
| **S1 · Component updates**, Brave. `go-updater.brave.com` and Brave's download hosts | Component IDs and versions, and browser and system version details. Checks are set for every five hours. | No setting found | Keep if approved, or replace |
| **S2 · Dangerous-site checks**, Brave's proxy to Google data. `safebrowsing.brave.com` | List status about every 30 minutes. If an address might match, a short prefix of its hash. The address itself isn't sent. | Settings → Security | Keep if both approve, or replace |
| **S3 · Download checks**, Brave's proxy to a Google service. `sb-ssl.brave.com` | The file's hash, size, type, signature and details from program headers, plus details of files inside archives. Brave's code first removes the web address, file name, language, referring pages and paths inside archives. | Settings → Security | Keep if both approve, or disable and say so |
| **S4 · Wi-Fi sign-in check**, Brave. `detectportal.brave-http-only.com` | A plain, unencrypted HTTP request when a page load suggests a Wi-Fi sign-in page | **None.** The setting has no effect in this engine. | Replace |
| **S5 · Secure DNS**, your own DNS provider if it supports this | Names of the sites being looked up | Settings → Security | Keep |
| **S6 · Extension updates**, Google. Expected at `update.googleapis.com` and `clients2.google.com` | IDs and versions of your installed extensions, and the browser version. This can show Google which extensions you use. | Remove the extension | Keep if approved |

Download checks can cover files you'd consider private. A hash doesn't contain the file, but someone who already has the same file can recognize it.

The only observations so far are the [startup tests](../windows.md#startup-connections). With outside connections blocked, the browser tried to reach the S1 and S2 update addresses, even with no optional features. No request has been shown to succeed.

### Searching

| What you do | What is sent | Recommendation, PENDING A4 sign-off |
| --- | --- | --- |
| **S15 · Search** | Your search terms go to the engine you chose. The source adds **Brave partner codes** to search addresses for DuckDuckGo, Qwant, Startpage, Ecosia, Yandex and Yahoo! JAPAN. The register infers that these searches would be counted under Brave's arrangements. Wayfinch has no agreement with these providers. | Replace the codes. Keep engines after review. |
| **S16 · Suggestions as you type** | Text typed in the regular address bar goes to your search engine. **Off by default.** | Keep off by default |
| **S32 · Backup results in Brave Search** | Search terms go to Google. Described as opt-in. | Disable |

### Services you or a website can start

| Service | What can be sent, and to whom | Recommendation, PENDING A4 sign-off |
| --- | --- | --- |
| **S7 · Chrome Web Store** | Extension ID and browser version to Google. The store also sees your visit. | Keep if approved |
| **S8 · Extensions hosted by Brave** | Extension ID and version to Brave | Disable |
| **S9 · Protected video, Widevine** | A component request to Google, then license requests to the video site. Off until you accept a prompt. | Disable |
| **S10 · Translate** | **Page text** and languages to Brave | Disable |
| **S11 · Sync** | End-to-end encrypted browser data and device records to Brave. Off until set up. | Disable |
| **S12 · Speech recognition on websites** | **Microphone audio** and language to Google. It may not work in this build. | Disable |
| **S13 · Location** | Whatever Windows uses to find your PC, to Microsoft. Needs site permission. | Keep |
| **S14 · Older location fallback** | Nearby Wi-Fi details to Brave's proxy. Needs site permission. | Disable |
| **S17 · Spelling dictionaries** | Dictionary language and version to Brave | Replace or disable |
| **S18 · Wayback Machine** | **The missing page's address**, without its fragment or login details, to the Internet Archive when you click | Replace or disable |
| **S19 · Broken-site report** | **The site's address**, settings, versions, any contact details you enter and an optional screenshot to Brave. **It doesn't reach the Wayfinch trial.** | Disable or replace |
| **S20 · Filter lists you add to Shields** | Regular requests to the list's host | Keep |
| **S21 · Signing in with a phone** | Encrypted sign-in messages through Google or another operator | Keep if approved |
| **S22 · Cast** | Discovery messages on your local network, and media to the device you choose | Disable |
| **S23 to S25 · Remote developer tools, Brave purchases and Brave help pages** | The requested engine version, purchase data or an ordinary page visit, to Brave | Disable the first two. Replace the help pages. |

The [tester guide](tester-guide.md#online-services-to-leave-alone) asks you to avoid several of these during the trial.

### Reporting and services meant to stay off

The states below come from source. Confirming that they produce no traffic is **PENDING A3**. Disabling all of them is the register's recommendation, **PENDING A4 sign-off**.

- **Crash reports, S29.** A crash dump can contain page data. The register found **no upload address in this build**. An official build adds Brave's, `cr.brave.com`, and a beta channel turns crash and metrics reporting on by default. The trial build must be checked for both before anyone receives it. Whether dumps are saved on your PC hasn't been established. Wayfinch adds no crash reporter of its own.
- **Product analytics and usage reporting, S26 and S27.** Both default to off in this build, and the periodic usage updater is left out. An existing choice or managed policy can override the defaults. **Settings → Privacy → Brave data collection** shows both and lets you turn them off.
- **Experiments, S28.** Wayfinch removes the default address. A command-line switch can still set one.
- **Brave's application updater, S30.** Not in this build. Release settings can add it.
- **Push messages, S31, and Google's spelling service, S33.** Off by default. Sites that rely on push can't notify you while closed.
- **Company cloud policy, S34.** The register infers that this applies only to enrolled devices. Managed PCs are outside this trial.
- **Text recognition for screen readers, S35.** The engine may download this component after recent use of the feature.

The development configuration also omits Brave Ads, News, Rewards, Talk, VPN, Wallet, Playlist, Speedreader, Tor, Web Discovery and AI chat, and Chromium's local AI model service. A2 must confirm that the release build does too.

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

You can skip any log, report or optional feature, change your consent, ask for a copy or correction of your trial records, ask us to delete them, or leave. Contact `[PRIVATE TRIAL CONTACT]`. We can't delete information held by websites, search engines, Brave, Google or other services.

`[LEGAL IDENTITY OF THE ORGANIZER, LEGAL BASIS, REGIONS, INTERNATIONAL TRANSFERS, COMPLAINT ROUTE AND OTHER REQUIRED NOTICES, FROM QUALIFIED REVIEW]`

## Where these statements come from

| Statement | Source |
| --- | --- |
| Recall fields, limits and deletion | [Recording host](../../windows/browser/capture.cc), [schema](../../core/src/recall/schema.sql), [limits](../../core/src/recall/record.rs), [retention](../../core/src/recall/retention.rs), [Windows key and lists](../../bindings/src/windows.rs) |
| Rules and feature state | [Profile host](../../windows/browser/profile.cc), [request hook](../../windows/browser/filter.cc), [module registry](../../core/src/modules.rs) |
| Analytics defaults and omitted services | [Preparation hooks](../../windows/prepare.py), [build preset](../../windows/browser/lean.gni), [Settings handler](../../windows/browser/settings.cc) |
| Online services, data sent and recommendations | [Service register](../services.md), rows S1 to S35 |
| Startup connections | [Network test](../../windows/test-network.mjs) and its [recorded results](../windows.md#startup-connections). Not rerun for this draft |
| Installation, updates and removal | [Setup source](../../windows/setup) and [distribution guide](../distribution.md) |

The finding that Wayfinch adds no server or upload code comes from reading and searching this repository. It doesn't cover the Brave and Chromium source or a compiled build. The service register covers engine services from source, and notes that this can miss a destination.

# Release notes · Wayfinch trial

**Draft. Awaiting owner approval and qualified review.** Written from the development source as of December 31, 2026. No signed trial candidate exists. Check every line against the final build.

**Version `[VERSION]` · Build `[BUILD]` · `[DATE]`**
Brave Core `[VERSION]` · Chromium `[VERSION]` · Windows 11 x64
SHA-256 `[PACKAGE HASH]`

This build is for invited testers. Read the [privacy disclosure](privacy.md) before installing and keep another browser available.

## What you can try

- **A browser that starts small.** Tabs, private windows, bookmarks and Brave Shields work with no optional features installed.
- **Your own look.** Choose from eight palettes, light or dark mode, and horizontal or vertical tabs.
- **Separate search choices.** Pick one search engine for regular windows and another for private ones. Sending text for suggestions as you type is off by default.
- **Request blocking, optional.** Write your own network rules. They work in regular windows and stay on your PC.
- **Recall, optional.** Search pages you chose to record. The index is encrypted on your PC. Turning Recall on doesn't start recording, and every recording session needs your approval.
- **Setup for one Windows account.** Install, update from a file, go back one version or uninstall without administrator access.

## Know before you install

- **Updates are manual.** The coordinator sends you a file. Wayfinch can't tell you that a newer version exists. `[RECHECK AFTER E4 AND E8]`
- **Setup has no publisher signature in the current development build.** The trial must not start with an unsigned build. `[CONFIRM SIGNER AFTER E5]`
- **Uninstalling keeps your profile.** Follow [Leave the trial](tester-guide.md#leave-the-trial) to delete it.
- **Going back doesn't restore your profile** and brings back flaws fixed in the newer version.
- **Some pages still say Brave.** The browser uses Brave Core and Chromium, and some services belong to Brave.

## Known limits

- **Protection data.** Startup tests saw the browser *try* to fetch component and dangerous-site lists while connections were blocked (S1, S2). Successful delivery is unproven. **PENDING A3 and A5.**
- **Background connections.** The [service register](../services.md) lists what the source can contact. None of it has been fully measured. **PENDING A3.**
- **Download checks** can send a file's hash, size, type, signature and other file details through Brave to a Google service (S3). **PENDING A4 sign-off.**
- **Wi-Fi sign-in checks** contact Brave over unencrypted HTTP, and the setting to turn them off has no effect (S4). **PENDING A4 sign-off.**
- **Extension updates** are expected to tell Google which extensions you have and their versions (S6). Whether extensions will be offered is **PENDING A4 sign-off.**
- **Search addresses** carry Brave partner codes for DuckDuckGo, Qwant, Startpage, Ecosia, Yandex and Yahoo! JAPAN (S15). Replacing the codes is recommended. **PENDING A4 sign-off.**
- **Crash upload** has no address in the current build. An official build adds Brave's, and a beta channel turns reporting on by default (S29). `[CONFIRM BOTH ARE OFF IN THIS BUILD]` Keeping upload off is **PENDING A4 sign-off.**
- **Some streaming sites won't play.** Protected video needs Widevine, which is off by default and recommended to stay off (S9). **PENDING A4 sign-off.**
- **Translate, sync, website speech recognition and push notifications** are recommended to stay off or be disabled (S10, S11, S12, S31). Don't rely on them. **PENDING A4 sign-off.**
- **Brave's broken-site form goes to Brave,** not to this trial, and includes the site's address (S19). Use the [private route](reporting.md#send-a-private-report) instead. **PENDING A4 sign-off.**
- Request blocking doesn't check top-level pages, WebSockets or private windows. If its engine reports an error, the request goes through.
- Recall can't recognize every sensitive page or sign-in form. It reads a page once per session and misses text that appears later.
- Recall's `long:` search filter is off, because Recall stops counting time once it reads a page. Typing `long:` searches for that word.
- Windows Hello and physical security keys haven't been tested.
- There is no regional search choice screen.
- `[ADD OPEN S2 AND S3 ISSUES FOR THIS BUILD]`

## Changes since the last trial build

| Changed | Check again |
| --- | --- |
| `[CHANGE, IN PLAIN WORDS]` | `[TASK FOR TESTERS]` |

State clearly if an update changes what is stored, sent or turned on. That also needs [new consent](README.md#if-something-changes-during-the-trial).

## Get help

Send problems [privately](reporting.md#send-a-private-report). Source and license information for this build is at `[MATCHING SOURCE LOCATION]`. `[CONFIRM AFTER E7 AND F8]`

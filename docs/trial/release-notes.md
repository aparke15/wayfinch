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

- Protection data. Startup tests saw the browser *try* to fetch component and dangerous-site lists while connections were blocked. Successful delivery is unproven. **PENDING A3 and A5.**
- Background connections during everyday use haven't been fully measured. **PENDING A3.**
- Which inherited online services will remain is undecided. **PENDING A4.**
- Request blocking doesn't check top-level pages, WebSockets or private windows. If its engine reports an error, the request goes through.
- Recall can't recognize every sensitive page or sign-in form. It reads a page once per session and misses text that appears later.
- Recall's `long:` search filter misses many pages you spent a long time on.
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

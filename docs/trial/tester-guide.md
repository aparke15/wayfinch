# Tester guide

**Draft. Awaiting owner approval and qualified review.** The steps below describe the current development installer. Recheck them on the trial candidate.

Start after you've signed the [consent form](consent.md) and the coordinator has given you a build privately. Please don't pass it on.

## Before you start

1. Check that you have a Windows 11 x64 PC that you own, your own Windows account and another browser.
2. Follow the [installation guide](../distribution.md#install). The coordinator will tell you the version and build to expect. **Settings → About → Manage installation** shows both.
3. If Setup is unsigned or the version differs from the one you were told to expect, stop and ask.
4. Keep your current default browser for week 1. Installing Wayfinch doesn't change it.

## What to try

Use low-risk sites and accounts you could afford to lose. Skip anything that makes you uncomfortable.

| Area | Tasks |
| --- | --- |
| Everyday browsing | Search, open and arrange tabs, use bookmarks, zoom and print, watch a video, open a PDF, upload and download harmless files |
| Private windows | Open one, browse, close it, and check that a site no longer remembers you |
| Signing in | Use a low-risk or test account. Sign in, sign out and restart |
| Permissions | Allow and refuse a camera, microphone, location or notification request |
| Settings | Change the search engine, palette, startup choice and tab layout, then restart |
| Accessibility | Use the keyboard, high contrast, larger text or any assistive technology you normally use |
| Request blocking, if you chose it | Install it, turn it on with the coordinator's sample rule, reload, turn it off, remove it |
| Recall, if you chose it | Review the site lists, record a harmless public page, search, stop, forget the page, clear the history |
| Updates | Install an update file the coordinator gives you. Check the version and that your settings remain |

**Outside the trial.** Avoid banking, health, legal, government and work accounts, real payments, other people's data, security testing of websites, managed PCs, and your only copy of any file or bookmark. Don't edit files in the profile or program folders. Go back to an earlier version only if the coordinator asks. Your profile is [not rolled back](../distribution.md#go-back) with the browser.

### Online services to leave alone

These can send personal details to Brave, Google or others, and [none is approved for the trial yet](privacy.md#services-you-or-a-website-can-start). Skip them unless the coordinator says otherwise.

- Don't use **Brave's broken-site report form**. It sends the site's address, and a screenshot if you add one, to Brave. Use our [private route](reporting.md#send-a-private-report).
- Don't set up sync or translate pages. Don't use speech recognition on websites.
- Don't install extensions or accept a prompt to install Widevine for protected video. Use your other browser for streaming sites that need it.
- Decline any offer to send crash reports, usage data or analytics.

## Four-week plan

| Week | Focus | Also do |
| --- | --- | --- |
| 1 | Core browser with no optional features | Restart at least once and send your first log |
| 2 | Add one feature you agreed to, or continue with the core | Check that it stayed off until you turned it on |
| 3 | Everyday use across an update, if one is ready | Note whether settings, tabs and features survived |
| 4 | Turn off and remove a feature, or repeat your most common tasks | Send your last log and choose whether to keep or remove Wayfinch |

Fill in the [weekly log](weekly-log.md) even if you barely used the browser. That tells us how much testing each version really had.

## If something goes wrong

- **Your data may be exposed, or something recorded, sent or turned on without your permission.** Stop using Wayfinch. Don't delete anything yet unless leaving it there puts you at risk. Send an [urgent private report](reporting.md#send-a-private-report) without the data itself.
- **Pages load without expected warnings, or an update fails.** Switch to your other browser and report it.
- **Something else is broken.** Report it privately using the [reproduction steps](reporting.md#reproduction-steps).

If the coordinator tells you to stop, close Wayfinch and wait for instructions. We can't switch off or update your copy remotely.

## Leave the trial

You can leave at any time. Tell `[PRIVATE TRIAL CONTACT]` your tester code and whether you want your records deleted. You don't need to give a reason, and you can do the steps below without telling us first.

1. **Save what you want to keep.** Bookmarks and settings in the Wayfinch profile are deleted in step 6. Files in your normal Downloads folder stay.
2. **Clear Recall, if you used it.** Open **Manage features**. With Recall on and recording stopped, choose **Clear Recall history…** and confirm. Step 6 also deletes Recall's files.
3. **Find your profile.** Open `brave://version/` and read **Profile Path**. The usual data folder is `%LOCALAPPDATA%\Wayfinch\Development\User Data`. If yours is elsewhere, ask the coordinator before deleting anything. Don't send us the path.
4. **Change your default browser** in Windows Settings if you had chosen Wayfinch.
5. **Uninstall.** Close every Wayfinch window. In Windows, open **Settings → Apps → Installed apps** and uninstall **Wayfinch Development**. If it stops partway, see [uninstall recovery](../distribution.md#uninstall).
6. **Delete the profile.** Uninstalling keeps it on purpose. Delete the `User Data` folder from step 3, then empty the Recycle Bin. This removes every Wayfinch profile on that Windows account, including bookmarks, history, saved site data, rules and Recall. A portable Wayfinch copy may use the same folder.
7. **Delete the downloads.** Remove the ZIP, extracted folder, update files and any reports you saved.

**What can remain.** Deleting files isn't a secure erase. Backups and file recovery tools may still hold copies. A few [startup and settings records](../windows.md#how-much-is-brave) can stay in the Windows registry. Some are shared with Brave development builds, so don't remove them by hand. Websites and services you used keep their own records.

**What we do.** The coordinator confirms your withdrawal within `[2 working days]`, stops routine contact and deletes your logs, reports and code if you asked, within `[30 days]`. We'll tell you about anything we can't delete, such as published totals. If we later find a serious problem that could still affect you, we'll contact you only if you ask us to keep your details for that.

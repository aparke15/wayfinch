# Feature manager design

**The Features page should show what is true now, and never do more than the person asked.** This design adds downloads, pauses and failures to today’s [Features page](windows.md#optional-features). It is the C2 handoff to C7, which connects it to the browser. The shipped page hasn’t changed.

[Try the prototype](#try-the-prototype) · [States](#states-and-wording) · [Transitions](#every-transition) · [What the host reports](#what-the-native-host-must-report) · [Decisions needed](#decisions-needed)

## The main ideas

- **The host reports facts and the page picks the words.** A saved choice, a file on disk and a running service are separate facts. Only a running service is shown as on.
- **Install never turns anything on.** Every path that fetches a file ends with the feature off, or still paused.
- **A pause ends only when someone chooses Resume.** A matching file makes a feature ready to resume. Resuming Recall never resumes recording.
- **Failures stay on the feature they affect.** Each says what happened, what still works and what to do next.
- **Removal is three separate choices**, listed together so people can compare them.

| Choice | What goes | What stays | How |
| --- | --- | --- | --- |
| **Remove from profile** | This profile’s entry. The feature stops here. | The shared file, this profile’s data and other profiles | Immediate. It can be undone with **Add to profile**, so it doesn’t ask first. |
| **Remove shared file…** | The program file every profile uses | Everyone’s data and choices | Explains the effect, then opens [Setup](distribution.md#remove-a-feature). Setup needs Wayfinch closed. |
| **Delete filter list…** or **Delete Recall data…** | This profile’s data for that feature | The feature, the shared file and other profiles | Asks first, with **Cancel** focused. The feature must be off. |

Data can be deleted even after the feature and its file are gone, so nobody has to reinstall Recall to erase what it saved. **Clear Recall history** stays in Recall’s own panel. It removes saved pages while Recall is on and keeps the key and site lists. **Delete Recall data** removes all three.

## Try the prototype

Open [index.html](../windows/prototypes/features/index.html) from a checkout. It needs no server or build. The controls at the top choose a state for each feature, a palette, longer text and what the next action does. **Browser event** plays an update, a withdrawn version or a lost connection. Every choice is in the address, so a view can be shared.

The prototype uses the shipped `modules.css` and `palettes.css`. The [additions](../windows/prototypes/features/features.css) are in their own file. The host is simulated, and sizes and profile counts are invented. Nothing is downloaded or saved.

| File | For C7 |
| --- | --- |
| [states.js](../windows/prototypes/features/states.js) | Facts to state, wording and allowed actions. Intended to move into the product. |
| [page.js](../windows/prototypes/features/page.js) | Rendering, focus and dialogs. A reference to adapt, because the shipped page also has Recall’s panels. |
| [host.js](../windows/prototypes/features/host.js) | The simulated host and the transition list. For tests only. |
| [fixtures.js](../windows/prototypes/features/fixtures.js) | One set of example facts for each state |
| `bench.js`, `bench.css` | Prototype controls. Leave these out. |

## States and wording

The seven states have 21 variants. Examples use Recall with invented sizes. Request blocking uses the same sentences with its own name and “filter list”.

<!-- states:start -->
| State and variant | Status line | Detail | Actions |
| --- | --- | --- | --- |
| Available · `download` | Not installed · 4.6 MB download | — | Install |
| Available · `offline` | Not installed · 4.6 MB download | This device looks offline. Installing needs an internet connection. | Install |
| Available · `included` | Not installed · 4.6 MB, included with this copy | You can install it without a connection. | Install |
| Available · `on-device` | Not in this profile · Already on this device | Adding it needs no download. | Add to profile |
| Available · `joining` | Not in this profile · Downloading for another profile | — | Add to profile |
| Downloading · `waiting` | Waiting to download | It will be added to this profile and stay off. | Cancel |
| Downloading · `receiving` | Downloading | It will be added to this profile and stay off. | Cancel |
| Downloading · `checking` | Checking the file | It will be added to this profile and stay off. | — |
| Installed, off · `ready` | Installed · Off | — | Turn on |
| Installed, off · `needs-file` | Off · File missing from this device | Recall is in this profile, but needs a 4.6 MB download before you can turn it on. | Download |
| Active · `on` | On · Not recording | — | Turn off |
| Paused · `waiting` | Paused · Not ready for this version of Wayfinch | Wayfinch was updated and there is no matching version of Recall yet. A later Wayfinch update may bring it back. Your Recall data is still in this profile. | Turn off |
| Paused · `needs-file` | Paused · File needed | Wayfinch was updated and needs a matching file for Recall. It’s a 4.6 MB download. Your Recall data is still in this profile. | Download, Turn off |
| Paused · `ready` | Paused · Ready to resume | Recall is ready for this version of Wayfinch. It won’t start until you resume it. Your Recall data is still in this profile. | Resume, Turn off |
| Paused · `withdrawn` | Paused · Stopped for safety | A problem was found in this version of Recall, so Wayfinch stopped it. A later Wayfinch update may bring it back. Your Recall data is still in this profile. | Turn off |
| Unavailable · `version` | Not available in this version of Wayfinch | Browsing works without it. | — |
| Unavailable · `withdrawn` | Withdrawn for safety | A problem was found in this version of Recall. Browsing works without it. | — |
| Failed · `download` | Not installed · Download failed | The connection dropped before the download finished. Nothing was installed. | Try again, Dismiss |
| Failed · `damaged` | Off · Shared file damaged | The file on this device doesn’t match this version of Wayfinch, so it won’t be used. Repair replaces it for every profile. Your Recall data is still in this profile. | Repair |
| Failed · `start` | Couldn’t start | Search and recording are stopped. Your saved pages weren’t changed. | Try again, Turn off |
| Failed · `settings` | Couldn’t read this profile’s feature settings | The saved file was left as it is. Recall isn’t running. | Try again |
<!-- states:end -->

A failed download starts its status line with **Off** or **Paused** when the feature was already in the profile. While Recall is on, the line also says **Recording pages** or **Not recording**.

### Download failures

<!-- downloads:start -->
| Code | Message |
| --- | --- |
| `offline` | You’re offline. Connect to the internet, then try again. |
| `interrupted` | The connection dropped before the download finished. Nothing was installed. |
| `server` | The download server didn’t respond. Try again later. |
| `disk` | There isn’t enough free disk space. Free some space, then try again. |
| `altered` | The file didn’t match the one made for this version of Wayfinch, so it was discarded. |
| `write` | Wayfinch couldn’t save the file in its program folder. Try again, or check whether security software is blocking it. |
<!-- downloads:end -->

Nothing retries by itself. The page shows the failure until someone retries, dismisses it or restarts the browser.

## Every transition

Codes in the first and last columns are the variants above. **Message** is what gets announced. The tests run each row through the simulated host for both features. An action that isn’t listed for a state must be refused.

<!-- transitions:start -->
| # | From | What happens | To | Message | Native host must |
| --- | --- | --- | --- | --- | --- |
| 1 | `available/download` | Install or Add to profile | `downloading/waiting` | Waiting to download | Start one download for the whole device. Save nothing in the profile yet. |
| 2 | `available/offline` | Install or Add to profile | `failed/download` | Not installed · Download failed | Fail quickly with code offline. Don’t queue a later download. |
| 3 | `available/included` | Install or Add to profile | `downloading/checking` | Checking the file | Copy and check the included file. Make no network request. |
| 4 | `available/on-device` | Install or Add to profile | `off/ready` | Recall is installed and off. | Recheck the shared file. Add this profile as off. |
| 5 | `available/joining` | Install or Add to profile | `downloading/receiving` | Downloading | Add this profile to the existing download. Don’t start a second one. |
| 6 | `available/download` | Connection lost | `available/offline` | Not installed · 4.6 MB download | Report the network fact. Change nothing else. |
| 7 | `available/offline` | Connection returns | `available/download` | Not installed · 4.6 MB download | Report the network fact. Don’t start a download. |
| 8 | `available/download` | Another profile installs it | `available/joining` | Not in this profile · Downloading for another profile | Report the shared download as not requested by this profile. |
| 9 | `available/joining` | File is ready | `available/on-device` | Not in this profile · Already on this device | Report the shared file. Don’t add it to this profile. |
| 10 | `available/joining` | Download fails | `available/download` | Not installed · 4.6 MB download | Show the failure only in profiles that asked for the file. |
| 11 | `available/download` | Browser update without a matching file | `unavailable/version` | Not available in this version of Wayfinch | Report that this version has no source for the feature. |
| 12 | `available/download` | Version is withdrawn | `unavailable/withdrawn` | Withdrawn for safety | Accept only an authenticated withdrawal. |
| 13 | `available/on-device` | Version is withdrawn | `unavailable/withdrawn` | Withdrawn for safety | Accept only an authenticated withdrawal. Stop offering the file. |
| 14 | `available/on-device` | Setup removes the shared file | `available/download` | Not installed · 4.6 MB download | Report that the shared file is gone. |
| 15 | `available/on-device` | File check fails | `failed/damaged` | Not installed · Shared file damaged | Report a file that fails its size or hash check as damaged. |
| 16 | `downloading/waiting` | First bytes arrive | `downloading/receiving` | Downloading | Report bytes written, at most four times a second. |
| 17 | `downloading/receiving` | Last byte arrives | `downloading/checking` | Checking the file | Check size, hash and compatibility before publishing. |
| 18 | `downloading/checking` | File is ready | `off/ready` | Recall is installed and off. | Publish the checked file first. Then add the profile as off, and reply with the action’s result. |
| 19 | `downloading/waiting` | Cancel | `available/download` | Download cancelled. Nothing was installed. | Withdraw this profile’s request. Stop if nobody else needs the file. |
| 20 | `downloading/receiving` | Cancel | `available/download` | Download cancelled. Nothing was installed. | As above, then delete the partial file. |
| 21 | `downloading/receiving` | Cancel (another profile still needs it) | `available/joining` | Download cancelled. Nothing was installed. | Keep downloading for the other profile. |
| 22 | `downloading/waiting` | Download fails | `failed/download` | Not installed · Download failed | Delete the partial file. Report the failure code and keep it until a retry, a dismissal or a browser restart. |
| 23 | `downloading/receiving` | Download fails | `failed/download` | Not installed · Download failed | Delete the partial file. Report the failure code and keep it until a retry, a dismissal or a browser restart. |
| 24 | `downloading/checking` | Download fails | `failed/download` | Not installed · Download failed | Delete the partial file. Report the failure code and keep it until a retry, a dismissal or a browser restart. |
| 25 | `downloading/receiving` | File is ready (feature was off) | `off/ready` | The file for Recall is ready. It’s still off. | Publish the checked file. Leave the profile’s choice unchanged, and reply with the action’s result. |
| 26 | `downloading/checking` | File is ready (feature was paused) | `paused/ready` | The file for Recall is ready. It stays paused until you resume it. | Publish the checked file. Leave the profile’s choice unchanged, and reply with the action’s result. |
| 27 | `off/ready` | Turn on | `active/on` | Recall is on. It isn’t recording. | Check the file, start the service, save the choice, then report it as running. |
| 28 | `off/ready` | Turn on (the service can’t start) | `off/ready` | Recall didn’t turn on. Try again. | Leave the saved choice unchanged. Reply with the reason. |
| 29 | `off/ready` | Remove from profile | `available/on-device` | Recall was removed from this profile. Still on this device: your Recall data and the shared file. | End recording, stop the service and clear this profile’s entry. Leave the file and data. |
| 30 | `off/ready` | Setup removes the shared file | `off/needs-file` | Off · File missing from this device | Report that the shared file is gone. Leave the profile’s choice. |
| 31 | `off/ready` | File check fails | `failed/damaged` | Off · Shared file damaged | Report a file that fails its size or hash check as damaged. |
| 32 | `off/ready` | Browser update with a matching file | `off/ready` | No message | Replace the file during the update. Keep the feature off. |
| 33 | `off/ready` | Browser update that needs a new download | `off/needs-file` | Off · File missing from this device | Remove the old file and report the new download. Keep the feature off. |
| 34 | `off/ready` | Browser update without a matching file | `unavailable/version` | Off · Not available in this version of Wayfinch | Remove the old file. Keep the profile’s entry and data. |
| 35 | `off/ready` | Version is withdrawn | `unavailable/withdrawn` | Off · Withdrawn for safety | Accept only an authenticated withdrawal. Refuse Turn on. |
| 36 | `off/needs-file` | Download | `downloading/waiting` | Waiting to download | Start one download for the whole device. Save nothing in the profile yet. |
| 37 | `off/needs-file` | Remove from profile | `available/download` | Recall was removed from this profile. Still on this device: your Recall data. | End recording, stop the service and clear this profile’s entry. Leave the file and data. |
| 38 | `active/on` | Turn off | `off/ready` | Recall is off. Your Recall data is still in this profile. | End recording, save off, stop the service, then report it as stopped. |
| 39 | `active/on` | Turn off (the choice can’t be saved) | `active/on` | Couldn’t save this change. Recall is still on. | End recording anyway. Reply with code save. |
| 40 | `active/on` | Remove from profile | `available/on-device` | Recall was removed from this profile. Still on this device: your Recall data and the shared file. | End recording, stop the service and clear this profile’s entry. Leave the file and data. |
| 41 | `active/on` | Browser update with a matching file | `active/on` | No message | Replace the file during the update and start the feature again. Never resume recording. |
| 42 | `active/on` | Browser update without a matching file | `paused/waiting` | Paused · Not ready for this version of Wayfinch | Before starting any service, save the feature as off with a separate pause record. Stop recording. |
| 43 | `active/on` | Browser update that needs a new download | `paused/needs-file` | Paused · File needed | Before starting any service, save the feature as off with a separate pause record. Stop recording. |
| 44 | `active/on` | Setup removes the shared file | `paused/needs-file` | Paused · File needed | Before starting any service, save the feature as off with a separate pause record. Stop recording. |
| 45 | `active/on` | File check fails | `failed/damaged` | Not running · Shared file damaged | On the next start, refuse the file and report that nothing is running. |
| 46 | `active/on` | Version is withdrawn | `paused/withdrawn` | Paused · Stopped for safety | Accept only an authenticated withdrawal. Stop the service, then save off with a pause record. |
| 47 | `active/on` | Start fails after a restart | `failed/start` | Couldn’t start | On the next start, keep the saved choice and report that nothing is running. |
| 48 | `active/on` | Settings file becomes unreadable | `failed/settings` | Couldn’t read this profile’s feature settings | Leave the file unchanged. Report whether the service is still running. |
| 49 | `paused/waiting` | Browser update with a matching file | `paused/ready` | Paused · Ready to resume | Recheck the exact file for this version. Never clear a pause without Resume. |
| 50 | `paused/waiting` | Browser update that needs a new download | `paused/needs-file` | Paused · File needed | Recheck the exact file for this version. Never clear a pause without Resume. |
| 51 | `paused/waiting` | Turn off | `unavailable/version` | Recall is off. Your Recall data is still in this profile. | Clear the saved pause. Leave the feature off. |
| 52 | `paused/waiting` | Remove from profile | `unavailable/version` | Recall was removed from this profile. Still on this device: your Recall data. | End recording, stop the service and clear this profile’s entry. Leave the file and data. |
| 53 | `paused/needs-file` | Download | `downloading/waiting` | Waiting to download | Start one download for the whole device. Keep the pause. |
| 54 | `paused/needs-file` | Turn off | `off/needs-file` | Recall is off. Your Recall data is still in this profile. | Clear the saved pause. Leave the feature off. |
| 55 | `paused/needs-file` | Remove from profile | `available/download` | Recall was removed from this profile. Still on this device: your Recall data. | End recording, stop the service and clear this profile’s entry. Leave the file and data. |
| 56 | `paused/needs-file` | Browser update without a matching file | `paused/waiting` | Paused · Not ready for this version of Wayfinch | Report that this version has no source. Keep the pause. |
| 57 | `paused/ready` | Resume | `active/on` | Recall is on. It isn’t recording. | Check the file, start the service, save on and clear the pause. Never resume recording. |
| 58 | `paused/ready` | Resume (the service can’t start) | `paused/ready` | Recall didn’t turn on. Try again. | Keep the pause. Reply with the reason. |
| 59 | `paused/ready` | Turn off | `off/ready` | Recall is off. Your Recall data is still in this profile. | Clear the saved pause. Leave the feature off. |
| 60 | `paused/ready` | Remove from profile | `available/on-device` | Recall was removed from this profile. Still on this device: your Recall data and the shared file. | End recording, stop the service and clear this profile’s entry. Leave the file and data. |
| 61 | `paused/ready` | Browser update without a matching file | `paused/waiting` | Paused · Not ready for this version of Wayfinch | Remove the old file. Keep the pause. |
| 62 | `paused/ready` | Version is withdrawn | `paused/withdrawn` | Paused · Stopped for safety | Accept only an authenticated withdrawal. Stop the service, then save off with a pause record. |
| 63 | `paused/withdrawn` | Browser update with a matching file | `paused/ready` | Paused · Ready to resume | Recheck the exact file for this version. Never clear a pause without Resume. |
| 64 | `paused/withdrawn` | Turn off | `unavailable/withdrawn` | Recall is off. Your Recall data is still in this profile. | Clear the saved pause. Leave the feature off. |
| 65 | `paused/withdrawn` | Remove from profile | `unavailable/withdrawn` | Recall was removed from this profile. Still on this device: your Recall data and the shared file. | End recording, stop the service and clear this profile’s entry. Leave the file and data. |
| 66 | `unavailable/version` | Browser update with a matching file | `available/download` | Not installed · 4.6 MB download | Report the new source. Don’t download or add anything. |
| 67 | `unavailable/version` | Browser update with a matching file (feature was off) | `off/ready` | Installed · Off | Install the matching file with the update. Keep the feature off. |
| 68 | `unavailable/version` | Remove from profile (feature was off) | `unavailable/version` | Recall was removed from this profile. | End recording, stop the service and clear this profile’s entry. Leave the file and data. |
| 69 | `unavailable/withdrawn` | Browser update with a matching file | `available/download` | Not installed · 4.6 MB download | Report the new source. Don’t download or add anything. |
| 70 | `failed/download` | Install or Add to profile | `downloading/waiting` | Waiting to download | Start again from the first byte unless C4 proves safe resumption. |
| 71 | `failed/download` | Dismiss | `available/download` | Not installed · 4.6 MB download | Forget the failure. |
| 72 | `failed/download` | Dismiss (feature was off) | `off/needs-file` | Off · File missing from this device | Forget the failure. |
| 73 | `failed/download` | Dismiss (feature was paused) | `paused/needs-file` | Paused · File needed | Forget the failure. Keep the pause. |
| 74 | `failed/download` | Download (feature was off) | `downloading/waiting` | Waiting to download | Start one download for the whole device. Save nothing in the profile yet. |
| 75 | `failed/download` | Download (feature was paused) | `downloading/waiting` | Waiting to download | Start one download for the whole device. Keep the pause. |
| 76 | `failed/download` | Repair (after Repair) | `downloading/waiting` | Waiting to download | Start the repair again. |
| 77 | `failed/download` | Remove from profile (feature was off) | `available/download` | Recall was removed from this profile. | End recording, stop the service and clear this profile’s entry. Leave the file and data. |
| 78 | `failed/damaged` | Repair | `downloading/waiting` | Waiting to download | Fetch and check a new copy before replacing the damaged one. |
| 79 | `downloading/checking` | File is ready (after Repair) | `off/ready` | The file for Recall is ready. It’s still off. | Replace the damaged file atomically. Leave every profile’s choice unchanged. |
| 80 | `downloading/checking` | File is ready (after Repair, feature was left on) | `failed/start` | The file for Recall is ready. Try again to start it. | Replace the damaged file atomically. Report that the feature still isn’t running. |
| 81 | `downloading/checking` | File is ready (after Repair, not in this profile) | `available/on-device` | The file for Recall is ready. It isn’t in this profile. | Replace the damaged file atomically. Don’t add it to this profile. |
| 82 | `failed/damaged` | Browser update with a matching file | `off/ready` | Installed · Off | Replace the file during the update. Keep the feature off. |
| 83 | `failed/damaged` | Turn off (feature was left on) | `failed/damaged` | Recall is off. Your Recall data is still in this profile. | End recording, save off, stop the service, then report it as stopped. |
| 84 | `failed/damaged` | Remove from profile | `failed/damaged` | Recall was removed from this profile. Still on this device: your Recall data. | Clear this profile’s entry. The shared file stays damaged for other profiles. |
| 85 | `failed/start` | Browser update with a matching file | `active/on` | On · Not recording | Replace the file during the update and start the feature, because it is saved as on. |
| 86 | `failed/start` | Try again | `active/on` | Recall is on. It isn’t recording. | Start the service again without changing the saved choice. |
| 87 | `failed/start` | Try again (it fails again) | `failed/start` | Recall didn’t turn on. Try again. | Reply with the reason. Don’t retry by itself. |
| 88 | `failed/start` | Turn off | `off/ready` | Recall is off. Your Recall data is still in this profile. | End recording, save off, stop the service, then report it as stopped. |
| 89 | `failed/start` | Remove from profile | `available/on-device` | Recall was removed from this profile. Still on this device: your Recall data and the shared file. | End recording, stop the service and clear this profile’s entry. Leave the file and data. |
| 90 | `failed/settings` | Try again | `failed/settings` | No message | Read the file again. Never replace or reset it. |
| 91 | `failed/settings` | Settings file can be read again | `off/ready` | Installed · Off | Report the facts from the file. Start nothing. |
<!-- transitions:end -->

### Changes that apply in many states

| Action | Allowed when | On success | If it fails |
| --- | --- | --- | --- |
| **Delete data** | Data exists, the feature isn’t running and its settings can be read | The state stays the same. “Your Recall data was deleted from this profile.” | “Couldn’t delete all of your Recall data. Some of it may still be in this profile.” |
| **Remove shared file** | A shared file exists, no download is running and Setup is available | Setup opens. The page changes only after Setup removes the file. | “Wayfinch Setup didn’t open. Nothing was removed.” |
| **Remove from profile** | The feature is in this profile, its settings can be read and it isn’t downloading | As listed above | “Couldn’t save this change. Recall is still in this profile.” |
| Any action from an outdated page | Never | | “Recall changed in another window, so nothing was done. Check it here, then try again.” |
| Any action the state doesn’t allow | Never | | “That action could not be completed. Try again from this page.” |

The profile’s settings file can become unreadable in any state, which always shows `failed/settings`. Feature settings that can’t be read never start a feature. Setup can’t change files while the browser is open, so updates and shared file changes appear at the next start.

If a browser closes during a download, delete the partial file. The feature is still available next time, with no failure message.

## What the native host must report

Send one complete snapshot after every change and in reply to every action. Never send a partial update.

| Field | Values | Meaning |
| --- | --- | --- |
| `revision` | Number | Changes whenever the state does, but not for download progress. The page returns it with each action. |
| `network` | `online`, `offline`, `unknown` | Report `offline` only when Windows is sure. It never blocks **Install**. |
| `setup` | Boolean | Whether this copy can open Setup |
| `reply` | Boolean | Whether this snapshot answers the page’s own action |
| `result` | `{id, op, ok, code}` or null | The outcome of an action or a finished download |

Each feature then has these facts.

| Field | Values | Meaning |
| --- | --- | --- |
| `profile` | `absent`, `off`, `on`, `unreadable` | The saved choice only |
| `running` | Boolean | Whether the service is live in this profile now |
| `pause` | null, `incompatible`, `missing`, `withdrawn` | A saved pause. `profile` is `off` while one exists. |
| `file` | `none`, `ready`, `damaged` | The result of checking the shared file against this version |
| `supply` | `included`, `download`, `none`, `withdrawn` | Where this version may get the file |
| `bytes` | Number | The exact size from the trusted catalog |
| `job` | null or `{phase, received, mine}` | The device’s one download. Phases are `waiting`, `receiving` and `checking`. `mine` means this profile asked for it. |
| `failure` | null or `{during, code}` | `download` with a code above, or `start` |
| `others` | Number or null | How many other profiles use it. Null means unknown. Never send their names. |
| `data` | `none`, `present`, `unknown` | Whether this profile holds data for the feature, checked without loading it |
| `recording` | Boolean | Recall only |

### Actions the page can send

Every action needs a fresh click or key press in a visible Features page of a regular profile, as today. It carries only a feature ID and `revision`. **Turn on** for request blocking also carries the filter list. The page never sends a path, address, version or hash. The host checks the revision and the current state again before acting.

| Action | Today |
| --- | --- |
| `install`, `enable`, `disable`, `remove` | Exist as actions 0 to 3 |
| `fetch`, `repair` | New. Get or replace the shared file without changing the profile’s choice. |
| `cancel`, `dismiss` | New |
| `resume` | New. Starts the service, then saves on and clears the pause. |
| `retry` | New. Today the host refuses to turn on a feature that is already saved as on. |
| `deleteData` | New. The host removes known file names itself, without loading the feature. |
| `openSetup` | Exists on the Settings page as **Manage installation** |

`remove` must also work while a service won’t start or a file is missing. Pausing, turning off and removing always end recording, even if saving the choice fails.

## Accessibility

- **Keyboard.** Controls are native buttons, disclosures and a dialog, in reading order. When a download starts, focus moves to the feature’s name, so pressing Enter again can’t cancel it. Focus moves only if the focused control disappears or a filter list needs fixing.
- **Screen readers.** Each card has a status line, a message line and an alert line. These exist before they have text, and unchanged text isn’t rewritten. Progress uses a named progress bar and isn’t read out on every update. Button names include the feature.
- **Contrast.** Each state has text and a differently shaped mark, so color is never the only cue. Marks are drawn with borders because contrast themes remove backgrounds.
- **Narrow windows and long labels.** Cards reflow down to 320 pixels, with the main action above the removal choices.
- Keep using labelled lists. Chromium aborts built-in pages that expose a `dt`.

## Changes from today’s page

- **Remove** moves from beside **Turn off** to **Remove … or delete its data** at the end of each card.
- **Turn on** stays available with an empty filter list and explains what is missing. Today it is just unavailable.
- One feature’s action no longer makes the other unavailable.
- “Packages are copied from this build, never downloaded” must change when downloads arrive.
- `test-feature-details.mjs` expects the current headings and lists, so update it in the same change.

## Decisions needed

These are recommendations for the owner and the assignments named.

1. **Save pauses in a separate file (C1, C6).** `modules.json` rejects unknown fields and versions, so adding a pause there would make it unreadable after going back to an earlier Wayfinch. Save the feature as off, then record the pause beside it. If that record is lost, the feature is simply off.
2. **Pause when a shared file disappears (C6).** Today a feature left on can start again when someone [reinstalls its file](distribution.md#remove-a-feature). The design pauses it instead.
3. **Keep shared file removal in Setup for the beta (C5, C7).** Setup already does this with the browser closed. Removing a file from a running browser would need to account for every profile.
4. **Delete Recall data without loading Recall (C7, D8).** The host would delete the index, its side files, the key and the site lists. D8 should confirm the list and the wording.
5. **Allow a version to be withdrawn (C1, E1).** The design has a state for it. If the update policy leaves this out, drop the two withdrawn variants.

## Checks

```powershell
node --test windows/prototypes/features/features.test.mjs
node windows/prototypes/features/check-browser.mjs <path to a Chromium browser> [screenshot folder]
node windows/prototypes/features/check-browser.mjs <path to a Chromium browser> --contrast-theme
```

The first covers the state rules, every combination of host facts, every transition and the tables here. After changing wording or transitions, run `node windows/prototypes/features/tables.mjs --write`. The browser checks use a throwaway profile and local files. They cover keyboard use, focus, color contrast in all palettes, five window widths with long text, the accessibility tree and forced high contrast.

**Not checked yet:** a real screen reader, a real Windows contrast theme, high DPI, right-to-left text, real translations and anything in the Wayfinch browser itself.

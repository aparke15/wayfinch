# Recall controls

This is the handover for finishing Recall's controls on Windows. It lists what the preview already does, what stays on the PC, the proposed screens and what the native host must add. The [prototype](../windows/prototypes/recall/README.md) shows the result with made-up pages.

Two rules hold in every state. **Adding Recall or turning it on never starts recording. Each session needs a new review and approval.**

## What works today

This comes from reading the code and its tests. The Rust behavior was also run for this work. The compiled browser was not.

| Control | Today | Gap |
| --- | --- | --- |
| Review before recording | Both lists are shown, an edit withdraws agreement and approval is never saved | A bad entry gives no line number. Starting deletes matching pages without saying how many. |
| Stop | Features page and app menu. Stopping cancels capture in the browser process at once. | The page disables its Stop button while a search or other request runs. New tab and Settings show recording but have no Stop button. |
| Recording indicator | Dot on the finch, plus text on New tab, Settings and Features | No count of pages saved in the session |
| Exclusions | Checked before a page is read and again before it is saved. Changing them requires a stop. | None in the rules themselves |
| Size limit | 300 MiB of page text. The oldest text goes first. | The page doesn't mention it. **Addresses, titles and visit times stay.** |
| Age limit | None | Pages stay until someone deletes them |
| Forget one page | Works with recording stopped. Covers every `#fragment` variant. | The list disappears after each deletion, so the next one needs a new search |
| Forget a site | Exists in the core for an active recorder only | No host call or control |
| Clear history | Works with recording stopped and Recall on | Keeps the key, the lists and the encrypted file, as the dialog says |
| Delete everything | None | **After Recall is turned off or removed, nothing in the browser can delete its data.** `wayfinch_recall_forget` refuses, so the person has to add Recall again and turn it on. |

## What stays on this PC

Each profile keeps Recall files in its `Wayfinch` folder.

| File | Contents | Created |
| --- | --- | --- |
| `recall.db` | Encrypted pages, visits and search index | When a first session starts, even if it saves no page |
| `recall.db-wal`, `recall.db-shm` | SQLite working files. A search can leave them behind. | While the index is open |
| `recall.key` | The index key, protected for the Windows account | With the first session |
| `recall.rules` | Both site lists, protected the same way. **They can name sites the person considers private.** | When a session starts |

| Action | What goes | What stays | Checked against |
| --- | --- | --- | --- |
| Stop recording | The session and its approval | Every saved page, still searchable | [Binding test](../bindings/tests/windows.rs) |
| Turn off | Search and recording | All four kinds of file | [Controls test](../core/tests/recall_controls.rs) |
| Remove | The above and this profile's registration | The same files, and the shared `recall.dll` | Controls test, [module registry](../core/src/modules.rs) |
| Remove the shared feature in Setup | `recall.dll` for every profile | All profile data. A profile that had Recall on keeps that setting. | [Setup source](../windows/setup/DeploymentModules.cs) |
| Uninstall Wayfinch | The browser, the saved earlier version, packages, shortcuts and Windows entries | The profile folder with all Recall files. A later install by the same Windows account uses it again. | [Setup source](../windows/setup/Deployment.cs), [profile location](distribution.md#your-profile) |
| Forget a page | Its address, title, text and visits | Key, lists and file. **Its words can remain in the encrypted search index.** | Core tests and a one-off probe, below |
| Clear history | Every saved page | Key, lists and the encrypted file at its old size | Controls test and probe |
| Clear browsing data | Nothing in Recall | Everything | No Wayfinch code connects the two. Not tried in a browser. |
| Delete Recall data (proposed) | All four kinds of file | Copies in backups or recoverable from the drive | Prototype only |

A portable kit keeps its profile inside the kit folder, so deleting that folder deletes its Recall data too. A managed policy can move the profile elsewhere.

**Words after Forget.** A throwaway test saved 40 synthetic pages, forgot one and read the decrypted tables. The page's row, text and word count were gone, but a unique word from it was still in the full-text index. Search could not find it. Clear history removed it. The file stayed at 1,077,248 bytes throughout. D6 can decide whether to turn on FTS5's `secure-delete` option or rebuild the index after a deletion. Until then, the dialog says so.

## State table

| State | Status text | Controls | Leaves by |
| --- | --- | --- | --- |
| Not added, no data | Not in this profile | Install | Install → Off |
| Not added, data present | Not in this profile. Recall data from earlier is still here. | Install, Delete Recall data | Install → Off. Delete → no data. |
| Off, no data | Off | Turn on, Remove | Turn on → On |
| Off, data present | Off. Saved Recall data is still here. | Turn on, Remove, Delete Recall data | Turn on → On |
| Could not start | Could not start. Check the package and saved settings. | Turn off, Remove, Delete Recall data if present | Turn off → Off |
| On, not recording | On · Not recording | Search, Recent pages, Forget, Review recording, Keep pages, Clear history, Delete Recall data, Turn off, Remove | Review and start → Recording |
| Reviewing | On · Not recording | The above, plus both lists, agreement, Start, Cancel | Start needs valid lists, a finished check of those exact lists and agreement |
| Recording | On · Recording pages | **Stop, always enabled.** Search and Recent pages. Forget, Clear history and Keep pages are disabled with a reason. Turn off, Remove and Delete Recall data stop recording first. | Stop, app menu, Turn off, Remove, Delete Recall data, last regular window closed, browser exit or a failed write → not recording |
| Lists unreadable | On · Not recording | Everything except Review recording | Delete Recall data resets the lists and deletes every page |

Restarting the browser never returns to Recording or Reviewing.

## Message text

The prototype holds the full wording. These are the messages with consequences.

| Moment | Text |
| --- | --- |
| Review, matches found | Starting will delete 2 saved pages on these lists. You can’t undo it. |
| Review, no match | No saved pages match these lists, so starting deletes nothing. |
| Review, bad entry | Line 2 isn’t a valid host, path or pattern. Fix or remove it to continue. |
| Stopped | Recording stopped. 3 saved pages from this session. Choose Recent pages to review. |
| Controls held back | Stop recording to forget pages, clear history or change how long pages are kept. |
| Turned off | Recall is off. Saved pages, their key and your site lists are still on this PC. |
| Remove dialog | This stops recording and search. Saved Recall data stays on this PC unless you also delete it here. |
| Remove choice, unticked | Also delete this profile’s saved pages, key and site lists |
| Forget dialog | This isn’t a secure erase. Words from deleted pages can stay in the encrypted file until you clear history or delete Recall data. |
| Clear dialog | This deletes every saved page in this profile, not just these results. Your key, site lists and browsing history stay. You can’t undo it. |
| Delete dialog | This stops recording, then deletes every saved page, the key and both site lists from this profile. Your browsing history stays. You can’t undo it. |
| Delete failed | Some Recall data could not be deleted. Close other Wayfinch windows and try again. |
| Age limit | Counted from the last time a page was saved. Old pages are deleted only while Recall is on. Past 300 MiB of saved text, Recall also drops the oldest text but keeps those pages’ addresses, titles and visit times. |

The panel **What stays on this PC** belongs beside the existing **What Recall sees and keeps** panel, whose text is still correct. If Delete Recall data ships, the last line of that panel should name it.

## What the native host must provide

No native code was changed. Names on the left are the prototype's. Follow the [trusted page rules](security.md): every change needs a fresh user activation, and the page never supplies an address or a site.

| Message | Host work | Needs |
| --- | --- | --- |
| Every status reply | Add `request`, naming the message it answers. Stop can then overlap another request. | `page.cc` only |
| `stop` | Already immediate. Keep the page's Stop button out of its busy state. | Features page only |
| Recent pages | Send the existing search `after:1970-01-01`. It lists the 20 newest pages. | Nothing. A core test covers the query. |
| `capture.saved` | Count reports that `wayfinch_recall_capture` stored since the start. It returns 1 for unchanged pages too, so count distinct addresses. | Host counter |
| `data.present` | Report whether any Recall file exists, also when Recall is off or not added. Check names only. | Base host. No package. |
| `check` (token, both lists) | Return the first bad list and line, and how many saved pages match. Read only. Echo the token so an old answer can't approve new text. | A read-only match count in the core. The line can come from testing each line alone with `Rules::new`. |
| `forget` (position, `page` or `site`) | For a site, use the `site` value the host kept with that result. Return the count and removed positions, and blank those positions without renumbering the rest. | A site option in `Store::forget` and the C interface. Today `ResultAction` and `Status` drop the whole list. |
| `age` (days) | Count pages last saved before the limit. Read only. | Core count (D6) |
| `retain` (days) | Save the setting, then delete older pages. Refuse while recording. | Core deletion and storage (D6) |
| `erase` (also remove) | See below | Base host and D6 |

**Age limit.** Measure from `last_seen`, so a new visit keeps a page. Apply it when Recall starts, when a session starts and once a day while Recall is on. An unreadable setting must mean "keep", never a guess. A PC clock set far ahead would delete pages early, so D6 should decide on a safeguard.

**Delete Recall data.** One host operation, available in every state and without loading `recall.dll`.

1. End the session and discard queued reports. Run on the profile worker so that no search still has the file open.
2. Delete `recall.key` first. If the rest is interrupted, what remains can't be opened without another copy of the key.
3. Delete `recall.db`, `recall.db-wal`, `recall.db-shm`, any `recall.db-journal`, then `recall.rules`.
4. If asked, remove the profile's registration in the same operation.
5. Report success only when every file is gone. Otherwise keep offering the control.
6. Expire result lists in every window.

**Stop on more surfaces.** A Stop button beside the recording text on New tab and Settings would save opening the menu. `StopRecording` in `hooks.h` already does the work. Those pages belong to other assignments.

## Decisions for the owner

1. **Offer Delete Recall data in every state?** Recommended. Without it, someone who removed Recall can't delete what it saved.
2. **Default for Keep pages.** Recommended: 90 days for a profile that has never recorded, shown in the review. Keep "Until I delete them" for existing profiles so an update never deletes pages. The prototype starts at "Until I delete them", which is today's behavior.
3. **Tick "Also delete" by default when removing?** Recommended: no. Removal keeps data everywhere else in Wayfinch.
4. **Forget a whole site from a result?** Recommended. It covers subdomains, and the dialog names the site.

## Not verified

- The compiled browser, its menus and its real recording timing. [test-recall.mjs](../windows/test-recall.mjs) covers today's controls and must be extended for the new ones.
- An actual uninstall, reinstall or Setup removal. Those rows come from reading Setup.
- Screen readers and Windows contrast themes. The prototype check covers keyboard use, accessible names, contrast and widths down to 320 pixels.
- Deletion from physical storage, backups or shadow copies.

# Recall controls

This is the handover for finishing Recall's controls on Windows. It lists what the preview already does, what stays on the PC, the proposed screens and what the native host must add. The [prototype](../windows/prototypes/recall/README.md) shows the result with made-up pages.

**The [feature manager design](feature-manager.md) is the source for the Recall card**: its states, wording, removal, Delete Recall data and the snapshot the host sends. This document covers what Recall adds, namely its panels, the messages behind them, and the files to delete and in which order.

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
| Remove from profile | The above and this profile's registration | The same files, and the shared `recall.dll` | Controls test, [module registry](../core/src/modules.rs) |
| Remove shared file, in Setup | `recall.dll` for every profile | All profile data. A profile that had Recall on keeps that setting. | [Setup source](../windows/setup/DeploymentModules.cs) |
| Uninstall Wayfinch | The browser, the saved earlier version, packages, shortcuts and Windows entries | The profile folder with all Recall files. A later install by the same Windows account uses it again. | [Setup source](../windows/setup/Deployment.cs), [profile location](distribution.md#your-profile) |
| Forget a page | Its address, title, text and visits | Key, lists and file. **Its words can remain in the encrypted search index.** | Core tests and a one-off probe, below |
| Clear Recall history | Every saved page | Key, lists and the encrypted file at its old size | Controls test and probe |
| Clear browsing data | Nothing in Recall | Everything | No Wayfinch code connects the two. Not tried in a browser. |
| Delete Recall data (proposed) | All four kinds of file | Recall itself, the shared file, and copies in backups or recoverable from the disk | Prototype only |

A portable kit keeps its profile inside the kit folder, so deleting that folder deletes its Recall data too. A managed policy can move the profile elsewhere.

**Words after Forget.** A throwaway test saved 40 synthetic pages, forgot one and read the decrypted tables. The page's row, text and word count were gone, but a unique word from it was still in the full-text index. Search could not find it. Clear history removed it. The file stayed at 1,077,248 bytes throughout. D6 can decide whether to turn on FTS5's `secure-delete` option or rebuild the index after a deletion. Until then, the dialog says so.

## State table

The [feature manager table](feature-manager.md#states-and-wording) gives the status line, detail and actions for every state of the card. These rows add what Recall's panels do.

| State | Recall panels | Data |
| --- | --- | --- |
| Any state where Recall isn't running | None | **Delete Recall data…** if data is present or can't be checked |
| Settings unreadable | None | No deletion. See [the exception](#one-case-without-a-way-to-delete). |
| On · Not recording | Search, Recent pages, Forget, Review recording, Keep pages and Clear Recall history | Turn Recall off before deleting the key and lists |
| The same, reviewing | The above, plus both lists, agreement, Start and Cancel | Start needs valid lists, a finished check of those exact lists and agreement |
| On · Recording pages | **Stop, always enabled.** Search and Recent pages work. Forget, Clear Recall history and Keep pages are disabled with a reason. | As above |
| On, site lists unreadable | Everything except Review recording | Deleting Recall data resets the lists. It also deletes every page. |

A session ends with Stop, the app menu, Turn off, Remove from profile, the last regular window closing, a browser exit, a failed write or a pause. Turning off or removing ends it even if that change can't be saved. Restarting, resuming or trying again never starts one.

### One case without a way to delete

The feature manager refuses every change while `modules.json` can't be read, and the host never replaces that file. **If it stays damaged, the browser offers no way to delete Recall data.** Deleting the files by hand or repairing `modules.json` still works. This document follows the design as written. The owner may want to allow deletion there, because it needs only fixed file names and proof that Recall isn't running.

A profile where **Turn off** can't be saved is similar, but **Clear Recall history** still removes the pages if the index can be written.

## Message text

Card messages, including those after Turn off, Remove from profile and Delete Recall data, come from the [feature manager](feature-manager.md#every-transition). The prototype holds the full wording for the panels. These have consequences.

| Moment | Text |
| --- | --- |
| Review, matches found | Starting will delete 2 saved pages on these lists. You can’t undo it. |
| Review, no match | No saved pages match these lists, so starting deletes nothing. |
| Review, bad entry | Line 2 isn’t a valid host, path or pattern. Fix or remove it to continue. |
| Stopped | Recording stopped. 3 saved pages from this session. Choose Recent pages to review. |
| Controls held back | Stop recording to forget pages, clear Recall history or change how long pages are kept. |
| Forget dialog | This isn’t a secure erase. Words from deleted pages can stay in the encrypted file until you clear history or delete Recall data. |
| Clear dialog | This deletes every saved page in this profile, not just these results. Your key, site lists and browsing history stay. You can’t undo it. |
| Lists unreadable | Your saved site lists could not be read, so recording can’t start. The file was left as it is and search still works. To reset the lists, turn Recall off and choose Delete Recall data. That also deletes every saved page. |
| Age limit | Counted from the last time a page was saved. Old pages are deleted only while Recall is on. Past 300 MiB of saved text, Recall also drops the oldest text but keeps those pages’ addresses, titles and visit times. |

The panel **What stays on this PC** goes beside **What Recall sees and keeps**. The feature manager's wording for the deletion dialog is accurate for Recall, including its note about traces.

## What the native host must provide

No native code was changed. The host sends the [feature manager snapshot](feature-manager.md#what-the-native-host-must-report) after every change and in reply to every action. Its `data`, `running` and `recording` facts, `revision`, `reply` and `result` apply to Recall unchanged. Follow the [trusted page rules](security.md): every change needs a fresh user activation, and the page never supplies an address or a site.

### Added to the snapshot

A `recall` object, or null while Recall isn't running.

| Field | Meaning |
| --- | --- |
| `sensitive`, `excluded`, `readable` | The saved lists, as in today's `capture` |
| `saved` | Distinct pages saved this session. It doesn't change `revision`, like download progress. `wayfinch_recall_capture` returns 1 for unchanged pages too, so count addresses. |
| `keepDays` | The age limit. 0 keeps pages until they are deleted. |
| `epoch` | Changes when this page's result list is no longer valid. A deletion the page asked for sends `removed` instead. |
| `error` | Why recording failed or stopped, as in today's `captureError` |

A `result` for `forget` or `retain` also has `count` and `removed`, the positions that are gone.

### Added actions

Each carries `revision`. **The host must accept `stop` at any revision.** An outdated page must always be able to end recording, and `result.op` lets that reply overlap another. Refuse any other change from an outdated page.

| Action | Host work | Needs |
| --- | --- | --- |
| `stop` | Already immediate. Keep the page's Stop button out of its busy state. | Features page only |
| `search` | Recent pages sends the existing query `after:1970-01-01`, which lists the 20 newest. | Nothing. A core test covers the query. |
| `check` (token, both lists) | Return the first bad list and line, and how many saved pages match. Read only. Echo the token so an old answer can't approve new text. | A read-only match count in the core. The line can come from testing each line alone with `Rules::new`. |
| `start` (both lists) | As today | — |
| `forget` (position, `page` or `site`) | For a site, use the `site` value the host kept with that result. Blank removed positions without renumbering the rest. | A site option in `Store::forget` and the C interface. Today `ResultAction` and `Status` drop the whole list. |
| `clear` | As today | — |
| `age` (days) | Count pages last saved before the limit. Read only. | Core count (D6) |
| `retain` (days) | Save the setting, then delete older pages. Refuse while recording. | Core deletion and storage (D6) |

**Age limit.** Measure from `last_seen`, so a new visit keeps a page. Apply it when Recall starts, when a session starts and once a day while Recall is on. An unreadable setting must mean "keep", never a guess. A PC clock set far ahead would delete pages early, so D6 should decide on a safeguard.

**Deleting Recall data.** This confirms the list and order that the feature manager's `deleteData` action asks D8 for. It runs in the base host without loading `recall.dll`.

1. Refuse unless Recall isn't running in this profile. Run on the profile worker, after the service has released the index.
2. Delete `recall.key` first. If the rest is interrupted, what remains can't be opened without another copy of the key.
3. Delete `recall.db`, `recall.db-wal`, `recall.db-shm`, any `recall.db-journal`, then `recall.rules`. Include the age limit if D6 stores it in its own file.
4. Report `data: none` only when every file is gone. Otherwise report failure with code `delete`, keep `data: present` and leave the action available.

Report `data` from file names alone. Any one of these files counts as present, because the lists and the key matter without the index.

**Stop on more surfaces.** A Stop button beside the recording text on New tab and Settings would save opening the menu. `StopRecording` in `hooks.h` already does the work. Those pages belong to other assignments.

## Decisions for the owner

1. **Offer Delete Recall data in every state where Recall isn't running?** Recommended, as the feature manager proposes. Without it, someone who removed Recall can't delete what it saved.
2. **Default for Keep pages.** Recommended: 90 days for a profile that has never recorded, shown in the review. Keep "Until I delete them" for existing profiles so an update never deletes pages. The prototype starts at "Until I delete them", which is today's behavior.
3. **Forget a whole site from a result?** Recommended. It covers subdomains, and the dialog names the site.
4. **Allow deletion while feature settings can't be read?** Recommended, in the feature manager design. See [the exception](#one-case-without-a-way-to-delete).

## Not verified

- The compiled browser, its menus and its real recording timing. [test-recall.mjs](../windows/test-recall.mjs) covers today's controls and must be extended for the new ones.
- An actual uninstall, reinstall or Setup removal. Those rows come from reading Setup.
- Screen readers and Windows contrast themes. The prototype check covers keyboard use, accessible names, contrast and widths down to 320 pixels.
- Deletion from physical storage, backups or shadow copies.

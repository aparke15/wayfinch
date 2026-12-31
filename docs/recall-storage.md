# Recall storage and recovery

What happens to saved history when a key, file or disk fails, what a person can get back, and what the browser should say. The rule behind every case is the same. Wayfinch keeps data it cannot read, never puts a new file in its place and never falls back to an unencrypted one.

This covers the [shared core](core.md#recall) and its Windows bindings. All results come from synthetic data. The browser messages below are recommendations, except where marked as current.

## Files in the profile

| File | Contents | Protection |
| --- | --- | --- |
| `recall.db` | Pages, visits, closed tabs and search words | Encrypted with the profile's Recall key |
| `recall.db-wal` | Recent changes not yet merged into the index. It exists while Recall is open and after a crash. | Same key |
| `recall.db-shm` | A cache SQLite can rebuild | No page content |
| `recall.key` | The Recall key | Windows account protection (DPAPI) |
| `recall.rules` | The last approved lists | Windows account protection (DPAPI) |

`recall.db`, `recall.db-wal` and `recall.key` belong together. Copy or move them as a set with Wayfinch closed. An index without its key cannot be read, and there is no recovery key.

## What can be recovered

"Search status" is the result of `wayfinch_recall_open_profile`. In every refused case, starting a recording returns NULL, forgetting returns -1, and the files keep their contents.

| Situation | Search status | What Wayfinch does | What a person can recover | What the browser should say |
| --- | --- | --- | --- | --- |
| Nothing recorded yet | 1 | Creates nothing until a reviewed recording starts | Nothing to recover | "No index in this profile yet." (current) |
| Key missing, index or journal present | 4 | Refuses | Everything, if `recall.key` is restored from a backup of the same profile and Windows account. Otherwise nothing. | "The key for your saved history is missing. Your history is still here but can't be opened without it." |
| Key damaged, or protected for another account or PC | -1 | Refuses and keeps the key file | Everything, if the original key file or the original Windows account is available | "Windows couldn't unlock the key for your saved history. Nothing was changed." |
| Key belongs to another index | 2 | Refuses. The journal is not merged. | Everything, with the matching key | "Your saved history couldn't be read. Nothing was changed." |
| Index missing, journal left behind | 2 | Refuses. A new index would absorb the old journal. | Everything, if the matching `recall.db` is put back beside it. The journal alone is not enough. | "Part of your saved history is missing. Restore recall.db to open it." |
| Index damaged or cut short | 2, or 0 if the damage is in a page not yet read | Fails the affected search, recording or deletion and rolls it back | A backup. Undamaged pages may still turn up in search. There is no repair tool. | "Your saved history is damaged. Nothing was replaced." |
| Journal damaged or cut short | 0 | Uses the changes before the damage. The next recording or deletion merges them and discards the rest. | Everything up to the damage | Nothing. SQLite cannot tell this from an ordinary crash. |
| Index from another Wayfinch version | 3 | Refuses. Index and journal stay as they were. | Everything, with the version that wrote it | "This history was saved by a different version of Wayfinch. Update Wayfinch to open it." |
| Lists damaged or from another version | Not affected | Search and deletion work. Recording cannot start. | The lists, from a backup. History is unaffected. | "Your saved exclusions could not be read, so recording can't start. The saved file was left intact." (current) |
| Disk full while recording | 0 | Rolls back that page and returns an error. The host then stops recording. | Everything saved before it. Search still works. | "Recording stopped because Recall couldn't save. Check your free disk space." |
| Disk full while deleting | 0 | Rolls back the whole deletion | Everything is still saved, including the page the person wanted gone. | "This couldn't be deleted. It is still saved. Free some disk space and try again." |
| Disk busy or failing | -1 | Refuses without calling the data unreadable | Usually everything, on a retry | "Your saved history couldn't be opened right now. Try again." |
| Browser killed or crashed | 0 | The next open uses the journal | Every page and deletion already reported as done. A change under way is either complete or absent. | Nothing |
| Power loss | 0 expected | Deletions are flushed before they are reported. Recent recorded pages may be lost. | Everything flushed before the loss | Nothing |

The Windows host currently shows one message for statuses 2, 3, 4 and -1: "The index could not be opened or searched. No files were replaced." It is true but does not say what to do next.

## Interrupted creation

The key is saved and read back first. The index is then built in a temporary folder inside the profile and renamed into place once it is complete. A kill can leave a key with no index, which the next reviewed start reuses. It can also leave a folder or file whose name starts with `.tmp`. These hold an empty encrypted index, a protected key or protected lists, never readable text. Nothing removes them automatically, because other profile files use the same prefix.

A start applies the new lists to saved pages before it saves the lists. If it is killed in between, matching pages are gone while the next review still shows the earlier lists.

## Retention, forgetting and clearing

- Trimming removes the oldest page text first and keeps the visits. The limit is not stored. Every start applies the default of 300 MiB before the host can choose another value.
- Forgetting a page, forgetting a site, applying lists and clearing each happen completely or not at all.
- Clearing leaves the key, the lists and an empty index. A damaged index can refuse to clear. The only way to remove it is then to delete the files. The proposed [Delete Recall data](recall-controls.md#what-stays-on-this-pc) action would cover this. It should also consider `.tmp` leftovers, which its file names do not match.
- An encrypted journal can hold deleted pages until the next merge. Deletion says nothing about backups or physical media.

**Age limit and a wrong clock (recommendation).** The [proposed age limit](recall-controls.md) deletes by date, so a PC clock set far ahead could remove everything. Store the time of the last age check. If the clock has moved more than 30 days past it, or behind it, delete nothing and ask first. Someone returning after a long break sees one extra question, which is cheaper than losing history. This is not implemented.

## How this is tested

- [State tests](../core/tests/recall_recovery.rs) cover wrong and missing keys, orphaned journals, other versions, one flipped bit in each page, shortened files and retention.
- [Write tests](../core/tests/recall_recovery_writes.rs) wrap the platform's file layer below the encryption. One set reports a full disk at each write in turn. The other starts a separate process, freezes it halfway through a chosen write and has the operating system terminate it. Kill points are spread over up to 24 writes for each kind of change. Every remaining file is searched for readable text.
- [Windows tests](../bindings/tests/recovery.rs) terminate a process that is recording or saving lists through the C interface, with real DPAPI protection.

Not covered:

- Power loss. The tests confirm that a flush is requested before a deletion is reported, not that a drive honors it.
- A full disk while saving the key or lists. Both are flushed under a temporary name and then renamed, but no failure was injected there.
- A real second Windows account, a password reset or a profile moved to another PC.
- Reading an index written by an earlier release. There is no older supported format or stored sample yet.
- The browser itself, macOS and Linux.

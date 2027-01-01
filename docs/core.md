# Shared core

Wayfinch is in development. Use synthetic data. The Rust examples are offline. The core Recall example uses temporary storage. The [Windows fixture](../bindings/examples/windows_recall.rs) leaves an encrypted index in a new directory for testing across processes. The browser serializes profile changes and Recall work on one worker. An active blocker has its own request worker. Disabling a feature releases its resources.

## Build and profile choices

The default Rust and C builds include appearance and the [module registry](modules.md). The Rust API also provides browser-owned identity types. Use `cargo test --workspace --locked` for the base and `cargo test --workspace --all-features --locked` for the full suite. For one feature use, for example, `cargo test -p wayfinch-core --features scripts --locked`. Check the base with `cargo tree -p wayfinch-core --no-default-features -e normal,build --locked`.

Call `Modules::load` on the profile worker. Use `Modules::change` only in response to trusted UI. The host supplies actual package availability and prepares the implementation before enabling it. The registry deliberately permits disabling or removing an unavailable package. Every feature still has to check permissions independently.

Before starting a saved service, use `Modules::reconcile` with the host’s finding about the shared file. The [native interface](../bindings/include/wayfinch.h) exposes this operation and a read-only pause reason. A pause masks an interrupted activation on all reads, including Recall’s own checks. A file that returns does not clear a pause. Use the same prepare, enable and verify sequence for **Resume** as for **Turn on**.

## Appearance

The host supplies a trusted profile directory. `Appearance::load` returns Saffron and system mode for a new profile without writing a file. `Appearance::save` atomically replaces `appearance.json`. A malformed or future format causes an error and stays intact. Serialize writes on one profile worker. When the OS appearance changes, resolve the stored choice again. Bundle the [brand resource tree](../brand) alongside the host and resolve the returned relative paths under it.

## Recall

1. Keep Recall off until the person reviews the [editable sensitive list](../core/src/recall/sensitive.txt) and their own exclusions. The list is a starting point and cannot identify every sensitive page. A plain host includes its subdomains. A star matches part of a host. A path restricts the match to that prefix. An invalid entry or a list over 128 KiB rejects the update.
2. Supply a dedicated `KeySlot` for this profile. The platform must save a new random key with account-bound protection, refuse overwrites and read the durable copy back. The core checks the saved key before creating an encrypted database. There is no plaintext mode. The in-memory example slot is suitable only for disposable data. Windows has a [DPAPI implementation](../bindings/src/windows.rs) for development. Other hosts still need native storage.
3. Pass `Consent::Reviewed` to `Recorder::start` only after explicit approval. Off and awaiting-review states return without opening a key slot or creating a database. Use one writer. Persist the reviewed rules in the host and resupply them on each start. Starting deletes saved pages that match the rules. `replace_rules` does the same before changing the live rules.
4. Use browser-owned document tokens, visit IDs, committed URLs and active foreground durations. Skip extraction entirely in private windows, on sensitive pages or in forms. Extract readable text in isolation. Recheck the document and address when it arrives. Never ask for form contents. Capture requires five seconds of active time. Two minutes of idle time or a locked screen suppresses the read. A password field triggers deletion of earlier captures of that page.
5. Drop all handles, stop extraction and discard outstanding reports on disable. Saved pages stay until someone deletes them. Best-effort logical deletion cannot remove backups or guarantee physical erasure. Encryption depends on the host protecting the key and cannot protect against malware acting as the signed-in user.

The encrypted v2 schema keeps visits, trails, closed-tab metadata, a word list and an FTS5 index. The text cap is 200 KiB per page and 300 MiB across the profile by default. Oldest-first trimming retains visit metadata. The total file also contains the index and SQLite overhead. Closed tabs retain the URL, title and scroll position. Replaying a complete navigation stack, date-range deletion, export and older-schema migration remain open.

[Current search behavior and timings](recall-search.md). Search supports `site:example.org`, `after:2026-01-01` and `before:2026-12-31`. The `long:` filter is off unless the host enables it. Dates are inclusive UTC days. The final term can match a prefix. A miss can fall back to an infix. Ranking combines full-text relevance, recency and foreground time over the 500 matches added most recently, plus matches among the 100 pages seen most recently. Search results and snippets are untrusted plain text. U+0001 and U+0002 delimit matches. Never evaluate text as markup.

### Checks and reports

`Recorder::check` tests a committed URL against the live rules before extraction. `Recorder::capture` repeats that test along with the document, password, idle, lock and time checks. A host without its own visit IDs can pass a `Report` to `capture_report`, which numbers each accepted report as a new visit with no parent. Its foreground time must exclude time already reported.

### Deletion

`Recorder` can forget a page, a site or everything. `Store::forget` deletes a page or everything without starting a recorder. Stop the profile's recorder first. Page deletion covers every `#fragment` variant, requires the same path and query, and also removes the visits, closed tabs and search text. A missing file has nothing to delete. A missing or wrong key is an error and leaves the files unchanged. Neither route deletes the key or the database file.

### Windows recording

The [Windows host](windows.md) keeps search and recording separate. Turning on Recall allows searching. Recording starts only after the person reviews both lists on the feature page and agrees. Approval covers one session and is never saved, so a restart requires another review.

- **Saved lists.** A successful start stores both lists in `recall.rules`, protected for the Windows account. They prefill the next review. If that file is unreadable, recording cannot start and search still works.
- **Stopping.** Stop, disable, removal, closing the profile’s last regular window and profile teardown all end the session. Queued reports from it are discarded. Saved pages remain searchable whenever Recall is on.
- **Reading.** The host reads the active tab of a focused normal window after five continuous seconds. It reads each document and address once per session. A reload counts as a new visit. Text that appears later at the same address is not added. See the [extraction checks](../windows/recall/README.md).
- **Deleting.** The feature page can forget one result or clear the history. Both require a confirmation and stopped recording. See [what stays on the PC](recall-controls.md#what-stays-on-this-pc).
- **Failures.** A failed index update stops recording and shows an error. No path replaces an unreadable key, list file or index. See [storage and recovery](recall-storage.md).

Windows reports have no parent visit, and the host does not archive closed tabs. The stored foreground time ends when the page is read. Recency still affects ranking. The [`long:` filter stays off](recall-search.md#time-on-the-page) because it needs whole visits, so `long:` is an ordinary search word. The host uses the default text budget and has no control for changing it.

## Network filtering

Compile the host-supplied list once on a worker. Install the completed blocker before admitting requests that should be covered. Pass the committed top-level URL along with request URL, type and method. The [Windows request hook](../windows/browser/filter.cc) checks eligible HTTP(S) subresources, subframes and each redirect they follow. The [profile worker](../windows/browser/rules.cc) persists exact origin exceptions, including the scheme and port, and restores them before the first check.

The [local editor](../core/src/blocking/editor.rs) adds validation to the raw network parser. `wayfinch_block_prepare` can check a draft without creating an engine. It returns an owned report and can optionally fill an empty handle slot. Check both outputs. Only pass `restore = 1` for a saved list. `wayfinch_block_decide` distinguishes a normal allow, a block, a site exception and an input error in one call. The rule position is one-based, with zero for no position. The older `wayfinch_block_check` still reports a site exception as an allow.

## Native callers

The [C header](../bindings/include/wayfinch.h) declares **ABI version 2**. Rebuild version 1 callers. Resolve `wayfinch_abi_version` and `wayfinch_module_mask` before optional symbols. Mask zero is a complete base build. The `WAYFINCH_BLOCKING` and `WAYFINCH_RECALL` bits identify the optional exports in this particular library. The review, recording and deletion functions exist only in Windows builds with Recall. The mask does not list individual functions, so resolve every symbol you need and refuse the library if one is missing. The Windows host also requires the exact mask for each package. A feature's presence in a library says nothing about activation in a profile.

Each handle has one owner. The Windows profile worker can hand a newly compiled blocker to the request worker before use. Supply UTF-8 strings and a 32-byte binary key only for an existing database. Clear the caller’s key buffer after opening. On Windows, `wayfinch_recall_open_profile` can unwrap the key internally for an enabled profile. A missing store, absent key, unreadable file and unsupported schema are distinct outcomes. Never recreate a database on an open error.

The Windows recording calls follow this order.

1. `wayfinch_recall_review` returns the lists to show. NULL means Recall is disabled or the saved lists are unreadable. Do not substitute the defaults, because the person's exclusions would be missing.
2. `wayfinch_recall_start_reviewed` takes the exact lists the person approved. It can create the key and index, and it deletes matching pages. If only the final save of the lists fails, it returns NULL after those changes.
3. `wayfinch_recall_permits` checks an address before extraction. `wayfinch_recall_extractor` supplies the script.
4. `wayfinch_recall_capture` accepts one JSON object with every field listed in the header. It returns 1 for indexed or unchanged, 0 for refused and -1 for an error.
5. `wayfinch_recall_stop` ends the session. An open recorder does not notice a later change to the module setting, so the host must stop it.

`wayfinch_recall_forget` deletes one page, or everything when the address is exactly `""`. Call it only after a confirmation and with the recorder stopped.

Close handles and release JSON strings with the same library that supplied them, exactly once, before unloading it.

Run the [smoke test](../bindings/tests/smoke.c) from the repository root in a Visual Studio developer shell on Windows.

```powershell
cargo build -p wayfinch-ffi --release --locked
cl.exe /nologo /W4 /WX /std:c17 /Ibindings/include bindings/tests/smoke.c /Fo:target/release/smoke.obj /Fe:target/release/smoke.exe /link target/release/wayfinch.dll.lib
./target/release/smoke.exe

cargo build -p wayfinch-ffi --release --locked --features blocking,recall
cl.exe /nologo /W4 /WX /std:c17 /DTEST_BLOCKING /DTEST_RECALL /Ibindings/include bindings/tests/smoke.c /Fo:target/release/smoke.obj /Fe:target/release/smoke.exe /link target/release/wayfinch.dll.lib
./target/release/smoke.exe
```

Keep privileged functions out of web content. The [Windows smoke test](../windows/test-browser.mjs) covers ordinary page isolation, private request bypass and the first eligible page after activation and restart. Sandboxed frames, stale messages and the full set of engine checks still need coverage.

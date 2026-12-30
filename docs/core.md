# Shared core

Wayfinch is in development. Use synthetic data. The examples are offline, use temporary storage for Recall and make no network requests. A browser should own one worker per profile, route requests to that worker and stop it when the corresponding feature is disabled.

## Appearance

The host supplies a trusted profile directory. `Appearance::load` returns Saffron and system mode for a new profile without writing a file. `Appearance::save` atomically replaces `appearance.json`. A malformed or future format causes an error and stays intact. Serialize writes on one profile worker. When the OS appearance changes, resolve the stored choice again. Bundle the [brand resource tree](../brand) alongside the host and resolve the returned relative paths under it.

## Recall

1. Keep Recall off until the person reviews the [editable sensitive list](../core/src/recall/sensitive.txt) and their own exclusions. The list is a starting point and cannot identify every sensitive page. A plain host includes its subdomains. A star matches part of a host. A path restricts the match to that prefix. An invalid entry rejects the update.
2. Supply a dedicated `KeySlot` for this profile. The platform must save a new random key with account-bound protection, refuse overwrites and read the durable copy back. The core checks the saved key before creating an encrypted database. There is no plaintext mode. The example slot keeps keys in memory and is suitable only for disposable data. **Production OS key storage is still required.**
3. Pass `Consent::Reviewed` to `Recorder::start` only after explicit approval. Off and awaiting-review states return without opening a key slot or creating a database. Use one writer. Persist the reviewed rules in the host and resupply them on each start. `replace_rules` purges matching rows before changing the live rules.
4. Use browser-owned document tokens, visit IDs, committed URLs and active foreground durations. Skip extraction entirely in private windows, on sensitive pages or in forms. Extract readable text in isolation. Recheck the document and address when it arrives. Never ask for form contents. Capture requires five seconds of active time. Two minutes of idle time or a locked screen suppresses the read. A password field triggers deletion of earlier captures of that page.
5. Drop all handles, stop extraction and discard outstanding reports on disable. Best-effort logical deletion cannot remove backups or guarantee physical erasure. Encryption depends on the host protecting the key and cannot protect against malware acting as the signed-in user.

The encrypted v2 schema keeps visits, trails, closed-tab metadata, a word list and an FTS5 index. The text cap is 200 KiB per page and 300 MiB across the profile by default. Oldest-first trimming retains visit metadata. The total file also contains the index and SQLite overhead. Closed tabs retain the URL, title and scroll position. Replaying a complete navigation stack, date-range deletion, export and older-schema migration remain open.

Search supports `site:example.org`, `after:2026-01-01`, `before:2026-12-31` and `long:`. Dates are inclusive UTC days. The final term can match a prefix. A miss can fall back to an infix. Ranking combines full-text relevance, recency and foreground time over at most 500 candidates. The snippet query uses one bounded index cursor for multiple unfiltered hits. Filtered results and single hits use direct lookups. A synthetic 520-page regression covers both paths. Search results and snippets are untrusted plain text. U+0001 and U+0002 delimit matches. Never evaluate text as markup.

## Network filtering

Compile the host-supplied list once on a worker. Install the completed blocker before admitting requests that should be covered. Pass the committed top-level URL along with request URL, type and method. Exceptions are in memory and bound to an exact top-level origin including scheme and port. An input error is a separate result. The host decides how to handle it. This code consumes network rules only. Fetching and verifying lists, persisting exceptions, browser enforcement and an Apple content-rule compiler are still open.

## Native callers

The [C header](../bindings/include/wayfinch.h) declares ABI version 1. Each handle stays on its owning worker. The host supplies UTF-8 strings and a 32-byte binary key only for an existing database. Clear the caller’s key buffer after opening. A missing store, unreadable file and unsupported schema are distinct outcomes. Never recreate a database on an open error. Release every returned JSON string exactly once with `wayfinch_free`.

After building in release mode, run the [smoke test](../bindings/tests/smoke.c) from the repository root. In a Visual Studio developer shell on Windows, use these commands.

```powershell
cl.exe /nologo /W4 /WX /std:c17 /Ibindings/include bindings/tests/smoke.c /Fo:target/release/smoke.obj /Fe:target/release/smoke.exe /link target/release/wayfinch.dll.lib
./target/release/smoke.exe
```

The host must keep privileged functions out of web content. Browser-facing tests still need to cover sandboxed frames, stale messages, private windows and the first request after enabling each feature.

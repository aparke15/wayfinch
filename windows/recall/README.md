# Recall page extraction

[extract.js](extract.js) is one JavaScript expression for `RenderFrameHost::ExecuteJavaScriptInIsolatedWorld`. The host must obtain consent, apply URL exclusions and check active time first. It must check the document, URL and password state again before storing the result.

## How the Windows host uses it

The [capture session](../browser/capture.cc) exists only while an approved recording session is running. See [Windows recording](../../docs/core.md#windows-recording) for consent, saved lists and deletion.

1. **Choose a page.** The tab must be active in a focused normal window with a finished HTTP(S) load. Private windows, error pages, sandboxed documents and view source are refused. View source would show hidden form values as ordinary text.
2. **Check the address.** The profile worker tests the committed URL against the sensitive and excluded lists before any script runs.
3. **Wait.** The page needs five continuous seconds in the foreground. Switching away, navigating, locking the screen, two minutes without input or a pause of more than two seconds between the host's one-second checks starts the wait again.
4. **Check frames.** The password-only script runs in every subframe. An excluded HTTP(S) address, an unsupported frame, more than 32 subframes or an unknown result prevents the read.
5. **Read and recheck.** The full script runs in the main document. The host then compares the document, address and frames again and consults the browser's password detection. It discards results that arrive more than three seconds after the check began.

A deferred page is tried again after about 10 seconds. A recorded page gets password-only checks at the same interval while it stays active. If either signal finds a password field, the host stops reading that page and asks Recall to delete its saved copies.

## Results

| Result | Meaning |
| --- | --- |
| `null` | Failure, a non-HTTP(S) or non-HTML page, or an unfinished password scan. Store nothing. The password state is unknown, so the page cannot be treated as safe. |
| `password: true` | A password control exists. `title` and `text` are empty and `scroll` is 0. No text was read. |
| `password: false` | `text` holds at most 200 KiB of UTF-8. `title` holds at most 1024 UTF-16 units. `scroll` is a whole number of CSS pixels, which may arrive as an integer or a double. The Windows host accepts only an integer. |

Every result object also has `url`, the address the script saw. The host must compare it with the committed URL.

The file ends with `(false)` and a line break. Replace that last argument with `(true)` for a password-only check. This returns the same shape with an empty title and text even when `password` is false, so do not store it. It accepts any URL scheme and works in subframes.

The scan and the text read run in one synchronous task. Page script cannot add a control between them. It can add one immediately afterwards.

## Password signals

The scan covers the document and open shadow roots, including hidden and disabled controls. It matches `type="password"`, `current-password` or `new-password` in `autocomplete`, and inputs or textareas masked with CSS. It never reads a value.

## Limits

- **Closed shadow roots are invisible.** The script cannot find password controls inside them. Text placed directly in a closed host may be read even if it is not slotted. The Windows host also uses the browser's password detection, which has limits of its own.
- **One run covers one document.** A sign-in form in an iframe does not set `password` for its parent. The Windows host runs the password-only check in each subframe. Frame text is never read.
- **A revealed password can look like ordinary text input.** Without a password type, purpose or CSS mask it is not detected. Its value is still not read.
- **Custom editors vary.** Editable regions, text-entry roles, Monaco, CodeMirror, Ace and xterm.js terminals are skipped. Another script editor that copies input into plain elements cannot be recognized. The same applies to a page that prints a secret as text.
- **Visible means rendered by CSS.** Offscreen, clipped, covered, tiny and screen-reader-only text is included. So is offscreen `content-visibility: auto` text. Pages behind a modal dialog are included unless marked inert.
- **Some visible text is omitted.** This covers native buttons, SVG and canvas text, generated CSS content and image alternatives.
- **Work is limited.** The password scan stops at 300,000 elements or about 100 ms and returns `null`. The text walk stops at 100,000 nodes, 2 Mi UTF-16 units or about 150 ms and returns what it has without a truncation flag. Time is checked between nodes. One browser style or layout update can take longer.

## Check

```powershell
node --test windows/recall/extract.test.mjs
```

These tests use a stand-in DOM. The [browser test](../test-recall.mjs) covers form omission, view source, a masked field in a sandboxed frame and a password field added after recording. Its timed checks need an active, unlocked desktop. The [boundary tests](../../docs/recording-boundaries.md) run this script on real pages with editors, slots and shadow roots, and check the host's timing.

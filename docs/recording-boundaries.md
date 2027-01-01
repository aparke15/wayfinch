# Recall recording boundaries

These checks look for pages that Recall records when it should not. They use a disposable copy of a kit, fresh profiles and fictional pages on a loopback server. The rules themselves are in the [extraction notes](../windows/recall/README.md) and [Windows recording](core.md#windows-recording).

## Run the checks

Build a kit with Recall first, as described in the [Windows build notes](windows.md#build-from-source).

```powershell
node windows/test-recording.mjs target/wayfinch-kit/browser pages
node windows/test-recording.mjs target/wayfinch-kit/browser active
node windows/test-recording.mjs target/wayfinch-kit/browser idle
```

| Mode | Desktop | What it does |
| --- | --- | --- |
| `pages` | Any | Runs the checked-in [extract.js](../windows/recall/extract.js) on real pages in an isolated world. |
| `active` | Someone is using the PC, with input at least every 100 seconds | Records pages in six disposable browsers and checks each refusal. Takes about two minutes. Add part of a case name to run fewer cases. |
| `idle` | No input for at least two minutes | Checks that nothing is recorded. |

The browsers are headless and take no focus. The script never locks Windows and never sends input to it. It prints `INCONCLUSIVE` and fails when the desktop or the timing did not meet a case's conditions.

## Results

`pages` and every `active` case passed on 1 January 2027 against an [optimized build](optimized-build.md) of this checkout, with the current extractor in its Recall package. The `active` cases ran one at a time. The idle result is from 31 December 2026, on the preview kit built the day before. `idle` has not been repeated on the new build.

| Boundary | Result |
| --- | --- |
| Under five seconds, or three short visits that add up to more | Not recorded |
| Another tab, another Wayfinch window, a popup window | Not recorded, and the wait restarts |
| A simulated lock signal every three seconds | Not recorded, and the wait restarts |
| Two minutes without input | Not recorded, with the desktop idle for 604 to 633 seconds |
| Same-document navigation | Only the address that stayed five seconds is saved |
| Leaving at 15 moments between 5.4 and 8.2 seconds | Text never appears under the other address |
| Text that arrives late, or after the page has gone | Discarded |
| Excluded addresses, including escaped and capitalized spellings | Not recorded |
| Excluded, nested excluded, data, failed or password frames, or more than 32 frames | Containing page not recorded |
| Password fields, including one in a closed shadow root and one added later | Not recorded, or removed at the next check |
| Editors and design mode | Editor text left out, design mode page not recorded |
| Private windows | Not recorded |
| Before approval, after Stop, after a restart | Not recorded until a new review |
| The browser process is suspended for six seconds during the wait | Not recorded. The previous host recorded it. |

The lock signal is a copy of the Windows message, posted only to the test browser. It does not cover the separate check of whether Windows is locked.

## Time while the browser is suspended

The host measures the five seconds with a clock that keeps running while Windows sleeps. Before this fix, a page seen for under five seconds could be recorded just after a pause.

The host checks the page once a second. **If more than two seconds pass between checks, the wait starts again** and any read in progress is discarded. That includes a read whose result arrives after the pause but before the next check. The session stays approved, and pages already recorded are not recorded again.

The `active` test reproduces it:

1. Start a recording session on an active, unlocked desktop.
2. Open an ordinary page. After 1.5 seconds, suspend the browser process for 6 seconds.
3. Resume it and switch to another tab 1.8 seconds later.
4. Search for the page. It should be missing, because the browser ran for less than five seconds with it in front.

Two limits remain:

- **Short pauses are not noticed.** A pause of up to two seconds can still count towards the five seconds, depending on when it falls between checks. Several in a row can add up.
- **A very busy PC can delay recording.** If the browser itself stalls so that checks are more than two seconds apart, the wait also starts again.

Suspending the process stands in for sleep. **Real sleep has not been tested**, so it stays in the [checks by hand](#check-by-hand).

## How we know the tests can fail

- **Paired controls.** Refusal cases also record a page that differs only in the boundary, such as the same address left open longer or a page with an allowed frame. A browser that recorded nothing would fail.
- **Broken extractors.** `pages` removes one protection from the script at a time and requires the matching case to fail.
- **Broken recorder.** During this review, eight checks in the [Rust recorder](../core/src/recall/record.rs) were removed one at a time in a private copy: private, password, locked, idle, five seconds, site lists, stale document and stale address. The [existing tests](../core/tests/recall.rs) caught all eight. That exercise is not part of the suite.

## Check by hand

- **A real lock.** Start recording and open a new page. Lock Windows after three seconds, unlock it, and leave the page within four seconds. Search for it. It should be missing. Then leave the page open for eight seconds. It should appear.
- **Real sleep.** Repeat with sleep in place of the lock, both with and without a sign-in on wake.
- **Another app in front.** Open a new page in a normal browser window, then switch to another app within three seconds, leaving the page visible. Wait ten seconds, return to a different tab and search. It should be missing. Headless browsers cannot lose focus to another app.
- **Coming back from idle.** Leave a new page open for three minutes, then move the mouse and switch tabs within four seconds. It should be missing.

## Not covered

- Reports already queued when a session stops. The host drops them by [design](../windows/browser/profile.cc), but the tests cannot time a stop to land in that queue.
- A second regular profile open while the first is recording.
- Editors that copy typed text into plain elements under names the extractor does not know. `pages` confirms that their text is still read.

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

Run on 31 December 2026 against the preview kit built the day before. The `pages` run used the extractor in this checkout. The kit's Recall package contains the previous one, without the terminal rule.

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
| **The browser is suspended during the wait** | **Recorded too early** |

The lock signal is a copy of the Windows message, posted only to the test browser. It does not cover the separate check of whether Windows is locked.

## Time while the browser is suspended

**The current build counts it as foreground time.** The host compares two clock readings five seconds apart. That clock keeps running while Windows sleeps, and nothing checks that the browser ran in between. A page seen for under five seconds can therefore be recorded just after a pause.

1. Start a recording session on an active, unlocked desktop.
2. Open an ordinary page. After 1.5 seconds, suspend the browser process for 6 seconds.
3. Resume it and switch to another tab 1.8 seconds later.
4. Search for the page. It is there, although the browser ran for less than five seconds with it in front.

Suspending the process stands in for sleep. Real sleep was not tested. A lock on wake also restarts the wait, so the likely exposure is a PC that does not lock when it sleeps.

This change to the host restarts the wait when more than two seconds pass between its one-second checks. **It is a proposal. It has not been compiled or tested.** After applying it, remove the case from `gaps` in the [test](../windows/test-recording.mjs). The test fails if a known gap starts passing.

```diff
--- a/windows/browser/capture.cc
+++ b/windows/browser/capture.cc
@@ -28,6 +28,7 @@ namespace wayfinch {
 namespace {
 constexpr auto kMinimumTime = base::Seconds(5);
 constexpr auto kRecheck = base::Seconds(10);
+constexpr auto kMaximumGap = base::Seconds(2);
 constexpr size_t kMaxSubframes = 32;

 bool HasPassword(content::WebContents* contents) {
@@ -135,6 +136,14 @@ bool CaptureSession::Current() const {
 }

 void CaptureSession::Tick() {
+  // Ticks cannot vouch for time in which this process did not run, such as
+  // sleep. TimeTicks includes that time on Windows, so start the wait again.
+  const auto now = base::TimeTicks::Now();
+  const bool paused = !last_tick_.is_null() && now - last_tick_ > kMaximumGap;
+  last_tick_ = now;
+  if (paused) {
+    Reset();
+  }
   auto* frame = ActiveFrame();
   if (!frame) {
     if (web_contents()) {
@@ -142,7 +151,6 @@ void CaptureSession::Tick() {
     }
     return;
   }
-  auto now = base::TimeTicks::Now();
   const auto& url = frame->GetLastCommittedURL();
   if (current_.document.AsRenderFrameHostIfValid() != frame ||
       current_.address != url) {
--- a/windows/browser/capture.h
+++ b/windows/browser/capture.h
@@ -63,6 +63,7 @@ class CaptureSession final : public content::WebContentsObserver {
   std::vector<Visit> children_;
   std::vector<Visit> captured_;
   base::TimeTicks since_;
+  base::TimeTicks last_tick_;
   base::TimeTicks next_scan_;
   base::TimeTicks deadline_;
   bool pending_ = false;
```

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

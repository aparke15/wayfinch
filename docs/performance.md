# Windows performance budgets

**Status · proposal.** The [benchmark](../windows/bench/__main__.py) measures startup, idle CPU and memory, many tabs, disk use and download size for the core, request blocking, Recall and both together. The numbers below describe an unsigned development build. The owner still has to agree the [tolerances](#proposed-tolerances), and most of the baseline [must be measured again](#what-must-be-measured-again) on a release build.

## Provisional baseline

These are medians from six rounds on December 31, 2026. Parentheses show the middle half of the samples and their count. File sizes are exact.

| Measure | core | blocking | recall | both |
| --- | ---: | ---: | ---: | ---: |
| Start with files evicted, new tab ready (ms) | 3,364 (3,307–3,420, n=6) | 3,387 (3,328–3,398, n=6) | 3,379 (3,247–3,571, n=6) | 3,373 (3,345–3,419, n=6) |
| Warm start, new tab ready (ms) | 2,676 (2,636–2,748, n=12) | 2,650 (2,595–2,882, n=12) | 2,641 (2,562–2,759, n=12) | 2,667 (2,605–2,730, n=12) |
| Warm start, window shown (ms) | 530 (510–538, n=12) | 492 (486–534, n=12) | 513 (492–522, n=12) | 508 (480–520, n=12) |
| Warm start, first paint (ms) | 2,226 (2,174–2,282, n=12) | 2,185 (2,138–2,343, n=12) | 2,150 (2,114–2,319, n=12) | 2,252 (2,118–2,264, n=12) |
| CPU time from launch until 20 s after ready (ms) | 10,228 (10,206–10,311, n=6) | 10,148 (10,102–10,257, n=6) | 10,301 (10,258–10,335, n=6) | 10,246 (10,216–10,453, n=6) |
| Idle CPU, one tab (ms/s) | 6.78 (6.55–6.97, n=6) | 6.36 (6.31–6.52, n=6) | 6.41 (6.28–6.46, n=6) | 6.75 (6.57–6.87, n=6) |
| Private commit, one tab (MiB) | 564 (563–566, n=6) | 566 (565–567, n=6) | 564 (562–566, n=6) | 565 (562–567, n=6) |
| Private working set, one tab (MiB) | 369 (369–371, n=6) | 371 (370–372, n=6) | 368 (367–371, n=6) | 369 (367–370, n=6) |
| Browser process commit, one tab (MiB) | 77.6 (76.8–78.9, n=6) | 79.3 (78.1–80.0, n=6) | 77.2 (77.1–77.8, n=6) | 76.7 (76.1–77.3, n=6) |
| Mean page load, 20 tabs opened in turn (ms) | 316 (311–363, n=6) | 352 (329–358, n=6) | 406 (342–432, n=6) | 347 (320–373, n=6) |
| Idle CPU, 21 tabs (ms/s) | 35.65 (35.10–36.83, n=6) | 36.43 (35.27–38.04, n=6) | 36.43 (36.16–36.79, n=6) | 36.28 (35.84–37.85, n=6) |
| Private commit, 21 tabs (MiB) | 2,013 (2,009–2,018, n=6) | 2,012 (2,004–2,023, n=6) | 2,014 (2,006–2,018, n=6) | 2,008 (2,001–2,015, n=6) |
| Private working set, 21 tabs (MiB) | 1,444 (1,440–1,449, n=6) | 1,444 (1,439–1,450, n=6) | 1,445 (1,442–1,448, n=6) | 1,444 (1,443–1,447, n=6) |
| Installed files (MiB) | 1,435.5 | 1,442.0 | 1,445.6 | 1,452.1 |
| Compressed files to download (MiB) | 552.1 | 553.4 | 554.3 | 555.6 |
| Profile after the 20-tab session (MiB) | 5.2 (5.2–8.2, n=6) | 5.3 (5.2–8.2, n=6) | 9.3 (6.4–9.3, n=6) | 7.4 (5.4–9.5, n=6) |

**None of the 168 measured phases was quiet.** Other programs used 8–31% of the processor (median 13%) against a limit of 5%. No compiler was running. `compare` therefore rejects these samples unless you ask for noisy ones. [The raw samples](../windows/bench/baseline-preview.json) include the load recorded with each phase.

- **Memory repeats well.** Medians for the four configurations fall within 1% of each other, for both one tab and 21 tabs.
- **Features show no clear cost here.** Differences from core within the same round include zero or sit within the noise. Blocking rules were active and Recall was on but not recording.
- **Start and page load times are the least settled, for two reasons.** Load from other programs spreads the samples, so a feature could add a few hundred milliseconds to a warm start without the test detecting it. Separately, [the drive holding the browser](#the-drive-matters) changes the typical value itself. A quiet computer would not remove that difference.
- **The core is busy just after it opens.** In a short separate check, the browser process used more than three seconds of CPU time in the six seconds after the new tab was ready, with or without a feature. A repeat of the core check gave about the same three seconds on both drives below. Look at this again on a release build.

**Reference machine.** Intel Core i9-14900K (24 cores, 32 threads), 128 GB of memory at 4200 MT/s, NVIDIA GeForce RTX 5090, PCIe NVMe SSD, 3440×1440 display, Windows 11 Pro build 26300.10251, mains power, Balanced power plan and Defender real-time protection on. This is a fast desktop. A modest laptop should be a second reference before anyone promises absolute speed.

**Location.** The browser and its profiles were on the system drive, a Samsung 980 PRO 1 TB with NTFS, inside the user profile folder.

**Build.** Preview 0.1.0.3, with the package and `chrome.dll` hashes in the results file.

### The drive matters

The same package starts about 2.5 times faster from the second NVMe drive in this computer, a Samsung 990 PRO 2 TB. We ran four warm starts of the core for each placement in mixed order, on the same evening and with similar load.

| Browser files | Browser profile | Ready, median | Range |
| --- | --- | ---: | ---: |
| System drive, in the user profile folder | Same place | 2,698 ms | 2,263–3,186 ms |
| System drive, in the user profile folder | Second drive | 2,852 ms | 2,586–3,928 ms |
| System drive, outside the user profile folder | Same place | 2,374 ms | 2,236–2,592 ms |
| Second drive | System drive, in the user profile folder | 964 ms | 928–992 ms |
| Second drive | Same place | 956 ms | 869–1,150 ms |

The drive holding the **browser files** makes the difference. Moving the browser’s profile does not, and the user profile folder does not explain it. Start times, startup CPU and page load all depend on this choice. In a separate review run, startup CPU was 7,530 ms and mean page load 199 ms from the second drive, against 10,228 ms and 316 ms in this baseline. Memory and idle CPU agreed.

**The cause is unknown.** These are warm starts, and the browser also uses more CPU time from the system drive, so slower disk reads alone do not explain it. Antivirus scanning is one candidate. Its engine used more CPU time during the slower starts, but those starts also lasted longer, so this does not show which caused which.

**Both sides of a comparison must run from the same place.** Each result records whether the browser was on the system drive, the drive model, the file system and whether it was inside the user profile folder. It records no path. `compare` refuses results that differ or lack this record. Two drives of the same model and role look identical, so reuse the same `--work` folder.

### What must be measured again

The preview is a component build with Chromium’s internal checks (`DCHECK`) on, and without profile-guided optimization. [A2](windows-mvp-work.md#2a--core-protections) should change all three.

| Measure again | Why |
| --- | --- |
| Every start, CPU and page load time | The checks and missing optimization slow the browser by an unknown amount. |
| Every memory figure | Hundreds of separate libraries each keep private data. The checks add more. |
| Installed and download size | Most of the component libraries, validation layers and developer files should disappear. |
| Cost of each feature | The package bytes and the way they are delivered will change. |

What should carry over is the method, the workload and the form of the tolerances. Profile size depends least on the build, but measure it again too.

## Run it

You need the tools for [building from source](windows.md#build-from-source), an unlocked desktop and an offline package that contains both features. Every step uses a private copy of the browser, new profiles and pages served from this computer.

```powershell
cargo build --locked -p wayfinch-ffi --features recall --example windows_recall
python windows/bench prepare --package dist/0.1.0.3/Wayfinch.wfu
python windows/bench run --build-kind component-dcheck --rounds 1 --output target/bench/result.json
python windows/bench report target/bench/result.json
```

One round takes about eight minutes and covers all four configurations in a random order. Browser windows open and take focus, so leave the computer alone. Run the same command again to add rounds. The tool refuses to mix machines, locations, builds or workloads in one file. Results are saved after every launch, so an interrupted run keeps its finished samples.

- `--starts-only` skips the idle and tab phases and takes about a minute and a half. Compare its results only with other starts-only results.
- `--wait 300` waits up to five minutes for a calm machine before starting.
- `--lock FOLDER` creates a folder for the duration and stops if it already exists. Use it when several people or agents share a computer.

`prepare` works in `target/bench`. To test another build, pass a new folder to both commands with `--work`. Keep it [on the same drive](#the-drive-matters) as the baseline.

## What each sample does

A sample starts from a copy of a profile that has already been opened once. The setup step proves the configuration works. It checks which package files the browser process loaded, whether a test script was blocked, and whether Recall finds its synthetic page. The loaded files and the blocked script are checked again in every full session.

| Phase | What happens |
| --- | --- |
| Evicted start | Drop the browser and profile files from the Windows file cache, then launch to a new tab. |
| Warm start | Launch again with those files cached. The full session provides a second warm sample. |
| Idle, one tab | Leave the new tab for 20 seconds, then measure for 30 seconds. |
| Many tabs | Open 20 pages in turn, each on its own site with 31 shared scripts and four images. Wait 15 seconds, then measure for 15 seconds. |
| Files | Measure the closed profile. Read installed and compressed sizes from the finished package. |

**Ready** means the new tab has finished setting itself up, timed from the launch call. **Window shown** and **first paint** come from the engine’s own startup timers. Memory adds up the private memory of every browser process, and CPU time comes from processor cycle counts. A value of 10 ms/s is 1% of one logical processor.

Request blocking uses a synthetic list of about 120 KiB, close to the editor’s limit. Recall has one synthetic page and is **not recording**. Recording needs approval and an active person, so D9 covers its cost. [Search over 50,000 pages](windows-mvp-work.md#2d--finish-both-features) belongs to D7.

Component updates, background networking and sync are off, and outside names do not resolve. This keeps samples repeatable and leaves the cost of protection updates unmeasured.

## Noise

Each phase records CPU use and disk traffic from the whole computer, running compilers, free memory and time since the last keyboard or mouse input. CPU used by the browser and the benchmark is subtracted. Disk traffic is not separated. A phase counts as **quiet** when other programs use at most 5% of the processor, all disks together move at most 50 MiB/s and no compiler is running.

`report` and `compare` leave noisy phases out. `--include-noisy` brings them back, and a comparison then says it is provisional.

## Proposed tolerances

**For the owner to agree.** The [budget file](../windows/bench/budgets.json) holds the same numbers. They limit change and set no absolute targets. Choose those after the first quiet release baseline.

**A candidate against the previous baseline, for each of the four configurations.** The larger allowance applies where there are two.

| Measure | Allowed increase |
| --- | ---: |
| Evicted start, warm start, first paint | 10% |
| Window shown | 10% or 50 ms |
| CPU time from launch until 20 s after ready | 5% |
| Idle CPU, one tab | 20% or 1.5 ms/s |
| Idle CPU, 21 tabs | 10% |
| Private commit and working set, one tab and 21 tabs | 3% |
| Browser process commit | 5% |
| Mean page load | 20% |
| Installed files and download | 1% |
| Profile | 5 MiB |

**What a feature may add to core, in the same rounds.**

| Measure | Blocking | Recall, not recording | Both |
| --- | ---: | ---: | ---: |
| Warm start | 150 ms | 150 ms | 250 ms |
| CPU time from launch until 20 s after ready | 500 ms | 500 ms | 750 ms |
| Idle CPU, one tab | 1 ms/s | 1 ms/s | 1.5 ms/s |
| Idle CPU, 21 tabs | 4 ms/s | 4 ms/s | 6 ms/s |
| Private commit, one tab | 10 MiB | 10 MiB | 15 MiB |
| Private commit, 21 tabs | 30 MiB | 30 MiB | 45 MiB |
| Mean page load | 30 ms | 30 ms | 50 ms |
| Installed files | 8 MiB | 12 MiB | 20 MiB |
| Download | 2 MiB | 3 MiB | 5 MiB |

Installed size counts each feature twice because the offline copy stays beside the active one. The blocking and Recall downloads are calculated from their compressed sizes inside the real package. Neither exists as a separate download yet.

### How a comparison decides

```powershell
python windows/bench compare baseline.json candidate.json
```

Measure the baseline and the candidate on the same machine, from the same drive and folder type, with at least five quiet samples each. The command refuses different hardware, locations, Windows builds, build kinds or workloads. For each measure it estimates a 95% interval for the change.

- **within** means the whole interval is inside the allowance.
- **over** means the whole interval is outside it.
- **unclear** means the samples cannot tell. Add rounds on a calmer machine.
- **missing** and **too few quiet samples** mean there is not enough evidence.

Only **within** everywhere passes. Comparing this noisy baseline with itself leaves four of 64 regression checks and five of 27 feature checks unclear, all of them start or page load times. That shows the limits suit the memory and CPU measures even on a busy computer, while the timing limits need a quieter one and a fixed location.

## Limits

- The evicted start clears the browser and profile files from the cache. Windows libraries, drivers and Defender’s results stay warm, so a start after a reboot will be slower.
- The Start menu, Setup, first run, restored sessions, private windows and video are not measured.
- Everything ran on one computer in one evening. The spread between days and between machines is unknown.
- No two different builds have been compared yet.

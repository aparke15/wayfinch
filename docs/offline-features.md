# A core browser with optional downloads

The [Windows portable test](../windows/feature_delivery.py) builds one browser that supports request blocking and Recall. Its core archive contains neither optional DLL. Someone can take just that archive and its signed metadata, supply either feature with it, or add one later in Features. No network service is involved.

**Use this only for local development.** Each run generates fresh test keys in memory. There is no publisher signature, update service or Windows registration. The executable shares the development preview’s identity. Use a disposable profile and keep this kit separate from Setup and installed copies. Review `notices/release-check.txt` before considering distribution.

## Build once

Start with the [optimized build prerequisites](optimized-build.md#build). These commands assume an existing pinned engine checkout in `D:\wf`. Use a new folder and a test build number between 1 and 65535.

```powershell
python -m pip install -r windows/requirements-release.txt
python -B windows/packages.py --kit target/portable-kit build --portable-build 17 blocking recall
python -B windows/engine.py build D:\wf --kit target/portable-kit --static --jobs 12
python -B windows/packages.py --kit target/portable-kit stage D:\wf\src\out\WayfinchStatic --static
$trust = python -B windows/feature_delivery.py build target/portable-kit target/offline
if ($LASTEXITCODE -ne 0) { throw 'Could not build the test repository' }
```

Keep `$trust` separately. It is the SHA-256 of the public root from this run. On another machine, get it directly from the builder through an independent trusted channel. Computing it from a root that arrived beside an unknown package would let that package choose its own authority.

The [package builder](../windows/packages.py) pins the base and both features before the engine builds. A marker in `chrome.dll` binds those hashes, module sizes, test versions, exact host build and reviewed privileges. The packer checks the compiled marker and builds the notices from the complete kit. After changing any of those inputs, rebuild the engine and make a new repository.

## Take only what you want

Each command creates a fresh copy and prints the bytes read for each file.

```powershell
python -B windows/feature_delivery.py stage target/offline target/core --trust $trust
python -B windows/feature_delivery.py stage target/offline target/filter --trust $trust --include blocking
python -B windows/feature_delivery.py stage target/offline target/search --trust $trust --include recall
python -B windows/feature_delivery.py stage target/offline target/both --trust $trust --include blocking recall
```

For offline transfer, keep the following relative paths. The filenames under `targets` start with the digest of each file.

| What to take | Files |
| --- | --- |
| Every copy | `trusted-root.json`, `repository/metadata/targets.json`, the files ending in `.release.json` and `.core.wfc` under `repository/targets/releases/17/` |
| Request blocking | The file ending in `.blocking.dll` in that release folder |
| Recall | The file ending in `.recall.dll` in that release folder |

The [release checks](../contracts/releases/releases.py) authenticate the root and targets, enforce expiry, check release identity and verify the signed package manifest. The portable tool checks every extracted file, the exact runtime allowlist, notices and compiled marker. It stages under a temporary folder before renaming into place. An interrupted copy can be retried with the same destination if it was never published. An existing destination is always refused. Unselected feature files need not be present.

## Check the source before review

Run the [source check](../windows/source_check.py) on the original builder, while the test metadata is current. Use a trusted checkout with the intended changes committed, the original engine output and the complete portable repository. Leave the output folder new. The same Cargo dependencies and Windows build tools must still be available locally.

```powershell
python -B windows/source_check.py target/offline D:\wf\src\out\WayfinchStatic target/source-review --trust $trust --include blocking recall
```

List every feature the builder offered, even when testing a core-only installation. Omit `--include` for a build that offers neither feature. The check reads all offered files. It runs without opening a browser, registering an application, changing the engine checkout or downloading dependencies.

1. Verify the signed portable repository against the separately recorded root digest.
2. Export the committed Wayfinch tree with Git and rebuild the core, optional DLLs and catalog offline. Compare each file byte for byte with the verified package.
3. Regenerate browser inputs and check the Wayfinch hooks against the checkout. Compare the runtime with the original optimized output and repeat the [engine trace](notices.md#when-dependencies-change).
4. Regenerate the portable notices and compare every one with the signed copy. A mismatch stops the run before the review folder appears.

The folder contains `wayfinch-source.zip`, the engine map, the notices and `checks.json`. The report records the Wayfinch and engine revisions, build number, test root, core archive and per-file hashes. The archive includes the scripts that apply Wayfinch’s changes. Chromium, Brave and the Rust dependencies still need their own source and distribution review. This check compares existing engine binaries and does not rebuild Chromium. Keep the folder private pending review.

## Add a feature later

Launch the core with a fresh data directory. Never launch the test executable without a data directory.

```powershell
$data = Join-Path (Resolve-Path target) ('portable-profile-' + [guid]::NewGuid().ToString('N'))
& .\target\core\browser\wayfinch.exe "--user-data-dir=$data" --no-first-run --no-default-browser-check brave://wayfinch/
```

1. Choose **Choose file…** on a feature that was left out. Select its DLL from the same release folder. Only this file is read. Cancel to discard the selection.
2. Choose **Install**. The browser checks the original bytes against its own pin on a worker. It verifies the staged copy again, publishes it under the fixed shared filename, then adds it to this profile. No page can nominate a destination or a different hash. A concurrent installation can supply the identical verified copy.
3. Choose **Turn on** separately. Recall starts with recording off. Another profile may choose **Add to profile** with no second copy. **Remove** leaves the shared file and this profile’s data in place.

In a copy with a supplied package, **Install** uses the local `packages` directory. Restoring a missing shared file leaves the feature off. The chooser supports files up to 8 MiB to bound the browser message. The module contract permits larger files using the offline staging path. An unrecognized existing file is never replaced.

## Reproduce the checks

```powershell
python -B -m unittest discover -s windows -p test_feature_delivery.py
node windows/test-browser.mjs target/core/browser catalog base
node windows/test-browser.mjs target/core/browser sandbox
node windows/test-browser.mjs target/filter/browser catalog blocking
node windows/test-browser.mjs target/search/browser catalog recall
node windows/test-browser.mjs target/both/browser catalog
node windows/test-browser.mjs target/both/browser delivery
node windows/test-browser.mjs target/both/browser pauses
```

The [pause exercise](../windows/test-pauses.mjs) removes shared files in a disposable copy, restores them, restarts and requires a separate **Resume** action. It also tests an interrupted resume, a damaged DLL, a newer settings format and denial of the Features page in a private context. Run `pauses` on a second browser built without either feature in its catalog to check incompatible profiles. Omitting files from a portable download alone does not change the catalog.

On January 1, 2027 the four Windows x64 copies had the same `chrome.dll` hash. The core-only test read zero optional DLL bytes. Choosing blocking added 3,433,984 bytes and choosing Recall added 6,081,536. These measurements are for local test build 17. The [browser test](../windows/test-delivery.mjs) uses a private debugging pipe to select files in a disposable copy, then presses the controls. It checks cancellation, wrong files, stale actions, inaccessible storage, retry, restart and concurrent installation by two profiles. The [packaging tests](../windows/test_feature_delivery.py) simulate a full disk and interruption.

This covers the offline part of [C3–C5 and C7–C8](windows-mvp-work.md). It leaves hosted updates, publisher identity, substitution of an old shared file during maintenance, Setup compatibility, rollback and independent clean-machine checks open. The [proposed update policy](update-policy.md) still needs owner review. Each repository is a fresh test with its own root. Never use this stateless staging tool to update an existing copy.

## Use a profile across two builds

The [transition test](../windows/test-transition.mjs) runs two verified, compatible developer builds against one new disposable profile. Pass the newer browser first. Both builds need different core hashes and changed hashes for each feature under test. These examples assume you staged both builds with both package files.

```powershell
foreach ($choice in 'base', 'blocking', 'recall', 'both') {
  node windows/test-browser.mjs target/newer/browser transition target/earlier/browser $choice
  if ($LASTEXITCODE -ne 0) { throw "Transition failed for $choice" }
}
```

The test copies only the selected packages. It activates the selection on the earlier host, starts the newer one without installed files, restores files and returns to the earlier host. A pause must keep the feature off in both. It then resumes on the newer host, restarts and removes each registration. At every stage it checks the network sandbox, a denied location permission, regular filtering, private isolation and the DLLs loaded in the browser. It also checks that Recall stays out of recording and creates no index or key.

On January 1, 2027 all four selections passed from test build 17 to 18 and again from 17 to 19 of the same pinned engine. Build 17 predates pause support. The test uses a separate disposable copy of each runtime and switches between the copies while both are closed. It exercises profile compatibility only. It cannot authorize a downgrade, establish compatibility across engine versions or verify the Setup transaction.

## Rehearse an update on loopback

The [update rehearsal](../windows/update_rehearsal.py) exercises the development feed and the [reference client](../contracts/releases/releases.py) without replacing any installation. Use two **complete test repositories** made by the build step above. The second needs a higher build number, a changed core and changed versions of both optional DLLs. Retain the root digests printed by the two builders separately as `$earlierTrust` and `$trust`.

```powershell
python -B -m unittest discover -s windows -p test_update_rehearsal.py
python -B windows/update_rehearsal.py target/earlier-offline target/later-offline --earlier-trust $earlierTrust --trust $trust --check-browser
```

Omit `--check-browser` to exercise the transfers and verify the archive contents without launching either browser. Allow several GiB of temporary space. The program deletes its copies on exit. Each phase has a separate purpose.

1. The publisher verifies the two local repositories independently, including every optional file. It creates one temporary development root that recognizes the two package keys. The original signed core archives and DLLs stay byte for byte the same.
2. The publisher checks each snapshot before replacing the timestamp. A small HTTP server serves only the test files from memory on `127.0.0.1`. Closing the test stops the server. No private key is written to disk.
3. The client follows the signed timestamp, snapshot, targets and release description. It checks the core and requests only the installed features. It retains the bytes it verified. The test fails if a check fetches a file twice or changes the installation record.
4. With `--check-browser`, each case starts a disposable profile on the earlier build, changes to the delivered files while closed and restarts the new browser once. The test checks the actual DLLs, saved choices, request blocking, private isolation, location denial, network sandbox and Recall’s recording controls. It requires the profile to remain free of a Recall index and key.

The client exercises a closed rollout, both sides of a 10% rollout, a manual check and an emergency pause after download. A missing snapshot, replayed or expired timestamp, wrong channel and interrupted core must produce no payload. Publication must refuse missing files even at 0% rollout. If a feature disappears **after** publication, the other downloads can proceed.

On January 1, 2027 the Windows 11 rehearsal used portable builds 17 and 19. All four normal selections retained exactly their installed features. Three additional profiles started with both features enabled.

| Failure after publication | Result at startup and after restart |
| --- | --- |
| Neither optional file available | Core usable, both features paused |
| Recall file missing | Request blocking active, Recall paused |
| One changed byte in the blocking file | Recall search active with recording off, blocking paused |

The saved rule list survived each failure. The reference client also paused Recall after an interrupted transfer, accepted a retry when the files returned and refused a policy rollback below the newer profile floor. The [two-build profile test](#use-a-profile-across-two-builds) separately exercises older readers and explicit resume.

This is a local rehearsal for [C6, C8, E3 and E4](windows-mvp-work.md). The client’s installation record lives in memory. The final check simulates a finished installation to test the profile floor. There is no hosted channel, durable update state, metered-network handling, Windows publisher signature, About integration or Setup handoff. The development root is disposable and cannot authorize a public update.

## Portable build 19

The January 1 run on Windows 11 x64 used the [optimized runtime](optimized-build.md) after [remapping the local source path](notices.md#build-paths-in-the-optimized-browser). All four selections used the same 29 browser files, totaling 470,943,744 bytes on disk. The feature delivery tool read only the selected DLLs. The signed core included notices for both optional files so users could add them offline later.

| Selection | Additional feature bytes read |
| --- | ---: |
| Core only | 0 |
| Request blocking | 3,454,976 |
| Recall | 6,105,600 |
| Both | 9,560,576 |

The [daily-use tests](daily-use-tests.md) passed all 83 automated cases. Separate checks covered crash recovery, absence of private tabs in restored sessions, network service restart with a denied permission, and feature installation, pause, resume and removal. These runs used synthetic pages and disposable profiles. They did not start Recall recording, use physical sign-in devices, install Setup or establish release readiness.

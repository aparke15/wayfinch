# Browser security checks

The shared Rust library makes decisions on facts supplied by the browser process. The [Windows development host](windows.md) connects a limited set of features to Brave. Credential storage, a script runtime and privileged script transport remain unimplemented. Use synthetic data and arrange an [independent review](independent-review.md) before handling real secrets.

## Windows runtime

Use a trusted build directory that other users cannot modify. [Staging](../windows/packages.py) sets inheritable read and execute access for Chromium’s two installer capabilities, `chromeInstallFiles` and `lpacChromeInstallFiles`, on the new runtime directory before copying files. This lets sandboxed helpers open their executable and libraries. Staging leaves the parent, package source and sibling profiles alone. Keep all user data outside the runtime directory. These grants do not protect the kit against other processes that already have write access.

### Browser-only libraries

The browser and its sandboxed children share `chrome.dll`. Linking the Rust core directly into that image would make every renderer load it. Chromium's Windows code integrity policy rejected that dependency in the optimized build. The [profile worker](../windows/browser/profile.cc) now loads the core in the browser process. No renderer policy exception is needed.

[Preparation](../windows/prepare.py) pins the size and SHA-256 digest of the base DLL in the engine. The [loader](../windows/browser/packages.cc) opens the fixed `wayfinch.dll` beside the executable, verifies the file and keeps it open through loading. The library must provide the expected ABI, a zero feature mask and every required core function. Only the core can look for its runtime dependencies beside the executable as well as in the Windows system directory.

If the core is missing or fails verification, neither optional package starts. Features reports the problem and leaves the saved choices alone. The [integrity test](../windows/test-browser.mjs) exercises this on a disposable copy. The [module check](../windows/test-modules.ps1) also inspects the live renderers of the test browser for all three Wayfinch libraries.

### Network sandbox

A [source hook](../windows/prepare.py) asks the engine to run its network service in an AppContainer by default. Chromium leaves this off in the pinned source. The default applies on every launch and needs no switch. These conditions still decide whether the service is sandboxed:

- **Windows version.** The engine requires Windows 10 version 2004 (build 19041) or later. It leaves the network service unsandboxed on ARM64 PCs, including under x64 emulation.
- **Earlier failure.** If the network service fails to launch or crashes before it connects to the browser, the engine records the failure in that user data directory. Later network service launches there are unsandboxed until the engine’s major version increases. Restarting or restaging does not clear the record, and it overrides policy.
- **Policy.** `NetworkServiceSandboxEnabled` can force the sandbox on or off. It overrides feature switches and the Wayfinch default.
- **Switches and experiments.** `--disable-features=NetworkServiceSandbox` or an experiment that disables the feature overrides the default. `--no-sandbox` turns off sandboxing altogether.

To check a running browser, open `brave://sandbox/` and find the **Network Service** row. **Sandbox** should say `Network` and **Lowbox/AppContainer** should have an entry. `Not Sandboxed` means one of these conditions applies or the build lacks the hook. The feature list under the table shows only the requested setting, so it can say enabled while the service is unsandboxed. To rule out an earlier failure, compare with a fresh user data directory.

The [sandbox check](windows.md#verification) requires an AppContainer on first start, restart and private start. The separate `permissions` check interrupts a connected service in a disposable copy. Its [Windows helper](../windows/test-network-restart.ps1) checks the test directory, executable, parent, network utility role and private debugging pipe first. A loopback request must then succeed in a new sandboxed process, a denied permission must stay denied, and the sandbox must survive the next browser start. This does not test a failure before connection or the Windows network sandbox policy. A passing result applies to that kit and computer.

The [two-build profile check](offline-features.md#use-a-profile-across-two-builds) verifies a previous kit’s location denial and network sandbox on both sides of a build change.

### Startup traffic

The [startup test](windows.md#startup-connections) checks destinations and component IDs under blocked network conditions. It cannot establish what would be sent after a successful response.

## Optional packages

Only the browser’s trusted feature page can request a feature installation or activation. The Windows adapter checks the committed internal page. Feature changes, search, recording controls, result opening and deletion on that page each consume a transient user activation. The native app menu can also stop an active recording. Closing the last regular window for the profile revokes recording even when a private window keeps the process alive. Private contexts have no Wayfinch profile adapter. Ordinary web content receives no package loader, file picker, key or native handle.

The [development loader](../windows/browser/packages.cc) accepts fixed filenames with sizes and SHA-256 digests compiled into the host. It verifies the staged copy and rechecks before loading. Optional packages can run only from the application’s installed modules directory. For these packages the host uses an absolute path and restricts dependency lookup to the Windows system directory following [Microsoft’s DLL loading guidance](https://learn.microsoft.com/en-us/windows/win32/dlls/dynamic-link-library-security). A profile cannot specify a DLL path. Native code runs with browser privileges. This design assumes a trusted application directory and build. It does not sandbox plugins or establish the identity of a publisher. The [distribution section](#windows-distribution) covers signed packages, manual updates and rollback in the developer preview. Publisher signing and independent review remain release work.

The [rule editor](request-blocking.md#editor-and-exception-check) keeps rule text and exact site exceptions in local profile files. The only information it retains about the latest block is the rule number and request type, in memory. The site picker requires a gesture and lists origins from committed HTTP and HTTPS tabs in the same regular profile. Adding an exception takes a second gesture. The host checks the opaque choice against the original live document and its current origin. Saving a stale edit cannot overwrite a newer list.

## Windows distribution

The [Windows distribution guide](distribution.md) describes an unsigned developer preview for synthetic data. These boundaries apply to its [build scripts](../windows/distribute.py) and [Setup program](../windows/setup/Program.cs).

### Trust in Setup and packages

- **First download.** `WayfinchSetup.exe` has no publisher signature. A replaced ZIP can carry a different Setup with a different trusted key, and its checksum file can be replaced too. The first run depends on trusting the person and channel that supplied it. Running that Setup with `--verify` cannot establish its own origin.
- **Development key.** The [package builder](../windows/release_package.py) keeps the private RSA key under the ignored `target` folder, protected by Windows DPAPI for the builder’s account. Software running as the builder can ask Windows to unwrap it and sign packages. Only the public key goes into Setup. There is no key rotation, revocation or production signing identity. The build command requires the Setup in each package to trust the key that signed it, so an update cannot introduce a new key.
- **Package contents.** [Setup](../windows/setup/Payload.cs) checks an RSA signature over the manifest against its built-in public key before reading the manifest. The manifest fixes the product, platform, build number and the path, size and SHA-256 digest of each packaged file. Setup refuses unlisted files, links and mismatched contents. A valid signature shows that the key signed the package. It says nothing about whether the browser code is safe.
- **Setup updates.** The build command includes the Setup it just compiled in the signed `.wfu` and checks that both copies match. During an update, the [installed Setup](../windows/setup/DeploymentSetup.cs) must still match its recorded hash before the signed copy replaces it. Setup leaves an unrecognized file in place and stops. A package without this entry keeps the installed Setup.
- **Manual updates.** An installed Setup that you already trust can authenticate a local `.wfu` with its own key, without running the Setup from a newer ZIP. It accepts a higher build number and never checks online. It cannot tell you that a newer version exists or that an installed one has a known flaw.

Setup installs for one account and refuses to run with UAC elevation. Program files, the install record and the registry entries remain writable by that account. Software running as the same person can alter them, including Setup and its key. Setup checks files during its own operations and does not run at each browser launch.

### Rollback and profiles

[Setup](../windows/setup/Deployment.cs) records the highest build it has accepted and refuses an older package as an update, even after going back. Going back is an explicit choice limited to the one saved version, whose signature and files are checked first. This restores any browser flaws fixed by the newer version. The installed Setup does not go back with the browser. The record is an ordinary local file. It cannot resist same-account tampering, and uninstalling removes it, so a later fresh install has no memory of earlier builds.

Updates and rollback keep installed feature modules only when the target version includes them. Setup takes each module from that version’s signed files. If one is missing or an active copy is unrecognized, the operation stops before switching versions.

Setup records each step so it can recover the next time it opens. An operation that stopped before its commit point returns to the earlier state. An uninstall that stopped after that point can only be finished. If Setup cannot fully undo a change to the Windows entries, it keeps the record and tries again on the next run.

The [default profile](distribution.md#your-profile) sits outside the program folder. Setup leaves it in place during installation, updates, rollback and uninstall. Browsing data, Recall files and saved keys can therefore remain after uninstall. Profile data is outside the package signature and is not rolled back. A managed policy can move it, and directly starting a portable kit’s `wayfinch.exe` uses the same default folder.

### Windows registration

Listing Wayfinch as a browser is selected at first. It can be cleared before installation or [changed later](distribution.md#change-shortcuts-or-the-browser-listing). Removing the listing while Wayfinch is the default needs a second confirmation. The [registration code](../windows/setup/WindowsShell.cs) writes entries for the current user, marks the keys it owns and refuses conflicting ones. Removal leaves unrecognized values alone. The marker prevents accidental overwrites and offers no protection from software running as the same person.

Setup never writes the default browser choice. **Open Default apps** opens Windows Settings when you select it, and you make the choice there. [Source hooks](../windows/default_browser_identity.py) stop the development browser’s inherited code from registering itself, changing the default or asking at startup. Once chosen, Wayfinch receives addresses and HTML files from other programs. Treat them as untrusted input.

### Settings bridge

**Settings → About** can ask the browser to open [Setup or the Windows default choice](../windows/browser/distribution.cc). The [Settings handler](../windows/browser/settings.cc) accepts two fixed action names and no path or arguments. Each request needs a fresh activation in the visible, committed Settings document with no navigation under way.

Before starting Setup, the host checks that the running browser and Setup are at the expected install paths and refuses links there. The default browser action also requires the complete registration for that copy. The page receives whether the copy is installed and registered, along with its version from the uninstall entry. That version is for display only. The host does not authenticate the Setup file, so this check relies on the install folder being intact. Setup asks before it changes the installation.

### Verification notes

The [package builder tests](../windows/test_release_package.py), [bundle tests](../windows/test_distribute.py), [Setup component tests](../windows/test-setup.py) and [lifecycle test](../windows/test-distribution.py) define refusal, update and rollback cases with throwaway data. The [upgrade test](../windows/test-release-upgrade.py) compares two finished bundles and checks that Setup is refreshed and kept after going back. The lifecycle and upgrade tests replace Windows registration with a fake shell. The [Settings page tests](../windows/settings/settings.test.mjs) use a stand-in for the host. Their presence is no record of a passing run. Run them for each candidate and keep the results with that build.

Before sharing beyond trusted testers, check these on clean Windows accounts using the exact bundle:

1. Install, update, go back and uninstall with each feature combination, including a running browser, an interrupted update and an interrupted uninstall.
2. Try altered, older and differently signed packages, and confirm that the installed version and profile are unchanged.
3. Inspect the real shortcuts and registration after installing, changing the choices and uninstalling. Confirm that the default browser changes only through Windows Settings.
4. Use both Settings actions from installed, unregistered and portable copies.

A public release still needs publisher signing for Setup, the browser launcher and other browser files, a protected release key with a rotation plan, a hosted update service with authenticated metadata and an independent security review. [Notices and distribution rights](notices.md#remaining-gaps) need their own review. The [release checklist](distribution.md#before-a-public-release) tracks this work.

## Toolbar and Settings

The toolbar opens Settings and Features only in regular profiles. The [Settings handler](../windows/browser/settings.cc) accepts a fixed set of named controls and internal destinations. Writes and navigation require a visible, active primary document on the correct internal host and consume a fresh activation. The host checks whether the preference is modifiable before writing. It changes the startup type only in the two simple modes and never edits the URL list.

The [address bar check](../windows/browser/page.cc) requires a regular profile, a normal committed entry, matching visible, actual and virtual addresses, and the expected WebUI controller in the main frame. Only the Settings and Features documents can show the Wayfinch label. A section fragment is allowed. Editing, source view, a query string or a different document falls back to the native control. Security warnings, page information and URL formatting stay with the browser. The Shields shortcut is hidden on the Wayfinch documents where the panel is unavailable. Hiding the shortcut leaves filtering settings and enforcement untouched.

The [search pickers](../windows/browser/search_settings.cc) in Settings and Quick setup list names and opaque IDs from the regular profile’s provider service. Each page asks for confirmation before sending a selection. The host cannot verify that prompt. It requires a fresh activation in a visible, active primary document. Quick setup also refuses a choice while the tab is navigating elsewhere. The host then checks the ID against the engines eligible at that moment. Neither page can supply a URL, keyword, icon or provider GUID. The host resolves a private choice to a GUID and stores it in the regular profile. The browser’s provider service updates its cached data and open private windows. The picker works without creating a private profile. If private windows are unavailable, the host refuses both private changes and the fallback dialog. This build has no regional choice screen. Selecting a provider here leaves the record of regional choice completion unchanged. [Search choice](search-choice.md) covers the stored values, known limits and test cases.

The [site permission adapter](../windows/browser/permission_settings.cc) reads the active default and its provider for each supported permission. Settings can set the default to ask or block. It cannot grant blanket access or change site exceptions. Camera and microphone policy can also block the device separately. Local network and loopback controls are absent when enforcement is disabled or warning-only. The engine’s own site settings page manages individual exceptions.

Settings reads product analytics and usage reporting from browser-wide Local State. Each opt-out needs its own user activation and an active, editable preference. The handler rejects attempts to enable reporting. **More privacy settings** opens the engine’s controls. The [startup measurements](windows.md#startup-connections) cover attempted connections separately.

The About link to engine licenses is available only in builds that generate them. Settings has no commands to install optional features, query Recall or approve recording. Its two Setup actions are described under [Settings bridge](#settings-bridge). Each Wayfinch page serves its own scripts and shares only local artwork and palette styles.

The [regular new tab](../windows/browser/home.cc) offers setup once in memory on a fresh profile with no existing Wayfinch folder. Restored documents and hidden tabs cannot claim the invitation. Opening setup or its engine list changes nothing. The page requests the list only when the user opens it. Choosing an engine stages a proposal, and **Set as default** sends only its opaque ID. The host refuses the change while a mandatory policy or an extension controls the default, or if the ID is no longer eligible. **Keep current**, Escape and **Done** discard an unsent proposal. Setup can change only the regular default. It receives no private choice and has no command to set one. Guest and private windows have no setup handler.

The app menu’s **Quick setup** item appears only in regular profiles and checks the profile again when used. It opens the old welcome address, which serves a fixed redirect without any message handlers. This lets the destination commit with the same actual and displayed address.

The **Private window** action accepts no arguments. The host checks the active tab, its committed document, the profile’s effective private-browsing availability and the native command state, then invokes the browser’s own command. The page cannot pass text, an address or a target profile. The native bookmarks bar refreshes on model changes without sending the bookmark tree to either new-tab page.

The [private page](../windows/private_tab/index.html) runs only in ordinary primary private windows. It has its own controller, local script, stylesheet and fixed Iris artwork. Its only host command is a user-initiated navigation from the committed private new tab. Both search boxes classify input in the browser process and use the originating profile’s search service. They only navigate to HTTP or HTTPS destinations without embedded credentials. Guest, Tor, enterprise-isolated and secondary off-the-record contexts keep their upstream new-tab handling.

## Trust boundary

The browser process must identify the actual sender before dispatch. It provides the committed security origin, host-owned profile and tab identifiers, top-level navigation token, process, frame, document token, private mode and isolated world. Drop requests with no identifiable sender. Never construct this identity from page fields. Document tokens must be unique across live frames and outstanding requests. Replace them on every document change, including same-address reloads.

`Origin::from_serialized` accepts only a canonical serialized HTTP(S) tuple origin such as `https://login.example`. The engine represents a sandboxed opaque origin by absence, even if the address bar shows a familiar site. A URL is useful for narrowing script scope, but it cannot supply a missing security origin.

## Recall recording

Enabling Recall grants search access only. Each [recording session](core.md#windows-recording) needs a fresh review of the sensitive and excluded sites. The browser process owns the document, address, timing, idle, lock and private-window facts. A page supplies only its title, text and scroll position, plus an address that must match the committed one.

- **Pages left out.** The host refuses private windows, sandboxed or error documents, addresses with embedded credentials and pages matching either list. It also refuses view source, where the values of hidden form fields would appear as ordinary text.
- **Password checks.** The host combines the browser's own form detection with a scan of the main document and every subframe in an isolated world. An unknown answer or an excluded HTTP(S) subframe prevents the read. Frame text is never collected. Frames, document and address are checked again before a result is accepted.
- **Later changes.** A detected password field deletes saved copies of that page. After a page is recorded, the full check repeats about every 10 seconds while its tab is active. A field that appears in a background tab goes unnoticed until the tab is active again.
- **Search results.** The feature page can open or forget a result only by its position in the latest list. The browser holds the addresses. A completed deletion, a new recording session or turning Recall off invalidates older lists.

Detection has [known gaps](../windows/recall/README.md#limits), and the site lists cannot identify every sensitive page. Recorded text can still contain private information. The index is encrypted and its key is protected for the Windows account. Software running as that person can still ask Windows to unwrap the key. Turning Recall off or removing it keeps the index, key and lists. Deletion is logical, so traces may remain in the encrypted files, backups or storage media.

## Saved sign-ins

The [sign-in rules](../core/src/vault.rs) take no password bytes. Create a single-use ticket after a browser-UI selection. Match the exact credential origin including scheme and port. A cross-origin frame requires separate confirmation naming that origin. Plain HTTP also requires a warning. Refresh the frame identity before dispatch and have the recipient check its own origin immediately before filling. Do not log or time private fills.

Create one offer gate per top-level tab navigation. A browser-observed form submission needs a verified click or Enter in that exact form within one second. An invalid report cannot block a later valid submission. Reject private windows before observing any form. Render the short quoted account label as isolated text. No stored-password comparison contributes to the offer decision.

## User scripts

1. Before install, fetch dependencies using a network service that checks every hop. Libraries require HTTPS throughout. Parse metadata in the host. Present all source and library hashes, sizes, site patterns and grants. A dropped file, edit or same-name update must not acquire approval automatically.
2. `Review` pins the source, ordered library URLs and contents with SHA-256. The optional `#sha256=` form requires 64 hexadecimal digits. Only approve what the person saw. At execution, supply exactly the bytes verified by the core. Never reopen a path after verification.
3. Check the actual committed URL against the reviewed HTTP(S) site patterns. Schemes and hosts can use `*`. A leading `*.` includes the base host and its subdomains. Path globs include the query string. Exclusions win. The first implementation supports up to 128 patterns of 1,000 bytes each and rejects URLs over 2,048 bytes. It accepts no arbitrary JavaScript regular expressions.
4. Main-world code gets no privileged bridge. The browser registers each privileged binding for one approved script and isolated world. Check caller identity on every call and discard bindings on disable, uninstall and navigation. The current private-window policy denies privileged networking and directs storage to a disposable, window-local copy. The browser still has to implement that storage and discard it on close.
5. Call `before_resolve` before DNS and `before_connect` with every resolved peer. Repeat both checks on every redirect. Bind the connection to a returned peer without another DNS lookup, retaining the original host for TLS checks. Disable automatic redirects. Reject mixed local and public answers for public-looking names. Wildcards never grant local access. A local name or literal address requires an explicit entry.

The address policy conservatively excludes special ranges from wildcard access. Review it against the IANA [IPv4](https://www.iana.org/assignments/iana-ipv4-special-registry/iana-ipv4-special-registry.xhtml) and [IPv6](https://www.iana.org/assignments/iana-ipv6-special-registry/iana-ipv6-special-registry.xhtml) registries when updating the network layer. Platform routing, proxies and changes of peer must also be checked by the network service.

## Test coverage and gaps

The middle column links to test code. It does not record results for a particular build.

| Area | Tests in this repository | Still needs a host or further review |
| --- | --- | --- |
| Identity and sign-ins | [Origin, navigation, consent, form and offer tests](../core/tests/vault.rs) | Browser IPC attribution, receiving-document guard, credential vault, clipboard history protection, pending-secret expiry and physical passkeys |
| Recall | [Capture, deletion, trails, trim and search](../core/tests/recall.rs), [unreadable files](../core/tests/encryption.rs), [Windows keys, lists, reports and deletion](../bindings/tests/windows.rs), [extractor with a stand-in DOM](../windows/recall/extract.test.mjs), [review, recording and deletion in the browser](../windows/test-recall.mjs) | Other OS key stores, broader crash recovery, closed shadow roots and custom editors, storage limit controls and backups |
| Scripts | [File and library changes, scope, isolated worlds, grants and peers](../core/tests/scripts.rs) | Metadata parser, trusted install and update UI, persistence, script execution, network pinning and redirects in a real browser |
| Filtering | [Network rules and cancellation](../core/tests/blocking.rs), [first page and restart](../windows/test-browser.mjs), [redirects and subframes](../windows/test-redirects.mjs), [editing, local explanations and site exceptions](../windows/test-rules.mjs) | Remaining request types, authenticated list updates, browser cookie controls and dangerous-site warnings |
| Windows distribution | [Signed packages](../windows/test_release_package.py), [bundles](../windows/test_distribute.py), [Setup components](../windows/setup/tests), [lifecycle](../windows/test-distribution.py) and [bundle upgrade](../windows/test-release-upgrade.py) with a fake shell | Publisher signing, key rotation, hosted updates, real registration and default choice on clean accounts, release engine build and independent review |
| Other privileged code | No extension or assistant bridge | Separate review for every permission, explicit confirmations and refusal tests before enabling any bridge |

Run `cargo test --workspace --all-features --locked`. Synthetic unit tests do not establish behavior against compromised renderers. Before distribution, repeat the refusal cases with real frames and scripts, review debugging and certificate overrides, test downloads and popups, and complete the [distribution checks](#verification-notes) on the exact bundle.

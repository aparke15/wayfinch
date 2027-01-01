# Daily-use tests for Windows

This pack checks the everyday things a browser has to get right: bookmarks, tabs, shortcuts, downloads, uploads, PDFs, printing, media, calls, cookies, pop-ups, permissions and sign-in. The [automated cases](#automated-cases) take about five minutes on the development build. The [manual cases](#manual-cases) cover native dialogs and what a person has to see or hear. A few need [physical hardware](#cases-that-need-hardware).

Everything comes from a [local site](../windows/daily-use/site.mjs) with fictional accounts and files. The two video clips are an FFmpeg test pattern and tone made for this pack. The site listens only on `127.0.0.1` and needs no internet connection.

[Run the pack](#run-the-pack) · [Automated cases](#automated-cases) · [Manual cases](#manual-cases) · [Hardware](#cases-that-need-hardware) · [Optimized build](#optimized-build) · [First run](#first-run)

## Run the pack

You need a current Node.js and a [staged browser](windows.md#build-from-source) or an extracted release. From the repository root, pass the folder that contains `wayfinch.exe`:

```powershell
node windows/daily-use/run.mjs target/wayfinch-kit/browser
```

The command exits with 0 when every case passes. Each case gets a new profile under `target`, which is deleted afterwards, and runs in both regular and private windows unless the table says otherwise. The browser runs headless from the folder you name, so the results apply to those exact files. The usual [browser suite](windows.md#verification) tests a restaged copy instead.

| Option | Use |
| --- | --- |
| `--only DOWN` or `--only DOWN-2` | Run one area or one case. Repeat it for more. |
| `--mode private` | Run only private windows, or only `regular`. |
| `--jobs 2` | Run fewer browsers at once. The default is 4. Retry a failure with `--jobs 1` before reporting it. |
| `--report results.json` | Save the results with the hashes of `wayfinch.exe` and `chrome.dll`. The report contains no local paths. |

Run one interactive suite at a time on a desktop. The tests of the pack itself need no browser:

```powershell
node --test windows/daily-use/pack.test.mjs
```

### What the runner keeps away from

- **Network.** Only the fixture site resolves. Background networking, sync and component updates are off.
- **Camera, microphone and speakers.** Chromium's synthetic devices replace the real ones. Cases that capture stop if a device is not labeled as fake.
- **Printers.** The disposable profile starts with **Save as PDF** selected. No automated case submits a print job.
- **Your files.** Downloads go to a folder inside the disposable one.

## Automated cases

"Both" means one run in a regular window and one in a private window.

| ID | Windows | What must happen |
| --- | --- | --- |
| BOOK-1 | Both | **Ctrl+D** saves the page, and the bookmark is there after a restart. Private windows save to the same bookmarks. |
| BOOK-2 | Regular | Folders, renamed, moved and deleted bookmarks are right after a restart. |
| TAB-1 | Both | Links open in the same tab, a new tab, or in the background with **Ctrl**+click and middle click. Back and Forward work. |
| TAB-2 | Both | Shortcuts switch and close tabs. |
| TAB-3 | Regular | **Ctrl+Shift+T** reopens a closed tab with its history. |
| TAB-4 | Both | A page with unsaved text asks before it closes. Staying keeps the page, leaving closes it. |
| TAB-5 | Both | A dropped connection shows an error page. A missing page and a redirect arrive correctly afterwards. |
| KEY-1 | Both | Shortcuts open downloads, history, bookmarks, clear browsing data and page source. |
| KEY-2 | Both | Reload, zoom and full screen shortcuts work. |
| KEY-3 | Both | A page can handle **Ctrl+S**, but never receives **Ctrl+T**, **Ctrl+N** or **Ctrl+W**. |
| POP-1 | Both | A click opens a pop-up. A page cannot open one by itself, and a plain link gives the new tab no control over the old one. |
| POP-2 | Both | Allowing pop-ups for one site leaves another blocked. |
| DOWN-1 | Both | Files save with the right bytes. Repeated, non-Latin and unsafe names are handled. |
| DOWN-2 | Both | A missing, forbidden or dropped download is listed as failed with a reason. No finished-looking file is left. |
| DOWN-3 | Both | A dropped download continues from where it stopped. |
| DOWN-4 | Both | Pause, resume and cancel work, and canceling removes the partial file. |
| DOWN-5 | Both | A site set to Block cannot save several files from one click. Allow lets it. |
| DOWN-6 | Both | The list survives a restart. Private downloads leave the list, but their files stay. |
| DOWN-7 | Both | A `.bat` file from a site you have not used before is held until you decide. |
| UP-1 | Both | One, several, large, empty and nested files arrive with matching hashes. |
| UP-2 | Both | A dropped file uploads. |
| UP-3 | Both | A refused or dropped upload and a canceled file choice are reported, and the next upload works. |
| PDF-1 | Both | A PDF opens with all three pages, and a link can open page 2. |
| PDF-2 | Both | A PDF sent as an attachment downloads. A damaged PDF shows an error. |
| PRINT-1 | Both | A page prints to PDF on two sheets with its print styles. |
| MEDIA-1 | Both | H.264 with AAC and VP9 with Opus decode, play and seek. Captions load. |
| MEDIA-2 | Both | Sound needs a click, muted video does not, and a damaged clip reports an error. The run notes which protected playback systems exist. |
| MEDIA-3 | Both | A video enters full screen, and **Esc** leaves it. |
| MEDIA-4 | Both | Muted video starts moving without a click. The run notes the delay for a first and second start. |
| CALL-1 | Both | An allowed call carries synthetic video and audio, mutes, and releases both devices on leaving. |
| CALL-2 | Both | With the camera blocked, joining is refused and a call with only the microphone works. |
| CALL-3 | Both | With no camera connected, the page is told that none was found. |
| PERM-1 | Both | Location, camera, microphone and clipboard start as Ask. A refused prompt reaches the page. |
| PERM-2 | Both | Allow and Block take effect on an open page, stay on one site and survive a restart. Private answers are forgotten. |
| PERM-3 | Private | A private window asks again where a regular window has Allow, and keeps Block. |
| COOKIE-1 | Both | Session, persistent, expired, HttpOnly and SameSite cookies follow their rules. |
| COOKIE-2 | Both | Saved cookies, local storage and databases survive a restart. Private ones do not, and are never visible to regular windows. |
| COOKIE-3 | Both | A site embedded in another page cannot see the cookies it saved as its own site. |
| COOKIE-4 | Both | Blocking cookies for a site stops them. Allowing them brings them back. |
| SIGN-1 | Both | Password sign-in, a wrong password, switching accounts and signing out work. A private sign-in stays private. |
| SIGN-2 | Both | Sign-in through another site by redirect works, including cancel and another account. |
| SIGN-3 | Both | Sign-in through a pop-up returns to the page that opened it, including cancel. |
| SIGN-4 | Both | A software passkey can be created and used, and the page can cancel a request. |

Headless mode answers permission prompts and file dialogs by refusing. The cases set Allow and Block through the engine's site settings, so the prompts themselves are manual.

## Manual cases

Open a visible window with a new disposable profile. Add `--private` for a private one.

```powershell
node windows/daily-use/run.mjs target/wayfinch-kit/browser --manual
```

The terminal prints the folders for test files and downloads. The window opens on the fixture site, which links to every page named below. The camera and microphone are synthetic and sound is off. Closing the last window deletes the profile, the files and the downloads. Run each case in a regular window, and also in a private one where the table says so. Record the build, the window type and what you saw if it differs.

| ID | Private too | Do this | Expect |
| --- | --- | --- | --- |
| BOOK-M1 | No | Open `brave://bookmarks`, choose **Import bookmarks** from its menu and pick `bookmarks.html` from the test files. | In an empty profile, the bookmarks bar gets Seed calendar and a Garden folder with two entries and Weather inside it. If bookmarks already exist, look for these below an imported folder. `Café Zürich 日本` and `Tools & sheds` read correctly. |
| BOOK-M2 | No | After BOOK-M1, choose **Export bookmarks** and save to the downloads folder. In another terminal, run `node windows/daily-use/run.mjs --check <exported file>`. | The command finds every fixture bookmark. |
| BOOK-M3 | No | Start BOOK-M1 again, but cancel the file dialog. Then import `garden-notes.pdf` by typing its name. | Cancel changes nothing. The wrong file adds nothing and does not crash. |
| BOOK-M4 | No | Open `brave://password-manager/settings`, import `passwords.csv`, then search for `garden.example`. | Two fictional accounts appear. Export asks for Windows verification first ([hardware](#cases-that-need-hardware)). |
| TAB-M1 | Yes | Open three tabs. Drag one to a new position, out into its own window, then back. Pin one, duplicate one and group two. | Pages keep their content and do not reload. A private tab never joins a regular window. |
| TAB-M2 | No | Open three tabs and end the browser from Task Manager. Start it again with the same command line. This needs a profile that you keep, so use a [portable kit](windows.md#try-the-staged-browser) rather than `--manual`. | The browser offers to restore the tabs, and restoring brings back all three. |
| KEY-M1 | Yes | On **Tabs and shortcuts**, press **Ctrl+L**, type and press **Esc**. Press **Ctrl+F**, search for `bottom` and press **Enter**, then **Esc**. | The address returns to its old value. The page scrolls to the match and the find bar closes. |
| KEY-M2 | Private only | Press **Ctrl+H**, then **Ctrl+Shift+Delete**. | A message explains private history, then one offers to close the private windows. Neither opens regular history. |
| POP-M1 | Yes | On **Pop-ups**, choose **Open a window by itself in 6 seconds** and wait. Open the blocked pop-up from the address bar, then allow the site and repeat. | The address bar shows that a pop-up was blocked. The link there opens it. After allowing, it opens by itself. |
| DOWN-M1 | Yes | On **Downloads**, start the small file and use the toolbar bubble to open its folder. Repeat with the slow file: pause, resume and cancel from the bubble. | Progress and state match the file. The folder opens with the file selected. |
| DOWN-M2 | Yes | Download each item under **Should fail, and say so**. | Each failure is visible without opening the downloads page, with a reason and a way to retry where possible. |
| DOWN-M3 | No | Start the slow file and close the window. Choose to stay, then repeat and leave. | The browser warns before it cancels the download. |
| DOWN-M4 | No | In Settings, turn on asking where to save each file. Download the small file, cancel, then save under another name. | Cancel saves nothing. The second try uses the new name. |
| DOWN-M5 | Yes | Download the `.bat` file. Do not open it. | The browser asks whether to keep it, or marks it as potentially harmful. |
| DOWN-M6 | Yes | Choose **Three files from one click** and refuse the prompt. | Only the first file arrives. |
| UP-M1 | Yes | On **Uploads**, pick `données ☀ 日本.txt` with the file dialog. Cancel once first. Drag two files from Explorer to the box. | Cancel shows "No file chosen". Each upload lists the right name and size. |
| UP-M2 | No | Choose a folder and pick `photos`. | The browser asks before it sends the folder. Both nested files are listed. |
| PDF-M1 | Yes | On **PDFs and printing**, read the PDF. Zoom, rotate, search for `harvest`, select text, type in the field and download with changes. | Text is sharp and selectable, the third page is found, and the saved copy keeps what you typed. |
| PRINT-M1 | Yes | Choose **Print this page**. Check that **Destination** is **Save as PDF**, then save. Repeat and cancel. | The preview shows two sheets with the "only on paper" line and no buttons. The PDF matches. Cancel returns to the page. |
| PRINT-M2 | Yes | Open the PDF and press **Ctrl+P**. Save page 2 only as a PDF. | The saved file has one page. |
| MEDIA-M1 | Yes | On **Media**, start picture in picture, switch tabs and close it. | The small window keeps playing over other tabs, and closing it pauses or returns the video. |
| CALL-M1 | Yes | On **Video calls**, join and answer the prompt. Look at the tab and the address bar, then leave. | Both pictures move. The tab and address bar show that the camera is in use, and stop showing it after leaving. |
| CALL-M2 | Yes | Choose **Share a tab**, cancel, then share the **Tabs and shortcuts** tab. Stop from the browser's own bar. Do not share a real screen. | Cancel reports `NotAllowedError`. Sharing shows a clear notice, and stopping ends the picture. |
| COOKIE-M1 | No | Save cookies and site data. Use **Clear browsing data** for the last hour, then read both again. | Nothing is left, and you are signed out of the fixture site. |
| PERM-M1 | Yes | On **Permissions**, ask for location. Dismiss the prompt with **Esc**, then ask again and refuse. Reload and ask once more. | Dismissing leaves Ask. Refusing is remembered and no prompt returns. The address bar offers a way to change it. |
| PERM-M2 | Yes | Ask for the camera and allow it. Then open site information, reset the permission and ask again. | The page names a fake device. After the reset, the prompt returns. |
| PERM-M3 | No | Allow notifications and send one. Then turn them off from the notification or site information. | One Windows notification names the fixture site. After turning them off, none appears. |
| SIGN-M1 | Yes | On **Sign-in**, sign in as Mara. Accept the offer to save the password, sign out and sign in with it. | A regular window offers to save and fills the form. A private one does not offer to save. |

## Cases that need hardware

Run these on a dedicated test PC, never with a personal account or device. Install the release there, start the site on that PC and open the address it prints:

```powershell
node windows/daily-use/run.mjs --serve
```

This leaves the browser's real camera, microphone, speakers and printers available, so prepare the room and unplug what you do not want used.

| ID | Needs | Do this | Expect |
| --- | --- | --- | --- |
| BOOK-H1 | A clean PC with another browser holding only synthetic data | Import bookmarks, history and passwords from that browser. | Counts match the source, which stays unchanged. |
| BOOK-H2 | Windows Hello or an account password | Export the passwords from BOOK-M4. Cancel the Windows prompt once. | Cancel writes no file. Verification writes the two accounts. |
| MEDIA-H1 | Speakers, headphones and a keyboard with media keys | Play both clips, mute from the tab, use the media keys and switch output. | Sound follows the choice. Muting affects only that tab. |
| CALL-H1 | Webcam, microphone and headset | Join, mute, switch devices, unplug the camera during the call and join again. | The camera light goes off after leaving. Unplugging does not crash the tab. |
| CALL-H2 | The same, with camera access off in Windows privacy settings | Join and allow the prompt. | The browser explains that Windows is blocking the camera. |
| SCREEN-H1 | A second display | Share one window, then one display showing only the fixture site. | Only the chosen content is shared. |
| SIGN-H1 | Windows Hello | On **Passkeys**, create one for Mara and one for Theo, then use each. Cancel the Windows prompt once. | Both accounts are offered. Cancel reports `NotAllowedError` and the page can try again. |
| SIGN-H2 | A FIDO2 security key with a PIN | Repeat SIGN-H1 with the key. Try a wrong PIN, removing the key and the page's own cancel. | Each failure is explained. Cancel from the page reports `AbortError`. |
| SIGN-H3 | A phone with Bluetooth | Use the phone for a passkey. | The QR code works, and turning Bluetooth off is explained. |
| SIGN-H4 | Windows Hello | Repeat SIGN-H1 in a private window, close it and open a regular one. | The browser says that the passkey stays on the device. The private sign-in is gone. |
| PRINT-H1 | A dedicated test printer | Print the two sheets, one double-sided. Cancel another job and turn the printer off for a third. | Paper matches the preview. The failure is reported. |

Passkeys from these cases stay on the device. Delete them in Windows settings or with the key's own tool.

## Optimized build

On January 1, 2027 the [x64 build](optimized-build.md) passed **83 of 83 automated runs** on a Windows 11 development PC with three jobs. The executable SHA-256 was `151c5afd82c96d5c792005a7ebeecfe392ad437d72ba1dd3f23a3481a978e7cf` and the engine DLL SHA-256 was `7ff6c8664b68d583f1c1d753e0eb54cec4bc1938fceafdb57530431ac1507e57`. The first run before these changes passed 80.

- **DOWN-7.** An unknown result from the download service previously fell through to the safe result. On Windows the [download hook](../windows/prepare.py) now keeps the local warning if the target determiner still considers the file risky. The determiner already accounts for user gestures and prior visits. The harmless script from the new fixture site was held for review in regular and private windows. Ordinary downloads still completed. The test never opens the file.
- **COOKIE-2.** Restart could finish while the one-second cookie was still valid. The test now waits for that cookie to expire before checking exactly which cookies and site data survived. COOKIE-1 also checks that the short-lived cookie was present in the first place.

Both cases and COOKIE-1 also passed with one job in each window type. A repeat with four jobs passed all 83 runs. Neither full run stalled on shutdown. Muted video moved after 0.1 seconds in both windows in the three-job run. Widevine remained unavailable. These results cover headless windows on one machine. The visible warning and discard action in DOWN-M5, connected protection service, clean installations and physical devices still need separate tests.

## First run

The full automated pack ran on December 31, 2026 against the lean development kit, a component build with SHA-256 `7824d92c…3aa11` for `wayfinch.exe` and `55a54906…0946741` for `chrome.dll`. It used `--jobs 4` on one Windows 11 desktop shared with other builds. **77 of 83 runs passed.** B7 owns the fixes.

| Finding | Evidence | Next step |
| --- | --- | --- |
| **A `.bat` file is kept without a question** (DOWN-7, both windows) | Failed in every run. The download finishes with no danger type, with or without a click. Safe Browsing is on in the profile, and the engine source suggests that this file type should be held. The cause is unknown. | Find out why the warning is missing and repeat DOWN-M5 on a release build. |
| **The browser sometimes does not close within 15 seconds** (UP-2 private, DOWN-6 private, SIGN-1 both) | Four runs did everything asked, then had to be stopped. An earlier full run with `--jobs 8` had three of these and three stalled page commands in other cases. Repeating seven affected cases three times gave one more in 21. A second full run on the same kit during review had seven of 83, mostly in other cases, so no single case is to blame. | Compare with a release build. If it remains, find what holds up the exit. |
| **The first clip can stay on its first frame for 3 to 7 seconds** (noted by MEDIA-4, not a failure) | Seen only soon after the browser starts. Later clips start in about 0.1 seconds. | Measure on a release build before treating it as a product problem. |
| **No Widevine** (noted by MEDIA-2, not a failure) | Clear Key is available. Widevine reports `NotSupportedError`. | Decide what to tell people about streaming services that need it. |

A third-party site's new cookie was kept but its earlier cookies were hidden (COOKIE-3), so the visitor was not recognized across sites.

**Manual steps tried.** A script drove the real dialogs in a visible regular window for part of BOOK-M1, BOOK-M2, UP-M1, PRINT-M1 and PERM-M1, and showed the two messages in KEY-M2. Import, export, one file upload and saving a print preview as PDF worked, and the exported bookmarks matched. Blocking location and notifications and allowing the synthetic camera reached the page. The `--manual` window opened, closed and deleted its files.

**Not tried.** The other manual cases, including cancel paths and most private-window repeats, still need a person. No hardware case, release build, installed copy or other Windows version was tested. Password-protected PDFs, real websites and real identity providers are outside this pack.

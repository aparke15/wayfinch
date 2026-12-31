# First run and switching · Prototype for B5

A clickable design for the first visit and for coming back to setup later. It lives in [windows/prototypes/first-run](../windows/prototypes/first-run/) and uses fixture data only. It is **not** in the browser. B5 owns the [shipped new tab](../windows/new_tab/index.html) and integrates from here.

## Try it

Open [index.html](../windows/prototypes/first-run/index.html) in a current Chromium browser. No server or build is needed. The dark bar at the top belongs to the prototype. Pick a scenario, close and reopen the tab, or restart the pretend browser. It also shows each message the page would send. A link such as `index.html?scenario=managed` opens one state directly.

| File | Purpose |
| --- | --- |
| `index.html`, `first-run.css`, `first-run.js` | Candidate markup, additions to `new-tab.css` and page logic |
| `host.js` | Pretend browser with fixtures. Never ship it |
| `check.mjs` | Browser checks |

## The flow

1. **The new tab works at once.** The search field stays usable throughout. Setup opens inline on the first visible regular new tab, as it does today.
2. **Five steps, in any order.** Bookmarks, search engine, private window search, appearance and optional features. Each opens in place, and several can be open together. Nothing is preselected for import, and nothing is saved until its own button is pressed. Appearance is the exception. It applies at once, as it does today.
3. **Done skips the rest.** It closes setup and puts focus in the search field. If a search choice was picked and never saved, a line says so and names the engine still in use.
4. **Come back any time.** Use **Quick setup** on a new tab or in the app menu. Steps show their current values.

Private windows get no setup, and their page needs no change. Default browser choice stays with [Setup and Windows](distribution.md#change-shortcuts-or-the-browser-listing).

**Optional features are only explained here.** The step has one button, which opens Features. Setup has no control that installs, turns on or records. It says that installing Recall or turning it on never starts recording, and that each session is approved separately. The status comes from the running services, so a returning person sees what is really on.

### Slot for a required choice

[Launch regions](launch-regions.md) (B3) proposes one skippable picker everywhere and found no region that requires a choice screen of Wayfinch. **If the owner signs that, B5 leaves this slot out.** It stays in the prototype in case a later review finds a region that needs it. Where the picker's wording or saving rules differ here, follow B3's [decision table](launch-regions.md#decision-table-for-b5).

The page has an empty `#required-choice` region, controlled only by a `required` value from the browser. The prototype fills it with a labeled placeholder. It assumes just two things:

- The one-time offer of setup is kept, not spent, while a required choice is pending.
- The browser decides when the choice is complete. Nothing in Quick setup can complete it. The pickers keep writing `kOther`, as [search choice](search-choice.md) explains.

The placeholder covers the page so that the hand-off can be tried. That is not a recommendation. Before using the slot, someone would have to settle whether browsing waits, whether it can be closed, what an interruption does, whether it is a page or the engine's own dialog, how policy and existing profiles are treated, and whether it affects private search.

## States

The scenario column gives the name to use in the address.

| State | What the person sees | What they can do | Scenario |
| --- | --- | --- | --- |
| First visit | Setup open, all steps closed | Use any step, search, or choose Done | `fresh` |
| Returning | Setup closed | Open Quick setup and see saved values | `returning` |
| Looking for browsers | Progress text after opening Bookmarks | Wait or close the step | `fresh` |
| No other browser | Bookmarks file is the only source | Choose a file | `no-browsers` |
| Import running | Source name and progress text, in any new tab | Cancel, keep browsing or close the tab | `import-running` |
| Import finished | Number added and where they went | Open bookmarks | `fresh` |
| Nothing to import, other browser open, read failure | The reason, and that nothing was added | Try again or use a file | `import-empty`, `import-busy`, `import-failed` |
| Browser closed during import | Setup offered once more, with **Welcome back** | Check bookmarks before trying again | `import-interrupted` |
| Managed search | Engine in use, for both window types | Open search settings | `managed` |
| Managed import | Import can't be used here | Close the step | `managed` |
| Private windows disabled | Private search is unavailable | Continue with the rest | `private-off` |
| Save refused | The saved engine is selected again | Choose again | `save-refused` |
| Save unanswered | Saving message until the step is reopened | Done and search still work | `no-reply` |
| Choice changed in another window | The unsaved choice is dropped, with a reason | Choose again | Covered by `check.mjs` |
| Features in use | Actual status, including recording | Manage features | `features-on` |
| Required choice pending. Not expected at launch | The slot | Undecided | `required` |

After Done, one status line under the search field reports a running import and its result. It appears only in the tab where setup was closed.

## Message text

Text already in the shipped pages is unchanged and left out. `first-run.js` holds the exact strings.

| Where | Text |
| --- | --- |
| Welcome | You're ready to browse. Everything here is optional. Find it later under Quick setup. |
| Welcome after a cut-off import | **Welcome back** · Your last bookmark import didn't finish. Open Bookmarks to see what to do. |
| Import hint | Only bookmarks and their icons are copied. History, passwords and open tabs stay where they are, and the other browser isn't changed. |
| File source | **Bookmarks file** · HTML, from Brave or any other browser |
| Looking | Looking for other browsers… |
| None found | No other browsers found. You can still use a bookmarks file. |
| Running | Importing bookmarks from {source}. You can keep browsing or close this tab. |
| Finished | Added {count} bookmarks from {source} to your bookmarks bar. *Or* to the "{folder}" folder on your bookmarks bar. |
| Repeat | Importing the same bookmarks again adds copies. |
| Empty | No bookmarks found in {source}. Nothing was added. |
| Other browser open | {source} is open, so its bookmarks can't be read. Close it and try again. Nothing was added. |
| Failed | Could not read the bookmarks in {source}. Nothing was added. Try again, or export them there and use a bookmarks file. |
| Canceled | Import canceled. Nothing was added. |
| Cut off | Wayfinch closed before the import from {source} finished. Check your bookmarks before you try again, because importing twice adds copies. |
| Import managed | Importing bookmarks is managed and can't be used here. |
| Private search hint | Used only in private windows. Changing it leaves your regular search engine alone. |
| Private search managed | This choice is managed and can't be changed here. Private windows use {engine}. |
| Unsaved on Done | {Regular or Private} windows still use {engine}. Your search choice wasn't saved. |
| Features | Wayfinch works without these. Nothing is installed or turned on from here. |
| Recall | Finds pages again from the words you remember, using only pages saved while you were recording. **Installing Recall or turning it on never starts recording.** You review and approve each recording session separately. |

## What the browser must provide

Existing messages keep their meaning. The page names below are proposals. Every action needs the same checks as today's [new tab handler](../windows/browser/home.cc): the trusted regular profile, the committed document, a real click where something changes, and exact arguments.

| Message | Reply or effect |
| --- | --- |
| `wayfinchHome` | Adds `privateSearchName`, `privateUnavailable`, `import` and `required`. Sends `welcome` only when nothing is required |
| `wayfinchSearchChoices` | Adds `privateSearchEngine` and `privateSearchName`, which [`SearchSettings::AddTo`](../windows/browser/search_settings.cc) already produces. Still read only after a step is opened |
| `wayfinchSetSearchEngine` [id] | As today. The reply adds `kind: "regular"` beside `chosen` |
| `wayfinchSetPrivateSearchEngine` [id] | Calls `ChoosePrivate` after checking that private windows are allowed. Replies with `kind: "private"` |
| `wayfinchImportSources` | Finds other browsers, only after the step is opened. Replies through `wayfinchImport` |
| `wayfinchImport` [id or `file`] | Starts one import, or opens the file picker. Closing the picker returns to `ready` |
| `wayfinchImportCancel` | Requests a cancel. The page waits for the real outcome, because the bookmarks may already be in |
| `wayfinchOpenBookmarks` | Opens the bookmark manager |

The browser calls `window.wayfinchImport(state)` in every visible regular new tab of the profile whenever the import changes.

```js
{
  status: 'idle' | 'looking' | 'ready' | 'running' | 'done' | 'empty' | 'busy' | 'failed' | 'cancelled' | 'interrupted' | 'managed',
  sources: [{value: 'src:1', name: 'Microsoft Edge Personal'}],  // opaque IDs and display names, never paths
  source: 'Microsoft Edge Personal',
  count: 142,
  folder: '',           // set when the bookmarks went into a folder on the bar
  hasBookmarks: false,  // the profile already has bookmarks, so copies are possible
}
```

Setup would gain access to the private search choice, which [today's page does not have](security.md). B5 should update that note and the [Quick setup guide](windows.md#quick-setup-and-startup) when it integrates.

### What the engine's importer does today

Read from Chromium 160.0.8195.60 and Brave Core 1.104.24. None of this was run in Wayfinch.

- **Reuse the importer, not its settings page handler.** `ImportDataHandler` can import history, passwords and more, and it uses `CHECK` on page input. Call `ExternalProcessImporterHost` with `FAVORITES` only.
- **Bookmarks can bring search shortcuts along.** Firefox and HTML imports pass bookmark keywords to `ProfileWriter::AddKeywords`. "Only bookmarks and their icons" is true only if B5 supplies a writer that ignores them. `AddKeywords` and `AddBookmarks` are virtual.
- **There is no count.** Success only means that an item ended. The same writer can count the bookmarks and report the folder it used.
- **All or nothing in memory.** Bookmarks collect in the browser process and are added in one call, so canceling earlier adds none. A crash after that call can still lose or keep them, hence the careful wording for a cut-off import.
- **Nothing is matched against existing bookmarks.** Importing twice adds copies. An empty bookmarks bar is filled directly, and the bar can become visible. Otherwise a new folder is added to the bar.
- **The import outlives its page.** The settings handler stops listening when its page closes. Setup needs a profile-owned object that holds the state, allows one import at a time and answers new tabs.
- **Firefox must be closed.** The host shows its own dialog if Firefox holds its profile lock. Running it headless skips the dialog and ends the import, so the host must check the lock itself to report `busy`.
- **Brave is not listed.** Detection of Brave profiles is compiled only into Brave Origin builds. That is why the file source names Brave.
- **Internet Explorer is always listed on Windows.** Leave it out unless it has favorites.
- **Policy.** `ImportBookmarks` sets `import_dialog_bookmarks`. Report `managed` when it is forced off, for files too. If it is forced on, the engine may import by itself on first run. Also report `managed` when `EditBookmarksEnabled` is off.

**Interrupted import.** Before starting, write a small per-profile record with the source's display name, and delete it when the import ends. If it is there at the next start, delete it, report `interrupted` for that session and offer setup once more. Use the browser's preferences, because [setup must not create the Wayfinch profile folder](../windows/test-welcome.mjs). This would be the first thing setup stores.

### Differences from the shipped page

- **Done stays available while a search choice is being saved.** Today it waits. If the save then fails, the status line says so.
- The **Profile features** row is hidden while setup is open, because the features step replaces it.
- The prototype leaves out unreadable appearance files, refused appearance changes and reply counting. Keep the shipped code for those.

## Decisions for the owner

| Question | Recommendation |
| --- | --- |
| Offer setup again after an unfinished first session? | No, except once after an import was cut off. Quick setup stays easy to find |
| Import more than bookmarks? | Not in the beta. Passwords and history need their own explanation and tests |
| Allow the private search choice in setup? | Yes. It uses the checks Settings already has |
| Store the record of an unfinished import? | Yes, with only the source's name, until the next start |

## Verification

```powershell
node windows/prototypes/first-run/check.mjs path\to\chrome-headless-shell.exe target\first-run-shots
```

Use Chromium's headless shell. Edge and full Chrome for Testing exited during launch on the test PC, which breaks the private control pipe. The check starts three browsers with disposable profiles and no DNS, uses real key and mouse input, and takes under a minute. The second path is optional and saves screenshots.

On December 31, 2026 all 15 checks passed in Headless Chrome 160.0.8195.19 on Windows 10. They cover every state in the table, keyboard order and focus, windows 1280, 600 and 320 pixels wide in light and dark, a 1280 by 620 window, and all eight palettes in both modes. Screenshots were also reviewed by eye, including emulated high contrast.

**Not checked:** a Wayfinch build, a real import, real policy, a screen reader, translated or right-to-left text, real Windows contrast themes, display scaling, and use by anyone new to Wayfinch.

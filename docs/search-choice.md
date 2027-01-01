# Search choice in the Windows build

The inline picker in **Quick setup** is a development convenience. It changes the regular profile's default search engine and nothing else. It is not the engine's regional choice screen, and using it never records that screen as completed. [Launch regions](launch-regions.md) proposes where to launch, how the picker should behave and what B5 should test.

This note covers the pinned sources the [Windows hooks](windows.md) target: Brave Core 1.104.24 on Chromium 160.0.8195.60. Engine paths are relative to the Chromium `src` directory, and line numbers apply only to that pair. The findings come from reading source. [Verification](#verification) lists what has also been checked in a browser, and what has not.

**Planned change.** The owner chose DuckDuckGo as the starting engine for new profiles. This note describes the current build, which still starts on Brave Search in the launch countries. See the [proposed patch](own-services.md#the-patch).

## Two separate paths

| | Wayfinch pickers | Upstream choice screen |
|---|---|---|
| Entry | Quick setup and **Settings → Browsing** | `SearchEngineChoiceDialogService` |
| Location passed to the engine | `kOther` | `kChoiceScreen` |
| List | Loaded engines from the engine's picker data, after Wayfinch's eligibility checks | Fresh copies of the regional prepopulated engines |
| Confirming the current engine | Writes nothing | Saves it as the user's choice |
| Completion record | Never written, renewed or cleared | Timestamp, version and program |
| In this build | Available in regular profiles | Not created |

The dialog service factory returns null unless the build is Chrome-branded or has `--force-search-engine-choice-screen`. It also returns null under `--no-first-run`, which the [launcher](../windows/launch.cmd) and tests pass, unless a second switch overrides that. See `BuildServiceInstanceForBrowserContext` in `chrome/browser/search_engine_choice/search_engine_choice_dialog_service_factory.cc`. A distributable build that needs the upstream flow must enable and test it separately.

There is a third path. The engine's own page, `brave://settings/search`, passes `kSearchSettings`. In a region where the engine's `kWaffle` program is active, that does write a completion record. The same visible action therefore has different effects there and in Wayfinch.

## What controls the list

1. **Country.** `RegionalCapabilitiesService` prefers the profile's saved `countryid_at_install` over the current Windows region. UI language is not an input. `SelectCountryId`, `components/regional_capabilities/regional_capabilities_service.cc:171`.
2. **Engines and order.** Brave replaces Chromium's list with a fixed array per country and ignores the requested list type, so Chromium's shuffled order does not apply. `GetPrepopulatedEngines`, `brave/chromium_src/components/regional_capabilities/regional_capabilities_utils.cc:737`.
3. **Picker data.** `GetDefaultSearchEnginePickerData` keeps the current default, regional engines and policy or regulatory entries, then sorts by the regional array. If two of these share a keyword, it drops the loser unless that is the current default. A custom engine appears only while it is the default. `components/search_engines/search_engine_settings_data_provider.cc:202`.
4. **Wayfinch checks.** In [search_settings.cc](../windows/browser/search_settings.cc), `Offered` requires `CanMakeDefault` and a valid ID, and leaves out Brave's Tor entry. The current default is always listed. `PrivateEngines` starts from the same picker data but uses `PrivateEligible`, because `CanMakeDefault` rejects the regular default, which is a valid private choice. It then adds the saved private engine if the picker data lacks it and it is eligible.

**Shared keywords.** Neither picker uses `HiddenFromLists`. That check drops any engine that has lost its keyword, even to a custom, site search or extension engine that the picker never shows. Upstream avoids it in the picker data for the same reason, and the pickers do not display keywords. A regional engine therefore stays available when an engine outside the list takes its keyword. The engine that took the keyword does not become a choice.

**Remaining limit:** a custom engine is in the picker data while it is the regular default. If it holds a regional engine's keyword, upstream drops the regional engine as a duplicate, and both Wayfinch pickers follow. The regional engine returns when the default or either keyword changes. If it is already the private choice, the private picker still lists it.

The initial default is a separate lookup by country and `brave.search.default_version`, which is fixed when the profile is created. See `GetDefaultEngine` in the same Brave file.

## Regional defaults and the upstream screen

These findings come from the same pinned source and have not been checked in a running build unless [Verification](#verification) says so.

**Defaults.** New profiles use default version 35, which selects the `kContentV31` table (`brave/chromium_src/components/regional_capabilities/regional_capabilities_utils.cc:646`). A country missing from that table falls back to Google (line 250). In the engine's European region, only Austria, France, Germany, Italy and Spain start on Brave Search. The other 42 country and territory codes start on Google. The US, Canada and UK start on Brave Search and use the same `kBraveEnginesWithEcosia` list.

**Programs on Windows.** `components/regional_capabilities/program_settings.cc` defines them:

- `kWaffle` covers the engine's European region. It is the only one with a choice screen on Windows, and the only one where choosing in the engine's own Settings writes a completion record.
- `kScone` covers the UK. It copies the default settings and has no choice screen.
- `kTaiyaki` covers Japan on phones only.

**Forcing the screen is not enough.** `GetDynamicChoiceScreenConditions` returns `kHasNonGoogleSearchEngine` when a `kWaffle` profile has a prepopulated default other than Google. It makes no distinction between a fallback and a user's choice (`components/search_engines/search_engine_choice/search_engine_choice_service.cc:1203`). With the factory switch set, a new German profile would still not see the screen, while a new Dutch profile could. `--no-first-run` also blocks it, and [Setup](../windows/setup/WindowsShell.cs) and the [link handler](../windows/browser/distribution.cc) both pass that switch.

**Dismissal.** The upstream dialog has no close button and is modal to its window (`chrome/browser/ui/views/search_engine_choice/search_engine_choice_dialog_view.cc`). Closing the window without choosing calls no code that records a choice, so I expect it to return later. This was not tested.

**Changing region.** `kDynamicProfileCountry` is off by default on Windows. The saved profile country therefore wins over a later Windows region.

## What a selection records

`Choose` calls `TemplateURLService::SetUserSelectedDefaultSearchProvider` with `kOther` (`components/search_engines/template_url_service.cc:1335`). After a normal load, the engine:

- marks the search engine active;
- saves its full data in `default_search_provider_data.template_url_data`, with a copy in `mirrored_template_url_data`;
- saves its GUID in `default_search_provider.guid`;
- skips `RecordChoiceMade`, leaving `default_search_provider.choice_screen_completion_timestamp`, `_version` and `_program` as they were.

`RecordChoiceMade` is in `components/search_engines/search_engine_choice/search_engine_choice_service.cc:830`.

## Risks and boundaries

- **Keeping the current engine is not a saved choice.** A new profile uses a fallback with no user value. `CanMakeDefault` rejects the current engine, so **Keep current** leaves the fallback in place. Do not describe it as confirmed or saved.
- **A selection can affect later eligibility.** With no completion record, `EvaluateSearchProviderChoice` treats a non-Google default as a reason not to show the `kWaffle` screen. Google still counts as no choice made. This matters if a later build enables the upstream flow on existing profiles.
- **An earlier completion stays.** If a profile already has a record, a Wayfinch change alters the default but keeps the old timestamp, version and program.
- **Managed defaults.** Mandatory policy and extension defaults are refused. A *recommended* policy default is editable, and a user choice overrides it.
- **Failed database load.** If the keyword database cannot load, the engine applies changes for the session only. The list should then hold just the current default, leaving nothing to select.
- **Private windows.** They use `brave.default_private_search_provider_guid`. A regular choice does not write it. An extension that controls the regular default also controls private windows.
- **Reset.** The engine's settings reset clears the user value and returns to the country and version fallback.
- **Japan migration.** On first load with a Japanese system country, Brave can save Yahoo! JAPAN as a user value before any picker opens. `MigrateSearchEnginePrefsInJP`, `brave/browser/search_engines/normal_window_search_engine_provider_service.cc`.

## Verification

Use a new, disposable `--user-data-dir` for each case, and keep the DNS isolation in [test-browser.mjs](../windows/test-browser.mjs). Do not change Windows region settings or install policy.

To select a country for one process, pass `--search-engine-choice-country=DE`. Use a two-letter code. `DEFAULT_EEA` and `EEA_ALL` bypass Brave's lists. The switch does not change the system country used by the Japan migration. Keep one country per profile, since the loaded engine list is saved there.

Make every selection through the UI. Read `Preferences` and `Secure Preferences` only after a clean exit. Editing the saved default by hand can trigger the engine's tamper reset (`HandleDefaultSearchEngineTampering`, `components/search_engines/default_search_manager.cc:414`).

The targeted [regional test](../windows/test-regional-search.mjs) passed on a Windows development build on December 31, 2026. It ran headless with disposable profiles. The other rows are covered by tests in the full browser suite, which was not rerun for this note.

| Case | Expect | Status |
|---|---|---|
| `US`, `DE`, `FR` and `JP` in new profiles | Names and order match the reviewed copy of Brave's arrays, and the current engine is marked. It is Yahoo! JAPAN in `JP` and Brave in `US` and `FR` | Passed in the engine's Settings and both pickers |
| Look at the lists in those regions, then **Keep current** in Quick setup for `US`, `FR` and `JP` | No user default or completion record is saved | Passed |
| New `DE` profile, choose in either picker and restart | The choice survives, with no completion fields | Passed |
| New `DE` profile, choose in `brave://settings/search`, then in either picker | The first choice writes completion fields, and the later ones change only the default | Passed |
| Give a non-default custom engine a regional engine's keyword | Both pickers still list the regional engine once and can select it. The custom engine is not listed, and choosing it directly is refused | Passed with Qwant in `DE` |
| Make that custom engine the regular default | The custom engine is listed, and the regional engine is not, unless it is the private choice | Passed with Qwant in `DE` |
| Propose, then **Keep current**, Escape or **Done** | The proposal is not saved | [Quick setup test](../windows/test-setup-search.mjs) |
| Choose another engine and restart | New Tab uses the engine | [Quick setup test](../windows/test-setup-search.mjs) |
| Change the default in a second window during a proposal | The proposal is discarded, and a stale or invalid ID is refused | [Quick setup test](../windows/test-setup-search.mjs) |
| Send the command without a gesture | Refused, with the saved choice unchanged | [Quick setup test](../windows/test-setup-search.mjs) |
| Change the regular engine | The private choice stays the same | [Private browsing test](../windows/test-private.mjs) |

The `DE` cases matter. Outside a choice region `RecordChoiceMade` returns early, so a missing record under `US` proves nothing about `kOther`.

**Managed defaults.** Six cases passed in a separate native test of `search_settings.cc`, two for the regular choice and four for the private one. They set managed values in an in-memory test preference store and confirmed that an ID offered earlier is refused, then accepted once the value is removed. That test is not part of the repository's suite. It did not read Windows policy or open a managed browser's pages.

**Not checked:**

- Windows policy parsing, managed devices, recommended policies and extension defaults
- the upstream choice screen, which this build does not create
- the default outside the four tested countries, and the `CA` and `GB` lists
- a Windows system region other than the test computer's, including the Japan migration
- choosing an engine in `US`, `FR` or `JP`, and every other country's list
- the saved mirror and GUID after a choice
- a failed keyword database load, and the engine's settings reset

The expected lists in the regional test are reviewed copies. Compare them with Brave's arrays when the engine is updated.

Upstream examples for policy tests are in `components/search_engines/template_url_service_unittest.cc` and `components/search_engines/search_engine_choice/search_engine_choice_service_unittest.cc`.

## Wayfinch sources

- [search_settings.cc](../windows/browser/search_settings.cc): list, live validation and both writes
- [home.cc](../windows/browser/home.cc): Quick setup messages, trust and gesture checks
- [new-tab.js](../windows/new_tab/new-tab.js): proposal and confirmation, covered by [stand-in DOM tests](../windows/new_tab/new-tab.test.mjs)
- [test-search.mjs](../windows/test-search.mjs), [test-welcome.mjs](../windows/test-welcome.mjs) and [test-private.mjs](../windows/test-private.mjs): browser checks

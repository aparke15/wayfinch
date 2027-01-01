# Launch regions and search choice

**Status · Proposal for the owner's signature. Not reviewed and not legal advice.** Sources were checked on December 31, 2026. This paper separates what a rule says from my reading of it. A qualified reviewer must confirm the readings before a public beta.

**Decided since.** On 1 January 2027 the owner chose DuckDuckGo instead of Brave Search as the starting engine. Read "Brave Search" as today's behavior below, and see the [planned change](own-services.md#search).

## Recommendation

1. **Launch first in Canada and the United Kingdom. Add the United States when one open question about California is closed.** Leave every other region out of the first launch.
2. **Use one flow everywhere:** the existing skippable Quick setup picker, with no claim that it is a regional choice screen. None of the choice-screen rules reviewed here appears to bind a small independent browser.
3. **Do not turn on the engine's own choice screen.** At this engine version it would appear in some European countries and not others.
4. **Leave existing profiles alone.** Never change their search engine, ask again or clear a record because of this decision.

The three proposed countries share the same engine list and the same default, Brave Search. One reviewed screen therefore covers all of them.

The choice-screen question is not what keeps the EEA out. The EU Cyber Resilience Act names browsers directly, and part of it already applies.

## Regions

| Region | First launch | Choice screen required of Wayfinch? (my reading) | Why, and what would change it |
| --- | --- | --- | --- |
| **United Kingdom** | Propose | No. The proposed rule names Google and Chrome | Confirm the regulator's final decision before launch |
| **Canada** | Propose | None found after a limited search. Absence is not established | Reviewer confirms that, and checks Quebec's French-language rules |
| **United States** | Hold, then add first | None found. In the federal search case the court declined to require choice screens even of Google | California's age-signal law takes effect January 1, 2027 and may reach application developers |
| **EU member states** | Leave out | No. The rule binds designated gatekeepers | Cyber Resilience Act status, plus the default and list differences below |
| **Iceland, Liechtenstein, Norway** | Leave out | No rule in force under the EEA Agreement. A Norwegian bill is pending | Same engine region as the EU. Review them together |
| **Japan** | Leave out | No. The Act covers smartphones and designated providers | Yahoo! JAPAN is the default, and a migration can save it without the user choosing |
| **Switzerland** | Leave out | None found. An inquiry into Google's Android screen is open | Untested list, Google default |
| **South Korea, Russia and other countries with a Yandex default** | Leave out | Not established | Different defaults, no review of local rules. Sanctions were not researched |
| **Australia, New Zealand, India, Türkiye, Brazil and everywhere else** | Leave out | Not established | No complete review. New Zealand and Türkiye default to Google |

"Leave out" means Wayfinch does not invite testers there or list the country as supported. **The browser should not block itself by country.** A Windows region is a setting, not proof of location, and a traveler must keep receiving security updates. Apply the list on the invitation and download pages. Do not add a location lookup.

## What the rules say

### European Union

**Text.** [Article 6(3) of the Digital Markets Act](https://eur-lex.europa.eu/eli/reg/2022/1925/oj/eng) (Regulation 2022/1925, September 14, 2022, applying from May 2, 2023) requires "the gatekeeper" to prompt end users "at the moment of the end users' first use of an online search engine, virtual assistant or web browser of the gatekeeper listed in the designation decision" to choose from "a list of the main available service providers". Article 1(2) applies the Regulation to core platform services "provided or offered by gatekeepers".

Designation under Article 3 depends on market impact, being an important gateway and an entrenched position. The presumption in Article 3(2) uses EUR 7.5 billion in annual Union turnover or EUR 75 billion in market value, together with 45 million monthly end users and 10,000 yearly business users in the Union. The Commission's [gatekeeper list](https://digital-markets-act.ec.europa.eu/gatekeepers-portal_en) names two browsers: Chrome and Safari. On [September 2, 2026](https://curia.europa.eu/site/upload/docs/application/pdf/2026-09/cp260113en.pdf) the General Court upheld the decision not to designate Microsoft Edge (Case T-357/24). That press release notes that an appeal on points of law was possible.

**My reading.** Wayfinch is a "web browser" as defined, but the duty follows designation, not the product type. An undesignated browser has no Article 6(3) duty. Using Chromium or Brave Core does not make Wayfinch a service of a gatekeeper.

### Iceland, Liechtenstein and Norway

**Text.** The EFTA [factsheet for the Digital Markets Act](https://www.efta.int/eea-lex/32022r1925) lists it as "under scrutiny for incorporation into the EEA Agreement". Norway [consulted on a bill](https://www.regjeringen.no/no/dokumenter/hoyring-forslag-til-lov-om-digitale-marknader-gjennomforing-av-eus-forordning-eu-20221925-om-opne-og-rettferdige-marknader-i-den-digitale-sektoren/id3180127/) to implement it, published October 23, 2026. I saw the Norwegian page only through a search index.

**My reading.** The engine treats these countries as part of its European choice region, while the Act is not yet part of their EEA obligations. Do not infer law from the engine's country list. It also contains Vatican City and overseas territories.

### United Kingdom

**Text.** Under the Digital Markets, Competition and Consumers Act 2024, [section 19(1)](https://www.legislation.gov.uk/ukpga/2024/13/section/19) lets the Competition and Markets Authority (CMA) impose conduct requirements "on a designated undertaking". Designation requires "substantial and entrenched market power" and "a position of strategic significance" ([section 2](https://www.legislation.gov.uk/ukpga/2024/13/section/2)), and turnover above £25 billion globally or £1 billion in the UK ([section 7](https://www.legislation.gov.uk/ukpga/2024/13/section/7)).

The CMA designated Google in general search on October 10, 2025. Its [revised draft on user choice](https://assets.publishing.service.gov.uk/media/6ab29c76fe72ed1e2b02eebe/consultation_user_choice_conduct_requirement.pdf) (September 23, 2026) says "Google shall show Users, or ensure that Users are shown" a search choice screen. It defines "Relevant Browser" as "the Google Chrome application", including on Windows. The CMA [expected to decide](https://www.gov.uk/government/news/cma-strengthens-proposals-allowing-people-choice-over-their-search-service) by the end of 2026. Its [case page](https://www.gov.uk/cma-cases/sms-investigation-into-googles-general-search-and-search-advertising-services), last updated November 5, showed no decision when checked.

**My reading.** Neither the Act's power nor the draft reaches Wayfinch. A final decision could change the wording, so check it before launch.

### Japan

**Text.** The [Act on Promotion of Competition for Specified Smartphone Software](https://laws.e-gov.go.jp/law/506AC0000000058) (Act No. 58 of 2024, fully in force December 18, 2025) defines a smartphone in Article 2 as a device small enough to carry at all times that can add software and be used for telephone calls and the internet. Article 12 requires a designated provider (指定事業者) to present choices for the services linked to its browser's default settings. [Cabinet Order No. 376 of 2024](https://laws.e-gov.go.jp/law/506CO0000000376) names search as that service in Article 5. Article 1 sets the browser threshold at an average of 40 million monthly smartphone users in Japan. These are my summaries of the Japanese text.

The Japan Fair Trade Commission [announced the designations](https://www.jftc.go.jp/en/pressreleases/yearly-2025/March/250331.html) of Apple, iTunes K.K. and Google on March 31, 2025. Its site refused my requests, so I read that only through a search index.

**My reading.** The Act does not reach a Windows desktop browser, or a small provider that has not been designated. A Wayfinch phone app would need a fresh look.

### United States

**Text.** In *United States v. Google* (D.D.C. No. 20-cv-3010), the [remedies opinion of September 2, 2025](https://www.courthousenews.com/wp-content/uploads/2025/09/judge-amit-mehta-google-search-monopoly-remedy-ruling.pdf) says: "Google will not have to present users with choice screens on its products".

**My reading.** That case binds its parties and creates no duty for Wayfinch. I found no federal choice-screen rule. Secondary reports say appeals are pending. I did not check the docket or every state.

**California is the open question.** The Digital Age Assurance Act (AB 1043, amended by AB 1856) takes effect January 1, 2027. A [Senate committee analysis](https://billtexts.s3.amazonaws.com/ca/ca-analysishttps-leginfo-legislature-ca-gov-faces-billAnalysisClient-xhtml-bill-id-202520260AB1856-ca-analysis-401404.pdf) from June 29, 2026 describes existing law this way: a developer is "a person who owns, maintains, or controls an application", and must request an age signal from an operating system or covered application store "when the application is downloaded and launched". It describes civil penalties of up to $2,500 or $7,500 per affected child.

That version of AB 1856 also added "browser provider" duties. [Later reports](https://www.techtimes.com/articles/320876/20260717/california-senate-drops-browser-age-id-mandate-os-checks-remain-track.htm) say they were removed. I could not open the enacted text on the official site. The reviewer should answer whether Wayfinch is a covered developer when it distributes its own browser, whether an open-source exception applies, and what Windows provides. The engine's country setting cannot separate California from the rest of the country.

### Other places

- **Switzerland.** The competition authority's secretariat [opened a preliminary investigation](https://www.weko.admin.ch/en/newnsb/a1GWSdwMN1pxp0Gdvp3WF) on July 14, 2026 into Google removing the Android search choice screen. It concerns Google, and no duty for other browsers was announced.
- **India.** Google's [own page](https://www.android.com/choicescreen/in/) describes an Android setup screen that follows a 2022 competition decision against Google. I did not review the decision.
- **Canada.** Searches found competition cases against Google and no choice-screen rule. This was not a full legal search.

## Rules that name browsers, or could

The **EU Cyber Resilience Act** ([Regulation 2024/2847](https://eur-lex.europa.eu/eli/reg/2024/2847/oj/eng)) lists "Standalone and embedded browsers" as important products in Annex III, class I. Article 71 applies most of it from December 11, 2027. Reporting of actively exploited vulnerabilities and severe incidents under Article 14 has applied since September 11, 2026, including to products placed on the market earlier.

It covers products supplied in the course of a commercial activity. Recital 18 says open-source products "not monetised by their manufacturers should not be considered to be a commercial activity". **My reading:** Wayfinch's status depends on its funding, search partnerships and publisher, none of which are settled. Resolve this before offering a build in the EU.

Privacy law, consumer law, representatives, export controls, language rules, trademarks and tax were not reviewed for any country. They belong in the distribution review (F8), including for the proposed countries.

## Contract limits

A choice screen can also be required by contract. The repository shows no Wayfinch agreement with a search provider. The owner should confirm that, and bring any future agreement to the reviewer because it may set defaults, order or disclosures.

The inherited search addresses carry Brave's identifiers. DuckDuckGo uses `t=brave` and Qwant uses `client=brz-brave` in `components/search_engines/brave_prepopulated_engines.cc`. Decide before launch whether Wayfinch may use them, and what to tell users about any payment to Brave.

## Behavior by region

This is the engine behavior at Brave Core 1.104.24 on Chromium 160.0.8195.60. It comes from reading source. [Search choice](search-choice.md#regional-defaults-and-the-upstream-screen) gives the locations, and lists which regions have been tested.

| Region | New-profile default | Engine program | Choosing in the engine's own Settings writes a completion record |
| --- | --- | --- | --- |
| US, Canada, UK | Brave Search | None. The UK has a placeholder that does nothing | No |
| Germany, France, Austria, Spain, Italy | Brave Search | European | Yes |
| Every other EEA country | **Google** | European | Yes |
| Japan | Yahoo! JAPAN | None on Windows | No |
| Switzerland, New Zealand | Google | None | No |

Forcing the upstream screen would not give Europe a uniform flow. It is skipped when the current default is a known engine other than Google. A new German profile starts on Brave Search and would not see it, while a new Dutch profile starts on Google and could. Installed shortcuts and link handling also pass `--no-first-run`, which suppresses it.

## Decision table for B5

"Picker" means the regular search choice in Quick setup and Settings. "Record" means the three completion fields described in [search choice](search-choice.md#what-a-selection-records). Run each case in a disposable profile. Set the country with `--search-engine-choice-country`, except where noted.

| ID | Situation | Show | Save | Pass when |
| --- | --- | --- | --- | --- |
| **S1** | New profile in `US`, `CA` or `GB` | Skippable picker: Brave, Google, DuckDuckGo, Qwant, Bing, Startpage, Ecosia, with Brave marked as the current default | Nothing until confirmed | List, order and mark match in all three |
| **S2** | User confirms another engine | The new name | User choice, location `kOther`. No record | It survives restart, and record fields stay absent |
| **S3** | User keeps the current engine | "Using the default", never "saved" or "confirmed" | Nothing | No user value and no record |
| **S4** | **Keep current**, Escape, **Done**, closing the tab or a crash before confirming | The previous engine at next open | Nothing. Drop the proposal | Defaults are identical before and after |
| **S5** | Setup skipped or never opened | Browser works normally. Settings offers the picker | Nothing | No blocking prompt and no repeat prompt at the next start |
| **S6** | Confirmation is interrupted or refused | The live engine and a retry message | Whatever the engine reports, never a guess | After restart, the page and address bar agree |
| **S7** | Default changes elsewhere during a proposal | Refreshed list and a request to choose again | Discard the proposal | An outdated ID is refused |
| **S8** | Mandatory policy or extension controls search | The controlling state, with no choices | Nothing. Refuse direct commands too | Refused, then accepted after control ends |
| **S9** | Policy disables default search | An unavailable or managed state | Nothing | No crash and no invented default |
| **S10** | Recommended policy sets the default | Editable picker | A user choice overrides it | The choice survives restart |
| **S11** | Private search | A separate choice | Private preference only | Changing either leaves the other alone |
| **S12** | Guest window | No Wayfinch picker | Nothing | No command is accepted |
| **S13** | Existing profile with a user choice | No new prompt | No change | Default identical after upgrade |
| **S14** | Existing profile still on a fallback | No new prompt. Settings offers the picker | No change, including the country and default version | Fallback identical after upgrade |
| **S15** | Existing profile with a completion record | No new prompt | Later choices change the default and leave the record alone | Timestamp, version and program unchanged |
| **S16** | Windows region changes after profile creation | The profile's original regional list | No change | Test through native code or a separate machine image. Do not use the switch for this case |
| **S17** | Unlisted country, such as `DE` or `NL` | The same picker with that country's list and current engine. No regional claim | As S2 to S4 | The browser runs and updates normally |
| **S18** | `DE`, choice made in the engine's own Settings, then in the picker | The current choice | The engine writes a record first. The picker changes only the default | Record fields unchanged by the picker |
| **S19** | System country is Japan | The current engine without calling it the user's choice | The upstream migration may already have saved Yahoo! JAPAN | A user value alone is not treated as proof that the user chose. Needs a Japanese-region machine image |
| **S20** | Installed shortcut, web link, file and session restore | Requested pages open normally. The upstream screen never appears | Nothing | Uses the exact switches written by Setup |

**Wording.** Use "Choose your search engine" and "You can change this in Settings". Do not say "required in your region", "choice screen completed" or "compliant". The current failure message in [new-tab.js](../windows/new_tab/new-tab.js), "Showing the saved choice", is wrong when the profile is on a fallback. B5 should say "Showing the current engine".

**Moving from the preview.** If B1 or B4 adds an import, bring across an engine only when the user selects that item. Do not copy completion records. An imported engine is not a new regional choice.

## Sign-off

| Person | Confirms | Needed before |
| --- | --- | --- |
| Owner | Region list, single skippable flow, Brave Search as the default, no regional completion claim | B5 finishes its messages |
| Qualified reviewer | The readings above, California, UK final decision, Canada, and Cyber Resilience Act status if the EU is wanted | F8, and any public invitation |
| B5 engineer | S1 to S20 on the release configuration, with failures listed | Integrated candidate |
| F8 owner | Published region list matches this paper and the candidate | Four-week trial with outside testers |

Record a name, date and build for each. An unsigned row means the affected region stays out.

**If the California question is still open when the candidate freezes,** launch without the United States. **If the reviewer raises a problem with Canada or the UK,** remove that country rather than delaying the browser. If no country remains, continue internal testing only.

## Review again when

- the CMA publishes its final user-choice decision, or Norway enacts its bill
- Wayfinch gains a search agreement, funding from search, a new publisher or a phone version
- a region is added, or the default engine changes
- the engine is updated. Compare its programs, country lists, defaults and settings behavior with this paper

## What I could not establish

- Whether any rule outside those cited applies in Canada, US states or the unreviewed countries.
- The enacted wording of California AB 1856, the current appeal status in the US case, or the full text of Japan's guidelines and designations.
- The live official text of the UK Act. The government site returned errors, so I read a [university-hosted copy](https://homepages.ucl.ac.uk/~ucqnmve/laws/dmcc.html). Check the quoted sections against the official links.
- How the upstream screen behaves in a running Wayfinch build. The country differences above come from source.
- The `CA` and `GB` lists in a running browser. They use the same source array as the tested `US` list.

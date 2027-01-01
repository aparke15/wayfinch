# Running without Brave's servers

**Status: proposal for the owner to sign off.** Nothing here has been set up, bought or agreed with a provider. It builds on the [service register](services.md), whose IDs (S1 to S35) are used throughout.

Prices and terms were read on the linked pages on 1 January 2027, in US dollars before tax. Code findings come from Brave Core 1.104.24 on Chromium 160.0.8195.60. **Inference** marks my reading rather than a stated fact. This is not legal advice. It assumes a US company publishes the browser.

[Recommendation](#recommendation) · [Components](#component-updates-s1) · [Dangerous sites](#dangerous-sites-and-downloads-s2-s3) · [Smaller services](#smaller-services) · [Search](#search) · [Operations](#operations-and-cost) · [Plan](#plan) · [Decisions](#decisions-for-the-owner)

## Recommendation

1. **Publish our own component packages as static files on Cloudflare R2.** Ship seven, and drop or use built-in copies of the rest. No update server.
2. **Use Google Web Risk for dangerous sites,** through a small proxy of ours with a hard spending cap. First ask Google whether its free Safe Browsing service fits, because that would remove most of the cost.
3. **Turn off the server check on downloads.** Keep the browser's own file warnings and Windows' checks.
4. **Start new profiles on DuckDuckGo.** A [tested patch](#the-patch) is ready to wire in.
5. **Host one empty file for the Wi-Fi check and one help page.** Turn the rest off.

| Active users | Everything except Web Risk lookups | Web Risk lookups, middle estimate | Total a month |
| ---: | ---: | ---: | ---: |
| 100 | $38 | $35 | **about $73** |
| 1,000 | $38 | $350 | **about $390** |
| 10,000 | $38 | $3,500 | **about $3,540** |

The lookup estimate is uncertain by more than six times in either direction. [The table below](#what-web-risk-would-cost) shows why, and the private trial should replace it with a measurement before the public beta. Of the $38, about $26 is signing and hosting already planned in [signing and hosting](signing-and-hosting.md) and the [update policy](update-policy.md).

## Component updates (S1)

### What the beta needs

Sixteen components are [registered today](background-traffic.md#components), and the catalog adds filter lists to them. We need six of the sixteen plus one package of default lists. "Built in" means the engine already contains a copy, which each browser update refreshes.

| Component | Ship? | Source and license | Size, change rate | Without it |
| --- | --- | --- | --- | --- |
| **Filter lists** (default, privacy, first-party, cookie notices) | **Yes** | [EasyList and EasyPrivacy](https://easylist.to/pages/licence.html): GPLv3+ or CC BY-SA 3.0. [uBlock Origin lists](https://github.com/uBlockOrigin/uAssets): GPLv3. [Brave's extra lists](https://github.com/brave/adblock-lists): MPL-2.0 | About 3 MB compressed in total. Sources change daily | Shields block little or nothing, and broken sites stay broken |
| **List catalog** | **Yes** | [adblock-resources](https://github.com/brave/adblock-resources): MPL-2.0. We write our own short version | Under 100 KB. Rarely | Shields cannot find its lists |
| **Scriptlets and replacement files** | **Yes, reviewed by a person** | Same repository. Check each file, since some come from uBlock Origin under GPLv3 | Small. Every few weeks | Many filter rules do nothing, and some sites break |
| **Certificate revocations** (CRLSet) | **Yes, our own** | See [below](#certificate-revocations) | Small. Weekly, or at once in an emergency | Revoked certificates are accepted |
| **Local data files** | **Yes** | adblock-lists: MPL-2.0 | Under 50 KB. Monthly | Link cleaning, redirect skipping and site exceptions stop |
| **Query filter** | **Yes** | adblock-lists: MPL-2.0 | Few KB. Monthly | Tracking codes stay in links |
| **User agent exceptions** | **Yes** | adblock-lists: MPL-2.0 | Few KB. Rarely | A few sites may refuse the browser |
| Malicious extension list | Not yet | Brave builds it, and I found no stated source | — | No block on known bad extensions. **Decide together with the Web Store (S7)** |
| Certificate logs and roots (PKI Metadata) | Built in | Chromium: BSD | — | Fine if we update. The engine [stops enforcing certificate transparency](#failure-modes) when its list is 70 days old |
| File type policies | Built in | Chromium: BSD | — | Nothing lost between updates |
| Certificate error assistant | Built in | Chromium: BSD | — | Slightly older error advice |
| Safety tips | No | Google, no redistribution terms found | — | Fewer warnings about lookalike addresses |
| Crowd Deny | No | Google, same | — | Abusive notification prompts are not silenced |
| Autoplay preload, search suggestions on device, password strength, hyphenation | No | Google or mixed | — | Convenience only |

Three points matter more than the table:

- **Drop one of Brave's default sources.** Its [default list](https://github.com/brave/adblock-resources/blob/master/filter_lists/list_catalog.json) includes a URLhaus feed. [abuse.ch's terms](https://abuse.ch/terms-of-use/) (updated 21 October 2026) say commercial use of URLhaus may need a paid subscription.
- **Combine lists under GPLv3.** The engine reads each package as one text file. EasyList and uBlock Origin allow GPLv3, and MPL-2.0 generally permits combination with it. Take the cookie list from EasyList's repository, because EasyList says files hosted elsewhere may have other terms. Ship the license texts, name the authors and publish the exact inputs of each build. **A lawyer should confirm** this, and that separate list data does not affect the browser's own license.
- **Don't copy Brave's or Google's signed packages.** I found no permission to redistribute them. Building from the original sources avoids the question.

### Certificate revocations

Chromium's [CRLSet page](https://www.chromium.org/Home/chromium-security/crlsets/) says the list is its main way to block certificates quickly in an emergency, and that the way it is generated is not public. I found no terms that let others host it.

Build our own instead from the [Common CA Database](https://www.ccadb.org/resources), which records certificate authorities and their status. Its data is under [CDLA-Permissive-2.0](https://www.ccadb.org/rootstores/usage), which allows redistribution. Add emergency entries by hand.

**What is lost:** Google also includes some revoked website certificates and reacts to incidents first. Ours would cover intermediate authorities and publicly announced emergencies. Most revoked website certificates are not caught by Chrome's list either.

### Static files or an update server

| | Static files on R2 | [go-update](https://github.com/brave/go-update) (MPL-2.0) |
| --- | --- | --- |
| Runs | Nothing | A server, a database for versions, monitoring and patching |
| Learns about users | An address fetched a file | Component IDs and versions in each check |
| Engine work | Three small changes below | Address, package IDs and keys |
| Attack surface | Signed files | A public service that parses requests |

**Choose static files.** go-update also [forwards unknown requests to Google](https://github.com/brave/go-update/blob/master/README.md), which we would have to remove.

The engine needs help to use them. All of this was read in code:

- It sends a POST and expects an answer for its own versions. R2 only serves files.
- It installs whatever the server answers with. **It does not refuse an older version,** so an old signed package could be replayed.
- Brave turns off the extra signature on update answers, leaving only HTTPS.
- Every package must carry Google's or Brave's publisher signature as well as its own.

### Our design

**One signed index.** `components.json` lists every package. It is small, replaced in place and cached for five minutes. Packages have their hash in their name and never change.

```json
{"schema": 1, "channel": "beta", "serial": 412, "expires": "2027-01-08T06:00:00Z",
 "components": [{"id": "<32 letters>", "version": "2027.1.1.1", "sha256": "<hash>",
   "size": 2871034, "rollout": 10, "paused": false}]}
```

**Keys.** All are separate from the release keys in the [update policy](update-policy.md).

| Key | Use | Where |
| --- | --- | --- |
| Index key, P-256 | Signs the index | Azure Key Vault, hardware protected |
| Spare index key | Trusted by the browser from the first release, used only after a loss | Offline, with the root keys |
| Publisher key, RSA 2048 | Replaces Brave's publisher signature on every package | Azure Key Vault, hardware protected |
| One key per component, RSA 2048 | Gives the component its ID | Azure Key Vault, software protected |

**Why not put components in the release feed?** The update policy uses approval for each targets signature, a 90-day life and no delegation. Filter lists change daily without a person. A separate data key keeps that automation away from anything that can ship a program. The component feed copies the policy's other rules: channel names, expiry, serial numbers, random rollout groups that never leave the computer, pause, and upload order.

**Engine changes.** Each belongs in `prepare.py` style hooks:

1. Point `updater_prod_endpoint`, an existing build argument, at our index. Fetch it with GET and no body. Turn off the result pings that go to the same address.
2. Replace the answer parser. Check the signature, channel, expiry and serial. Ignore any version that is not higher than the installed one. Apply rollout and pause.
3. Replace the seven component key hashes and the publisher key hash. Stop registering the dropped components.

Two limits apply to the publishing job. **Packages may contain data only,** never programs. **Scriptlets need a person's approval,** because they run inside web pages. A stolen data key could then weaken blocking or break sites, but not install software.

**Build and publish job,** daily on a GitHub Actions schedule, which is [free for public repositories](https://docs.github.com/en/billing/concepts/product-billing/github-actions):

1. Download each source and record its address, hash and time.
2. Refuse a source that is missing, fails to parse, or changed by more than 20% in size. Keep the previous copy and alert.
3. Run fixed checks: known trackers are blocked, known sites still load.
4. Package, sign through a short-lived Azure sign-in, and upload to staging.
5. Install the packages in a real browser and confirm each one loads.
6. Upload to production at 10%. Go to 100% after 12 hours if nothing was paused.
7. Sign a new index every day, even when nothing changed.

**Rollback.** The browser refuses lower versions, so republish the earlier content with a higher number at 100%. Set `paused` first to stop further installs.

**Staleness.** The index expires after seven days. The browser keeps its last good packages, never deletes them because of age, and shows their date under Settings. After 14 days it says that protection lists are out of date.

Ship a first copy of every package inside the installer. Protection then works before the first check and without a connection.

## Dangerous sites and downloads (S2, S3)

### Options

| Option | Price at 100 / 1,000 / 10,000 users | May a commercial browser use it? | What a lookup reveals | Freshness |
| --- | --- | --- | --- | --- |
| **Google Web Risk, Update API** | About $35 / $350 / $3,500 plus a $5 proxy | Yes, this is the [commercial product](https://docs.cloud.google.com/web-risk/docs/overview). One sentence [needs confirming](#terms-to-confirm) | A 4-byte hash prefix, only on a possible match. Our proxy hides the user's address from Google | Minutes |
| Google Web Risk, Lookup API | About $25 / $700 / $7,450, or a negotiated price | Yes | **The full address of every page** | Immediate |
| Google Safe Browsing | $0 | [Non-commercial only](https://developers.google.com/safe-browsing), which Google defines as not "for sale or revenue-generating purposes" | Same as the Update API | Minutes |
| [OpenPhish](https://openphish.com/phishing_feeds.html) paid feeds | By quote | Free feed: [no commercial use](https://openphish.com/terms.html) | Nothing, if we ship a list | 5 minutes at source |
| [urlscan](https://urlscan.io/pricing/) | $5,000 to $50,000 a year | Most plans bar sharing data in bulk, which a browser list would do | Nothing, if we ship a list | Not checked |
| URLhaus through Spamhaus | By quote | [Paid subscription](https://abuse.ch/terms-of-use/) for commercial use | Nothing, if we ship a list | Not checked |
| Open lists we ship ourselves | $0 | [Phishing.Database](https://github.com/Phishing-Database/Phishing.Database) is MIT. uBlock Origin's badware list is GPLv3 | **Nothing leaves the computer** | Our daily job, so hours to a day |
| A filtering DNS service such as [Quad9](https://quad9.net/support/faq/) | $0 | Free for everyone. Quad9 asks large senders to contact it first | **Every site name,** to that service | Several times a day |

I found no published price for Netcraft, alphaMountain or similar vendors. All sell by quote.

### What Web Risk would cost

[Google's price list](https://cloud.google.com/web-risk/pricing) makes list downloads free and charges **$50 per 1,000 confirmations**. The browser holds a local list and asks for a confirmation only when a page matches a short prefix. Most matches are coincidences, and they set the bill:

> confirmations = page loads × address variants checked per page × list entries ÷ 2³²

| Case | Page loads per user a month | Variants | List entries | Cost per user | 100 | 1,000 | 10,000 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Low | 600 | 4 | 1 million | $0.03 | $3 | $28 | $280 |
| **Middle** | 1,500 | 5 | 4 million | $0.35 | $35 | $350 | $3,500 |
| High | 3,000 | 8 | 8 million | $2.24 | $224 | $2,240 | $22,400 |

All three inputs are my assumptions. Google does not publish the list size. The engine checks only page loads, not images, scripts or embedded frames, which keeps the count down. Reusing answers in the proxy for the [lifetime Google allows](https://docs.cloud.google.com/web-risk/docs/caching) would lower the cost as users grow, if Google permits a shared cache.

The Lookup API row uses the same page loads, the 100,000 free calls and $0.50 per 1,000. The 10,000-user figure exceeds 10 million calls, where Google asks buyers to contact sales. Mixing the two APIs saves nothing, because downloading lists raises the Lookup price to $50.

### Recommendation

**Use the Web Risk Update API through our proxy, with open lists underneath it.**

- **Proxy.** One Cloudflare Worker holds the Google key and translates between Web Risk and the Safe Browsing protocol that the engine already speaks. It receives no page address. It should not log addresses or prefixes. Shared caching of list updates also keeps it under Google's [600 updates a minute](https://docs.cloud.google.com/web-risk/quotas).
- **Cap.** Count confirmations in the Worker and stop at a daily limit. **When the cap is reached, the engine treats possible matches as safe,** so alert at 50% and 80%. Show the state in Settings.
- **Open lists.** Put a tested subset of Phishing.Database and the badware list in the filter package. They work offline and when Google or our proxy is down. They only work where Shields are on.
- **Engine work.** `safebrowsing_api_endpoint` is an existing build argument. Redirecting it covers lists and confirmations. Estimate after a prototype, since list compression and update tokens need translating.

**Ask Google about Safe Browsing first.** A free browser without revenue might fall outside its definition of commercial use. If Google agrees in writing, the same proxy can use it for $0. Plan on Web Risk, because a company publisher and any later search income point the other way.

### Terms to confirm

Read in Google's [service terms](https://cloud.google.com/terms/service-terms), section 48, and [warning rules](https://docs.cloud.google.com/web-risk/docs/user-warnings):

- A warning needs a list updated before its stated expiry, or within 30 minutes if none is stated.
- It must say "Advisory provided by Google" with a link, use words such as "suspected", and say that protection is not perfect. Warnings from our own lists must not credit Google.
- The overview says information from Web Risk "must not be redistributed". It also describes client applications that download the lists. **Ask Google in writing whether our proxy, and its cache, count as redistribution.** A lawyer should review the answer.

### What the cheaper choices lose

- **Open lists only, $0:** far fewer threats, found later, mostly as whole sites. A phishing page on a large shared host is usually missed. I have no measured detection rate for any option, so **do not describe open lists as equal to Safe Browsing.**
- **DNS filtering, $0:** same whole-site limit, and another company sees every site name. Offer it as a choice, never as a silent default.
- **Nothing:** the register already says a public beta should not ship this way, and I agree.

### Downloads

Google's download service judges unknown files from their hash, signature and details. I found no public offer of it to other browsers, and Web Risk does not replace it. **Turn it off** rather than send requests that fail.

What remains:

- The browser's built-in file type rules, including [Wayfinch's own warning](../windows/prepare.py) when no verdict exists.
- Web Risk's malware list for the download address, if the prototype can map it.
- Windows. The engine hands each download to Windows' attachment check, which marks its origin and can run the installed antivirus. [SmartScreen](https://learn.microsoft.com/en-us/windows/security/operating-system-security/virus-and-threat-protection/microsoft-defender-smartscreen/) checks the reputation of downloaded programs.

**Lost:** a cloud verdict on rare or new files before the user opens them, above all archives and documents. Say so in the release notes.

## Smaller services

| ID | Service | Choice for the beta |
| --- | --- | --- |
| S4 | Wi-Fi sign-in check | **Our own.** An empty file on R2 is enough, because the engine accepts an empty 200 answer. It must work over plain HTTP without a redirect, so use a separate host name without HSTS. Restore the setting that Brave disables |
| S17 | Spelling dictionaries | **Off.** English uses the Windows checker. If a test PC lacks it, host the four English dictionaries on R2. They are about 450 KB each and already in the engine source, with licenses to check |
| S25 | Help links | **Our own page.** Brave support addresses appear in many places, so replace them in one table and test that none remain |
| S18 | Wayback Machine | **Direct source,** the [public API](https://archive.org/help/wayback_api.php), or hide the button |
| S6, S7 | Extensions and their updates | Google directly, pending the approval in the register. Brave is not involved |
| S14 | Older location fallback | **Off,** with Brave's key removed. Windows provides location |
| S8, S19, S23, S24 | Brave extensions, site reports, remote DevTools, purchases | **Off** |
| S9, S10, S11 | Widevine, translate, sync | **Off,** as decided |
| S26 to S35 | Analytics, pings, trials, crash upload and the rest | **Off,** unchanged |

**Close the remaining paths.** `static_redirect_helper.cc` also sends some Google requests to `redirector`, `static1`, `favicons.proxy` and `safebrowsing2` under `brave.com`. Block every Brave host in release builds and make a traffic test fail if one is contacted. Searching with Brave Search by choice is the one exception.

## Search

The owner chose DuckDuckGo as the starting engine in the US, Canada and UK. Google, Bing, Startpage, Ecosia, Qwant and Brave Search stay selectable. All seven are already in those countries' lists, so **no list needs to change.**

### The patch

[search_defaults.py](../windows/search_defaults.py) holds the change in the same form as the other engine hooks. **It is not wired in,** so current builds do not change.

- **New profiles only.** Each profile saves the data version it was created with. New ones get 10035 instead of 35. The DuckDuckGo rule applies from 10000, so an existing profile never reaches it, even after a settings reset.
- **Regular windows.** Where Brave's table says Brave Search, the new rule says DuckDuckGo. That also covers Argentina, Australia, Austria, Brazil, France, Germany, India, Italy, Mexico and Spain. Countries that start on Google, Yandex, Naver or Yahoo! JAPAN are unchanged.
- **Private windows.** They have a separate saved engine, which Brave sets to Brave Search. New profiles get DuckDuckGo there too. South Korea's list has no DuckDuckGo, so it keeps Brave Search.
- **Partner codes.** Brave's identifiers are removed from DuckDuckGo, Ecosia, Qwant, Startpage, Yandex and Yahoo! JAPAN. Yahoo! JAPAN suggestions go too, because they use an application ID issued to Brave.

An existing profile keeps its engine, but the version change should also refresh that engine's saved address and drop the code. Confirm this in a built browser.

**Suggestions** need no change. Wayfinch already keeps them off in every country, and they go to the chosen engine if someone turns them on.

**Travelers** need no change. The country comes from the Windows region when the profile is created, then stays fixed. Visiting Germany changes nothing. Someone whose Windows region is Germany gets Germany's list and DuckDuckGo.

### What was tested

| Check | Result |
| --- | --- |
| [Six offline tests](../windows/test_search_defaults.py): repeatable, other platforms unchanged, codes gone, changed or edited source refused | Pass |
| Hooks against the pinned engine source | All match |
| The three patched source files with the engine's own compiler, checking syntax and types | Pass |
| The patched country table, run for 38 countries and one unknown code as an old preview (6), today's preview (35) and a new profile (10035) | Old results unchanged. Only Brave Search entries became DuckDuckGo |
| A built browser | **Not run** |

### To finish it

1. Add `changes.update(search_defaults.changes(src))` to `prepare.py` and build.
2. Update the expected engines in [test-regional-search.mjs](../windows/test-regional-search.mjs). US, FR and DE change, JP does not. Add `CA` and `GB`.
3. Test an upgraded preview profile: same regular and private engine before and after, including after a settings reset.
4. Test search addresses for all seven engines, and private windows in `US`, `DE`, `AU` and `KR`.
5. **Going back.** An older build does not know version 10035 and would show Brave Search to a profile still on its default. Set the [profile floor](update-policy.md#release-description) to the first build with this change.

**DuckDuckGo's terms.** It [encourages browser integration](https://duckduckgo.com/duckduckgo-help-pages/company/partnerships) and asks browsers that want to list it to contact its partnerships team. Its guidelines ask others not to put DuckDuckGo in a product title or use its mascot. Contact it before the public beta. A plain address without a code earns nothing and claims nothing.

## Operations and cost

### What runs

| What | How often | Who |
| --- | --- | --- |
| Build, test and publish components | Daily | Automatic |
| Sign the index again | Daily | Automatic |
| Web Risk proxy | Always | Cloudflare |
| Outside check: index age, signature, one package, one Web Risk test address, the Wi-Fi file | Hourly | Automatic, from a different provider |
| Read alerts | When they arrive | Owner, then the second person |
| Approve scriptlets and emergency revocations | When needed | Owner |
| Review the spending and refused sources | Weekly, about 15 minutes (estimate) | Owner |

GitHub says scheduled jobs [can be delayed or dropped, and stop after 60 days without repository activity](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows). The job must therefore report success to an outside monitor, such as [Healthchecks.io](https://healthchecks.io/pricing/), which is free for 20 jobs. Silence raises the alert.

### Failure modes

| Failure | Users see | Response |
| --- | --- | --- |
| Daily job fails | Nothing. Lists age | Alert after 26 hours. Fix within a week |
| Bad list breaks sites | Broken pages for up to 10% of users | Pause, then republish the earlier content |
| R2 or Cloudflare is down | Old lists keep working. No Web Risk confirmations | Wait. Open lists still work |
| Web Risk key, bill or cap problem | Possible matches are treated as safe | Alert, raise the cap or fix billing |
| Index key lost or stolen | Nothing at first | Switch to the spare key and ship a browser update |
| Source disappears or changes its terms | That list ages | Replace it or remove it |
| No browser update for 70 days | Certificate transparency is no longer enforced | Ship the update. The [72-hour target](windows-mvp-work.md#2f--trial-and-public-beta) makes this unlikely |

**If we stop entirely,** the browser keeps opening pages. Filter lists slowly lose accuracy, new revocations are missed, and site warnings fall back to an aging open list. The browser itself stops getting security fixes, which is the greater danger. Publish a final notice through the update feed telling people to move to another browser, and keep the domain registered so nobody else can take the address.

### Monthly cost

| Item | 100 | 1,000 | 10,000 | Source |
| --- | ---: | ---: | ---: | --- |
| Publisher signing, already planned | $10 | $10 | $10 | [Signing and hosting](signing-and-hosting.md) |
| Three release keys, already planned | $15 | $15 | $15 | [Azure prices](https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20'Key%20Vault'%20and%20armRegionName%20eq%20'eastus'), $5 each |
| R2 for releases and components | $1 | $1 | $1 | [R2](https://developers.cloudflare.com/r2/pricing/): downloads free, 10 million reads included |
| Component keys: index $5, publisher $1, others per use | $7 | $7 | $7 | Azure prices, rounded up |
| Proxy | $5 | $5 | $5 | [Workers](https://developers.cloudflare.com/workers/platform/pricing/): 10 million requests included |
| Jobs and monitoring | $0 | $0 | $0 | Free tiers above |
| **Fixed total** | **$38** | **$38** | **$38** | |
| Web Risk confirmations, low to high | $3–$224 | $28–$2,240 | $280–$22,400 | [Estimate above](#what-web-risk-would-cost) |

- **Without Web Risk** the total is about $33 at every size, with the weaker protection described above.
- At 10,000 users I expect roughly 5 million proxy requests a month, if each browser runs eight hours a day and checks every 30 minutes.
- The domain, legal review and anyone's time are not included.

## Plan

| Phase | Work | Done when |
| --- | --- | --- |
| **1. Now, no accounts needed** | Wire in the search patch and rebuild. Turn off the services marked off. Write the index format, its test cases and the package builder with test keys | New profiles start on DuckDuckGo, and a local index updates a real browser |
| **2. Before outside testers** | Create the R2 buckets and keys. Ship the seven components, the Wi-Fi file and the help page. Include first copies in the installer. Add open lists and alerts | A traffic test contacts no Brave host, and A5 shows each package updating, loading and surviving a restart |
| **3. During the private trial** | Get Google's answers. Build the proxy with a low cap. Measure confirmations per user | A Google test address shows a correct warning, and the cost estimate is replaced with a measurement |
| **4. Before the public beta** | Set the cap from that measurement. Rehearse pause, rollback, a lost key and a dead job. Finish the legal review and notices | The second person can pause a package |
| **Can wait** | Smaller delta downloads, regional filter lists, safety tips, a private relay that hides addresses from us too, more languages, extension blocklist if the store is off | — |

## Decisions for the owner

| # | Decision | Recommendation |
| --- | --- | --- |
| 1 | How should components be delivered? | Our own signed packages as static files on R2. No update server |
| 2 | May the browser lose Google's emergency certificate list? | Yes, replaced by ours, with the gap stated in the release notes |
| 3 | Who checks dangerous sites? | Web Risk through our proxy, after asking Google about free Safe Browsing |
| 4 | What is the Web Risk spending limit? | $50 a month for the trial. Set the public beta limit from measured use |
| 5 | If Google refuses or the cost is too high? | Delay the public beta, or knowingly accept open lists only and say so prominently. I recommend delaying |
| 6 | May downloads go without a cloud check? | Yes, with Windows' checks and a release note |
| 7 | What should new profiles use in countries outside the launch list? | DuckDuckGo wherever Brave Search was the default, as the patch does. Leave the others until those regions are reviewed |
| 8 | Should private windows also start on DuckDuckGo? | Yes |
| 9 | Is Wayfinch commercial, now or later? | Tell Google and the lawyer the full plan, including any search income. Treat it as commercial until told otherwise |
| 10 | Who is the second person for alerts? | Name them before phase 4 |

**For the lawyer:** commercial status, Web Risk's redistribution sentence, combining GPLv3 and MPL-2.0 lists, the privacy notice for the proxy, and the attribution text.

## What I could not establish

- The size of Google's lists, so the Web Risk cost is a model and not a quote.
- Whether Google treats a proxy or shared cache as redistribution.
- Detection rates for any option.
- The source and license of Brave's malicious extension list.
- Package sizes after building. List sizes are compressed downloads measured on 1 January 2027.
- How the search patch behaves in a built browser.

No account was created, no provider was contacted and no Brave server was probed.

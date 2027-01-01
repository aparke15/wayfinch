# Services the Windows build can contact

**Status: partly decided.** On 1 January 2027 the owner decided to rely on Brave's servers as little as possible, launch in English without Widevine, leave translate and sync off, and start new profiles on DuckDuckGo. [Running without Brave's servers](own-services.md) turns that into a design with prices, and **replaces the advice here where the two differ**. Everything else is still a proposal. No provider has been contacted and no terms have been accepted.

This is the register for A4 in the [MVP work breakdown](windows-mvp-work.md). It covers Brave Core 1.104.24 on Chromium 160.0.8195.60 with the [lean preset](../windows/browser/lean.gni) and [Wayfinch's hooks](../windows/prepare.py). Terms were read on 31 December 2026. It is an engineering reading of those terms, not legal advice.

## The short version

- **Replace Brave's servers rather than ask to use them.** Filter lists, certificate revocations and dangerous-site checks all run through Brave today. Its terms let it refuse service to anyone, and I found no published permission for other browsers.
- **Settle Google Safe Browsing separately.** Google's terms rule out commercial use without another agreement. The [design](own-services.md#dangerous-sites-and-downloads-s2-s3) plans on Google Web Risk, its commercial service.
- **Keep Widevine off.** Google requires a license, and Brave's own notes say its agreement forbids redistribution.
- **Remove Brave's search partner codes** unless each provider agrees to them.
- **Don't solve this by turning protection off.** The replacements must work before a public beta.

The current preview still contacts Brave's update and Safe Browsing servers, which [refused every request](background-traffic.md#what-we-found).

## How to read this

| Label | Meaning |
|---|---|
| **Code** | Read in the pinned source. Paths are relative to the engine's `src` directory. |
| **Provider** | Stated in the provider's published page, which is linked. |
| **Inferred** | My conclusion from the code or terms. Not confirmed by the provider or by traffic. |

| Recommendation | Meaning |
|---|---|
| **Keep** | Ship it as it is. |
| **Keep if approved** | Ship only with written permission. The fallback is listed. |
| **Replace** | Keep the function, change the provider, address or identifiers. |
| **Disable** | Leave it off or remove its entry point. |

Unless a row says otherwise, a service also receives the user's IP address and ordinary request headers. “No terms found” means I did not find any, not that none exist.

## Services that run without being asked

| ID | Service and destination | Data sent | Owner | User control | Recommendation |
|---|---|---|---|---|---|
| S1 | **Component updates.** `go-updater.brave.com/extensions` for checks. Files can come from `componentupdater.brave.com`, `crxdownload.brave.com`, `brave-core-ext.s3.brave.com` or `redirector.brave.com` | Component IDs and versions, browser and system version details, and Brave's service-key header, which is empty in this build | Brave. Some packages originate with Google | No setting found | **Replace** with [our own signed packages](own-services.md#component-updates-s1) |
| S2 | **Dangerous-site lists and lookups.** `safebrowsing.brave.com` | List state about every 30 minutes. For a possible match, a short prefix of the URL's hash, not the URL | Brave proxy, Google data | Settings → Security | **Replace** with [Google Web Risk](own-services.md#dangerous-sites-and-downloads-s2-s3) through our proxy |
| S3 | **Download checks.** `sb-ssl.brave.com` | File hash, size, type, signature and executable header details, and details of files inside archives | Brave proxy, Google service | Settings → Security | **Disable** and [say so](own-services.md#downloads). Keep local and Windows checks |
| S4 | **Captive portal check.** `detectportal.brave-http-only.com` over HTTP | A plain request when a page load suggests a Wi-Fi sign-in page | Brave | None. Brave removes the setting's effect | **Replace** with a Wayfinch address and restore the setting |
| S5 | **DNS over HTTPS.** The user's own resolver, when it supports it | Site names being looked up | The user's DNS provider | Settings → Security | **Keep** |
| S6 | **Extension updates.** `update.googleapis.com` and `clients2.google.com` | Installed extension IDs and versions, browser version | Google | Remove the extension | **Keep if approved,** together with S7 |

### Notes on these services

**S1, component updates**

- **Code:** `brave/app/brave_main_delegate.cc` sets the address. `components/component_updater/configurator_impl.cc` sets a check every five hours. `brave/components/static_redirect_helper/static_redirect_helper.cc` sends Google download hosts to Brave.
- **Code:** Brave turns off the extra signature on component update responses. Packages are still checked against public keys built into the browser.
- **Inferred:** because of those keys, a replacement server needs either permission to copy Brave's signed packages or new Wayfinch packages with their own IDs and keys. Changing the address alone is not enough.
- **Provider:** [Brave's terms](https://brave.com/terms-of-use/) let it refuse service to any person or entity and prohibit unreasonable load. Its update server, [go-update](https://github.com/brave/go-update), is published under MPL-2.0. That covers the code, not use of Brave's running server.
- **Provider, informal:** Brave's CEO was [quoted in 2020](https://decrypt.co/31692) telling a fork that it would have to run its own services and updates, with “no free riding on our servers”. A [community thread](https://community.brave.app/t/does-brave-allow-the-distribution-of-self-compiled-or-distro-compiled-binaries/457833) says only Brave holds the service keys. Neither is a formal policy, but both point the same way.
- **Provider:** [EasyList](https://easylist.to/pages/licence.html) is offered under GPLv3 or later, or CC BY-SA 3.0. Any filter list we host ourselves needs its own license check in E6.

**S2 and S3, Safe Browsing**

- **Code:** list updates and lookups are in `components/safe_browsing/core/browser/db/v4_update_protocol_manager.cc` and `v4_get_hash_protocol_manager.cc`. Real-time lookups need Chrome branding, so they are inactive.
- **Code:** before a download check, Brave clears the URL, file name, locale, referrers and paths inside archives. See `brave/chromium_src/chrome/browser/safe_browsing/download_protection/check_client_download_request_base.cc`. The remaining fields are filled in `chrome/browser/safe_browsing/download_protection/download_request_maker.cc`. Antivirus details are sent only with Enhanced Protection and a feature that is off by default.
- **Code:** other Safe Browsing reports are blocked in `brave/browser/net/brave_block_safebrowsing_urls.cc`.
- **Provider:** the [Safe Browsing terms](https://developers.google.com/safe-browsing/terms) bar commercial use without a separate agreement. They require notice to users and data updated within the last 30 minutes before a site is called unsafe. The [usage rules](https://developers.google.com/safe-browsing/reference/Appropriate.Usage) send commercial users to [Web Risk](https://docs.cloud.google.com/web-risk/docs/overview) and ask for the words “Advisory provided by Google”.
- **Provider:** Google marks [version 4](https://developers.google.com/safe-browsing/v4) as deprecated. This engine still uses it for lists. I found no shutdown date.
- **Code:** the warning pages name Google Safe Browsing. I did not find the exact attribution wording in the main warning strings.
- **Inferred:** whether Wayfinch counts as commercial depends on its plans. Ask Google rather than assume.

**S4, captive portals.** See `brave/chromium_src/components/captive_portal/core/captive_portal_detector.cc` and `brave/patches/components-captive_portal-content-captive_portal_service.cc.patch`. A small static page is enough to replace it.

**S5, DNS.** Brave's feature for falling back to a third-party resolver is off by default. Keep it off.

**S6, extension updates.** The client in `chrome/browser/extensions/updater/chrome_update_client_config.cc` uses its own address settings, so the switch that sends component updates to Brave does not appear to apply. That leaves the default in `components/component_updater/component_updater_url_constants.cc`. This is from code only. A3 should confirm the real destination.

## Services a user or website starts

| ID | Service and destination | Data sent | Owner | User control | Recommendation |
|---|---|---|---|---|---|
| S7 | **Chrome Web Store.** Google's store and `clients2.google.com` | Extension ID and browser version. The store site also sees normal browsing data | Google | User chooses each install | **Keep if approved.** Otherwise offer no store and explain it |
| S8 | **Brave-hosted Manifest V2 extensions** | Extension ID and version | Brave | User chooses each install | **Disable** |
| S9 | **Widevine.** Downloaded directly from Google | Component request, then license traffic with the video site | Google | Off by default. A site prompt offers it | **Disable** until licensed, including the prompt |
| S10 | **Translate.** `translate.brave.com` | Page text, languages and service key | Brave | User starts it. Settings → Languages | **Disable** |
| S11 | **Sync.** `sync-v2.brave.com/v2` | End-to-end encrypted browser data and device records | Brave | Off until set up | **Disable** |
| S12 | **Website speech recognition.** `www.google.com/speech-api` | Microphone audio, language and service key | Google | Microphone permission per site | **Disable** until terms and a key are agreed |
| S13 | **Location.** Windows location service | Whatever Windows uses to find the device | Microsoft | Site permission and Windows settings | **Keep** |
| S14 | **Older location fallback.** `location.brave.com` | Nearby Wi-Fi details and an API key issued to Brave | Brave proxy, Google-style service | Site permission | **Disable** and remove the key |
| S15 | **Search.** The chosen engine | Search terms, plus Brave partner codes for several engines | The search provider | Quick setup and Settings | **Replace** the codes. New profiles start on [DuckDuckGo](own-services.md#search) |
| S16 | **Search suggestions.** The chosen engine | Text typed in the address bar | The search provider | Off by default | **Keep off by default** |
| S17 | **Spelling dictionaries.** `dict.brave.com` | Dictionary language and version | Brave | Settings → Languages | **Disable.** Keep the Windows checker |
| S18 | **Wayback Machine.** `brave-api.archive.org` | Address of the missing page, without its fragment or login details | Internet Archive | User clicks on an error page | **Replace** with the public API, or disable |
| S19 | **Broken-site report.** `webcompat.brave.com` | Site address, settings, versions, any contact details entered and an optional screenshot | Brave | User submits a form | **Disable** or replace. Reports would reach Brave, not Wayfinch |
| S20 | **Added filter lists.** The address the user enters | A request at the list's own interval, or daily | The list's host | User adds and removes it | **Keep** |
| S21 | **Passkeys using a phone.** `cable.ua5v.com`, `cable.auth.com` | Encrypted sign-in messages between devices | Google, or another tunnel operator | User chooses a phone | **Keep if approved.** Check in B9 whether Windows handles it instead |
| S22 | **Cast.** Devices on the local network | Discovery messages. Media goes to the chosen device | Local device, Google technology | Media router setting | **Disable** by default, pending the owner's view on Cast |
| S23 | **DevTools remote pages.** `devtools.brave.com` | Engine version requested | Brave | Developer action | **Disable** the remote path. Keep the built-in tools |
| S24 | **Premium purchases.** `account.brave.com`, `payment.rewards.brave.com` | Order and credential data | Brave | Only on Brave account sites | **Disable** |
| S25 | **Help links.** Brave support pages | A normal page visit | Brave | User clicks | **Replace** with Wayfinch help |

### Notes on these services

- **S7, S6, Web Store.** **Provider:** the [store terms](https://ssl.gstatic.com/chrome/webstore/intl/en/gallery_tos.html) describe products for use with Google Chrome (1.2) and limit access to Google's own interface unless a separate agreement allows more (3.3). Other Chromium browsers do offer the store, but I found no public terms granting that. **Provider:** [Brave's wiki](https://github.com/brave/brave-browser/wiki/Deviations-from-Chromium-%28features-we-disable-or-remove%29) says store traffic is not proxied.
- **S9, Widevine.** **Code:** `brave/browser/widevine/README.md` says Brave's agreement forbids distributing the binaries. `third_party/widevine/LICENSE` requires a separate agreement with Google. **Provider:** Google says [a license agreement is required](https://developers.google.com/widevine/drm/overview). Some streaming sites will not play without it, so the release notes must say so.
- **S10, translate.** **Provider:** [Brave's privacy policy](https://brave.com/privacy/browser/) says it hosts the translation service and deletes the text afterwards. That policy covers Brave's browser. It makes no promise about Wayfinch.
- **S11, sync.** **Provider:** the same policy says data is encrypted end to end and stored on AWS. **Provider:** the server, [go-sync](https://github.com/brave/go-sync), is open source under MPL-2.0. Hosting it would make Wayfinch responsible for user data, so it does not belong in the first beta.
- **S12, speech.** **Code:** `brave/chromium_src/content/browser/speech/network_speech_recognition_engine_impl.cc` uses Google's path because Brave's own speech feature is off. With an empty key I expect it to fail, but have not tested that. **Provider:** [Chromium's key page](https://www.chromium.org/developers/how-tos/api-keys/) both allows shipping software with your own keys and says such keys are “not for distribution purposes”. Ask Google which applies.
- **S13, S14, location.** **Code:** the engine uses the Windows service on Windows 10 version 1903 and later. `brave/components/geolocation/BUILD.gn` holds a Google API key belonging to Brave. The value is deliberately not repeated here. Do not ship it.
- **S15, search.** **Code:** `brave/components/search_engines/brave_prepopulated_engines.cc` adds Brave identifiers for DuckDuckGo, Qwant, Startpage, Ecosia, Yandex and Yahoo! JAPAN. **Inferred:** Wayfinch searches would be counted under Brave's arrangements. **Provider:** DuckDuckGo [encourages browser integration](https://duckduckgo.com/duckduckgo-help-pages/company/partnerships) and gives a contact. Its [terms](https://duckduckgo.com/terms) and [Startpage's](https://www.startpage.com/en/terms-of-service/) are public. See [search choice](search-choice.md) for how the list is built.
- **S18, Wayback.** **Provider:** the [public availability API](https://archive.org/help/wayback_api.php) is described as useful for missing-page handlers. Brave uses a separate host whose conditions I could not find.

## Keep these off

All are recommended as **Disable**. “Already off” comes from code, not from a traffic measurement.

| ID | Service and destination | What it would send | State in this build |
|---|---|---|---|
| S26 | Product analytics (P3A), `collector.bsg.brave.com` | Bucketed usage answers | Wayfinch turns the default off |
| S27 | Usage pings and referrals, `usage-ping.brave.com` | Active-use dates, version and referral code | Stats updater omitted. A referrals object is still created, but I found nothing left that starts it |
| S28 | Field trials, `variations.brave.com/seed` | Version, channel and platform | Wayfinch removes the default address. A command-line switch can still set one |
| S29 | Crash upload, `cr.brave.com` | Crash dumps, which can contain page data | No address in this build. **An official build adds one** |
| S30 | Brave's application updater, `updates.bravesoftware.com` | Product, version and install details | Not in this build. **Release settings can add it** |
| S31 | Push messages, Google's `mtalk.google.com` | Device registration and incoming messages | Off by default. Sites that rely on push will not notify while closed |
| S32 | Backup search results, `www.google.com/search` | Search terms from Brave Search | Described as opt-in. Remove the option |
| S33 | Google spelling service | Text typed in web forms | Off by default |
| S34 | Company cloud policy, `m.google.com` | Device and enrollment details | Only on enrolled devices, inferred |
| S35 | Screen reader text recognition component | A component download | Requested only after recent use. No use, no download |

**Left out of the lean build:** AI chat, on-device models, ads, News, Rewards, Talk, VPN, Wallet, playlists, Speedreader, Tor and Web Discovery. The new tab artwork service is compiled but not started.

**Turned off or stubbed in Brave's source:** Google sign-in, network time, password leak checks, optimization hints, Google autofill, Lens, federated sign-in, Topics, prefetch proxy, domain reliability, certificate audit reports and WebRTC log collection. The DNS interception check is off by default upstream, in `components/omnibox/browser/intranet_redirector_state.cc`.

## Approvals to request, most urgent first

**The Brave request is no longer planned.** Its draft stays below in case a replacement fails. Ask Google about Safe Browsing and Web Risk first.

These are ordered by how much of the beta each one blocks and how much work the fallback takes. The drafts are ready for the owner to edit and send. **None has been sent.** Replace the bracketed parts, and avoid promising anything the project has not decided.

| Order | Ask | Blocks | If refused or unanswered |
|---|---|---|---|
| — | Brave: component updates and Safe Browsing proxy. **Not planned** | — | [Publish our own packages](own-services.md#component-updates-s1) |
| 2 | Google: Safe Browsing or Web Risk | A5, public beta | [Compared here](own-services.md#options). No equal replacement was found |
| 3 | Google: Chrome Web Store | Extensions, switching from another browser | No store in the beta |
| 4 | Search providers | B3, B5 | Plain search addresses without partner codes, where terms allow |
| 5 | Google: Widevine | Protected video only | Ship without it and say so |
| 6 | Google: speech, push and phone passkeys | Individual features | Leave speech and push off. Rely on Windows for passkeys |

Work on our own component packages can start now, because it waits for nobody.

### 1. Brave

Published business contact: `bizdev@brave.com`.

> **Subject: Permission to use Brave services in Wayfinch, a Brave Core fork**
>
> Hello,
>
> I maintain Wayfinch, an open-source Windows browser based on Brave Core: [repository link]. It uses its own name and is preparing for a small public beta of about [number] users.
>
> Development builds still use your default addresses for component updates and Safe Browsing. Before we distribute a beta, I'd like to know whether you allow that. Could you tell me:
>
> 1. Whether we may use go-updater.brave.com, its download hosts and redirector.brave.com for filter lists, CRLSet and other components.
> 2. Whether we may use your Safe Browsing and download-check proxies, and whether your agreement with Google covers another browser.
> 3. Whether you would issue us a service key, and on what limits, cost and notice period.
> 4. If not, whether we may copy your signed component packages to our own server.
> 5. Whether development builds should stop using these addresses now.
>
> We would leave translation, sync, dictionaries, web compatibility reports and Brave-hosted extensions off unless you also approve those. We'd also remove your search partner codes and location API key.
>
> If someone else handles this, could you point me to them?
>
> [Name and role]

### 2. Google Safe Browsing or Web Risk

Use the contact route on the [Web Risk](https://docs.cloud.google.com/web-risk/docs/overview) or Safe Browsing pages. I did not find a direct address.

> **Subject: Which service should a small open-source browser use?**
>
> Hello,
>
> Wayfinch is an open-source Windows browser based on Chromium: [repository link]. We expect about [number] beta users. It is currently [free with no revenue / describe plans].
>
> We want to warn people about dangerous sites and downloads. Could you confirm:
>
> 1. Whether this use fits the Safe Browsing API terms, or needs Web Risk or a separate agreement.
> 2. Whether a browser may ship with an API key, or must use a proxy that we run.
> 3. Which protocol version to build for, and when version 4 will stop working.
> 4. Whether the download-check service is available to other browsers.
> 5. The quotas, costs, attribution and user notice that would apply.
>
> [Name and role]

### 3. Chrome Web Store

I did not find a published contact for browser makers. Start with Chrome Web Store support and ask for the right team.

> **Subject: Chrome Web Store access from a Chromium-based browser**
>
> Hello,
>
> Wayfinch is an open-source Windows browser based on Chromium: [repository link]. We'd like users to be able to install extensions from the Chrome Web Store and receive their updates.
>
> Do your terms allow this for a browser other than Chrome? If a separate agreement is needed, how do we request one? Please also tell us about any rules for branding, update traffic or identifying our browser.
>
> [Name and role]

### 4. Search providers

DuckDuckGo publishes `bd@duckduckgo.com` for this. For Brave Search, use the Brave contact above. I did not establish contacts for Qwant, Startpage, Ecosia, Yahoo! JAPAN, Yandex, Bing or Google Search. Ask only the providers chosen for the launch regions in B3.

> **Subject: Offering [provider] as a search choice in Wayfinch**
>
> Hello,
>
> Wayfinch is an open-source Windows browser: [repository link]. We'd like to offer [provider] in its search picker for users in [regions].
>
> 1. May we use your name, icon and search address in the picker?
> 2. Which address and identifier should we use? The code we inherited has an identifier for another browser, which we plan to remove.
> 3. May we offer search suggestions if a user turns them on?
> 4. Are there any rules on defaults, ordering or disclosure?
>
> We are asking about permission to list the service. We are not assuming a revenue agreement.
>
> [Name and role]

### 5. Widevine

Use the contact form at [widevine.com](https://www.widevine.com/).

> **Subject: Widevine license for a Chromium-based Windows browser**
>
> Hello,
>
> Wayfinch is an open-source Windows browser based on Chromium: [repository link]. Widevine is off in our builds. We'd like to offer it as an optional download, delivered by Google, after the user agrees.
>
> Could you tell us which agreement we need, whether a project of our size can apply, and what costs, signing requirements and timelines to expect?
>
> [Name and role]

### 6. Google speech, push and phone passkeys

I did not find a contact that covers all three. This can wait until the owner decides that the beta needs one of them.

> **Subject: Using Google browser services in a Chromium-based browser**
>
> Hello,
>
> Wayfinch is an open-source Windows browser based on Chromium: [repository link]. Speech recognition and push messages are off in our beta. Could you tell us whether another browser may use the following, and under what terms, keys and quotas?
>
> 1. Web Speech recognition.
> 2. Firebase Cloud Messaging for website push.
> 3. The cable.ua5v.com tunnel for signing in with a phone.
>
> The Chromium API key page says keys may be included in distributed software and also that they are not for distribution. Which applies to us?
>
> [Name and role]

## Before anyone makes a release build

A2 needs to know that an official build does not behave like the preview:

- **It requires service values.** `brave/components/constants/BUILD.gn` and related files stop an official build if the service key, search key, or the sync, updater and variations addresses are empty. Don't satisfy that with Brave's values. Use harmless placeholders or change the checks, then prove the services stay quiet.
- **It adds Brave's crash address.** See `brave/chromium_src/components/crash/core/app/crash_reporter_client.cc`.
- **A beta channel turns reporting on.** `brave/browser/metrics/metrics_reporting_util.cc` defaults metrics and crash reporting to on for beta, dev and canary. Confirm Wayfinch's default still wins.
- **Updater settings bring in Brave's update addresses.** See `brave/chromium_src/chrome/updater/branding.gni`. E4 should replace them.
- **Some Wayfinch hooks switch off.** The product name, profile path and default-browser changes apply only to non-official builds.

## Compare with measured traffic

A3 owns the measurements. Until they are added here, the only observations are those in [startup connections](windows.md#startup-connections): attempts to reach `go-updater.brave.com` and `safebrowsing.brave.com` on a blocked network. No request has been shown to succeed.

Fill in the last two columns from A3's results. Any destination that has no ID above needs a new row and a decision.

| Check | What the code suggests | A3 result | Action |
|---|---|---|---|
| S1 component IDs | More components are registered than the eight seen at startup. `chrome/browser/component_updater/registration.cc` includes Safety Tips, SSL Error Assistant and Crowd Deny | Pending | Pending |
| S1 empty service key | Unknown whether Brave's servers accept it | Pending | Pending |
| S2 list updates | About every 30 minutes, longer after failures | Pending | Pending |
| S2 lookups | Hash prefix only | Pending | Pending |
| S3 download check | No URL or file name in the request | Pending | Pending |
| S4 captive portal | Request to Brave when a page fails to load normally | Pending | Pending |
| S6 extension updates | `update.googleapis.com`, not Brave | Pending | Pending |
| S9 Widevine | Nothing until the user accepts the prompt | Pending | Pending |
| S12 speech | Request goes to Google and probably fails | Pending | Pending |
| S15 search | Partner codes appear in search addresses | Pending | Pending |
| S21 phone passkeys | Windows may handle this without the engine's tunnel | Pending | Pending |
| S22 Cast | Local discovery traffic | Pending | Pending |
| S26 to S35 | No traffic in an untouched profile | Pending | Pending |
| Anything not listed | None expected | Pending | Pending |

## Decisions for the owner

| Decision | Recommendation |
|---|---|
| Send the Google Safe Browsing request? | Yes, now. The Brave request is not planned |
| Keep using Brave's servers in preview builds? | No. They refuse us, and release builds should block them |
| When does work on our own component packages start? | Now |
| May a public beta ship without dangerous-site protection? | No |
| Ship without Widevine, translate, sync and web speech? | **Decided** for the first three. Recommended for speech. List them as known limits |
| Remove the Brave partner codes now or after providers reply? | Now |
| Is Wayfinch commercial, now or later? | Decide before writing to Google |
| Is Cast needed in the beta? | No |

Approved changes to the engine belong in A6. This register does not make them.

## What I could not establish

- Whether Brave permits another browser to use any of its services, or how its servers treat an empty key.
- Whether Brave's Google agreement extends to others. No public terms cover this.
- Brave Search, Ecosia and Qwant terms. Their pages returned errors when requested.
- Conditions for Bing, Google Search, Yandex and Yahoo! JAPAN. I did not review them.
- Widevine's cost, and approval times for it and Web Risk. [Web Risk prices](own-services.md#what-web-risk-would-cost) are now known.
- Conditions for the phone passkey tunnels, `brave-api.archive.org` and the Google download check.
- Exactly when S24's purchase code runs.
- Whether every destination is listed. Source reading can miss an address built at run time or received from a server, which is why A3's results matter.

No builds, live-service probes or browser tests were run for this register.

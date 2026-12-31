# Background traffic on Windows

This is the first connected measurement of the development browser, taken on 31 December 2026 with engine 160.1.104.0. Service IDs such as S1 come from the [service register](services.md), which holds the keep, replace and disable decisions.

## What we found

- **No protection data arrived.** Brave refused every component check (S1) and every dangerous-site list request (S2) with HTTP 403. Nothing was offered, downloaded, saved or loaded, in regular or private windows.
- **Untouched windows contacted two services.** S1 and S2 were the only web destinations. The browser also looked up the name `wpad`, described [below](#other-network-activity).
- **Private windows made the same background requests as regular ones.**
- **Reconnecting did not repeat the component checks.** They failed offline and were not tried again in the four minutes after the connection returned.
- **Every service destination has an ID in the register.** The `wpad` lookup is the one item without an ID.

The S1 service key is empty in this build, and that is the likely reason for its refusals. The responses do not state a cause. We have not established why S2 was refused.

## Measured requests

Each session started with a new synthetic profile. "Returning" means a second launch of the same profile. Times are seconds after launch unless stated otherwise.

| Session | Length | S1 component checks | S2 list requests |
| --- | --- | --- | --- |
| Regular, fresh | 346 s | 9 sent, all 403. Eight at 13 s, one at 66 s | 1 sent at 120 s, 403 |
| Regular, returning | 96 s | 9 sent, all 403. Eight at 2 s, one at 61 s | None before the session ended |
| Private, fresh | 337 s | 9 sent, all 403. Eight at 13 s, one at 66 s | 1 sent at 132 s, 403 |
| Private, returning | 93 s | 9 sent, all 403. Eight at 2 s, one at 61 s | None before the session ended |
| Offline, then reconnected after 90 s | 344 s | 9 tried while offline, none sent. None after reconnecting | 1 sent 54 s after reconnecting, 403 |
| Returning offline | 97 s | 9 tried, none sent | None before the session ended |
| Ordinary browsing, regular | 176 s | 9 sent, all 403 | None before the session ended |
| Ordinary browsing, private | 181 s | 9 sent, all 403 | None before the session ended |
| Idle new tab | 1,704 s | 9 sent, all 403. None after 66 s | 2 sent, at 140 s and 1,654 s, both 403 |

The first launches ran side by side on one computer, so their first requests may be later than usual. In an earlier run of the same sessions, both browsing sessions did send an S2 request, also refused with 403. Its first check starts at a random time between one and five minutes.

| ID | Destination | Purpose | Trigger |
| --- | --- | --- | --- |
| S1 | `POST go-updater.brave.com/extensions` | Check for component updates | Launch, then a scheduled check about a minute later |
| S2 | `GET safebrowsing.brave.com/v4/threatListUpdates:fetch` with parameters `$req`, `$ct` and `key` | Update the dangerous-site lists | A timer after launch |
| S15 | `GET search.brave.com/search` with parameters `q` and `source` | Search | Submitting the new tab search box |

Purposes for S1 and S2 come from the label the engine attaches to each request.

### Components

Sixteen components are registered. Only eight were named in any request to Brave:

- Brave Ad Block List Catalog
- Brave Ad Block Resources Library
- Brave Local Data Updater
- Brave Malicious Extension List
- Brave User Agent Exceptions
- CRLSet
- File Type Policies
- Query Filter

The other eight are Certificate Error Assistant, Crowd Deny, Hyphenation, MEI Preload, OnDeviceHeadSuggest, PKI Metadata, Safety Tips and Zxcvbn Data Dictionaries. The scheduled check asks in batches and stops at the first refusal. When a local test service answered normally, all sixteen were checked. **Expect more requests, including downloads, once a service accepts them.**

### Ordinary browsing

Each browsing session made one search and visited four public pages: example.com, IANA, Wikipedia and MDN. That produced about 260 page requests to 12 hosts. They are counted together and not listed. No request was blocked in the browser, but these pages were not chosen to test blocking.

Brave Search answered with HTTP 429, which means too many requests. The search was still sent, but this does not show a working results page.

### Other network activity

- **`wpad` lookups.** The browser looked up this name six to eight times in each direct session. All lookups failed. This is how a browser finds a proxy automatically, and the test computer's Windows proxy settings may have caused it. It has no service ID.
- **Name lookups** used ordinary DNS. No DNS over HTTPS request (S5) appeared.
- **Local discovery.** The log showed no multicast packets.
- **Other processes.** Windows was sampled every few seconds. Among the browser's processes, only the network service had remote TCP connections. Short connections between samples could be missed.

## Answers for the service register

These answer the checks in [Compare with measured traffic](services.md#compare-with-measured-traffic).

| Check | A3 result |
| --- | --- |
| S1 component IDs | 16 registered, 8 requested. All 16 were requested from a local service that answered normally |
| S1 empty service key | All S1 checks returned 403. The empty key is the likely cause, not a proven one |
| S2 list updates | Refused with 403. The second attempt came about 25 minutes after the first. The browser then scheduled the next for about 51 minutes later |
| S2 lookups | Not measured. A lookup needs a downloaded list |
| S3 download check | Not measured. No file was downloaded |
| S4 captive portal | No request when a page failed because the proxy was unreachable. The engine reacts to timeouts and some secure connection errors, which were not tested |
| S6 extension updates | No request with no extensions installed. Updates with an extension were not measured |
| S9 Widevine | No request during these sessions. The prompt and installation were not measured |
| S12 speech | Not measured |
| S15 search | A `source` parameter was sent. The report omits its value. The engine source sets it to `desktop` for Brave Search. Other engines were not measured |
| S21 phone passkeys | Not measured |
| S22 Cast | No multicast packets in the browser's network log. Opening the Cast menu was not measured |
| S26 to S35 | No requests to their listed addresses in 28 minutes idle, or in the other sessions |
| Anything not listed | No service destination without an ID. `wpad` name lookups are not in the register |

## How to repeat it

Use a staged kit, Python and a current Node.js on Windows. The connected sessions contact real services.

```powershell
node windows/test-traffic.mjs target/wayfinch-kit/browser
```

All sessions run side by side and take up to about 36 minutes, mostly for the idle session. Use `--sessions=regular,private` to choose sessions. Reports go to `target/traffic-report`.

To check the tool without contacting any outside service, run its offline tests and the `control` session:

```powershell
node --test windows/test-traffic-report.test.mjs
node windows/test-traffic.mjs target/wayfinch-kit/browser --sessions=control
```

The [capture tool](../windows/test-traffic.mjs) reads Chromium's own network log. It copies the kit, uses throwaway profiles and leaves Windows network settings alone. For offline sessions, it closes a local proxy used only by the test browser.

### Request, download or applied

The report keeps these steps separate for every component:

| Column | Evidence |
| --- | --- |
| Checks and failed | The updater named the component in a request, and whether that request failed |
| Offered | The service answered with a newer version |
| Downloads | The browser requested the offered file, with the result |
| On disk | A version folder with a manifest exists after the browser closes |
| Loaded | The browser handed that version to the feature that uses it during this launch |

The control session tests this in the real browser. A local service offers an unsigned package, which is downloaded and correctly never saved or loaded. A second component placed in the profile beforehand is loaded with no download. The offline tests also cover a component that completes every step.

"Loaded" does not prove that a protection works. A5 needs to test its effect.

### What the report leaves out

Reports keep service hosts, fixed path words, parameter names, counts, sizes and results. They leave out parameter values, request bodies, addresses, identifiers and visited sites. The tool refuses to write a report containing the Windows account name, computer name, home folder or a network address from the log. It deletes raw logs and profiles at the end. If a run is killed, delete any `target/traffic-run-*` folder it leaves.

## Not covered

- **Successful updates.** No real component or list has been downloaded and applied by this kit. Follow-up traffic is unknown.
- **Longer periods.** The next scheduled component check is hours away and was not observed.
- **Real network changes.** Closing a proxy does not send the notifications Windows sends when Wi-Fi drops or returns.
- **Visible windows.** The browser ran without one. A private window opened beside a regular one was not tested.
- **Other user actions.** Address bar typing, downloads, extensions, sign-in, sync, translation, media and permissions were not tested.
- **Other setups.** This was one computer, one network and one development kit. A release build needs its own run.

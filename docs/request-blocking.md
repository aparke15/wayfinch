# Request blocking scope

This settles what Wayfinch’s own request rules cover in the Windows MVP and how they relate to Brave Shields. The [shared examples](../core/tests/fixtures/request-blocking.json) turn it into test cases. [Rust tests](../core/tests/blocking_examples.rs) pin the parts the filter already decides.

The Shields details come from reading the Brave Core 1.104.24 source and [checking the two filters together](#wayfinch-and-shields-together). The [browser check](#browser-check) and [editor check](#editor-and-exception-check) cover Wayfinch’s own rules in the development build.

## Decisions

1. **There is one enforcement point.** Every Wayfinch verdict comes from the [request hook](../windows/browser/filter.cc). Navigation handlers, page scripts, the network service and Shields’ custom filters never apply Wayfinch rules.
2. **A request loads only if Wayfinch and Shields both let it through.** Neither can overrule the other.
3. **A Wayfinch site exception switches off Wayfinch rules only.** If Shields blocks the request, it stays blocked. Likewise, turning Shields off for a site leaves Wayfinch rules on.
4. **Rules cover regular windows only.** Private and guest windows get no Wayfinch rules or exceptions. Shields follows its own settings there.
5. **A site exception covers one exact top-level origin**, meaning the scheme, host and port together. It overrides every Wayfinch rule, including `$important`.
6. **A rejected line stops the new list from taking effect.** The editor points to the line and the saved list stays as it was. This development default still needs owner review for release.
7. **If a check fails, the request goes ahead.** If the feature can’t start, Features says so. A list that is still loading makes requests wait.

Remote subscriptions, cosmetic filtering, scriptlets, replacement resources, and changes to addresses or headers are outside the MVP.

## Where a request is decided

*Exists.* Brave’s browser client lets interceptors join each request factory in order. Our hook joins before Brave’s, so requests pass through in this order:

1. **Wayfinch** checks the address. A block ends the request here.
2. **Shields** checks what is left. It can block it, answer with a harmless stand-in, or send it to a different address.
3. **Extensions and the network** follow.

This order has some visible effects:

- A request that Wayfinch blocks never reaches Shields. The Shields panel doesn’t count it, and Shields doesn’t look up its DNS alias.
- Where Shields would have supplied a stand-in script, a Wayfinch block gives the page a failed request instead. A broad Wayfinch rule can therefore break a page that Shields alone keeps working.
- If Shields changes an address, for example to remove a tracking parameter, the page receives a redirect. Wayfinch checks the new address too.
- Both features report `ERR_BLOCKED_BY_CLIENT`. The error can’t tell a person which one acted, so Wayfinch has to note its own verdict when it makes it.

The same rule text can give different results in the two features. Wayfinch compares `$domain` and `$third-party` with the **top-level page**. Shields compares them with the **frame that made the request**. Only Shields checks DNS aliases.

## Who wins

| Wayfinch | Shields | Result | Stopped by |
| --- | --- | --- | --- |
| No matching rule | Allows, or is off | Loads | |
| No matching rule | Blocks | Blocked | Shields |
| An allow rule (`@@`) matches | Blocks | Blocked | Shields |
| Blocks | Allows, or is off | Blocked | Wayfinch |
| Blocks | Would block | Blocked | Wayfinch. Shields is never asked |
| Site exception | Allows, or is off | Loads | |
| **Site exception** | **Blocks** | **Blocked** | **Shields** |

Blocking wins because each switch then does what its label says. A Wayfinch exception that quietly weakened Shields would remove protection the person hadn’t mentioned. To load a request that Shields blocks, they change Shields for that site.

Suggested wording for the exception control: “Wayfinch rules are off for https://site.example. Brave Shields may still block requests here.”

Within Wayfinch, the first match in this list decides:

1. Input the engine can’t read is an error, and the request goes ahead.
2. A site exception for the top-level page allows the request.
3. A matching `$important` rule blocks it.
4. A matching allow rule (`@@`) allows it.
5. A matching block rule blocks it.
6. Anything else is allowed.

`$badfilter` removes an identical rule before any of this.

## Which requests are checked

*Exists,* except where noted. A request is checked when all of these hold: the profile is regular, blocking is on, the address is HTTP or HTTPS, and the browser supplies an HTTP or HTTPS top-level origin.

| Request | Checked | Rule type |
| --- | --- | --- |
| Frame inside a page | Yes | `subdocument` |
| Script, stylesheet, image, font | Yes | `script`, `stylesheet`, `image`, `font` |
| Audio and video | Yes | `media` |
| Embedded object | Yes | `object` |
| `fetch` and `XMLHttpRequest` | Yes | `xmlhttprequest` |
| `sendBeacon` and link pings | Yes | `ping` |
| Manifest, text track and other page requests | Yes | `other` |
| Request made by a dedicated worker | Yes, using the page that owns it | By its own type |
| Request made by a shared or service worker | Yes, with an [approximate page](#shared-and-service-workers) | By its own type |
| Main script of a worker | No. The browser doesn’t supply an exact page | |
| The page itself, from the address bar or a link | No. Shields can show its own warning page | |
| WebSocket, WebTransport, WebRTC | No. Shields checks WebSockets | |
| `data:`, `blob:`, `file:` and browser pages | No | |
| Page without a web origin, such as a sandboxed or `data:` page | No. An exception couldn’t name it | |
| Browser services and extension pages | No | |
| Anything in a private or guest window | No | |

A rule with no type covers every checked type, including frames.

The [core](../core/src/blocking.rs) discards the fragment before matching block and allow rules. The server gets the same request for `ad.js` and `ad.js#x`, so an end anchor treats them alike. Queries and an encoded `%23` still count.

Don’t promise “blocks all connections to a host”. Say that rules cover requests pages make over HTTP and HTTPS, and name WebSockets and opening a page directly as exceptions. *Leaving those two unchecked in the MVP is a recommendation awaiting the owner’s decision.*

### Shared and service workers

These workers can serve several tabs, so the browser supplies the worker’s storage partition instead of a tab. In a first-party context that is the worker’s own origin. In a third-party context it is only the top-level *site*, such as `https://site.example` for a page on `https://www.site.example:8443`.

For the MVP, use the origin supplied and don’t guess a better one. An exception applies when it equals that origin. As a result, an exception for `https://www.site.example` can miss a worker embedded there, and one for `https://site.example` can cover a worker embedded on a subdomain. The [browser check](#browser-check) distinguishes two sites. It cannot prove exact subdomain or port handling for site exceptions.

## Redirects

*Exists.* Each address gets one verdict, just before it is contacted:

- The top-level page and request type stay the same for the whole chain. A redirect that changes `POST` to `GET` is checked as `GET`.
- A block stops the chain. Earlier addresses have already been contacted. The blocked one never is.
- An address nobody follows isn’t checked, such as `fetch` with `redirect: "manual"`.
- A site exception covers every address in the chain, because it depends on the page.

“No duplicate decisions” in D2 means one Wayfinch verdict per address in the chain. A chain of three addresses has three. A redirect that Shields creates counts as another address.

## Timing and failure

| Situation | Result | Status |
| --- | --- | --- |
| Browser starts with blocking on | Requests wait until the list is ready. There is no time limit that would let them past | *Exists* |
| Blocking is turned on while pages are open | New pages are covered. Pages already open need a reload | *Exists* |
| Blocking is turned off during a request | A block verdict still on its way is ignored | *Exists* |
| The rule engine is slow | Only requests waiting for a verdict are delayed. Recall work uses a separate worker | *Exists* |
| One check returns an error | That request goes ahead and Shields still checks it | *Exists* |
| The package is missing or altered | No rules apply. Features shows “Could not start” | *Exists* |
| The saved list can’t be read | No rules apply and Features shows an error. Keep the file intact | *Exists* |
| Saved exceptions can’t be read | Rules apply without exceptions and Features shows an error. Keep the file intact | *Exists* |

## Rule errors

The raw engine silently skips some invalid lines. The [editor validator](../core/src/blocking/editor.rs) runs before turning on or saving and uses the same parser as the engine. A list needs at least one accepted network rule and at most 128 KiB of valid UTF-8 text without NUL characters.

**Check rules** loads the verified optional library for this call, then releases it. It leaves the saved files and the active engine alone. The report counts every line and shows up to twelve issues, with errors first.

- **Accept.** The line is a network rule that can affect a checked request.
- **Ignore.** The line is blank, a comment starting with `!` or `# `, or an `[Adblock …]` header.
- **Refuse.** Anything else. Give the line number and a reason in plain words.

One refused line stops the new list. While editing a running list, the previous engine stays in use until its replacement has compiled and the save has succeeded. Syntax checks cannot guarantee that a pattern will match a particular request.

On restart a previously saved list may contain lines the editor now refuses. The browser uses the accepted lines, preserves the original file and line numbers, and shows what to repair. If no line is usable it stays inactive. A malformed file must be recovered outside the editor.

| Rule | Verdict | Why |
| --- | --- | --- |
| `\|\|ads.example^` | Accept | Blocks the host and its subdomains, on any port |
| `\|\|ads.example^$script,domain=site.example` | Accept | Blocks scripts on `site.example` and its subdomains |
| `@@\|\|ads.example/keep.js$script` | Accept | Allows one script despite another rule |
| `/ad[.]js$/$script` | Accept | Regular expression |
| `\|\|ads.example` | Accept with a hint | Also matches `ads.example.net`. Suggest ending with `^` |
| `ads.example` | Accept with a hint | Matches anywhere, even in another site’s query |
| `\|\|ads.example^$scripts` | Refuse | Unknown option. Suggest `script` |
| `/ad[.]js$/` | Refuse | The engine reads `$/` as an option. Add a type after the last `/` |
| `/ad(/` | Refuse | Invalid regular expression. The engine accepts it and never matches |
| `0.0.0.0 ads.example` | Refuse | A hosts-file line. Suggest `\|\|ads.example^` |
| `site.example##.ad` | Refuse | Hides page content, which the MVP doesn’t do |
| `\|\|ads.example^$document` | Refuse | Opening a page isn’t checked |
| `\|\|ads.example^$websocket` | Refuse | WebSockets aren’t checked |
| `\|\|ads.example^$redirect=noopjs` | Refuse | We have no replacement. Without validation the raw engine blocks this request |
| `\|\|` | Refuse | Without validation the raw engine blocks everything |

The [examples file](../core/tests/fixtures/request-blocking.json) has the rest, each with a reason code. Refuse a rule when no checked type is left. `$all` is fine, because it still covers scripts, images and other checked types.

## Site exceptions

**Choose an open site** offers the origins of ordinary web tabs in the current regular profile. An allow rule in the list has a different effect because an `$important` block can still win over that rule.

| Exception for `https://site.example` | Result |
| --- | --- |
| Any path on `https://site.example`, including port 443 and different letter case | Exempt |
| Requests from frames inside that page, whatever site they belong to | Exempt |
| `http://site.example`, `https://sub.site.example`, `https://site.example:8443` | Rules apply |
| `site.example` in a frame on another site | Rules apply. The top-level page decides |
| Another page requesting something from `site.example` | Rules apply |
| `file:`, `data:`, `about:` or browser pages, or an address with a user name | Can’t be added |

Shields settings cover a host on every scheme and port. A Wayfinch exception is narrower, so the two controls can differ on the same site. Show the full origin.

The [Features handler](../windows/browser/page.cc) offers temporary IDs tied to committed documents. It requires a new action in the visible Features page, checks the document again and derives its origin in the browser. A closed tab or a different document cannot authorize a change. The picker clears when hidden. It never offers a private tab or a tab from a different profile.

The [profile worker](../windows/browser/rules.cc) keeps `blocking.txt` and `blocking-exceptions.json` separately in the profile’s Wayfinch directory. The second file holds a JSON array of unique canonical origins up to 128 KiB in total. Both files are plain text and survive turning the feature off and removing it. Removing an exception works while blocking is off. Changes queue ahead of subsequent checks without recompiling the list. Reload a page to retry a blocked request.

## Shared examples

The [JSON file](../core/tests/fixtures/request-blocking.json) uses only reserved example names. A browser test has to map them to a local server.

| Section | Contents | Used by |
| --- | --- | --- |
| `requests` | One request, rules, exceptions and the exact verdict | Rust tests, D2, D3 |
| `redirects` | A chain with a verdict for each address | Rust tests, D2 |
| `shields` | Both verdicts, whether the request loads and who stopped it | D4. Rust checks the Wayfinch half |
| `rules` | Accept, ignore or refuse, a reason or hint code, and the raw engine decision (`blocks`) | Rust checks the editor and raw parser separately |

`page-error` and `request-error` are engine results. In the browser, both let the request go ahead.

## Browser check

Use a current browser built with the blocking package. The [test](../windows/test-blocking.mjs) offers only that package in a temporary copy, uses a disposable profile and serves the pages over loopback.

```powershell
cargo test --locked -p wayfinch-core --features blocking --test blocking_examples
node windows/test-browser.mjs target/optimized-kit/browser blocking
```

- Start with blocking off. Enable a list close to the 128 KiB limit and visit the first page immediately. Restart the same profile with a URL on the command line. Attach to that startup tab after navigation begins. Both pages must run the control script and keep the matching script off the server.
- Check [redirects, frames, beacons, link pings and fetches](../windows/test-redirects.mjs) with the feature on, in a private window and after disabling it. Hold a script response while turning blocking off, then redirect it to a previously blocked script.
- Start dedicated, shared and service workers on the first site, in a frame from the second site, and on the second site alone. The two loopback addresses have opposite domain rules. The embedded workers must follow the first site’s rules, then reverse their results when the second site is opened directly.
- Navigate away and back. Require a persisted `pageshow` event and check an allowed and a blocked fetch from the restored page. Check a matching and an unmatched `<link rel="prefetch">` as well.
- Check a top-level navigation, an opaque page with a sandbox policy, data and blob URLs, and the arrival of a WebSocket handshake. The local server declines the handshake.
- Record time to enable, page load time and 25 sequential fetches per condition. The median and 95th percentile include the browser and, for allowed fetches, the loopback response. They describe this run and do not isolate time spent in the rule engine.

Server logs cannot count checks that never reach the server. [The worker](../windows/browser/packages.cc) emits one `Wayfinch.RequestChecked` event immediately after each engine call when Chromium’s `disabled-by-default-network` category is enabled. Its only arguments are the fixed request type and numeric verdict. The test keeps only the matching events in memory, rejects a partial trace and checks the exact sequence. Two followed redirects must produce allow, allow, block. Repeating the first address with manual redirects must add just one allow. The browser does not enable tracing in ordinary use.

### Recorded run

Two runs on the [optimized Windows build](optimized-build.md#recorded-run) passed on January 1, 2027 (UTC) with a 124,176-byte list. The matching script never reached the server on the first page after enable or on restart. The followed and manual chains produced exactly four verdicts in the expected order. All three worker types followed the top-level site’s rules. Link prefetch, a real back/forward cache restore and disabling during a held redirect passed too.

| Timing in milliseconds | First run | Second run |
| --- | ---: | ---: |
| Enable through the feature page | 134.1 | 126.3 |
| First page after enable | 15.9 | 17.7 |
| Startup page after restart | 114.0 | 104.9 |
| Feature off, fetch median / p95 | 1.1 / 3.0 | 1.0 / 2.4 |
| Allowed fetch median / p95 | 1.4 / 1.8 | 1.3 / 1.6 |
| Blocked fetch median / p95 | 0.3 / 0.4 | 0.2 / 0.4 |

Page times run from navigation start through the load event. Process launch is outside that interval. Other tests were running on this machine. Use the [performance procedure](performance.md) for benchmark claims.

## Editor and exception check

`node windows/test-browser.mjs target/optimized-kit/browser rules` runs the [editor checks](../windows/test-rules.mjs) with synthetic regular and private tabs. It checks line selection, editing while active, exceptions on two different ports, restart, removal, stale documents, two editors and unreadable files. The test uses disposable copies of the browser and profile.

The request worker returns a decision and the source line from the same match. The local editor disables rule fusion to keep that position exact. Features displays the latest blocked request type and the corresponding line of the saved list across this profile’s regular tabs. The browser retains only one type and line number in memory. It clears them when the engine is replaced or stopped. Neither request addresses nor a browsing history are saved for this explanation.

## Wayfinch and Shields together

The [Shields check](../windows/test-shields.mjs) uses a disposable browser copy, profile and loopback sites. Supply both optional features. The first command exercises a restart. The second starts with an earlier build, then changes to the newer build with its matching feature files while both browsers are closed. Use builds with different core and feature hashes as in the [profile transition check](offline-features.md#use-a-profile-across-two-builds).

```powershell
node windows/test-browser.mjs target/newer/browser shields
node windows/test-browser.mjs target/newer/browser shields target/earlier/browser
```

Each page requests four scripts. One is a control, one is blocked by both filters, and two are blocked by one filter and expressly allowed by the other. The test compares the requests received by the server with the scripts that actually executed. It also checks the matched Wayfinch rule for the shared block.

| Test condition | Scripts that ran |
| --- | --- |
| Both filters active | Control only |
| Wayfinch site exception, private window or Wayfinch removed | Control and the script blocked only by Wayfinch |
| Shields disabled for this host | Control and the script blocked only by Shields |
| Other host while Shields is disabled for the first host | Control only |
| Both filters off | All four |

These results passed on January 1, 2027 with portable build 19 and across builds 17 and 19. The Wayfinch exception persisted and could be undone. Recall was enabled without recording and created no index or key. The fixture sets the host’s Shields preference while the browser is closed. It does not exercise the toolbar switch.

**Offline limitation.** The first launch keeps Brave’s default filter cache and disables background component updates. Wayfinch blocked its scripts. The script covered only by a Shields custom rule reached the server. With an empty profile and no catalog, the pinned engine’s `AdBlockComponentServiceManager` waits for the catalog before loading filter lists. Storing the custom rule alone did not activate it.

The remaining launches use `--disable-features=AdblockDATCache` in the test process to load local rules directly. They require a working Shields block before testing exceptions. This flag is confined to the test. The shipping configuration, component delivery, normal cache and installed upgrade still need separate checks.

## Not verified

- A separate check on the component build found speculation rules disabled by the browser preference. Chromium reported `PreloadingDisabled` for prerender and `PrefetchNotEligiblePreloadingDisabled` for speculation prefetch. Link prefetch still ran. No prerendered page was exercised.
- Exact worker partitioning across subdomains and ports, WebTransport, WebRTC and less common resource types need separate checks.
- D4 still needs an installed build with updated protection data, normal Shields caching and controls, a real upgrade and site compatibility checks.

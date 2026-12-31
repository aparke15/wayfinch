# Request blocking scope

This settles what Wayfinch’s own request rules cover in the Windows MVP and how they relate to Brave Shields. The [shared examples](../core/tests/fixtures/request-blocking.json) turn it into test cases. [Rust tests](../core/tests/blocking_examples.rs) pin the parts the filter already decides.

**Status.** Sections marked *Exists* describe the code today. Sections marked *To build* are decisions for later work. The Shields and worker details come from reading the Brave Core 1.104.24 source. No browser was run for this document.

## Decisions

1. **There is one enforcement point.** Every Wayfinch verdict comes from the [request hook](../windows/browser/filter.cc). Navigation handlers, page scripts, the network service and Shields’ custom filters never apply Wayfinch rules.
2. **A request loads only if Wayfinch and Shields both let it through.** Neither can overrule the other.
3. **A Wayfinch site exception switches off Wayfinch rules only.** If Shields blocks the request, it stays blocked. Likewise, turning Shields off for a site leaves Wayfinch rules on.
4. **Rules cover regular windows only.** Private and guest windows get no Wayfinch rules or exceptions. Shields follows its own settings there.
5. **A site exception covers one exact top-level origin**, meaning the scheme, host and port together. It overrides every Wayfinch rule, including `$important`.
6. **A rule list with a line we can’t honor doesn’t turn on.** The editor points to the line and the saved list stays as it was. *Recommended. Awaiting the owner’s decision.*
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

Don’t promise “blocks all connections to a host”. Say that rules cover requests pages make over HTTP and HTTPS, and name WebSockets and opening a page directly as exceptions. *Leaving those two unchecked in the MVP is a recommendation awaiting the owner’s decision.*

### Shared and service workers

These workers can serve several tabs, so the browser supplies the worker’s storage partition instead of a tab. In a first-party context that is the worker’s own origin. In a third-party context it is only the top-level *site*, such as `https://site.example` for a page on `https://www.site.example:8443`.

For the MVP, use the origin supplied and don’t guess a better one. An exception applies when it equals that origin. As a result, an exception for `https://www.site.example` can miss a worker embedded there, and one for `https://site.example` can cover a worker embedded on a subdomain. D2 should record what happens in practice.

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
| The saved list can’t be read | No rules apply and Features shows an error. Never replace the file with an empty list | *Error exists. Repair to build* |
| Saved exceptions can’t be read | Rules apply without exceptions and Features shows an error. Never overwrite the file | *To build* |

## Rule errors

*Exists.* The engine skips any line it can’t use and says nothing. A list made only of such lines still turns on and blocks nothing. Turning on is refused for an empty list, one over 128 KiB, or one that isn’t valid UTF-8 text without NUL characters.

*To build in D3.* Sort each line into one of three groups before turning on:

- **Accept.** The line is a network rule that can affect a checked request.
- **Ignore.** The line is blank, a comment starting with `!` or `# `, or an `[Adblock …]` header.
- **Refuse.** Anything else. Give the line number and a reason in plain words.

One refused line stops the whole list from turning on, so “on” always means that every rule shown is working. Nothing is saved, and the previous list and state stay as they were.

An engine update might refuse a line that used to work. In that case, start with the lines that are still accepted and show which one needs attention. Don’t turn off protection the person already has.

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
| `\|\|ads.example^$redirect=noopjs` | Refuse | We have no replacement. **The engine blocks the request today** |
| `\|\|` | Refuse | **The engine blocks everything today** |

The [examples file](../core/tests/fixtures/request-blocking.json) has the rest, each with a reason code. Refuse a rule when no checked type is left. `$all` is fine, because it still covers scripts, images and other checked types.

## Site exceptions

*Exists in the Rust and C interfaces.* The Windows browser doesn’t call them yet, so the only exception a person can make today is an allow rule in the list.

| Exception for `https://site.example` | Result |
| --- | --- |
| Any path on `https://site.example`, including port 443 and different letter case | Exempt |
| Requests from frames inside that page, whatever site they belong to | Exempt |
| `http://site.example`, `https://sub.site.example`, `https://site.example:8443` | Rules apply |
| `site.example` in a frame on another site | Rules apply. The top-level page decides |
| Another page requesting something from `site.example` | Rules apply |
| `file:`, `data:`, `about:` or browser pages, or an address with a user name | Can’t be added |

Shields settings cover a host on every scheme and port. A Wayfinch exception is narrower, so the two controls can differ on the same site. Show the full origin.

*To build in D3:*

- Add an exception only from a trusted browser control, using the origin the browser has committed for the tab. A web page can’t ask for one.
- Save exceptions per regular profile, separately from the rules. Keep them across restarts, turning blocking off and removing the feature, as the rule list is today.
- Apply a change from the next check without recompiling the list. Say that a reload is needed to see it.
- List every exception with a way to undo it, including while blocking is off.
- Offer nothing in private windows, and don’t show regular exceptions there.

## Shared examples

The [JSON file](../core/tests/fixtures/request-blocking.json) uses only reserved example names. A browser test has to map them to a local server.

| Section | Contents | Used by |
| --- | --- | --- |
| `requests` | One request, rules, exceptions and the exact verdict | Rust tests, D2, D3 |
| `redirects` | A chain with a verdict for each address | Rust tests, D2 |
| `shields` | Both verdicts, whether the request loads and who stopped it | D4. Rust checks the Wayfinch half |
| `rules` | Accept, ignore or refuse, a reason or hint code, and whether the engine blocks a sample request today (`blocks`) | D3. Rust checks `blocks` |

`page-error` and `request-error` are engine results. In the browser, both let the request go ahead.

## Native changes needed

None of these is made here. The first two matter to D2.

1. **Remove the fragment before checking.** An address can carry a `#fragment` that is never sent. An end-anchored rule such as `||ads.example/ad.js|` misses `ad.js#x`, so a page can dodge it. Pass the address without its fragment from `Request::Check` in `filter.cc`, or drop it in the core. A Rust test pins the gap and says what to change.
2. **Make verdicts countable in tests.** A server log shows that a blocked request never arrived. It can’t show that one address was checked twice. Add a trace event in `Profile::Check` with the type and verdict, off by default and without the address.
3. **Keep the full verdict.** `Blocking::Blocks` turns errors into “allow”, and the C interface returns 0 for both “allowed” and “site exception”. D3 needs block, allow, exception and error kept apart, plus the text of the rule that matched. The engine can supply that text if the list is compiled in its debug mode.
4. **Connect exceptions.** Load `wayfinch_block_exception` and call it on the request worker, so changes and checks stay in order.
5. **Add a rule check.** Expose the line-by-line verdicts through the core and call it before saving. The engine’s own line parser reports most errors. Invalid regular expressions, spaces, unsupported types and rules that match everything need extra checks.

## Not verified

- No browser build ran, so the table of checked requests and everything about Shields rests on source code. The existing [redirect test](../windows/test-redirects.mjs) covers scripts, frames, beacons, pings and fetches.
- Worker behavior, prefetched and prerendered pages, and pages restored from the back/forward cache need D2.
- The installed combination of Wayfinch and Shields, on and off, needs D4.

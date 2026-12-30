# Browser security checks

The shared Rust library makes decisions on facts supplied by the browser process. All code is under development. No native browser, renderer isolation, credential storage, script runtime or network transport ships here. Use synthetic data and arrange an independent review before handling real secrets.

## Trust boundary

The browser process must identify the actual sender before dispatch. It provides the committed security origin, host-owned profile and tab identifiers, top-level navigation token, process, frame, document token, private mode and isolated world. Drop requests with no identifiable sender. Never construct this identity from page fields. Document tokens must be unique across live frames and outstanding requests. Replace them on every document change, including same-address reloads.

`Origin::from_serialized` accepts only a canonical serialized HTTP(S) tuple origin such as `https://login.example`. The engine represents a sandboxed opaque origin by absence, even if the address bar shows a familiar site. A URL is useful for narrowing script scope, but it cannot supply a missing security origin.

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

## What is proven so far

| Area | Tested in this repository | Still needs a host or further review |
| --- | --- | --- |
| Identity and sign-ins | [Origin, navigation, consent, form and offer tests](../core/tests/vault.rs) | Browser IPC attribution, receiving-document guard, credential vault, clipboard history protection, pending-secret expiry and physical passkeys |
| Recall | [Capture, deletion, trails, trim and search](../core/tests/recall.rs), [unreadable files](../core/tests/encryption.rs) | OS-wrapped keys, crash recovery on each OS, isolated page extraction, retention UI and backups |
| Scripts | [File and library changes, scope, isolated worlds, grants and peers](../core/tests/scripts.rs) | Metadata parser, trusted install and update UI, persistence, script execution, network pinning and redirects in a real browser |
| Filtering | [Network-only rules, cancellations and per-origin exceptions](../core/tests/blocking.rs) | Authenticated list updates, first-request enforcement, browser cookie controls and dangerous-site warnings |
| Other privileged code | No extension or assistant bridge | Separate review for every permission, explicit confirmations and refusal tests before enabling any bridge |

Run `cargo test --workspace --locked`. Synthetic unit tests do not establish behavior against compromised renderers. Before distribution, repeat the refusal cases with real frames and scripts, review debugging and certificate overrides, test downloads and popups, and examine the actual signed installation and update path.

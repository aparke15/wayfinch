<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/06-Saffron/lockup-dark.svg">
    <img src="brand/06-Saffron/lockup.svg" width="355" alt="wayfinch">
  </picture>
</p>

# Wayfinch

Wayfinch is an open-source browser project. Its first goal is to help you find a page by what you remember reading, even if you closed the tab days ago. **Recall** will let you search page text locally, decide which sites to leave out, and forget a page or a whole site.

**Status · Phase 1, shared Rust core.** Development is underway. There is no browser release yet. Use synthetic data for development.

## Direction

- One Rust core for local search, blocking, saved sign-ins, user scripts, permissions and settings. Native hosts supply browser facts such as the committed origin and whether a window is private.
- Desktop and Android will build on Brave’s Chromium integration. The iPhone and iPad app will use WebKit.
- Local search starts off. Turning it on requires a review of the sites to exclude. Private windows and password pages are outside Recall.
- [Saffron](brand/06-Saffron) is the default appearance. Seven more [built-in palettes](docs/appearance.md) share the same finch and lowercase lettering.

See the [roadmap](docs/roadmap.md) for the development sequence and the remaining release checks.

## Try the core

Install stable Rust with Cargo, rustfmt and Clippy, plus a native C compiler and linker. On Windows the MSVC toolchain needs the Visual Studio C++ build tools and Windows SDK. Cargo fetches the pinned SQLite3 Multiple Ciphers source and compiles it locally with FTS5. No system SQLite installation, browser checkout or browsing profile is needed.

```sh
git clone https://github.com/aparke15/wayfinch.git
cd wayfinch
cargo test --workspace --locked
cargo run --locked --example recall
cargo run --locked --example recall -- "tolyse site:kitchen.example"
```

The example makes an encrypted temporary database, indexes three fictional pages, rejects an excluded page, closes the store and searches it again. The first query finds two pages containing **saffron**. The second finds **autolyse** from part of the word. The temporary key and database last for one run.

To try a profile preference, read a new profile, change it, then read it again.

```sh
cargo run --locked --example appearance -- target/demo
cargo run --locked --example appearance -- target/demo Fern dark
cargo run --locked --example appearance -- target/demo
```

## Development

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo build --workspace --release --locked
```

The [core](core/src) makes decisions without an engine. The [native interface](bindings/include/wayfinch.h) exposes appearance, network filtering and read-only Recall search. The Rust API also checks sign-in offers, fill destinations, script permissions and network destinations. See the [integration notes](docs/core.md) and [security checks](docs/security.md) for the host responsibilities and remaining work.

## License

Wayfinch source is available under the [Mozilla Public License 2.0](LICENSE). The wordmark uses outlines from Plus Jakarta Sans. Its [SIL Open Font License](brand/Plus%20Jakarta%20Sans%20licence.txt) is included.

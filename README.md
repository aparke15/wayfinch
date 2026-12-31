<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/06-Saffron/lockup-dark.svg">
    <img src="brand/06-Saffron/lockup.svg" width="355" alt="wayfinch">
  </picture>
</p>

# Wayfinch

Wayfinch is an open-source browser project. Start with a core browser and install only the features you want. One of those features is **Recall**, a local search for pages you remember reading, even if you closed the tab days ago.

**Status · Phase 2, Windows development build.** The [Windows browser](docs/windows.md) runs as `wayfinch.exe` with a separate [development profile](docs/windows.md#windows-profiles-and-shortcuts). It has [Quick setup](docs/windows.md#quick-setup-and-startup), regular and [private](docs/windows.md#private-windows) new tabs with independent search choices, horizontal or vertical tabs, a customizable address bar and toolbar, [site permissions and reporting controls](docs/windows.md#toolbar-and-settings), About and a feature manager. Request blocking and Recall come in separate offline packages. You can build an [offline installer](docs/distribution.md) for one Windows account. There is no public download or publisher-signed release yet. Use synthetic data for development.

With a staged development kit, run `.\windows\launch.cmd` and click the finch on the toolbar. Use `.\windows\launch.cmd settings` to open Settings directly or `.\windows\launch.cmd features` to manage optional packages. The app menu also has **Quick setup** for appearance and search, and **Wayfinch features**, where you can read what each package sees and keeps before installing it.

The [Windows distribution guide](docs/distribution.md) covers installing, changing shortcuts and the browser listing, updating from a file, going back, uninstalling, and building and testing the ZIP.

## Direction

- A [small core and optional features](docs/modules.md). Browsing, essential protections, trusted document identity, profile settings and feature management belong in the base. Each optional feature owns its dependencies, data and runtime.
- Native hosts supply browser facts such as the committed origin and whether a window is private. Installing a feature leaves it off. Each profile decides what to run.
- Desktop and Android build on Brave’s Chromium integration. The [Windows notes](docs/windows.md#how-much-is-brave) distinguish the current shell from the planned product. Brave Shields and [protection updates](docs/windows.md#startup-connections) work independently of Wayfinch’s optional request rules. The iPhone and iPad app will use WebKit.
- Turning on Recall enables local search. Recording requires a separate review of the sites to exclude each session. Private windows and detected password pages are outside Recall.
- [Saffron](brand/06-Saffron) is the default appearance. Seven more [built-in palettes](docs/appearance.md) share the same finch and lowercase lettering.

See the [roadmap](docs/roadmap.md) for the development sequence and the remaining release checks.

## Try the core

Install stable Rust with Cargo, rustfmt and Clippy, plus a native linker. On Windows use the Visual Studio C++ build tools and Windows SDK. The default build contains no optional features.

```sh
git clone https://github.com/aparke15/wayfinch.git
cd wayfinch
cargo test --workspace --locked
cargo build --workspace --release --locked
```

Try just Recall with a native C compiler. Cargo builds the pinned SQLite3 Multiple Ciphers source locally with FTS5. No system SQLite installation, browser checkout or browsing profile is needed.

```sh
cargo run --locked -p wayfinch-core --features recall --example recall
cargo run --locked -p wayfinch-core --features recall --example recall -- "tolyse site:kitchen.example"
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
cargo test --workspace --all-features --locked
cargo clippy --workspace --all-features --all-targets --locked -- -D warnings
```

The [core](core/src) makes decisions without an engine. The [native interface](bindings/include/wayfinch.h) exposes appearance and profile choices, with optional network filtering and Recall search. The Windows Recall package also supports reviewed recording and deletion. The Rust-only `vault` and `scripts` features check sign-in offers, fill destinations, script permissions and network destinations. See the [integration notes](docs/core.md) and [security checks](docs/security.md) for host responsibilities and remaining work.

## License

Wayfinch source is available under the [Mozilla Public License 2.0](LICENSE). The wordmark uses outlines from Plus Jakarta Sans. Its [SIL Open Font License](brand/Plus%20Jakarta%20Sans%20licence.txt) is included.

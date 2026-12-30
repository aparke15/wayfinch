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

## License

Wayfinch source is available under the [Mozilla Public License 2.0](LICENSE). The wordmark uses outlines from Plus Jakarta Sans. Its [SIL Open Font License](brand/Plus%20Jakarta%20Sans%20licence.txt) is included.

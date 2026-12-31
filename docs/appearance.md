# Appearance

New profiles start with **Saffron** and follow the operating system’s light or dark setting. A user can select a different palette and independently pin either light or dark mode. Each profile keeps its own choice.

In the [Windows build](windows.md), choose **Appearance** on a new tab or open **Settings** from the finch on the toolbar. The selection applies to New Tab, Settings and Features in every regular window of the profile. System mode follows changes between light and dark.

**Color the tabs and toolbar** is on by default. It extends the palette to the window frame, horizontal or vertical tabs, toolbar, address field, suggestions, bookmarks bar and browser menus, including toolbar button hover and pressed states and the keyboard focus ring on tabs. A short line marks the active tab. Groups and split views keep their native indicators. Websites that follow the browser’s light or dark preference can change with the window. Turn this switch off to leave window colors and the website preference to the browser while keeping the palette on Wayfinch pages.

Focus rings on toolbar buttons, security and warning colors, and the general colors of dialogs and form controls stay native. Wayfinch does not add its palette to websites. A few browser popups, such as the account menu and the saved password chooser, borrow some menu colors, so parts of them follow the palette too.

An explicit light or dark choice in the advanced browser settings takes priority for the window. Existing custom and managed themes keep their own colors, and private and guest windows never use the regular palette. The first window can briefly show Saffron while the profile loads. The [native colors](../windows/window_colors.py) come from the same artwork as the page palettes.

Windows contrast themes replace the palette with system colors, whether **Color the tabs and toolbar** is on or off. Wayfinch adjusts specific colors that could become unreadable, such as the address field, suggestions, bookmark text and separators. Private and guest windows keep their own frame and toolbar, and only their address field, suggestions and a few icons are adjusted. The [contrast checks](../windows/test-theme.mjs) use the browser’s forced high contrast mode and compare its color values. They do not measure rendered pixels or cover every Windows contrast theme.

The [private new tab](../windows/private_tab/index.html) always uses dark Iris with a crescent moon. Its tab icon uses Iris with the contrast appropriate for the tab background. The browser keeps its native private window colors, apart from the contrast adjustments above, and its indicator. Private tabs have no palette picker and never read the regular Wayfinch appearance.

The finch uses the profile palette and adapts to the actual toolbar background. A red dot and a spoken label indicate when Recall is recording. The Windows application icon stays Saffron.

The round eye, the wing stripe, and the angled tick over the lowercase **i** stay the same across palettes. The tick follows the beak’s angle and color. The lettering is outlined Plus Jakarta Sans at weight 675. Rendering the wordmark needs no font download.

| Palette | Light | Dark |
| --- | --- | --- |
| [Saffron](../brand/06-Saffron) | <img src="../brand/06-Saffron/new-tab.svg" width="210" alt="Saffron in light mode"> | <img src="../brand/06-Saffron/new-tab-dark.svg" width="210" alt="Saffron in dark mode"> |
| [Harbor](../brand/01-Harbor) | <img src="../brand/01-Harbor/new-tab.svg" width="210" alt="Harbor in light mode"> | <img src="../brand/01-Harbor/new-tab-dark.svg" width="210" alt="Harbor in dark mode"> |
| [Bluejay](../brand/02-Bluejay) | <img src="../brand/02-Bluejay/new-tab.svg" width="210" alt="Bluejay in light mode"> | <img src="../brand/02-Bluejay/new-tab-dark.svg" width="210" alt="Bluejay in dark mode"> |
| [Fern](../brand/03-Fern) | <img src="../brand/03-Fern/new-tab.svg" width="210" alt="Fern in light mode"> | <img src="../brand/03-Fern/new-tab-dark.svg" width="210" alt="Fern in dark mode"> |
| [Bramble](../brand/04-Bramble) | <img src="../brand/04-Bramble/new-tab.svg" width="210" alt="Bramble in light mode"> | <img src="../brand/04-Bramble/new-tab-dark.svg" width="210" alt="Bramble in dark mode"> |
| [Iris](../brand/05-Iris) | <img src="../brand/05-Iris/new-tab.svg" width="210" alt="Iris in light mode"> | <img src="../brand/05-Iris/new-tab-dark.svg" width="210" alt="Iris in dark mode"> |
| [Canyon](../brand/07-Canyon) | <img src="../brand/07-Canyon/new-tab.svg" width="210" alt="Canyon in light mode"> | <img src="../brand/07-Canyon/new-tab-dark.svg" width="210" alt="Canyon in dark mode"> |
| [Graphite](../brand/08-Graphite) | <img src="../brand/08-Graphite/new-tab.svg" width="210" alt="Graphite in light mode"> | <img src="../brand/08-Graphite/new-tab-dark.svg" width="210" alt="Graphite in dark mode"> |

[Colors.json](../brand/Colors.json) defines the six colors for each palette in both modes. Every folder contains a mark, wordmark, combined lockup, new-tab artwork, adaptive favicon and CSS variables. Folder numbers are part of the design kit. The palette name identifies the user’s choice.

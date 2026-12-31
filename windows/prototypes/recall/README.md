# Recall controls prototype

A working page with made-up data. It covers recording review, stopping, exclusions, retention, forgetting, clearing and removal. The shipped Features page doesn't use it. [Recall controls](../../../docs/recall-controls.md) has the state table, message text and host requirements.

Open [index.html](index.html) directly in a Chromium browser. The bar at the top starts from a chosen state, visits a page, stops from the app menu, restarts the browser or makes writes fail. Reloading resets everything.

| File | Role |
| --- | --- |
| [recall.js](recall.js), [index.html](index.html) and [recall.css](recall.css) | The proposed controls. They reuse the Features page styles. |
| [host.js](host.js) | An in-memory stand-in for the browser host, with a simplified rule matcher |
| [harness.js](harness.js) | The bar at the top and the connection between the two |

```powershell
node --test windows/prototypes/recall/host.test.mjs
node windows/prototypes/recall/check.mjs
```

The second command uses headless Edge or Chrome with a temporary profile. It operates the page with the keyboard, checks contrast in all eight palettes and saves screenshots under `target/recall-prototype`. Neither command tests the native browser.

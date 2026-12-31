// SPDX-License-Identifier: MPL-2.0
// Window theme checks for test-browser.mjs. `data` is a disposable user data
// directory that must not exist yet. Pages come from a loopback server.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {openPrivate, visitPrivate} from './test-private.mjs';

const darkMedia = 'matchMedia("(prefers-color-scheme: dark)").matches';
const settled = 'document.documentElement.hasAttribute("data-ready") && !!saved && !pending.length';
const explicitLight = 1;  // ThemeService::BrowserColorScheme::kLight

const palettes = ['Harbor', 'Bluejay', 'Fern', 'Bramble', 'Iris', 'Canyon', 'Graphite', 'Saffron'];

const readJSON = file => JSON.parse(fs.readFileSync(file, 'utf8'));

export async function checkSystemColors(browser, data) {
  assert.ok(!fs.existsSync(data), 'Contrast checks need a new profile');
  await browser(async (open, send) => {
    const page = await open();
    await page.wait(settled);
    const forced = 'matchMedia("(forced-colors: active)").matches';
    assert.equal(await page.js(forced), true, 'The browser must be using system colors');
    const dark = await page.js(darkMedia);
    const unavailable = 'saved.verticalTabs.unavailable && !saved.verticalTabs.editable && ' +
        'find("#verticalTabs-row").hidden && find("#verticalTabs").disabled';
    assert.equal(await page.js(unavailable), true);
    // Simulate a stale Settings tab offering a switch the window cannot use.
    // Even a real click must be refused by the host and restore the saved UI.
    await page.js('find("#verticalTabs-row").hidden = find("#verticalTabs").disabled = false');
    await page.press('label:has(#verticalTabs)');
    await page.wait('!pending.length && !!find("#message").textContent');
    assert.equal(await page.js(unavailable + ' && !saved.verticalTabs.value'), true);
    for (const mode of ['light', 'dark']) {
      await page.press('label:has(#mode-' + mode + ')');
      await page.wait('saved.appearance.mode === ' + JSON.stringify(mode) + ' && !pending.length');
      assert.equal(await page.js(forced), true);
      assert.equal(await page.js(darkMedia), dark, 'Window colors must continue to follow the system');
      // The SVG retains its original ink even when the page is recolored.
      const backing = await page.js('getComputedStyle(find("#lockup")).backgroundColor');
      assert.match(backing, /^rgb\(\d+, \d+, \d+\)$/, 'The wordmark needs an opaque backing');
      const channels = backing.match(/\d+/g).map(Number);
      assert.ok(channels.every(value => (value < 128) === (mode === 'dark')), mode + ' wordmark on ' + backing);
    }
    // Bookmark labels once took the selected tab's text color, which can equal
    // the bar's background. They must match the readable toolbar text instead.
    const probe = await open('chrome://bookmarks/');
    const colors = await probe.js(nativeColors([...namesIn(regularContrast), 'frame-active',
      'bookmark-bar-foreground', 'bookmark-bar-background', 'toolbar', 'toolbar-text']));
    assert.equal(colors['bookmark-bar-background'], colors.toolbar);
    const ratio = contrast(colors['bookmark-bar-foreground'], colors['bookmark-bar-background']);
    assert.ok(ratio >= 4.5, 'Bookmark text contrast with system colors is ' + ratio.toFixed(2));
    assert.equal(colors['bookmark-bar-foreground'], colors['toolbar-text']);

    // Private windows keep their own dark surfaces, so system text chosen for a
    // light window can vanish there. The downloads page opens in a private tab
    // and may load the window colors under its normal content policy.
    const home = await open('chrome://newtab/');
    const tab = await openPrivate(open, send, home);
    await visitPrivate(tab, 'chrome://downloads/');
    const {targetInfos} = await send('Target.getTargets');
    const contextOf = page => targetInfos.find(t => t.targetId === page.targetId).browserContextId;
    assert.notEqual(contextOf(tab), contextOf(probe), 'The downloads page must stay in the private window');
    assert.equal(await tab.js(forced), true, 'The private window must be using system colors');
    const hidden = await tab.js(nativeColors([...namesIn(privateContrast), 'frame-active', 'toolbar']));
    assert.deepEqual([...unreadable('Regular', colors, regularContrast),
      ...unreadable('Private', hidden, privateContrast)], [], 'Low contrast with system colors');
    assert.ok(contrast(hidden['frame-active'], hidden.toolbar) > 1, 'The private frame and toolbar must differ');
    for (const surface of ['frame-active', 'toolbar']) {
      assert.notEqual(hidden[surface], colors[surface], 'Private windows need their own ' + surface);
    }
  }, 'settings', data, ['--force-high-contrast', '--disable-vertical-tabs']);
  console.log('Windows contrast mode, regular separators and suggestions, bookmark and private window text and refusal of an unavailable tab setting passed');
}

export async function checkTheme(browser, data) {
  assert.ok(!fs.existsSync(data), 'Theme checks need a new profile');
  const preferences = path.join(data, 'Default', 'Preferences');
  const appearance = path.join(data, 'Default', 'Wayfinch', 'appearance.json');
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Cache-Control', 'no-store');
    res.end('<!doctype html><link rel="icon" href="data:,"><title>Theme</title>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  try {
    await browser((open, send) => checkModes(open, send, url), 'settings', data);
    assert.equal(readJSON(appearance).appearance.mode, 'dark');
    await browser(open => checkMenus(open, url), 'settings', data);
    assert.equal(readJSON(appearance).appearance.mode, 'dark');

    // The browser has exited, so its preferences can be edited safely.
    const prefs = readJSON(preferences);
    assert.ok(!prefs.browser?.theme?.color_scheme2, 'Wayfinch must not write the browser color scheme');
    prefs.browser ??= {};
    prefs.browser.theme ??= {};
    prefs.browser.theme.color_scheme2 = explicitLight;
    // Otherwise Brave may replace the choice with its older setting.
    prefs.brave ??= {};
    prefs.brave.dark_mode_migrated = true;
    fs.writeFileSync(preferences, JSON.stringify(prefs));

    await browser((open, send) => checkExplicitLight(open, send, url), 'settings', data);
    assert.equal(readJSON(preferences).browser?.theme?.color_scheme2, explicitLight,
        'The explicit browser color scheme must survive');
    assert.equal(readJSON(appearance).appearance.mode, 'dark', 'The Wayfinch mode must survive');

    const system = readJSON(preferences);
    system.browser.theme.color_scheme2 = 0;  // Follow the desktop.
    system.brave.darker_mode = true;
    fs.writeFileSync(preferences, JSON.stringify(system));
    await browser((open, send) => checkDarker(open, send, url), 'settings', data,
        ['--force-dark-mode', '--enable-features=ThemeChangeOptimization']);
    assert.equal(readJSON(preferences).brave.darker_mode, true, 'The Darker setting must survive');
  } finally {
    server.close();
    server.closeAllConnections();
  }
  console.log('Window modes, menu and bookmark colors, new windows, an explicit browser color scheme and Darker mode passed');
}

async function show(send, page) {
  await send('Target.activateTarget', {targetId: page.targetId});
  await page.wait('!document.hidden');
}

const windowOf = async page => (await page.call('Browser.getWindowForTarget')).windowId;

// A dark desktop enables Darker before the Wayfinch override runs. It must
// return when the user goes back to System, without pinning the window dark.
async function checkDarker(open, send, url) {
  const page = await open();
  await page.wait(settled);
  assert.equal(await page.js(darkMedia), true);
  await page.press('label:has(#mode-light)');
  await page.wait('saved.appearance.mode === "light" && !pending.length');
  await page.wait('!' + darkMedia);
  const site = await open(url, undefined, true);
  await show(send, site);
  assert.equal(await site.js(darkMedia), false, 'A new window must also be light');
  await page.press('label:has(#mode-system)');
  await page.wait('saved.appearance.mode === "system" && !pending.length');
  await page.wait(darkMedia);
  await show(send, site);
  await site.wait(darkMedia);
}

// Checking both modes keeps the result independent of the desktop's own mode.
async function checkModes(open, send, url) {
  const settings = await open();
  await settings.wait(settled);
  const site = await open(url, undefined, true);
  assert.notEqual(await windowOf(site), await windowOf(settings), 'The site needs a second window');
  const systemDark = await site.js(darkMedia);
  for (const mode of ['light', 'dark']) {
    const matches = darkMedia + ' === ' + (mode === 'dark');
    await settings.press('label:has(#mode-' + mode + ')');
    await settings.wait('saved?.appearance.mode === ' + JSON.stringify(mode) + ' && !pending.length');
    await settings.wait(matches);
    await show(send, site);
    await site.wait(matches);
    // At least one of the two modes will differ from the system preference.
    if ((mode === 'dark') !== systemDark) {
      for (const enabled of [false, true]) {
        await settings.press('label:has(#windowColors)');
        await settings.wait('saved?.windowColors.value === ' + enabled + ' && !pending.length');
        assert.equal(await settings.js('document.documentElement.dataset.mode'), mode);
        await show(send, site);
        await site.wait(enabled ? matches : darkMedia + ' === ' + systemDark);
      }
    }
    // A window opened after the change must start with the same mode.
    const fresh = await open(url, undefined, true);
    const windows = [await windowOf(settings), await windowOf(site)];
    assert.ok(!windows.includes(await windowOf(fresh)), 'The fresh page needs its own window');
    await show(send, fresh);
    await fresh.wait(matches);
    await send('Target.closeTarget', {targetId: fresh.targetId});
  }
}

// Resolve colors through the window's own provider, as built-in pages do. A new
// address avoids a stylesheet from before the last change. When colors change,
// Chromium's updater removes the page's first colors.css link, even one that is
// still loading, and then neither load nor error fires. A blank frame keeps this
// link out of its reach and the page's own, possibly older, colors out of the
// result. The time limit is shorter than the DevTools one, to say what failed.
const nativeColors = names => `(async () => {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position: fixed; visibility: hidden';
  document.body.append(frame);
  let timer;
  try {
    const page = frame.contentDocument;
    const link = page.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'chrome://theme/colors.css?sets=ui,chrome&sample=' + performance.now();
    await new Promise((done, failed) => {
      link.onload = done;
      link.onerror = () => failed(new Error('The window colors did not load: ' + link.href));
      timer = setTimeout(() => failed(new Error('The window colors timed out' +
          (frame.isConnected && link.isConnected ? ': ' : ' after their link was removed: ') + link.href)), 10000);
      page.head.append(link);
    });
    const style = frame.contentWindow.getComputedStyle(page.documentElement);
    const colors = ${JSON.stringify(names)}.map(name => [name, style.getPropertyValue('--color-' + name).trim()]);
    const missing = colors.filter(([, color]) => !color).map(([name]) => name);
    if (missing.length) throw new Error('The window colors are missing ' + missing.join(', '));
    return Object.fromEntries(colors);
  } finally {
    clearTimeout(timer);
    frame.remove();
  }
})()`;

function luminance(color) {
  assert.match(color, /^#[0-9a-f]{6}ff$/i, 'Expected an opaque color');
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255)
      .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(first, second) {
  const [dark, light] = [luminance(first), luminance(second)].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

const namesIn = pairs => [...new Set(pairs.flatMap(([foreground, , surface]) => [foreground, surface]))];

// Report every weak pair at once rather than stopping at the first.
const unreadable = (label, colors, pairs) => pairs.flatMap(([foreground, minimum, surface]) => {
  const ratio = contrast(colors[foreground], colors[surface]);
  return ratio >= minimum ? [] : `${label}: ${foreground} on ${surface} is ${ratio.toFixed(2)}, not ${minimum}`;
});

// Checked with system colors, in the same form as the menu list below. These are
// the window's color values, not rendered pixels. The action icon color is also
// used for the missing archive status, but its badge is not checked here.
const regularContrast = [
  ['bookmark-bar-separator-chrome-refresh', 3, 'bookmark-bar-background'],
  ['toolbar-extension-separator-enabled', 3, 'toolbar'],
  ['toolbar-content-area-separator', 3, 'toolbar'],
  ['omnibox-action-icon', 3, 'location-bar-background'],
  ['omnibox-text', 4.5, 'omnibox-results-background'],
  ['omnibox-text', 4.5, 'omnibox-results-background-hovered'],
  ['omnibox-results-text-dimmed', 4.5, 'omnibox-results-background-hovered'],
  ['omnibox-results-url', 4.5, 'omnibox-results-background-hovered'],
  ['omnibox-results-text-selected', 4.5, 'omnibox-results-background-selected'],
  ['omnibox-results-url-selected', 4.5, 'omnibox-results-background-selected'],
  // A hovered row must still stand out from its neighbors.
  ['omnibox-results-background-hovered', 1.25, 'omnibox-results-background'],
];
const privateContrast = [
  ['omnibox-text', 4.5, 'location-bar-background'],
  ['omnibox-text', 4.5, 'location-bar-background-hovered'],
  ['omnibox-text-dimmed', 4.5, 'location-bar-background'],
  ['omnibox-action-icon', 3, 'location-bar-background'],
  ['omnibox-selection-foreground', 4.5, 'omnibox-selection-background'],
  ['omnibox-text', 4.5, 'omnibox-results-background'],
  ['omnibox-text', 4.5, 'omnibox-results-background-hovered'],
  ['omnibox-results-text-dimmed', 4.5, 'omnibox-results-background'],
  ['omnibox-results-text-dimmed', 4.5, 'omnibox-results-background-hovered'],
  ['omnibox-results-url', 4.5, 'omnibox-results-background'],
  ['omnibox-results-url', 4.5, 'omnibox-results-background-hovered'],
  ['omnibox-results-icon', 3, 'omnibox-results-background-hovered'],
  ['omnibox-results-starter-pack-icon', 3, 'omnibox-results-background-hovered'],
  ['omnibox-results-background-hovered', 1.25, 'omnibox-results-background'],
  ['omnibox-results-text-selected', 4.5, 'omnibox-results-background-selected'],
  ['omnibox-results-text-dimmed-selected', 4.5, 'omnibox-results-background-selected'],
  ['omnibox-results-url-selected', 4.5, 'omnibox-results-background-selected'],
  ['bookmark-bar-foreground', 4.5, 'bookmark-bar-background'],
  ['bookmark-folder-icon', 3, 'bookmark-bar-background'],
];

// Each foreground, its minimum ratio and the surface it is drawn on.
const menuContrast = [
  ['menu-item-foreground', 4.5, 'menu-background'],
  ['menu-item-foreground-secondary', 4.5, 'menu-background'],
  ['menu-item-foreground-selected', 4.5, 'menu-item-background-selected'],
  ['menu-item-foreground-highlighted', 4.5, 'menu-item-background-highlighted'],
  ['menu-item-foreground-disabled', 3, 'menu-background'],
  ['menu-icon', 3, 'menu-background'],
  ['menu-item-foreground', 4.5, 'app-menu-profile-row-background'],
  ['menu-item-foreground', 4.5, 'app-menu-profile-row-chip-background'],
  ['menu-item-foreground-selected', 4.5, 'app-menu-profile-row-chip-hovered'],
  ['menu-item-foreground-selected', 4.5, 'app-menu-row-background-hovered'],
  ['menu-item-foreground', 4.5, 'app-menu-upgrade-row-background'],
  ['menu-item-foreground-selected', 4.5, 'menu-button-background-selected'],
  ['menu-item-background-selected', 1.25, 'menu-background'],
  ['bookmark-bar-foreground', 4.5, 'bookmark-bar-background'],
  ['bookmark-favicon', 4.5, 'bookmark-bar-background'],
  ['bookmark-bar-separator-chrome-refresh', 1.35, 'bookmark-bar-background'],
  ['tab-focus-ring-active', 3, 'tab-background-active-frame-active'],
  ['tab-focus-ring-inactive', 3, 'tab-background-inactive-frame-active'],
];
// Dialogs, form controls and page popups must not follow the palette.
const shared = ['primary-background', 'primary-foreground', 'dialog-background', 'dialog-foreground',
  'button-background-prominent', 'focusable-border-focused', 'dropdown-background',
  'dropdown-background-selected', 'textfield-background', 'alert-high-severity'];

async function checkMenus(open, url) {
  const settings = await open();
  await settings.wait(settled);
  const probe = await open('chrome://bookmarks/', undefined, true);
  await probe.wait('document.readyState === "complete"');
  const site = await open(url, undefined, true);
  const names = [...new Set([...menuContrast.flatMap(([a, , b]) => [a, b]), 'toolbar-ink-drop-hover', ...shared])];
  const read = () => probe.js(nativeColors(names));
  // Another window may receive the change shortly after Settings saves it.
  const until = async matches => {
    for (let i = 0; i < 50; ++i) {
      const colors = await read();
      if (matches(colors['menu-background'])) return colors;
      await new Promise(done => setTimeout(done, 100));
    }
    assert.fail('The menu colors did not change');
  };
  const changed = previous => until(color => color !== previous['menu-background']);
  const isDark = color => luminance(color) < 0.18;
  const setMode = async dark => {
    const mode = dark ? 'dark' : 'light';
    await settings.press('label:has(#mode-' + mode + ')');
    await settings.wait('saved.appearance.mode === ' + JSON.stringify(mode) + ' && !pending.length');
    return until(color => isDark(color) === dark);
  };
  const setWindowColors = async enabled => {
    await settings.press('label:has(#windowColors)');
    await settings.wait('saved.windowColors.value === ' + enabled + ' && !pending.length');
  };
  const systemColors = () => site.js(`(() => {
    const probe = document.body.appendChild(document.createElement('i'));
    const colors = ['Canvas', 'CanvasText', 'Menu', 'MenuText', 'Highlight', 'ButtonFace', 'GrayText'].map(name => {
      probe.style.color = name;
      return getComputedStyle(probe).color;
    });
    probe.remove();
    return colors;
  })()`);

  let colors;
  const seen = new Set();
  for (const mode of ['light', 'dark']) {
    colors = await setMode(mode === 'dark');
    for (const palette of palettes) {
      await settings.press('label:has(#palette-' + palette.toLowerCase() + ')');
      await settings.wait('saved.appearance.palette === ' + JSON.stringify(palette) + ' && !pending.length');
      colors = await changed(colors);
      seen.add(colors['menu-background']);
      for (const [foreground, minimum, surface] of menuContrast) {
        const ratio = contrast(colors[foreground], colors[surface]);
        assert.ok(ratio >= minimum, `${palette} ${mode}: ${foreground} on ${surface} is ${ratio.toFixed(2)}`);
      }
      assert.match(colors['toolbar-ink-drop-hover'], /^#[0-9a-f]{6}1a$/i, 'A hover tint must not cover its label');
    }
  }
  assert.equal(seen.size, palettes.length * 2, 'Every palette and mode needs its own menu');

  // With the switch off, the window follows the desktop's mode. Pin the same
  // mode before comparing the palette with those native colors.
  await setWindowColors(false);
  const native = await changed(colors);
  const nativeDark = isDark(native['menu-background']);
  await site.wait(darkMedia + ' === ' + nativeDark);
  const website = await systemColors();
  await setWindowColors(true);
  await changed(native);
  colors = await setMode(nativeDark);
  await site.wait(darkMedia + ' === ' + nativeDark);
  for (const name of shared) assert.equal(colors[name], native[name], name + ' must keep its native color');
  assert.deepEqual(await systemColors(), website, 'Websites must not see the palette');
  await setMode(true);
}

async function checkExplicitLight(open, send, url) {
  const settings = await open();
  await settings.wait(settled);
  // The toolbar asked for the appearance before this page loaded, and the
  // profile worker answers in order. One more reply lets its theme settle, so
  // Light here cannot just mean that the saved dark mode has yet to arrive.
  assert.equal(await settings.js(`new Promise(done => {
    const receive = window.wayfinchSettings;
    window.wayfinchSettings = state => {
      window.wayfinchSettings = receive;
      receive(state);
      done(state.appearance.mode);
    };
    chrome.send('wayfinchSettings');
  })`), 'dark');
  // This window starts after the profile has cached the dark choice.
  const site = await open(url, undefined, true);
  assert.notEqual(await windowOf(site), await windowOf(settings), 'The site needs a second window');
  for (const page of [site, settings]) {
    await show(send, page);
    assert.equal(await page.js(darkMedia), false, 'An explicit browser Light must win');
  }
  await settings.wait(settled);
  assert.deepEqual(await settings.js(`({
    mode: document.documentElement.dataset.mode,
    scheme: getComputedStyle(document.documentElement).colorScheme,
    darkLockup: find('#lockup').src.endsWith('/lockup-dark.svg'),
  })`), {mode: 'dark', scheme: 'dark', darkLockup: true}, 'The Wayfinch page must stay dark');
}

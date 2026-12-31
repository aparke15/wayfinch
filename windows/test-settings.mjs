// SPDX-License-Identifier: MPL-2.0
// Settings checks for test-browser.mjs. `data` is a disposable user data
// directory that must not exist yet. Every page used here is internal.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const address = 'chrome://wayfinch-settings/';
const toggles = ['windowColors', 'home', 'bookmarkButton', 'wideAddress', 'verticalTabs', 'tabSearch',
  'fullUrls', 'featuresButton', 'sidebarButton', 'askDownload', 'searchSuggestions'];
const keyboardToggles = ['windowColors', 'home', 'verticalTabs', 'fullUrls'];
const selects = ['bookmarks', 'sidebar', 'startup'];
const preferences = [...toggles, ...selects];
const settled = 'location.host === "wayfinch-settings" && document.readyState === "complete" && ' +
    'document.documentElement.hasAttribute("data-ready")';
// Chromium's own names and startup numbers, read back through its settings page.
// It does not know Wayfinch's own windowColors and featuresButton.
const upstream = {
  home: 'browser.show_home_button',
  bookmarkButton: 'brave.show_bookmarks_button',
  wideAddress: 'brave.location_bar_is_wide',
  verticalTabs: 'brave.tabs.vertical_tabs_enabled',
  tabSearch: 'tab_search.pinned_to_tabstrip',
  fullUrls: 'omnibox.prevent_url_elisions',
  bookmarks: 'bookmark_bar.visibility_state',
  sidebar: 'brave.sidebar.sidebar_show_option',
  sidebarButton: 'brave.show_side_panel_button',
  searchSuggestions: 'search.suggest_enabled',
  askDownload: 'download.prompt_for_download',
  startup: 'session.restore_on_startup',
};
const startupNumbers = {restore: 1, newtab: 5};
const bookmarkNumbers = {always: 0, newtab: 1, never: 2};
const sidebarNumbers = {always: 0, hover: 1, never: 3};
const input = id => 'document.querySelector("#' + id + '")';
const label = id => ':is(label:has(#' + id + '), label[for="' + id + '"])';

// A same-tab navigation can destroy the context while an expression runs.
async function arrive(page, expression) {
  for (let attempt = 0;; ++attempt) {
    try {
      return await page.wait(expression);
    } catch (error) {
      const interrupted = !error.message.startsWith(expression) &&
          /context|navigated|documentElement|innerText/i.test(error.message);
      if (!interrupted || attempt === 10) throw error;
    }
  }
}

async function show(send, page) {
  await send('Target.activateTarget', {targetId: page.targetId});
  await page.wait('!document.hidden');
}

async function openSettings(open, send, newWindow) {
  const page = await open('brave://wayfinch-settings/', undefined, newWindow);
  await show(send, page);
  await page.wait(settled);
  assert.equal(await page.js('location.href'), address);
  assert.equal(await page.js('document.title'), 'Settings');
  return page;
}

// Ask the host, rather than trust a choice the page may show before saving it.
function read(page) {
  return page.js(`new Promise(done => {
    const receive = window.wayfinchSettings;
    window.wayfinchSettings = state => {
      window.wayfinchSettings = receive;
      receive(state);
      done(state);
    };
    chrome.send('wayfinchSettings');
  })`);
}

async function saved(page, matches, name) {
  let state;
  for (let i = 0; i < 100; i++) {
    state = await read(page);
    if (matches(state)) {
      assert.ok(!state.error, name + ': ' + state.error);
      return state;
    }
    await delay(50);
  }
  assert.fail(name + ' was not saved: ' + JSON.stringify(state));
}

const choices = state => ({
  palette: state.appearance.palette,
  mode: state.appearance.mode,
  ...Object.fromEntries(preferences.map(id => [id, state[id].value])),
});

// The controls must agree with the host, including which can be edited.
async function checkControls(page, state) {
  for (const id of toggles) {
    await page.wait(input(id) + '.checked === ' + state[id].value);
  }
  for (const id of selects) {
    await page.wait(input(id) + '.value === ' + JSON.stringify(state[id].value));
  }
  for (const id of preferences) {
    await page.wait(input(id) + '.matches(":disabled") === ' + !state[id].editable);
  }
  assert.equal(await page.js(input('verticalTabs') + '.checkVisibility()'), !state.verticalTabs.unavailable,
      'Vertical tabs must be offered only where they are supported');
  const {palette, mode} = state.appearance;
  await page.wait(input('palette-' + palette.toLowerCase()) + '.checked');
  await page.wait(input('mode-' + mode) + '.checked');
  assert.deepEqual(await page.js('(({palette, mode}) => ({palette, mode}))(document.documentElement.dataset)'),
      {palette, mode});
}

async function key(page, name, code, text, modifiers = 0) {
  for (const type of [text ? 'keyDown' : 'rawKeyDown', 'keyUp']) {
    await page.call('Input.dispatchKeyEvent', {
      type, key: name, code: name === ' ' ? 'Space' : name, modifiers,
      windowsVirtualKeyCode: code, nativeVirtualKeyCode: code,
      ...(text && type === 'keyDown' ? {text} : {}),
    });
  }
}

async function focus(send, page, selector) {
  await show(send, page);
  const target = 'document.querySelector(' + JSON.stringify(selector) + ')';
  await page.wait('!' + target + '.matches(":disabled")');
  assert.ok(await page.js('(el => (el.focus(), document.activeElement === el))(' + target + ')'),
      selector + ' must take focus');
}

async function resize(page, width) {
  await page.call('Emulation.setDeviceMetricsOverride',
      {width, height: 920, deviceScaleFactor: 1, mobile: false});
  await page.wait('innerWidth === ' + width);
}

async function checkNarrow(page) {
  // Cover each arrangement of the section links, on both sides of its breakpoint.
  for (const width of [761, 760, 661, 660, 380, 320]) {
    await resize(page, width);
    assert.deepEqual(await page.js(`(links => links.filter((link, i) => {
      const {left, right} = link.getBoundingClientRect();
      const next = links[i + 1]?.getBoundingClientRect();
      return left < 0 || right > document.documentElement.clientWidth + 0.5 ||
          link.scrollWidth > link.clientWidth ||
          next && next.top === link.getBoundingClientRect().top && next.left < right;
    }).map(link => link.textContent))([...document.querySelectorAll('nav a')])`), [],
        'Section links do not fit at ' + width);
    const rows = await page.js(
        'new Set([...document.querySelectorAll("nav a")].map(link => link.offsetTop)).size');
    assert.equal(rows, width > 760 ? 6 : width > 660 ? 1 : 2, 'Section link rows at ' + width);
  }
  const [content, visible] = await page.js(
      '[document.documentElement.scrollWidth, document.documentElement.clientWidth]');
  assert.ok(content <= visible, 'Settings overflows: ' + content + ' > ' + visible);
  // A styled input may be tiny or transparent, so measure its label.
  assert.deepEqual(await page.js(`[...document.querySelectorAll('input, select, button')].filter(el => {
    if (!el.checkVisibility()) return false;
    const {left, right, width, height} = (el.labels?.[0] ?? el).getBoundingClientRect();
    return left < 0 || right > innerWidth + 0.5 || !width || !height;
  }).map(el => el.id || el.outerHTML)`), [], 'Controls outside a narrow window');
}

async function checkKeyboard(send, page, state) {
  await show(send, page);
  assert.deepEqual(await page.js(`[...document.querySelectorAll('input, select, button')].filter(el => {
    const by = (el.getAttribute('aria-labelledby') ?? '').split(/\\s+/).filter(Boolean)
        .map(id => document.getElementById(id)?.textContent ?? '');
    const names = [el.getAttribute('aria-label') ?? '', ...by, ...[...(el.labels ?? [])].map(l => l.textContent),
      el.matches('button') ? el.textContent : ''];
    return el.checkVisibility() && !names.some(name => name.trim());
  }).map(el => el.id || el.outerHTML)`), [], 'Controls without an accessible name');

  // Tab stops at the checked radio in each group.
  const missing = new Set([...preferences.filter(id => !state[id].unavailable),
    ...['camera', 'microphone', 'location', 'notifications', 'localNetwork', 'loopback']
        .filter(id => state[id]?.editable),
    'palette-' + state.appearance.palette.toLowerCase(),
    'mode-' + state.appearance.mode, 'open:features', 'open:search', 'open:components', 'privateSearchEngine']);
  if (state.build.credits) missing.add('open:credits');
  if (state.build.installed) missing.add('open:maintenance');
  if (state.build.registered) missing.add('open:defaultApps');
  for (let i = 0; i < 60 && missing.size; i++) {
    await key(page, 'Tab', 9);
    missing.delete(await page.js(`(el => el?.dataset.open ? 'open:' + el.dataset.open : el?.id ?? '')
        (document.activeElement)`));
  }
  assert.deepEqual([...missing], [], 'Controls that Tab did not reach');

  // The sticky navigation must not cover focus when moving up the page.
  for (const width of [661, 660, 320]) {
    await resize(page, width);
    await focus(send, page, state.build.credits ? '#credits' : '#advanced');
    let reached = false;
    for (let i = 0; i < 60; ++i) {
      await key(page, 'Tab', 9, undefined, 8);
      const {id, visible} = await page.js(`(() => {
        const el = document.activeElement;
        const box = (el.type === 'radio' ? el.labels[0] : el).getBoundingClientRect();
        const rail = document.querySelector('#rail').getBoundingClientRect();
        return {id: el.id || el.dataset.open, visible: box.top >= rail.bottom && box.bottom <= innerHeight};
      })()`);
      assert.ok(visible, id + ' hidden while tabbing backward at ' + width);
      if (id === 'palette-' + state.appearance.palette.toLowerCase()) {
        reached = true;
        break;
      }
    }
    assert.ok(reached, 'Shift+Tab must reach Appearance at ' + width);
  }
}

async function checkGesture(send, page, before) {
  await show(send, page);
  assert.equal(await page.js('navigator.userActivation.isActive'), false,
      'This check needs a page without a recent gesture');
  for (const id of toggles) {
    await page.js('chrome.send("wayfinchSet", ' + JSON.stringify([id, !before[id].value]) + ')');
  }
  await page.js('chrome.send("wayfinchSet", ["bookmarks", "always"])');
  await page.js('chrome.send("wayfinchSet", ["sidebar", "never"])');
  await page.js('chrome.send("wayfinchSet", ["startup", "newtab"])');
  for (const name of ['features', 'search', 'privateSearch']) {
    await page.js('chrome.send("wayfinchOpen", ' + JSON.stringify([name]) + ')');
  }
  // Leave time for a wrongly accepted navigation to commit.
  await delay(500);
  assert.equal(await page.js('location.href'), address, 'Opening a page must require a user gesture');
  await read(page);
  const after = await read(page);
  assert.deepEqual(choices(after), choices(before), 'Saving must require a user gesture');
  await checkControls(page, after);
}

async function toggle(send, page, id, keyboard) {
  const value = !(await read(page))[id].value;
  if (keyboard) {
    await focus(send, page, '#' + id);
    await key(page, ' ', 32, ' ');
  } else {
    await page.wait('!' + input(id) + '.matches(":disabled")');
    await page.press(label(id));
  }
  await checkControls(page, await saved(page, state => state[id].value === value, id));
  return value;
}

async function choose(send, page, id, value) {
  // A closed select changes with the arrow keys, one option at a time.
  for (let i = 0; i < 4; i++) {
    const step = await page.js('(el => [...el.options].findIndex(option => option.value === ' +
        JSON.stringify(value) + ') - el.selectedIndex)(' + input(id) + ')');
    if (!step) break;
    await focus(send, page, '#' + id);
    await key(page, ...(step > 0 ? ['ArrowDown', 40] : ['ArrowUp', 38]));
    const shown = await page.js(input(id) + '.value');
    await saved(page, state => state[id].value === shown, id);
  }
  await checkControls(page, await saved(page, state => state[id].value === value, id));
}

async function checkUpstream(page, expected) {
  await page.wait('!!chrome.settingsPrivate');
  for (const [id, name] of Object.entries(upstream)) {
    const value = await page.js('new Promise(done => chrome.settingsPrivate.getPref(' +
        JSON.stringify(name) + ', pref => done(pref?.value)))');
    const values = {startup: startupNumbers, bookmarks: bookmarkNumbers, sidebar: sidebarNumbers};
    assert.equal(value, values[id]?.[expected[id]] ?? expected[id], name);
  }
}

export async function checkSettings(browser, data) {
  assert.ok(!fs.existsSync(data), 'Settings checks need a new profile');
  const profile = path.join(data, 'Default', 'Wayfinch');
  const appearance = () => JSON.parse(fs.readFileSync(path.join(profile, 'appearance.json'), 'utf8'));
  const checkModules = loaded => {
    assert.ok(!loaded('blocking') && !loaded('recall'), 'Settings must not load a module');
    for (const file of ['modules.json', 'blocking.txt', 'recall.db', 'recall.key']) {
      assert.ok(!fs.existsSync(path.join(profile, file)), 'Settings must not create ' + file);
    }
  };
  let expected;

  await browser(async (open, send, loaded) => {
    const page = await open();
    await page.wait(settled);
    assert.equal(await page.js('location.href'), address);
    const first = await read(page);
    assert.ok(!first.error, first.error);
    assert.equal(first.appearance.palette, 'Saffron');
    assert.equal(first.appearance.mode, 'system');
    assert.equal(first.windowColors.value, true, 'Window colors must be on in a new profile');
    for (const name of ['unreadable', 'blocking', 'recall', 'recording']) {
      assert.ok(!first.appearance[name], name + ' must be off in a new profile');
    }
    for (const id of preferences) {
      assert.equal(typeof first[id].value, toggles.includes(id) ? 'boolean' : 'string', id);
      assert.equal(first[id].editable || first[id].unavailable, true, id + ' must be editable without a policy');
    }
    assert.ok(['restore', 'newtab', 'custom'].includes(first.startup.value), first.startup.value);
    assert.ok(typeof first.searchName === 'string' && first.searchName.trim(), 'Missing search provider name');
    assert.ok((await page.js('document.body.innerText')).includes(first.searchName));
    await checkControls(page, first);
    // This must precede every real key press or click on the page.
    await checkGesture(send, page, first);
    assert.ok(!fs.existsSync(profile), 'Opening settings must not write to the profile');
    checkModules(loaded);

    await checkNarrow(page);
    await checkKeyboard(send, page, first);
    assert.deepEqual(choices(await read(page)), choices(first), 'Moving focus must not change a setting');
    const usable = toggles.filter(id => !first[id].unavailable);
    for (const id of usable) await toggle(send, page, id, keyboardToggles.includes(id));
    assert.equal(first.bookmarks.canHide, true);
    await choose(send, page, 'bookmarks', 'never');
    await choose(send, page, 'bookmarks', 'always');
    await choose(send, page, 'sidebar', 'hover');
    await choose(send, page, 'sidebar', first.sidebar.value === 'never' ? 'always' : 'never');
    await choose(send, page, 'startup', first.startup.value === 'restore' ? 'newtab' : 'restore');

    // Keep the second window's controls stale until it has made its own edit.
    // Both replies come from the host. Only their delivery to the UI is delayed.
    const second = await openSettings(open, send, true);
    await checkControls(second, await read(second));
    await second.wait('!pending.length && !readNext');
    await second.js(`{
      const receive = window.wayfinchSettings;
      window.held = [];
      window.wayfinchSettings = state => held.push(state);
      window.release = () => {
        window.wayfinchSettings = receive;
        held.splice(0).forEach(receive);
      };
    }`);
    await page.press(label('palette-fern'));
    await checkControls(page, await saved(page, state => state.appearance.palette === 'Fern', 'palette'));
    assert.deepEqual(appearance(), {version: 1, appearance: {palette: 'Fern', mode: 'system'}});
    await resize(page, 1140);

    await second.wait('held.some(state => state.appearance.palette === "Fern")');
    assert.equal(await second.js('document.documentElement.dataset.palette'), 'Saffron');
    await second.press(label('mode-dark'));
    await second.wait('held.some(state => state.appearance.mode === "dark")');
    await second.js('release()');
    await second.wait('!pending.length && !readNext');
    assert.equal(await second.js('document.documentElement.dataset.palette'), 'Fern');
    assert.equal(await second.js('find("#message").textContent'), '');
    await saved(second, state => state.appearance.mode === 'dark', 'mode');
    assert.deepEqual(appearance(), {version: 1, appearance: {palette: 'Fern', mode: 'dark'}});
    // Both windows are visible. The first must follow without being focused.
    const asking = await toggle(send, second, 'askDownload');
    assert.equal(await page.js('document.hidden'), false, 'The first window must stay visible');
    await page.wait('document.documentElement.dataset.mode === "dark" && ' +
        input('askDownload') + '.checked === ' + asking);
    await send('Target.closeTarget', {targetId: second.targetId});
    // Leave every setting different from its default for the restart check.
    await show(send, page);
    await toggle(send, page, 'askDownload');
    const state = await read(page);
    expected = choices(state);
    assert.deepEqual(expected, {
      palette: 'Fern', mode: 'dark',
      bookmarks: 'always',
      sidebar: first.sidebar.value === 'never' ? 'always' : 'never',
      ...Object.fromEntries(toggles.map(id => [id, usable.includes(id) ? !first[id].value : first[id].value])),
      startup: first.startup.value === 'restore' ? 'newtab' : 'restore',
    });
    await checkControls(page, state);

    // The same page object follows each step, so every page used this tab.
    await page.press('[data-open="features"]');
    const features = 'location.host === "wayfinch" && document.readyState === "complete" && ' +
        'typeof busy !== "undefined" && !busy';
    await arrive(page, features);
    await page.press('#settings');
    await arrive(page, settled);
    await checkControls(page, await read(page));
    await page.call('Page.navigate', {url: 'chrome://newtab/'});
    await arrive(page, 'location.host === "newtab" && document.readyState === "complete" && ' +
        'document.documentElement.hasAttribute("data-ready")');
    await page.press('#settings');
    await arrive(page, settled);
    await checkControls(page, await read(page));
    // Watch the upstream page as it initializes its preference observers.
    // Lean builds omit Web Discovery and must not try to read its pref.
    await page.call('Runtime.enable');
    await focus(send, page, '[data-open="search"]');
    await key(page, 'Enter', 13, '\r');
    await arrive(page, 'location.host === "settings" && document.readyState === "complete"');
    assert.match(await page.js('location.href'), /^chrome:\/\/settings\/(search|searchEngines)$/);
    await page.wait('!!document.querySelector("settings-ui")?.shadowRoot');
    await checkUpstream(page, expected);

    const {browserContextId} = await send('Target.createBrowserContext');
    try {
      const hidden = await open(address, browserContextId);
      assert.equal(await hidden.js('typeof wayfinchSettings'), 'undefined');
      assert.equal(await hidden.js('document.querySelector("#home, #startup, [data-open]")'), null);
      assert.notEqual(await hidden.js('document.title'), 'Settings');
    } finally {
      await send('Target.disposeBrowserContext', {browserContextId});
    }
    checkModules(loaded);
  }, 'settings', data);

  await browser(async (open, send, loaded) => {
    // Session restore may bring back tabs, so open a page of our own.
    const page = await openSettings(open, send);
    const state = await read(page);
    assert.ok(!state.error, state.error);
    assert.deepEqual(choices(state), expected, 'Settings must survive a restart');
    await checkControls(page, state);
    assert.deepEqual(appearance(), {version: 1, appearance: {palette: 'Fern', mode: 'dark'}});
    checkModules(loaded);
  }, false, data);
  console.log('Settings, gestures, keyboard, narrow layout, two windows, secondary off-the-record context and restart passed');
}

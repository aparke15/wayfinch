// SPDX-License-Identifier: MPL-2.0
// Native tab and address checks for test-browser.mjs. `data` is a disposable
// user data directory that must not exist yet. Pages come from a loopback server.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';

// test-tabs.ps1 finds the window and its tabs by these titles.
const titles = {
  '/garden': 'Field notes garden',
  '/orchard': 'Field notes orchard',
};

export async function checkTabs(browser, nativeCommand, data) {
  assert.ok(!fs.existsSync(data), 'Tab checks need a new profile');
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Cache-Control', 'no-store');
    res.end('<!doctype html><link rel="icon" href="data:,"><title>' +
        (titles[req.url] ?? 'Unexpected page') + '</title><a href="/orchard" target="_blank">Orchard</a>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port;
  try {
    await browser((open, send, loaded, pid) => checkWindow(open, send, pid, nativeCommand, host), false, data);
    await browser((open, send, loaded, pid) => checkWindow(open, send, pid, nativeCommand, host, true),
        false, data + '-private', ['--incognito']);
  } finally {
    server.close();
    server.closeAllConnections();
  }
  console.log('Native tabs, titles, address editing, page identity, private toolbar, narrow window, palette and tab setting changes passed');
}

async function checkWindow(open, send, pid, nativeCommand, host, privateWindow = false) {
  const command = name => nativeCommand(pid, name, 'test-tabs.ps1');

  // Native views update after the page does, so retry the whole snapshot.
  async function native(check) {
    for (let attempt = 0;; attempt++) {
      const state = command('State');
      try {
        check(state);
        return state;
      } catch (error) {
        if (attempt === 9) {
          error.message += '\nNative state: ' + JSON.stringify(state);
          throw error;
        }
      }
      await delay(100);
    }
  }

  // Chromium may add a status, such as memory use, after the page title.
  function checkTab(state, title, address) {
    const selected = state.tabs.filter(tab => tab.selected);
    assert.equal(selected.length, 1, 'Exactly one native tab must be selected');
    assert.ok(selected[0].name.startsWith(title), 'Expected the native tab ' + title);
    assert.ok(selected[0].layout.visible, 'The selected native tab must be visible');
    // Chromium normally hides the scheme until the field is being edited.
    assert.equal(state.address.value.replace(/^http:\/\//, ''), address);
    assert.notEqual(state.address.identity, 'Wayfinch', 'A site must keep the native site information control');
    assert.ok(state.address.shields, 'Shields must remain available on a website');
    checkField(state);
  }

  function checkField({toolbar, address}) {
    assert.ok(address.editable, 'The address field must be editable');
    assert.ok(address.layout.visible, 'The address field must be visible');
    assert.ok(address.layout.width >= 80, 'The address field is too narrow to use');
    // One pixel covers rounding when the display is scaled.
    for (const [inside, outside] of [['left', 'right'], ['top', 'bottom']]) {
      assert.ok(address.layout[inside] >= toolbar[inside] - 1, 'The address field is clipped: ' + inside);
      assert.ok(address.layout[outside] <= toolbar[outside] + 1, 'The address field is clipped: ' + outside);
    }
  }

  async function select(name, page, other, title, path, check) {
    command('Select' + name);
    await page.wait('!document.hidden');
    await other.wait('document.hidden');
    return native(state => {
      checkTab(state, title, host + path);
      check?.(state);
    });
  }

  // Target.createTarget can open a new window in headless mode. Open tabs
  // through the existing window and attach to the actual targets instead.
  async function attach(url) {
    for (let i = 0; i < 100; ++i) {
      const {targetInfos} = await send('Target.getTargets');
      const tab = targetInfos.find(t => t.type === 'page' && t.url === url);
      if (tab) return open(undefined, undefined, undefined, tab.targetId);
      await delay(50);
    }
    assert.fail('Missing tab ' + url);
  }
  const home = await open();
  if (privateWindow) await home.wait('!!document.querySelector("#about")');
  const gardenURL = 'http://' + host + '/garden';
  await home.call('Page.navigate', {url: gardenURL});
  const garden = await attach(gardenURL);
  await garden.press('a');
  const orchard = await attach('http://' + host + '/orchard');
  assert.equal(await garden.js('document.title'), titles['/garden']);
  assert.equal(await orchard.js('document.title'), titles['/orchard']);
  const {windowId} = await garden.call('Browser.getWindowForTarget');
  assert.equal((await orchard.call('Browser.getWindowForTarget')).windowId, windowId,
      'Both test pages must share one window');
  const resize = width => send('Browser.setWindowBounds', {windowId, bounds: {width}});
  await resize(1200);

  if (privateWindow) {
    // Leave the garden tab in place so the native check can identify this
    // window while the other tab switches between a private start and a site.
    await orchard.call('Page.navigate', {url: 'chrome://newtab/'});
    await native(state => {
      assert.match(state.tabs.find(tab => tab.selected)?.name ?? '', /private/i);
      assert.equal(state.address.value, '');
      assert.equal(state.address.identity, '');
      assert.equal(state.address.shields, false);
      assert.equal(state.settings, false);
      checkField(state);
    });
    await orchard.call('Page.navigate', {url: 'http://' + host + '/orchard'});
    await native(state => {
      checkTab(state, titles['/orchard'], host + '/orchard');
      assert.equal(state.settings, false);
    });
    return;
  }

  await select('Garden', garden, orchard, titles['/garden'], '/garden');
  await select('Orchard', orchard, garden, titles['/orchard'], '/orchard');
  const wide = await select('Garden', garden, orchard, titles['/garden'], '/garden');

  // Same-document changes must reach the tab and the address field too.
  const updated = titles['/garden'] + ' updated';
  await garden.js('history.pushState(null, "", "/garden/bed"); document.title = ' + JSON.stringify(updated));
  await native(state => checkTab(state, updated, host + '/garden/bed'));

  // The browser may enforce a minimum above the requested width.
  await resize(360);
  await native(state => {
    assert.ok(state.toolbar.width < wide.toolbar.width * 0.75, 'The native window must become narrow');
    checkTab(state, updated, host + '/garden/bed');
  });
  await select('Orchard', orchard, garden, titles['/orchard'], '/orchard');
  await resize(1200);
  await native(state => {
    assert.ok(Math.abs(state.toolbar.width - wide.toolbar.width) <= 2, 'The native window must widen again');
    checkTab(state, titles['/orchard'], host + '/orchard');
  });

  // Change the appearance through the real controls, in the same window.
  nativeCommand(pid, 'ToolbarSettings');
  const settings = await attach('chrome://wayfinch-settings/');
  await settings.wait('document.documentElement.hasAttribute("data-ready")');
  assert.equal((await settings.call('Browser.getWindowForTarget')).windowId, windowId);
  await send('Target.activateTarget', {targetId: settings.targetId});
  await settings.wait('!document.hidden');
  const testTabs = [updated, titles['/orchard']];
  const checkTestTabs = state => {
    for (const title of testTabs) {
      assert.equal(state.tabs.filter(tab => tab.name.startsWith(title)).length, 1, 'Expected one tab named ' + title);
    }
    checkField(state);
  };
  const {tabs: {length: count}} = await native(state => {
    checkTestTabs(state);
    assert.equal(state.address.identity, 'Wayfinch');
    assert.equal(state.address.shields, false);
    assert.match(state.address.value, /^brave:\/\/wayfinch-settings\/?$/);
  });
  for (const [control, key, value] of [
    ['palette-fern', 'palette', 'Fern'],
    ['mode-dark', 'mode', 'dark'],
    ['palette-iris', 'palette', 'Iris'],
    ['mode-light', 'mode', 'light'],
  ]) {
    await settings.press('label:has(#' + control + ')');
    await settings.wait('saved?.appearance.' + key + ' === ' + JSON.stringify(value) + ' && !pending.length');
    await native(state => {
      checkTestTabs(state);
      assert.equal(state.tabs.length, count, 'Changing the appearance must keep every tab');
    });
  }

  // Compare the native window with all of the saved switches, so a change to
  // one cannot quietly undo another.
  const switches = ['wideAddress', 'fullUrls', 'tabSearch', 'verticalTabs'];
  const readSwitches = () => settings.js('Object.fromEntries(' + JSON.stringify(switches) +
      '.map(id => [id, saved[id].value]))');
  const checkSwitches = (state, expected) => {
    checkTestTabs(state);
    assert.equal(state.tabs.length, count, 'Changing a tab setting must keep every tab');
    assert.equal(state.address.value, (expected.fullUrls ? 'http://' : '') + host + '/garden/bed');
    assert.equal(state.tabSearch, expected.tabSearch, 'Tab search button visibility');
    const [first, second] = testTabs.map(title => state.tabs.find(tab => tab.name.startsWith(title)).layout);
    assert.ok(first.visible && second.visible, 'Both test tabs must be visible');
    // Neighbouring horizontal tabs may overlap slightly, but share a row.
    if (expected.verticalTabs) {
      assert.ok(second.top >= first.bottom - 1, 'Vertical tabs must be stacked');
      assert.ok(Math.abs(second.left - first.left) <= 1, 'Vertical tabs must share a left edge');
    } else {
      assert.ok(Math.abs(second.top - first.top) <= 1, 'Horizontal tabs must share a row');
      assert.ok(second.left > first.left + first.width / 2, 'Horizontal tabs must be side by side');
    }
  };
  // A reload would lose these marks.
  for (const page of [garden, orchard]) await page.js('window.kept = true');
  const baseline = await select('Garden', garden, orchard, updated, '/garden/bed');
  const original = await readSwitches();
  checkSwitches(baseline, original);
  const width = baseline.address.layout.width;
  for (const id of switches) {
    if (await settings.js('saved.' + id + '.unavailable === true')) {
      assert.equal(id, 'verticalTabs', 'Only vertical tabs may be unavailable');
      console.log('Skipped native vertical tabs: unavailable in this window');
      continue;
    }
    for (const value of [!original[id], original[id]]) {
      await settings.press('label:has(#' + id + ')');
      await settings.wait('saved.' + id + '.value === ' + value + ' && !pending.length');
      const expected = await readSwitches();
      assert.deepEqual(expected, {...original, [id]: value}, 'Only ' + id + ' may change');
      await select('Garden', garden, orchard, updated, '/garden/bed', state => {
        checkSwitches(state, expected);
        if (id === 'wideAddress') {
          const difference = state.address.layout.width - width;
          if (value === original[id]) assert.ok(Math.abs(difference) <= 2, 'The previous width must return');
          else assert.ok(value ? difference > 20 : difference < -20, 'The address bar must resize');
        }
      });
    }
  }
  await select('Orchard', orchard, garden, titles['/orchard'], '/orchard');
  assert.equal(await garden.js('document.title'), updated, 'The test page must not reload');
  for (const page of [garden, orchard]) {
    assert.equal(await page.js('window.kept'), true, 'Changing a tab setting must not reload a page');
  }

  // The label is about the committed document. Neither a site, another
  // internal page nor text still being edited may claim that identity.
  await send('Target.activateTarget', {targetId: settings.targetId});
  await settings.wait('!document.hidden');
  await settings.js('location.hash = "appearance"');
  await native(({address}) => {
    assert.equal(address.identity, 'Wayfinch');
    assert.equal(address.shields, false);
    assert.equal(address.value, 'brave://wayfinch-settings/#appearance');
  });
  for (const [url, value, identity, shields] of [
    ['chrome://newtab/', '', '', false],
    ['chrome://settings/search', 'brave://settings/search', 'Brave', true],
    ['chrome://wayfinch-settings/?other', 'brave://wayfinch-settings/?other', 'Brave', true],
    ['view-source:chrome://wayfinch/', 'view-source:chrome://wayfinch', undefined, true],
    ['chrome://wayfinch/', 'brave://wayfinch', 'Wayfinch', false],
  ]) {
    await settings.call('Page.navigate', {url});
    await native(({address}) => {
      assert.equal(address.value, value);
      if (identity === undefined) assert.notEqual(address.identity, 'Wayfinch');
      else assert.equal(address.identity, identity);
      assert.equal(address.shields, shields, 'Shields visibility on ' + url);
    });
  }
  command('EditAddress');
  await native(({address}) => {
    assert.equal(address.value, 'garden.example.invalid/wayfinch');
    assert.equal(address.identity, '', 'The product label must go away during an edit');
  });
  assert.equal(await settings.js('location.href'), 'chrome://wayfinch/', 'Editing must not navigate');
}

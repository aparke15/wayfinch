// SPDX-License-Identifier: MPL-2.0
// Privacy and layout defaults for test-browser.mjs. `data` is a disposable
// directory that must not exist yet. Each scenario uses its own profile.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const regional = 'brave.enable_search_suggestions_by_default';
// Report only these preferences. The internal pages and files hold many more.
const defaults = {
  local: {
    'brave.p3a.enabled': false,
    'brave.stats.reporting_enabled': false,
  },
  profile: {
    'search.suggest_enabled': false,
    'brave.sidebar.sidebar_show_option': 3,
    'brave.show_side_panel_button': false,
    'bookmark_bar.visibility_state': 1,
  },
};
const stores = {
  local: {url: 'chrome://local-state/', file: 'Local State'},
  profile: {url: 'chrome://prefs-internals/', file: path.join('Default', 'Preferences')},
};
const sidebars = {0: 'always', 1: 'hover', 3: 'never'};
const bookmarks = {0: 'always', 1: 'newtab', 2: 'never'};

// `seed` stands in for choices saved by an earlier installation.
const scenarios = {
  fresh: {local: {}, profile: {}},
  'opted-in': {
    local: {'brave.p3a.enabled': true, 'brave.stats.reporting_enabled': true},
    profile: {
      'search.suggest_enabled': true,
      'brave.sidebar.sidebar_show_option': 0,
      'brave.show_side_panel_button': true,
      'bookmark_bar.visibility_state': 0,
    },
  },
  // Upstream turns suggestions on by default when it finds the regional flag.
  // Explicit false must also stay an explicit choice.
  regional: {
    local: {[regional]: true, 'brave.p3a.enabled': false, 'brave.stats.reporting_enabled': false},
    profile: {
      'brave.sidebar.sidebar_show_option': 1,
      'brave.show_side_panel_button': true,
      'bookmark_bar.visibility_state': 2,
    },
  },
};

const lookup = (tree, name) => name.split('.').reduce((node, part) => node?.[part], tree);

function writeSeed(data, seed) {
  for (const [store, {file}] of Object.entries(stores)) {
    if (!Object.keys(seed[store]).length) continue;
    const tree = {};
    for (const [name, value] of Object.entries(seed[store])) {
      const parts = name.split('.');
      const last = parts.pop();
      parts.reduce((node, part) => node[part] ??= {}, tree)[last] = value;
    }
    const target = path.join(data, file);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, JSON.stringify(tree));
  }
}

// page.wait() prints the page when it fails, which here would be every
// preference. Poll separately and return only the requested entries.
async function readEffective(open, url, names) {
  const page = await open(url);
  for (let i = 0; i < 160; i++) {
    const found = await page.js(`(() => {
      const lookup = ${lookup};
      let prefs;
      try { prefs = JSON.parse(document.body.innerText); } catch { return null; }
      return ${JSON.stringify(names)}.map(name => {
        const pref = lookup(prefs, name);
        return [name, {value: pref?.value, source: pref?.metadata?.[0]}];
      });
    })()`);
    if (found) return Object.fromEntries(found);
    await delay(50);
  }
  assert.fail(url + ' did not show its preferences');
}

async function checkLaunch(browser, data, seed) {
  await browser(async (open, send, loaded) => {
    const effective = {};
    for (const [store, {url}] of Object.entries(stores)) {
      const expected = {...defaults[store], ...seed[store]};
      const names = Object.keys(expected);
      const actual = await readEffective(open, url, names);
      assert.deepEqual(actual, Object.fromEntries(names.map(name => [name, {
        value: expected[name],
        source: Object.hasOwn(seed[store], name) ? 'user_controlled' : 'default',
      }])));
      Object.assign(effective, expected);
    }

    const page = await open('chrome://wayfinch-settings/');
    await send('Target.activateTarget', {targetId: page.targetId});
    await page.wait('!document.hidden && document.documentElement.hasAttribute("data-ready") && !!saved');
    const analytics = effective['brave.p3a.enabled'];
    const usage = effective['brave.stats.reporting_enabled'];
    assert.deepEqual(await page.js('saved.reporting'), {analytics, usage});
    assert.equal(await page.js('document.querySelector("#reporting").innerText'),
        'All profiles · Brave product analytics ' + (analytics ? 'on' : 'off') +
        ' · Usage reporting ' + (usage ? 'on' : 'off'));
    assert.deepEqual(await page.js(`Object.fromEntries(
        ['searchSuggestions', 'sidebar', 'sidebarButton', 'bookmarks'].map(id => [id, saved[id].value]))`), {
      searchSuggestions: effective['search.suggest_enabled'],
      sidebar: sidebars[effective['brave.sidebar.sidebar_show_option']],
      sidebarButton: effective['brave.show_side_panel_button'],
      bookmarks: bookmarks[effective['bookmark_bar.visibility_state']],
    });
    assert.ok(!loaded('blocking') && !loaded('recall'), 'Defaults must not load a module');
  }, false, data);

  // The browser has exited, so its files are complete.
  for (const [store, {file}] of Object.entries(stores)) {
    const saved = JSON.parse(fs.readFileSync(path.join(data, file), 'utf8'));
    for (const name of Object.keys({...defaults[store], ...seed[store]})) {
      assert.equal(lookup(saved, name), seed[store][name], name + ' in ' + file);
    }
  }
  assert.ok(!fs.existsSync(path.join(data, 'Default', 'Wayfinch')), 'Defaults must not create Wayfinch data');
}

async function checkReporting(browser, data) {
  // Start with an earlier opt-in and turn both choices off through the
  // engine's controls. Both Wayfinch actions must disappear in real time.
  writeSeed(data, {local: scenarios['opted-in'].local, profile: {}});
  await browser(async open => {
    const page = await open();
    await page.wait('document.documentElement.hasAttribute("data-ready") && !!saved.reporting');
    assert.deepEqual(await page.js('saved.reporting'), {analytics: true, usage: true});
    const advanced = await open('chrome://settings/privacy', undefined, true);
    await advanced.js(`window.collection = function findCollection(root = document) {
      const panel = root.querySelector('settings-brave-data-collection-subpage');
      if (panel) return panel.shadowRoot;
      for (const item of root.querySelectorAll('*')) {
        if (!item.shadowRoot) continue;
        const found = findCollection(item.shadowRoot);
        if (found) return found;
      }
    }; void 0`);
    const expected = {analytics: true, usage: true};
    for (const [id, key] of [['p3aEnabled', 'analytics'], ['statsUsagePingEnabled', 'usage']]) {
      const control = 'collection()?.querySelector("#' + id + '")';
      await advanced.wait(control + '?.checked && !!' + control + '.shadowRoot?.querySelector("cr-toggle")');
      const point = await advanced.js(`(el => {
        el.scrollIntoView({block: 'center'});
        const {x, y, width, height} = el.getBoundingClientRect();
        return {x: x + width / 2, y: y + height / 2};
      })(${control}.shadowRoot.querySelector('cr-toggle'))`);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await advanced.call('Input.dispatchMouseEvent', {type, ...point, button: 'left', clickCount: 1});
      }
      await advanced.wait('!' + control + '.checked');
      await page.wait('!document.hidden && saved.reporting.' + key + ' === false');
      assert.equal(await page.js('document.querySelector("#stop-' + key + '").hidden'), true);
      expected[key] = false;
      assert.deepEqual(await page.js('saved.reporting'), expected);
    }
  }, 'settings', data);
}

async function checkOptOut(browser, data) {
  writeSeed(data, {local: scenarios['opted-in'].local, profile: {}});
  await browser(async (open, send) => {
    const page = await open();
    await page.wait('document.documentElement.hasAttribute("data-ready") && !!saved.reporting');
    // Without a trusted gesture even a more restrictive change is refused.
    await page.js('chrome.send("wayfinchSet", ["analytics", false])');
    await page.wait('!!saved.error');
    assert.deepEqual(await page.js('saved.reporting'), {analytics: true, usage: true});
    const second = await open('chrome://wayfinch-settings/', undefined, true);
    await second.wait('document.documentElement.hasAttribute("data-ready") && !!saved.reporting');
    await send('Target.activateTarget', {targetId: page.targetId});
    await page.call('Emulation.setDeviceMetricsOverride', {width: 320, height: 640, deviceScaleFactor: 1, mobile: false});
    assert.ok(await page.js('document.documentElement.scrollWidth <= innerWidth'));
    const expected = {analytics: true, usage: true};
    for (const key of Object.keys(expected)) {
      await page.press('#stop-' + key);
      expected[key] = false;
      for (const window of [page, second]) {
        await window.wait('!pending.length && saved.reporting.' + key + ' === false');
        assert.deepEqual(await window.js('saved.reporting'), expected);
        assert.equal(await window.js('document.querySelector("#stop-' + key + '").hidden'), true);
      }
      await page.wait('document.activeElement.id === "collection-title"');
      assert.equal(await page.js('document.querySelector("#message").textContent'), '');
    }
  }, 'settings', data);
  await checkLaunch(browser, data, {local: defaults.local, profile: {}});
}

export async function checkDefaults(browser, data) {
  assert.ok(!fs.existsSync(data), 'Default checks need a new directory');
  // Profiles are independent. Wait for every browser to exit before reporting
  // a failure, because the caller then deletes the directory.
  const results = await Promise.allSettled(Object.entries(scenarios).map(async ([name, seed]) => {
    const profile = path.join(data, name);
    writeSeed(profile, seed);
    for (const launch of ['first launch', 'restart']) {
      try {
        await checkLaunch(browser, profile, seed);
      } catch (error) {
        error.message = name + ', ' + launch + ': ' + error.message;
        throw error;
      }
    }
  }));
  const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join('\n'));
  await checkReporting(browser, path.join(data, 'reporting'));
  await checkOptOut(browser, path.join(data, 'opt-out'));
  console.log('Privacy defaults, live reporting controls, regional suggestions, earlier choices and restart passed');
}

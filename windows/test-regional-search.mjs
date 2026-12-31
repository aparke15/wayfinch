// SPDX-License-Identifier: MPL-2.0
// Regional search choice checks for test-browser.mjs. `data` is a disposable
// directory that must not exist yet. The harness must keep mapping every host
// except 127.0.0.1 to NOTFOUND.
//
// In a choice region the engine records a completed choice when its own
// Settings change the default. Wayfinch's pickers must neither create that
// record nor alter one that is already there. The region comes from a switch
// for these processes only, so the Windows region is left alone.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chooseInSetup} from './test-setup-search.mjs';

const country = code => ['--search-engine-choice-country=' + code];
// kBraveEnginesDE, in order. Review this list when the engine is updated.
const german = ['Brave', 'DuckDuckGo', 'Qwant', 'Google', 'Bing', 'Startpage', 'Ecosia'];
// The other reviewed lists. US uses kBraveEnginesDefault. The default in a new
// profile is a separate lookup, and only Japan's here is not Brave.
const regions = {
  US: {current: 'Brave', names: ['Brave', 'Google', 'DuckDuckGo', 'Qwant', 'Bing', 'Startpage', 'Ecosia']},
  FR: {current: 'Brave', names: ['Brave', 'Qwant', 'Google', 'DuckDuckGo', 'Bing', 'Startpage', 'Ecosia']},
  JP: {current: 'Yahoo! JAPAN',
    names: ['Yahoo! JAPAN', 'Brave', 'Google', 'DuckDuckGo', 'Qwant', 'Bing', 'Startpage']},
};
const fields = ['timestamp', 'version', 'program'];

const settingsReady = 'location.host === "wayfinch-settings" && document.readyState === "complete" && ' +
    'document.documentElement.hasAttribute("data-ready") && !pending.length && !readNext && ' +
    'saved.searchEngine?.editable === true';

// The engine's Settings nest their controls in shadow roots.
const deep = selector => `(function find(root) {
  const match = root.querySelector(${JSON.stringify(selector)});
  if (match) return match;
  for (const {shadowRoot} of root.querySelectorAll('*')) {
    const inner = shadowRoot && find(shadowRoot);
    if (inner) return inner;
  }
  return null;
})(document)`;

async function show(send, page, ready) {
  await send('Target.activateTarget', {targetId: page.targetId});
  await page.wait('!document.hidden && ' + ready);
}

const close = (send, page) => send('Target.closeTarget', {targetId: page.targetId});

// A real click on a control that has settled in place and is not covered.
async function pressDeep(page, selector) {
  let last;
  for (let i = 0; i < 200; i++) {
    const point = await page.js(`(() => {
      const el = ${deep(selector)};
      if (!el || el.disabled || !el.checkVisibility()) return null;
      el.scrollIntoView({block: 'center'});
      const {x, y, width, height} = el.getBoundingClientRect();
      const point = {x: x + width / 2, y: y + height / 2};
      let hit = document.elementFromPoint(point.x, point.y);
      for (let inner; hit?.shadowRoot && (inner = hit.shadowRoot.elementFromPoint(point.x, point.y)) &&
          inner !== hit;) hit = inner;
      for (; hit && hit !== el; hit = hit.assignedSlot ?? hit.parentNode ?? hit.host);
      return hit ? point : null;
    })()`);
    if (point && point.x === last?.x && point.y === last?.y) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.call('Input.dispatchMouseEvent', {type, ...point, button: 'left', clickCount: 1});
      }
      return;
    }
    last = point;
    await delay(50);
  }
  assert.fail('Could not press ' + selector);
}

// The region that the engine is really using, from its own diagnostics page.
async function checkRegion(open, send, code) {
  const page = await open('chrome://regional-capabilities-internals/');
  await page.wait('document.querySelectorAll("#data-table tr").length > 1');
  const region = await page.js('Object.fromEntries([...document.querySelectorAll("#data-table tr")].map(row => ' +
      '[row.querySelector("th").textContent, row.querySelector("td").textContent]))');
  await close(send, page);
  assert.equal(region['Active Country'], code, 'The test region must be in effect');
  if (code !== 'DE') return;
  // Outside this program nothing is recorded, so a missing record proves nothing.
  assert.equal(region['Active Program'], 'Waffle', 'The test needs a region with a choice program');
}

// Wayfinch's list as names and opaque IDs, which are the engine's own IDs.
async function readWayfinch(open, send) {
  const page = await open('chrome://wayfinch-settings/#browsing');
  await show(send, page, settingsReady);
  const {searchName, searchEngine} = await page.js('saved');
  await close(send, page);
  return {searchName, ...searchEngine};
}

async function openNative(open, send) {
  const page = await open('chrome://settings/search');
  await show(send, page, '!!' + deep('#openDialogButton') + '?.checkVisibility()');
  return page;
}

// The engine's own picker data, in its order.
async function readNative(open, send) {
  const page = await openNative(open, send);
  const engines = await page.js(`(async () => {
    const {sendWithPromise} = await import('chrome://resources/js/cr.js');
    const {primary} = await sendWithPromise('getDefaultSearchEnginePickerData');
    return primary.map(engine => ({value: engine.id, name: engine.name, current: engine.default}));
  })()`);
  await close(send, page);
  return engines;
}

// Choose in the engine's Settings, which is the path that may record a choice.
async function chooseNative(open, send, option) {
  const page = await openNative(open, send);
  await pressDeep(page, '#openDialogButton');
  await pressDeep(page, 'cr-radio-button[name="' + option.value + '"]');
  await page.wait(deep('cr-radio-button[name="' + option.value + '"]') + '.checked');
  await pressDeep(page, '#setAsDefaultButton');
  await page.wait('!' + deep('#setAsDefaultButton'));
  await close(send, page);
}

// Choose with real input under Settings, Browsing. A select has no page
// elements to click in its popup, so this uses the keyboard.
export const chooseInSettings = (open, send, pick) => choose(open, send, pick, 'searchEngine', 'search');
const choosePrivate = (open, send, pick) =>
  choose(open, send, pick, 'privateSearchEngine', 'private-search');

async function choose(open, send, pick, setting, id) {
  const page = await open('chrome://wayfinch-settings/#browsing');
  await show(send, page, settingsReady);
  const engine = await page.js('saved.' + setting);
  const option = pick(engine);
  assert.ok(option, 'Need another engine for ' + setting);
  const index = value => engine.options.findIndex(option => option.value === value);
  const steps = index(option.value) - index(engine.value);
  const [arrow, code] = steps > 0 ? ['ArrowDown', 40] : ['ArrowUp', 38];
  await page.js('document.querySelector("#' + setting + '").focus()');
  for (let i = 0; i < Math.abs(steps); i++) {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await page.call('Input.dispatchKeyEvent',
          {type, key: arrow, code: arrow, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code});
    }
  }
  await page.wait('document.querySelector("#' + setting + '").value === ' + JSON.stringify(option.value) +
      ' && !document.querySelector("#' + id + '-actions").hidden');
  await page.press('#apply-' + id);
  await page.wait(settingsReady + ' && saved.' + setting + '.value === ' + JSON.stringify(option.value));
  await close(send, page);
  return option;
}

// What each picker shows, in the form that readNative returns.
async function shownInSetup(open, send) {
  const page = await open('chrome://newtab/');
  await show(send, page, 'location.host === "newtab" && document.documentElement.hasAttribute("data-ready") && ' +
      'typeof awaiting !== "undefined" && awaiting === 0');
  // The startup tab may already have shown the welcome.
  if (!await page.js('document.querySelector("#welcome").checkVisibility()')) await page.press('#setup-button');
  await page.wait('document.querySelector("#welcome").checkVisibility()');
  await page.press('#welcome-search');
  await page.wait('document.querySelector("#search-choice").checkVisibility() && ' +
      '!!document.querySelector("input[name=engine]:checked")');
  const engines = await page.js(`[...document.querySelectorAll('input[name=engine]')].map(input => ({
    value: input.value, name: input.closest('label').querySelector('bdi').textContent, current: input.checked}))`);
  await page.press('#cancel-engine');
  await page.wait('!document.querySelector("#search-choice").checkVisibility()');
  await close(send, page);
  return engines;
}

async function shownInSettings(open, send) {
  const page = await open('chrome://wayfinch-settings/#browsing');
  await show(send, page, settingsReady);
  const engines = await page.js(`[...document.querySelector('#searchEngine').options].map(option =>
    ({value: option.value, name: option.textContent, current: option.selected}))`);
  await close(send, page);
  return engines;
}

const shown = new Map([[chooseInSetup, shownInSetup], [chooseInSettings, shownInSettings]]);

// Report only these entries. The files hold much more, so never print them.
function readSaved(userData) {
  const lookup = (tree, name) => name.split('.').reduce((node, part) => node?.[part], tree);
  const files = ['Preferences', 'Secure Preferences'].map(name => path.join(userData, 'Default', name))
      .filter(file => fs.existsSync(file)).map(file => JSON.parse(fs.readFileSync(file, 'utf8')));
  assert.ok(files.length, 'The browser must have saved its preferences');
  const only = name => {
    const values = files.map(tree => lookup(tree, name)).filter(value => value !== undefined);
    assert.ok(values.length < 2, name + ' must be saved in one file');
    return values[0];
  };
  return {
    engine: only('default_search_provider_data.template_url_data.short_name'),
    record: Object.fromEntries(fields.map(name =>
        [name, only('default_search_provider.choice_screen_completion_' + name)])),
  };
}

const shortcut = {name: 'Quarry notes', keyword: ':q', url: 'https://quarry.invalid/?q=%s'};

// Both of Wayfinch's lists, as Settings shows them.
async function readBoth(open, send) {
  const page = await open('chrome://wayfinch-settings/#browsing');
  await show(send, page, settingsReady + ' && saved.privateSearchEngine?.editable === true');
  const both = await page.js(`Object.fromEntries(['searchEngine', 'privateSearchEngine'].map(key =>
    [key, {value: saved[key].value, options: saved[key].options}]))`);
  await close(send, page);
  return {regular: both.searchEngine, private: both.privateSearchEngine};
}

const names = ({regular, private: other}) =>
  ({regular: regular.options.map(option => option.name), private: other.options.map(option => option.name)});

// Every engine that holds the keyword, listed or not.
async function readHolders(open, send) {
  const page = await openNative(open, send);
  const holders = await page.js(`(async () => {
    const {sendWithPromise} = await import('chrome://resources/js/cr.js');
    const lists = await sendWithPromise('getSearchEnginesList');
    return Object.values(lists).flat().filter(engine => engine.keyword === ${JSON.stringify(shortcut.keyword)})
        .map(engine => ({value: engine.id, name: engine.name, current: engine.default}));
  })()`);
  await close(send, page);
  return holders;
}

// Ask the host directly, from a real click, for an engine that the page does
// not offer. Setting the home switch to its own value shows the click is good.
async function checkRefused(open, send, value) {
  const page = await open('chrome://wayfinch-settings/#browsing');
  await show(send, page, settingsReady);
  const ask = async (key, choice) => {
    await page.wait(settingsReady);
    await page.js(`window.reply = undefined;
      document.addEventListener('click', () => {
        const receive = window.wayfinchSettings;
        window.wayfinchSettings = state => {
          window.wayfinchSettings = receive;
          receive(state);
          window.reply = {error: state.error ?? ''};
        };
        chrome.send('wayfinchSet', [${JSON.stringify(key)}, ${choice}]);
      }, {once: true}); undefined`);
    await page.press('h1');
    await page.wait('!!window.reply');
    return page.js('window.reply.error');
  };
  assert.equal(await ask('home', 'saved.home.value'), '', 'A real click must be able to save');
  for (const key of ['searchEngine', 'privateSearchEngine']) {
    assert.ok(await ask(key, JSON.stringify(value)), 'A shortcut must be refused as ' + key);
  }
  await close(send, page);
}

// Korea's list has no Qwant, so a site shortcut can take its keyword there and
// then meet Qwant in the German list. The shortcut is not a choice, so Qwant
// must stay in both of Wayfinch's lists and the shortcut must stay out.
async function checkKeywordConflict(launch, absent, pickers) {
  await launch('conflict', async (open, send) => {
    const page = await openNative(open, send);
    assert.equal(await page.js(`(async () => {
      const {sendWithPromise} = await import('chrome://resources/js/cr.js');
      const {name, keyword, url} = ${JSON.stringify(shortcut)};
      chrome.send('searchEngineEditStarted', [null]);
      const free = await sendWithPromise('validateSearchEngineInput', 'keyword', keyword);
      chrome.send('searchEngineEditCompleted', [name, keyword, url]);
      return free;
    })()`), true, 'The keyword must be free before the region changes');
    await close(send, page);
  }, 'KR');

  const isQwant = ({options}) => options.find(option => option.name === 'Qwant');
  // Each picker must show exactly this list before it chooses from it.
  const from = (expected, name) => ({options}) => {
    assert.deepEqual(options, expected, 'The picker must offer the expected engines');
    return options.find(option => option.name === name);
  };
  let custom;
  let qwant;
  const saved = await launch('conflict', async (open, send) => {
    const holders = await readHolders(open, send);
    assert.deepEqual(holders.map(engine => engine.name).sort(), [shortcut.name, 'Qwant'],
        'The two engines must share a keyword');
    custom = holders.find(engine => engine.name === shortcut.name);
    assert.equal(custom.current, false, 'The shortcut must not be the default');
    const engines = await readNative(open, send);
    assert.deepEqual(engines.map(engine => engine.name), german, 'The engine must still offer every regional engine');
    const before = await readBoth(open, send);
    assert.deepEqual(names(before), {regular: german, private: german},
        'A shortcut keyword must not change either list');
    const options = engines.map(({value, name}) => ({value, name}));
    assert.deepEqual([before.regular.options, before.private.options], [options, options],
        'Both lists must hold the regional engines themselves');

    await checkRefused(open, send, custom.value);
    assert.deepEqual(await readBoth(open, send), before, 'A refused shortcut must change nothing');

    // Private first. Each choice must leave the other list's selection alone.
    qwant = await choosePrivate(open, send, isQwant);
    assert.deepEqual(await readBoth(open, send),
        {regular: before.regular, private: {...before.private, value: qwant.value}});
    for (const [i, choose] of pickers.entries()) {
      if (i) await choose(open, send, from(options, 'Brave'));
      assert.deepEqual(await choose(open, send, from(options, 'Qwant')), qwant, choose.name);
    }
  });
  assert.deepEqual(saved, {engine: 'Qwant', record: absent}, 'Choosing Qwant must not record a completed choice');

  // As the default, the shortcut is a choice, and the engine then drops Qwant
  // as a duplicate. The private list keeps it as the saved private engine.
  await launch('conflict', async (open, send) => {
    const both = {value: qwant.value, options: (await readNative(open, send)).map(({value, name}) => ({value, name}))};
    assert.deepEqual(both.options.map(option => option.name), german);
    assert.deepEqual(await readBoth(open, send), {regular: both, private: both}, 'Both choices must survive a restart');

    for (const choose of pickers) {
      const page = await openNative(open, send);
      // 2 is kSearchEngineSettings, the only page that offers a custom engine.
      await page.js(`chrome.send('setDefaultSearchEngine', [${JSON.stringify(custom.value)}, 2, null])`);
      await close(send, page);
      const engines = await readNative(open, send);
      assert.equal(engines.find(engine => engine.current)?.value, custom.value, 'The shortcut must be the default');
      const offered = engines.map(({value, name}) => ({value, name}));
      assert.deepEqual(offered.map(option => option.name).sort(),
          [...german.filter(name => name !== 'Qwant'), shortcut.name].sort(),
          'The default shortcut must replace the engine that shares its keyword');
      assert.deepEqual(await readBoth(open, send), {
        regular: {value: custom.value, options: offered},
        private: {value: qwant.value, options: [...offered, qwant]},
      }, 'Only the private list may keep Qwant, last, while the shortcut is the default');

      // Leaving the shortcut puts Qwant back in its place in both lists.
      const other = await choose(open, send, from(offered, 'Brave'));
      assert.deepEqual(await readBoth(open, send), {regular: {...both, value: other.value}, private: both},
          'Qwant must return once the shortcut is no longer the default');
    }
  });
  console.log('A shortcut sharing a regional keyword was refused as a choice and left both search lists complete ' +
      'through ' + pickers.map(choose => choose.name).join(' and '));
}

// `pickers` lets a build without one of the surfaces check the other.
export async function checkRegionalSearch(browser, data, pickers = [chooseInSetup, chooseInSettings]) {
  assert.ok(!fs.existsSync(data), 'Regional search checks need a new directory');
  assert.ok(pickers.length, 'Regional search checks need a picker');
  fs.mkdirSync(data);

  async function launch(name, test, code = 'DE') {
    const userData = path.join(data, name);
    await browser(async (open, send) => {
      await checkRegion(open, send, code);
      await test(open, send);
    }, false, userData, country(code));
    return readSaved(userData);
  }

  // Each choice must survive a restart with the record as it was.
  async function chooseAndRestart(name, choose, record, used) {
    let chosen;
    const reason = ' after ' + choose.name;
    const saved = await launch(name, async (open, send) => {
      chosen = await choose(open, send, ({value, options}) =>
          options.find(option => option.value !== value && !used.has(option.value)));
    });
    used.add(chosen.value);
    assert.deepEqual(saved, {engine: chosen.name, record}, 'The choice must be the only change' + reason);
    const restarted = await launch(name, async (open, send) => {
      const {value, searchName} = await readWayfinch(open, send);
      assert.deepEqual({value, name: searchName}, chosen, 'The choice must survive a restart' + reason);
      assert.equal((await readNative(open, send)).find(engine => engine.current)?.value, chosen.value,
          'The engine must agree' + reason);
    });
    assert.deepEqual(restarted, saved, 'A restart must change nothing' + reason);
  }

  const absent = Object.fromEntries(fields.map(name => [name, undefined]));
  // Only look at these regions. DE covers choosing.
  for (const [code, {names, current}] of Object.entries(regions)) {
    const saved = await launch(code, async (open, send) => {
      const engines = await readNative(open, send);
      assert.deepEqual(engines.map(engine => engine.name), names, code + ' must offer its engines in order');
      assert.deepEqual(engines.filter(engine => engine.current).map(engine => engine.name), [current],
          code + ' must start with its own default');
      for (const choose of pickers) {
        assert.deepEqual(await shown.get(choose)(open, send), engines, code + ' must match in ' + choose.name);
      }
    }, code);
    assert.deepEqual(saved, {engine: undefined, record: absent}, 'Looking must not save anything in ' + code);
  }
  console.log('Regional search order and default passed for ' + Object.keys(regions).join(', '));

  // No record yet. Wayfinch must not create one.
  const used = new Set();
  const untouched = await launch('absent', async (open, send) => {
    const {value, options} = await readWayfinch(open, send);
    assert.deepEqual(options.map(option => option.name), german, 'The regional engines must be offered in order');
    assert.deepEqual(options.map(option => ({...option, current: option.value === value})),
        await readNative(open, send), 'Without a keyword conflict both pickers must offer the same engines');
    used.add(value);
  });
  assert.deepEqual(untouched, {engine: undefined, record: absent}, 'Looking must not save anything');
  for (const choose of pickers) await chooseAndRestart('absent', choose, absent, used);

  // The engine's Settings record a completed choice in this same region. That
  // shows the check above could have failed, and gives a genuine record to keep.
  const kept = new Set();
  let native;
  const before = Date.now();
  const {engine, record} = await launch('recorded', async (open, send) => {
    const engines = await readNative(open, send);
    native = engines.find(option => !option.current);
    for (const {value, current} of engines) if (current || value === native.value) kept.add(value);
    await chooseNative(open, send, native);
  });
  assert.equal(engine, native.name, 'The engine Settings must save their choice');
  assert.match(record.version ?? '', /^\d+(\.\d+){3}$/, 'The engine must record its version');
  assert.ok(Number.isInteger(record.program), 'The engine must record its program');
  // Whole seconds since 1601, saved as a string.
  const recorded = Number(record.timestamp) * 1000 - 11644473600000;
  assert.ok(recorded >= before - 1000 && recorded <= Date.now(), 'The record must be from this launch');
  // A renewal within the same second would look unchanged.
  await delay(Math.max(0, recorded + 2000 - Date.now()));
  for (const choose of pickers) await chooseAndRestart('recorded', choose, record, kept);
  await checkKeywordConflict(launch, absent, pickers);
  console.log('Regional search choice kept missing and existing completion records unchanged through ' +
      pickers.map(choose => choose.name).join(' and ') + ' and restart');
}

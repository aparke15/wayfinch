// SPDX-License-Identifier: MPL-2.0
// Search engine checks for test-browser.mjs. `data` is a disposable user data
// directory that must not exist yet. The harness must keep mapping every host
// except 127.0.0.1 to NOTFOUND, so no search leaves the machine.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';

const terms = 'paper lantern & moss \u00fc';
const select = 'document.querySelector("#searchEngine")';
const newTabReady = 'location.host === "newtab" && document.readyState === "complete" && ' +
    'document.documentElement.hasAttribute("data-ready") && typeof awaiting !== "undefined" && awaiting === 0';
// Providers load after the page does, so also wait for a usable list.
const settled = 'location.host === "wayfinch-settings" && document.readyState === "complete" && ' +
    'document.documentElement.hasAttribute("data-ready") && !pending.length && !readNext && ' +
    select + '?.matches(":enabled") && ' + select + '.options.length > 1';

// A same-tab navigation can destroy the context while an expression runs.
async function arrive(page, expression) {
  let last;
  for (let i = 0; i < 200; i++) {
    try {
      if (await page.js(expression)) return;
      last = undefined;
    } catch (error) {
      last = error;
    }
    await delay(50);
  }
  throw new Error(expression + ' was not reached', {cause: last});
}

async function show(send, page) {
  await send('Target.activateTarget', {targetId: page.targetId});
  await page.wait('!document.hidden && ' + settled);
}

// Resolve with the host's next reply, which the page still receives.
const reply = message => `new Promise(done => {
  const receive = window.wayfinchSettings;
  window.wayfinchSettings = state => {
    window.wayfinchSettings = receive;
    receive(state);
    done(state);
  };
  chrome.send(${message});
})`;
const set = (key, value) => reply('"wayfinchSet", ' + JSON.stringify([key, value]));
const read = page => page.js(reply('"wayfinchSettings"'));

// Send from a real click on the inert heading. The host uses up the activation
// with each message, so every attempt needs its own click.
async function setByClick(page, key, value) {
  await page.wait(settled);
  await page.js(`window.attempt = undefined;
    document.addEventListener('click', event => {
      const trusted = event.isTrusted && navigator.userActivation.isActive;
      ${set(key, value)}.then(state => { window.attempt = {trusted, state}; });
    }, {once: true});`);
  await page.press('h1');
  await page.wait('!!window.attempt');
  const {trusted, state} = await page.js('window.attempt');
  assert.ok(trusted, 'The click must carry a user gesture');
  return state;
}

// The control must show the host's own list and selection.
async function checkSelect(page, engine) {
  await page.wait(settled + ' && ' + select + '.value === ' + JSON.stringify(engine.value));
  assert.deepEqual(await page.js('[...' + select + '.options].map(({value, textContent}) => ' +
      '({value, name: textContent}))'), engine.options);
  const {name} = engine.options.find(option => option.value === engine.value);
  assert.equal(await page.js(select + '.selectedOptions[0].textContent'), name);
  assert.ok(await page.js(select + '.checkVisibility()'), 'The search engine must be visible');
}

function checkState(state) {
  const {value, editable, options} = state.searchEngine;
  assert.ok(!state.error, state.error);
  assert.equal(editable, true, 'The search engine must be editable without a policy');
  assert.ok(options.length > 1, 'Expected at least two search engines');
  assert.ok(options.every(option => typeof option.value === 'string' && option.value && option.name.trim()));
  assert.equal(new Set(options.map(option => option.value)).size, options.length, 'Values must be unique');
  assert.equal(options.find(option => option.value === value)?.name, state.searchName);
  return state;
}

// DNS isolation fails the search, but its history entry keeps the address.
export async function searchAddress(open, send) {
  const page = await open('chrome://newtab/');
  await send('Target.activateTarget', {targetId: page.targetId});
  await page.wait('!document.hidden && ' + newTabReady);
  await page.js('query.value = ' + JSON.stringify(terms) + '; query.dispatchEvent(new Event("input"))');
  await page.press('#go');
  await arrive(page, 'location.protocol === "chrome-error:"');
  const {currentIndex, entries} = await page.call('Page.getNavigationHistory');
  const url = new URL(entries[currentIndex].url);
  assert.equal(url.protocol, 'https:', url.href);
  assert.ok([...url.searchParams.values()].includes(terms), url.href);
  await send('Target.closeTarget', {targetId: page.targetId});
  // Other parameters may vary between searches with one provider.
  return url.origin + url.pathname;
}

export async function checkSearch(browser, data) {
  assert.ok(!fs.existsSync(data), 'Search checks need a new profile');
  let chosen;
  let address;

  await browser(async (open, send) => {
    const page = await open();
    await show(send, page);
    const first = checkState(await read(page));
    const {value, options} = first.searchEngine;
    await checkSelect(page, first.searchEngine);
    const index = options.findIndex(option => option.value === value);
    // A closed select moves one option per key press, so take a neighbor.
    const down = index + 1 < options.length;
    chosen = options[down ? index + 1 : index - 1];

    // This must precede every real key press or click on the page.
    const refused = async (state, reason) => {
      assert.ok(state.error, reason);
      assert.deepEqual(state.searchEngine, first.searchEngine, reason);
      const after = checkState(await read(page));
      assert.deepEqual(after.searchEngine, first.searchEngine, reason);
      await checkSelect(page, after.searchEngine);
    };
    assert.equal(await page.js('navigator.userActivation.isActive'), false,
        'This check needs a page without a recent gesture');
    await refused(await page.js(set('searchEngine', chosen.value)), 'Saving must require a user gesture');

    // An accepted click proves that the refusals below are about the value.
    const accepted = await setByClick(page, 'home', first.home.value);
    assert.ok(!accepted.error, accepted.error);
    for (const invalid of ['', 'not-an-engine', chosen.value + 'x', ' ' + chosen.value, chosen.name, 1, null]) {
      // A provider could be named after its own value.
      if (options.some(option => option.value === invalid)) continue;
      await refused(await setByClick(page, 'searchEngine', invalid),
          'Must refuse ' + JSON.stringify(invalid));
    }
    const before = await searchAddress(open, send);

    // Both windows are visible. The second must follow without being focused.
    const second = await open('brave://wayfinch-settings/', undefined, true);
    await show(send, second);
    await checkSelect(second, first.searchEngine);
    await show(send, page);
    assert.equal(await second.js('document.hidden'), false, 'The second window must stay visible');
    assert.ok(await page.js(select + '.focus(), document.activeElement === ' + select),
        'The search engine must take focus');
    const [key, code] = down ? ['ArrowDown', 40] : ['ArrowUp', 38];
    for (const type of ['rawKeyDown', 'keyUp']) {
      await page.call('Input.dispatchKeyEvent',
          {type, key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code});
    }
    const expected = {...first.searchEngine, value: chosen.value};
    await checkSelect(page, expected);
    await page.wait('!document.querySelector("#search-actions").hidden');
    await checkSelect(second, first.searchEngine);
    assert.equal((await read(page)).searchEngine.value, first.searchEngine.value);
    await page.press('#apply-search');
    await page.wait('document.querySelector("#search-actions").hidden');
    await checkSelect(second, expected);
    assert.equal(await second.js('document.hidden'), false, 'The second window must stay visible');
    for (const window of [page, second]) {
      const state = checkState(await read(window));
      assert.deepEqual(state.searchEngine, expected);
      assert.equal(state.searchName, chosen.name);
    }

    // Delay the second window's refresh so its host cache is invalidated
    // while the user can still confirm another eligible provider.
    const third = options.find(option => option.value !== value && option.value !== chosen.value);
    if (third) {
      await second.wait(settled);
      await second.js(`window.resume = window.wayfinchChanged;
        window.wayfinchChanged = () => { window.refreshNeeded = true; };`);
      const original = checkState(await setByClick(page, 'searchEngine', value));
      assert.equal(original.searchEngine.value, value);
      await second.wait('window.refreshNeeded');
      await checkSelect(second, expected);
      const updated = checkState(await setByClick(second, 'searchEngine', third.value));
      assert.equal(updated.searchEngine.value, third.value);
      await second.js('window.wayfinchChanged = window.resume; window.resume()');
      await checkSelect(page, updated.searchEngine);
      const restored = checkState(await setByClick(page, 'searchEngine', chosen.value));
      assert.deepEqual(restored.searchEngine, expected);
      await checkSelect(second, expected);
    }

    address = await searchAddress(open, send);
    assert.notEqual(address, before, 'New tab must search with the chosen engine');
  }, 'settings', data);

  await browser(async (open, send) => {
    // Session restore may bring back tabs, so open a page of our own.
    const page = await open('brave://wayfinch-settings/');
    await show(send, page);
    const state = checkState(await read(page));
    assert.equal(state.searchName, chosen.name, 'The search engine must survive a restart');
    await checkSelect(page, state.searchEngine);
    assert.equal(await searchAddress(open, send), address, 'New tab must keep the chosen engine');
  }, false, data);
  console.log('Search engine gesture, validation, keyboard, two windows, new tab and restart passed');
}

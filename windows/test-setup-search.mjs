// SPDX-License-Identifier: MPL-2.0
// Search choice in Quick setup, run by test-welcome.mjs. `data` is a disposable
// directory that must not exist yet. The harness must keep mapping every host
// except 127.0.0.1 to NOTFOUND, so no search leaves the machine.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {searchAddress} from './test-search.mjs';

const newTab = 'chrome://newtab/';
const homeReady = 'location.host === "newtab" && document.readyState === "complete" && ' +
    'document.documentElement.hasAttribute("data-ready") && typeof awaiting !== "undefined" && awaiting === 0';
const idle = '!reading && saving === undefined';
const panelOpen = 'document.querySelector("#search-choice").checkVisibility() && ' + idle +
    ' && !!engines && !engines.loading';
const pickerReady = panelOpen + ' && engines.editable === true && ' +
    'document.querySelectorAll("input[name=engine]").length === engines.options.length';
const panelClosed = '!document.querySelector("#search-choice").checkVisibility() && ' + idle;
const status = 'document.querySelector("#engine-status").textContent';
const applyDisabled = 'document.querySelector("#apply-engine").disabled';
const checked = 'document.querySelector("input[name=engine]:checked")?.value';
const radio = value => 'input[name="engine"][value=' + JSON.stringify(value) + ']';
const label = value => 'label:has(' + radio(value) + ')';
const focused = selector => 'document.activeElement === document.querySelector(' + JSON.stringify(selector) + ')';

async function show(send, page, expression = homeReady) {
  await send('Target.activateTarget', {targetId: page.targetId});
  await page.wait('!document.hidden && ' + expression);
}

// Resolve with the matching host reply, which the page still receives. Only
// replies to a choice have `chosen`, so a concurrent read cannot be mistaken.
const ask = (name, args = []) => `new Promise(done => {
  const receive = window.wayfinchSearchChoices;
  window.wayfinchSearchChoices = state => {
    receive(state);
    if (('chosen' in state) !== ${name === 'wayfinchSetSearchEngine'}) return;
    window.wayfinchSearchChoices = receive;
    done(state);
  };
  chrome.send(${JSON.stringify(name)}, ${JSON.stringify(args)});
})`;
const choose = args => ask('wayfinchSetSearchEngine', args);

async function read(page) {
  const state = await page.js(ask('wayfinchSearchChoices'));
  const {value, options, editable, managed, loading} = state.searchEngine;
  assert.deepEqual({editable, managed, loading}, {editable: true, managed: false, loading: false});
  assert.ok(options.length > 2, 'These checks need three search engines');
  assert.equal(new Set(options.map(option => option.value)).size, options.length, 'Values must be unique');
  assert.equal(options.find(option => option.value === value)?.name, state.searchName);
  // Neither the private choice nor engine addresses belong on this page.
  assert.deepEqual(Object.keys(state).sort(), ['searchEngine', 'searchName']);
  for (const option of options) assert.deepEqual(Object.keys(option).sort(), ['name', 'value']);
  return state;
}

// The first list may arrive while the search engine service is still loading.
async function readLoaded(page) {
  for (let i = 0; i < 100; i++) {
    if (!(await page.js(ask('wayfinchSearchChoices'))).searchEngine.loading) break;
    await delay(50);
  }
  return read(page);
}

// Send from a real click on the inert heading. The host uses up the activation
// with each message, so every attempt needs its own click.
async function chooseByClick(page, args) {
  await page.js(`window.attempt = undefined;
    document.addEventListener('click', event => {
      const trusted = event.isTrusted && navigator.userActivation.isActive;
      ${choose(args)}.then(state => { window.attempt = {trusted, state}; });
    }, {once: true}); undefined`);
  await page.press('h1');
  await page.wait('!!window.attempt');
  const {trusted, state} = await page.js('window.attempt');
  assert.ok(trusted, 'The click must carry a user gesture');
  return state;
}

async function key(page, name, code, text) {
  const event = {key: name, code: name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code};
  await page.call('Input.dispatchKeyEvent', {type: text ? 'keyDown' : 'rawKeyDown', text, ...event});
  await page.call('Input.dispatchKeyEvent', {type: 'keyUp', ...event});
}

async function openPicker(page) {
  await page.press('#welcome-search');
  await page.wait(pickerReady);
  assert.equal(await page.js('document.querySelector("#welcome-search").ariaExpanded'), 'true');
}

async function openSetup(send, page) {
  await show(send, page);
  if (!await page.js('document.querySelector("#welcome").checkVisibility()')) await page.press('#setup-button');
  await page.wait('document.querySelector("#welcome").checkVisibility()');
}

// The panel must show the host's list with the saved engine and no proposal.
async function checkSaved(page, {searchEngine: {value, options}, searchName}) {
  await page.wait(pickerReady + ' && engines.value === ' + JSON.stringify(value) + ' && ' + applyDisabled);
  assert.deepEqual(await page.js('[...document.querySelectorAll("input[name=engine]")].map(input => ' +
      '({value: input.value, name: input.closest("label").querySelector("bdi").textContent}))'), options);
  assert.equal(await page.js(checked), value, 'The saved engine must be selected');
  assert.equal(await page.js('document.querySelector("#provider-name").textContent'), searchName);
}

async function stage(page, option) {
  await page.press(label(option.value));
  await page.wait(checked + ' === ' + JSON.stringify(option.value) + ' && !' + applyDisabled);
  assert.notEqual(await page.js(status), '', 'An unsaved choice must be explained');
}

// Choose with real clicks in a new regular tab. test-private.mjs uses this too.
export async function chooseInSetup(open, send, pick) {
  const page = await open(newTab);
  await openSetup(send, page);
  await openPicker(page);
  const option = pick((await read(page)).searchEngine);
  assert.ok(option, 'Need another regular search engine');
  await stage(page, option);
  await page.press('#apply-engine');
  await page.wait(panelClosed);
  const after = await read(page);
  assert.equal(after.searchName, option.name);
  await send('Target.closeTarget', {targetId: page.targetId});
  return option;
}

async function checkUnchanged(page, first, reason) {
  assert.deepEqual(await read(page), first, reason);
}

async function checkGuards(page, first) {
  const {value, options} = first.searchEngine;
  const other = options.find(option => option.value !== value);
  const refused = async (state, reason) => {
    assert.equal(state.chosen, false, reason);
    assert.deepEqual(state.searchEngine, first.searchEngine, reason);
    await checkUnchanged(page, first, reason);
  };
  // This must precede every real click or key press on the page.
  assert.equal(await page.js('navigator.userActivation.hasBeenActive'), false,
      'This check needs a page without a gesture');
  await refused(await page.js(choose([other.value])), 'Choosing must require a user gesture');

  for (const args of [[], [''], ['not-an-engine'], ['db:0'], ['db:999999'], ['db:-1'], [other.value + 'x'],
    [' ' + other.value], [other.value.toUpperCase()], ['db:' + '9'.repeat(64)], ['https://site.invalid/?q=%s'],
    [1], [null], [[other.value]], [{value: other.value}], [other.value, other.value]]) {
    if (args.length === 1 && options.some(option => option.value === args[0])) continue;
    await refused(await chooseByClick(page, args), 'Must refuse ' + JSON.stringify(args));
  }
}

async function checkCancel(page, first) {
  const {value, options} = first.searchEngine;
  const other = options.find(option => option.value !== value);
  const closed = async reason => {
    await page.wait(panelClosed);
    assert.equal(await page.js('document.querySelector("#welcome-search").ariaExpanded'), 'false');
    await checkUnchanged(page, first, reason);
  };
  await openPicker(page);
  await checkSaved(page, first);
  await stage(page, other);
  await checkUnchanged(page, first, 'Selecting an engine must not save it');
  await page.js('document.querySelector("#apply-engine").click()');
  await checkUnchanged(page, first, 'Confirming must need a real click');

  await page.press('#cancel-engine');
  await closed('Keep current must not save');
  assert.ok(await page.js(focused('#welcome-search')), 'Keep current must return focus');

  await openPicker(page);
  await checkSaved(page, first);
  await stage(page, other);
  await key(page, 'Escape', 27);
  await closed('Escape must not save');
  assert.ok(await page.js(focused('#welcome-search')), 'Escape must return focus');

  await openPicker(page);
  await stage(page, other);
  await page.press('#dismiss-welcome');
  await closed('Done must not save an unconfirmed choice');
  await page.press('#setup-button');
  await page.wait('document.querySelector("#welcome").checkVisibility()');
  assert.ok(await page.js(panelClosed), 'Reopened setup must start with the choice closed');
  await openPicker(page);
  await checkSaved(page, first);
}

// An engine that disappeared after the page drew its list. The clicks, message
// and refusal are real. Only the extra list entry is synthetic.
async function checkMissingEngine(page, first) {
  const gone = {value: 'db:999999', name: 'Removed engine'};
  assert.ok(!first.searchEngine.options.some(option => option.value === gone.value));
  const {searchEngine} = first;
  await page.js('window.wayfinchSearchChoices(' + JSON.stringify(
      {...first, searchEngine: {...searchEngine, options: [...searchEngine.options, gone]}}) + ')');
  await stage(page, gone);
  await page.press('#apply-engine');
  await page.wait(pickerReady + ' && !document.querySelector(' + JSON.stringify(radio(gone.value)) + ')');
  await checkSaved(page, first);
  assert.notEqual(await page.js(status), '', 'A refused choice must be explained');
  await checkUnchanged(page, first, 'A missing engine must not be saved');
}

// These states need a policy or a different region. Changing machine policy is
// out of bounds, and chrome://policy/test always blocks the sensitive
// DefaultSearchProviderEnabled policy, whatever its source. So this covers only
// what the page does with such a reply, not the host's refusal under a policy.
async function checkUnsupported(page, first) {
  const {value, options} = first.searchEngine;
  const only = options.filter(option => option.value === value);
  for (const [name, state] of Object.entries({
    managed: {loading: false, managed: true, editable: false, value: '', options: []},
    single: {loading: false, managed: false, editable: false, value, options: only},
  })) {
    await page.js('window.wayfinchSearchChoices(' +
        JSON.stringify({searchName: first.searchName, searchEngine: state}) + ')');
    assert.equal(await page.js('document.querySelectorAll("input[name=engine]:enabled").length'), 0, name);
    assert.ok(await page.js(applyDisabled), name);
    assert.notEqual(await page.js(status), '', name + ' must be explained');
    assert.ok(await page.js('document.querySelector("#search-settings").checkVisibility()'),
        name + ' must still offer full settings');
  }
  await read(page);
  await checkSaved(page, first);
}

async function checkAccessible(page, name) {
  const controls = [['#welcome-search', 'button'], ['#engines', 'group'], ['#engine-status', 'status'],
    ['#apply-engine', 'button'], ['#cancel-engine', 'button'], ['#search-settings', 'button'],
    ['input[name="engine"]:checked', 'radio']];
  for (const [selector, role] of controls) {
    const {result} = await page.call('Runtime.evaluate',
        {expression: 'document.querySelector(' + JSON.stringify(selector) + ')'});
    const {nodes: [node]} = await page.call('Accessibility.getPartialAXTree',
        {objectId: result.objectId, fetchRelatives: false});
    assert.equal(node.ignored, false, selector + ' must be exposed to assistive technology');
    assert.equal(node.role.value, role, selector);
    // A status announces its contents and has no name of its own.
    if (role !== 'status') assert.ok(node.name?.value.trim(), selector + ' needs an accessible name');
    if (role === 'radio') assert.ok(node.name.value.includes(name), 'The radio must be named after its engine');
    if (selector === '#welcome-search') {
      assert.equal(node.properties.find(property => property.name === 'expanded')?.value.value, true);
    }
  }
}

async function checkLayout(page) {
  for (const [width, height] of [[320, 620], [480, 920], [1280, 620], [1140, 920]]) {
    await page.call('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
    await page.wait('innerWidth === ' + width + ' && innerHeight === ' + height);
    assert.deepEqual(await page.js(`(() => {
      const root = document.documentElement;
      const problems = root.scrollWidth > root.clientWidth ? ['page'] : [];
      const panel = document.querySelector('#search-choice');
      if (panel.scrollWidth > panel.clientWidth) problems.push('panel');
      for (const control of panel.querySelectorAll('label, button')) {
        control.scrollIntoView({block: 'center'});
        const {left, right, x, y, width, height} = control.getBoundingClientRect();
        // WCAG 2.2 asks for pointer targets of at least 24 pixels.
        if (left < 0 || right > innerWidth || width < 24 || height < 24 ||
            !control.contains(document.elementFromPoint(x + width / 2, y + height / 2))) {
          problems.push(control.id || control.textContent);
        }
      }
      return problems;
    })()`), [], 'The search choice must fit and stay usable at ' + width + 'x' + height);
  }
}

// Only keys, at a narrow width, from the closed panel to a saved choice.
async function chooseByKeyboard(page, first) {
  const {value, options} = first.searchEngine;
  await page.call('Emulation.setDeviceMetricsOverride',
      {width: 320, height: 620, deviceScaleFactor: 1, mobile: false});
  await page.wait('innerWidth === 320');
  await page.js('document.querySelector("#welcome-search").focus()');
  await key(page, 'Enter', 13, '\r');
  await page.wait(pickerReady);
  await key(page, 'Tab', 9);
  assert.ok(await page.js(focused(radio(value))), 'Tab must reach the saved engine');
  const chosen = options[(options.findIndex(option => option.value === value) + 1) % options.length];
  await key(page, 'ArrowDown', 40);
  await page.wait(checked + ' === ' + JSON.stringify(chosen.value) + ' && !' + applyDisabled);
  await checkUnchanged(page, first, 'An arrow key must not save');
  assert.ok(await page.js(focused(radio(chosen.value))), 'A refresh must keep keyboard focus');
  await key(page, 'Tab', 9);
  assert.ok(await page.js(focused('#apply-engine')), 'Tab must reach the confirm button');
  await key(page, 'Enter', 13, '\r');
  await page.wait(panelClosed);
  assert.ok(await page.js(focused('#welcome-search')), 'Saving must return focus');
  const after = await read(page);
  assert.deepEqual(after, {searchName: chosen.name, searchEngine: {...first.searchEngine, value: chosen.value}});
  await page.wait('document.querySelector("#provider-name").textContent === ' + JSON.stringify(chosen.name));
  await page.call('Emulation.setDeviceMetricsOverride',
      {width: 1140, height: 920, deviceScaleFactor: 1, mobile: false});
  return chosen;
}

async function readSettings(open, send) {
  const page = await open('chrome://wayfinch-settings/#browsing');
  await show(send, page, 'location.host === "wayfinch-settings" && ' +
      'document.documentElement.hasAttribute("data-ready") && !pending.length && !readNext && ' +
      'saved.searchEngine?.editable && saved.privateSearchEngine?.editable');
  const state = await page.js('({regular: saved.searchName, privateName: saved.privateSearchName, ' +
      'privateEngine: saved.privateSearchEngine})');
  await send('Target.closeTarget', {targetId: page.targetId});
  return state;
}

// Another window's choice must replace a proposal based on the old one.
async function checkStale(open, send, page, first) {
  const {value, options} = first.searchEngine;
  const [mine, theirs] = options.filter(option => option.value !== value);
  await openSetup(send, page);
  await openPicker(page);
  await stage(page, mine);
  const second = await open(newTab, undefined, true);
  await openSetup(send, second);
  await openPicker(second);
  await stage(second, theirs);
  await checkUnchanged(page, first, 'A proposal must stay in its own window');
  await second.press('#apply-engine');
  await second.wait(panelClosed);
  const after = {searchName: theirs.name, searchEngine: {...first.searchEngine, value: theirs.value}};
  await checkUnchanged(second, after, 'The confirmed choice must be saved');
  assert.equal(await page.js('document.hidden'), false, 'The first window must stay visible');
  await checkSaved(page, after);
  await checkUnchanged(page, after, 'The stale proposal must not be saved');
  assert.notEqual(await page.js(status), '', 'Discarding a proposal must be explained, even after another read');
  await send('Target.closeTarget', {targetId: second.targetId});
  return theirs;
}

// Read only these entries after the browser exits, and never print the files.
// The saved engine shows that the preferences had in fact been written.
function checkRecords(userData, chosen) {
  const lookup = (tree, name) => name.split('.').reduce((node, part) => node?.[part], tree);
  const files = ['Preferences', 'Secure Preferences'].map(name => path.join(userData, 'Default', name))
      .filter(file => fs.existsSync(file)).map(file => JSON.parse(fs.readFileSync(file, 'utf8')));
  assert.ok(files.length, 'The browser must have saved its preferences');
  for (const name of ['completion_timestamp', 'completion_version', 'completion_program']) {
    assert.ok(files.every(tree => lookup(tree, 'default_search_provider.choice_screen_' + name) === undefined),
        'Quick setup must not record a completed choice screen: ' + name);
  }
  if (chosen) {
    assert.ok(files.some(tree => lookup(tree, 'default_search_provider_data.template_url_data.short_name') ===
        chosen.name), 'The chosen engine must be saved');
  }
}

export async function checkSetupSearch(browser, data) {
  assert.ok(!fs.existsSync(data), 'Setup search checks need a new directory');
  fs.mkdirSync(data);

  async function launch(name, chosen, test) {
    const userData = path.join(data, name);
    await browser(async (open, send, loaded) => {
      await test(open, send);
      for (const module of ['blocking', 'recall']) assert.ok(!loaded(module), module + ' must stay unloaded');
    }, false, userData);
    assert.ok(!fs.existsSync(path.join(userData, 'Default', 'Wayfinch')),
        'Setup must not write to the Wayfinch profile');
    checkRecords(userData, chosen());
  }

  // Look around, try to break it, and keep the current engine.
  let first;
  let address;
  await launch('kept', () => null, async (open, send) => {
    const page = await open();
    await show(send, page, homeReady + ' && document.querySelector("#welcome").checkVisibility()');
    assert.ok(await page.js('engines === undefined && ' + panelClosed +
        ' && !document.querySelector("input[name=engine]")'), 'The list must not load until it is opened');
    first = await readLoaded(page);
    await checkGuards(page, first);
    await checkCancel(page, first);
    await checkMissingEngine(page, first);
    await checkUnsupported(page, first);
    await stage(page, first.searchEngine.options.find(option => option.value !== first.searchEngine.value));
    await checkAccessible(page, await page.js('proposed.name'));
    await checkLayout(page);
    await page.press('#cancel-engine');
    await page.wait(panelClosed);
    address = await searchAddress(open, send);
  });
  await launch('kept', () => null, async (open, send) => {
    const page = await open();
    await openSetup(send, page);
    await openPicker(page);
    assert.equal((await read(page)).searchName, first.searchName, 'Keeping the engine must survive a restart');
    await checkSaved(page, first);
    assert.equal(await searchAddress(open, send), address, 'New tab must keep searching with the same engine');
  });

  // Choose during first use, then reopen setup after a restart and change it.
  let chosen;
  let settings;
  await launch('chosen', () => chosen, async (open, send) => {
    settings = await readSettings(open, send);
    const page = await open();
    await show(send, page, homeReady + ' && document.querySelector("#welcome").checkVisibility()');
    const before = await readLoaded(page);
    const original = await searchAddress(open, send);
    await show(send, page);
    chosen = await chooseByKeyboard(page, before);
    address = await searchAddress(open, send);
    assert.notEqual(address, original, 'New tab must search with the chosen engine');
    assert.deepEqual(await readSettings(open, send), {...settings, regular: chosen.name},
        'Settings must agree, and the private choice must stay the same');
  });
  await launch('chosen', () => chosen, async (open, send) => {
    const page = await open();
    await openSetup(send, page);
    await openPicker(page);
    const saved = await read(page);
    assert.equal(saved.searchName, chosen.name, 'The chosen engine must survive a restart');
    await checkSaved(page, saved);
    assert.equal(await searchAddress(open, send), address, 'New tab must keep the chosen engine');
    await show(send, page);
    await page.press('#cancel-engine');
    await page.wait(panelClosed);
    chosen = await checkStale(open, send, page, saved);
    address = await searchAddress(open, send);
  });
  await launch('chosen', () => chosen, async (open, send) => {
    assert.equal(await searchAddress(open, send), address, 'The later choice must survive a restart');
    assert.deepEqual(await readSettings(open, send), {...settings, regular: chosen.name});
  });
  console.log('Quick setup search choice, cancellation, refusals, stale lists, keyboard, layout and restart passed');
}

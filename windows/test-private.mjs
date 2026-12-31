// SPDX-License-Identifier: MPL-2.0
// Private window checks for test-browser.mjs. `data` is a disposable user data
// directory that must not exist yet. The harness must keep mapping every host
// except 127.0.0.1 to NOTFOUND, so no search leaves the machine.
//
// Use --incognito or the actual browser shortcut. Target.createBrowserContext
// creates a different off-the-record profile. Calling open(url) without a
// context creates a regular tab, so navigate private tabs in place.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chooseInSetup} from './test-setup-search.mjs';

const newTab = 'chrome://newtab/';
const settled = 'location.href === "' + newTab + '" && document.readyState === "complete" && ' +
    '!!document.querySelector("form#search #query") && !!document.querySelector("#go")';
const imagesLoaded = '[...document.images].every(image => image.complete && image.naturalWidth > 0)';
const lockup = 'document.querySelector("#lockup").currentSrc';

export async function openPrivate(open, send, from, viaButton = false) {
  const {defaultBrowserContextId} = await send('Target.getBrowserContexts');
  assert.ok(defaultBrowserContextId);
  const before = new Set((await send('Target.getTargets')).targetInfos.map(tab => tab.targetId));
  await send('Target.activateTarget', {targetId: from.targetId});
  await from.wait('!document.hidden');
  if (viaButton) {
    await from.press('#private-window');
  } else {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await from.call('Input.dispatchKeyEvent', {
        type, key: 'N', code: 'KeyN', modifiers: 10, windowsVirtualKeyCode: 78, nativeVirtualKeyCode: 78,
      });
    }
  }
  for (let i = 0; i < 120; ++i) {
    const {targetInfos} = await send('Target.getTargets');
    const tab = targetInfos.find(t => t.type === 'page' && t.url === newTab && !before.has(t.targetId));
    if (tab) {
      assert.ok(tab.browserContextId && tab.browserContextId !== defaultBrowserContextId);
      const page = await open(undefined, undefined, undefined, tab.targetId);
      await page.wait(settled + ' && !!document.querySelector("#about")');
      return page;
    }
    await delay(50);
  }
  assert.fail((viaButton ? 'Private window button' : 'Ctrl+Shift+N') + ' did not open a private new tab');
}

async function privateFromHome(open, send) {
  const home = await open(newTab);
  await home.wait('document.documentElement.hasAttribute("data-ready") && ' +
      'document.querySelector("#private-window").checkVisibility()');
  const pages = async () => (await send('Target.getTargets')).targetInfos.filter(t => t.type === 'page').length;
  const before = await pages();
  await fill(home, 'keep these words in the regular window');
  assert.equal(await home.js('navigator.userActivation.isActive'), false);
  await home.js(`chrome.send('wayfinchPrivateWindow');
    document.querySelector('h1').addEventListener('click', () => {
      document.querySelector('#private-window').click();
      chrome.send('wayfinchPrivateWindow', ['https://uninvited.invalid/']);
    }, {once: true})`);
  await home.press('h1');
  await delay(300);
  assert.equal(await pages(), before, 'A script or a request with arguments opened a window');
  const page = await openPrivate(open, send, home, true);
  assert.equal(await pages(), before + 1, 'A single click should open exactly one private tab');
  assert.equal(await page.js('document.querySelector("#query").value'), '');
  assert.equal(await home.js('document.querySelector("#query").value'), 'keep these words in the regular window');
  return page;
}

export async function visitPrivate(page, url) {
  await page.call('Page.navigate', {url});
  // The redirect fixture clicks a link to "#" while testing link pings.
  await arrive(page, 'document.readyState === "complete" && location.href.replace(/#$/, "") === ' +
      JSON.stringify(url));
  return page;
}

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

async function resize(page, width, height = 920) {
  await page.call('Emulation.setDeviceMetricsOverride',
      {width, height, deviceScaleFactor: 1, mobile: false});
  await page.wait('innerWidth === ' + width + ' && innerHeight === ' + height);
}

// Record the page's own messages and the host's refusals, passing both on.
// Every new document needs this again.
async function watch(page) {
  assert.equal(await page.js(`(() => {
    const send = chrome.send;
    const refuse = window.wayfinchNavigationError;
    window.sent = [];
    window.refusals = 0;
    window.rawSend = send.bind(chrome);
    const record = (name, args) => {
      sent.push([name, args]);
      return args === undefined ? rawSend(name) : rawSend(name, args);
    };
    chrome.send = record;
    window.wayfinchNavigationError = (...args) => {
      ++refusals;
      return refuse(...args);
    };
    return chrome.send === record;
  })()`), true, 'The checks must be able to observe chrome.send');
}

async function reopen(page) {
  await page.call('Page.navigate', {url: newTab});
  await arrive(page, settled);
  await watch(page);
}

function fill(page, text) {
  return page.js(`(() => {
    const query = document.querySelector('#query');
    query.value = ${JSON.stringify(text)};
    query.dispatchEvent(new Event('input', {bubbles: true}));
  })()`);
}

async function submit(page, text) {
  await fill(page, text);
  await page.press('#go');
}

// DNS isolation fails the request. Inspect the attempted address without
// allowing a live search or depending on the engine's results page.
async function checkSearch(page, terms, provider) {
  await submit(page, terms);
  await arrive(page, 'location.protocol === "chrome-error:"');
  const {currentIndex, entries} = await page.call('Page.getNavigationHistory');
  const search = new URL(entries[currentIndex].url);
  assert.equal(search.protocol, 'https:', search.href);
  assert.equal(search.host, provider, 'Must use the private provider');
  assert.ok([...search.searchParams.values()].includes(terms), search.href);
}

// Everything in the regular profile's Wayfinch folder, including write times.
function snapshot(folder) {
  return fs.readdirSync(folder, {recursive: true}).sort().map(name => {
    const file = path.join(folder, name);
    const stat = fs.statSync(file);
    return [name, stat.mtimeMs, stat.isFile() ? fs.readFileSync(file, 'utf8') : null];
  });
}

async function checkPage(page) {
  assert.equal(await page.js('document.documentElement.lang'), 'en');
  assert.equal(await page.js('document.documentElement.dataset.palette'), 'Iris',
      'The regular palette must not reach a private window');
  assert.match(await page.js('document.body.innerText'), /Private window/i);
  const {nodes} = await page.call('Accessibility.getFullAXTree');
  assert.deepEqual(nodes.filter(node => node.role?.value === 'heading').map(node => node.name.value),
      ['Private window', 'History and cookies', 'On this device', 'Who can see activity']);
  await page.wait(imagesLoaded);
  assert.ok(await page.js('document.styleSheets.length > 0 && ' +
      '[...document.styleSheets].every(sheet => sheet.cssRules.length > 0)'), 'The styles must load');

  // The artwork is fixed, whatever the system prefers.
  for (const value of ['light', 'dark']) {
    await page.call('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value}]});
    await page.wait('matchMedia("(prefers-color-scheme: ' + value + ')").matches');
    await page.wait(imagesLoaded);
    assert.equal(await page.js(lockup), newTab + 'iris/lockup-dark.svg', value);
    assert.equal(await page.js('document.documentElement.dataset.palette'), 'Iris', value);
  }
  await page.call('Emulation.setEmulatedMedia', {features: []});

  // Search is the only action, and its error callback the only host entry point.
  assert.deepEqual(await page.js(
      '[...document.querySelectorAll("button, input, select, textarea, a[href]")].map(control => control.id)'),
  ['query', 'go']);
  assert.equal(await page.js('document.querySelector("#settings, #features, #installable, ' +
      '#appearance, #appearance-button, #welcome, #search-choice, input[name=engine], [popover]")'), null);
  assert.deepEqual(await page.js('Object.getOwnPropertyNames(window).filter(name => /^wayfinch/i.test(name))'),
      ['wayfinchNavigationError']);
  assert.doesNotMatch(await page.js('document.documentElement.outerHTML'), /fern/i,
      'The regular appearance must not appear in the page');

  const assets = await page.js(
      '[...document.querySelectorAll("[src], link[href]")].map(element => element.src || element.href)');
  const palettes = /\/(saffron|harbor|bluejay|fern|bramble|canyon|graphite)\//;
  for (const asset of assets) {
    assert.ok(asset.startsWith(newTab) || asset.startsWith('data:'), 'Outside asset ' + asset);
    assert.doesNotMatch(asset, palettes, 'Regular artwork');
    assert.doesNotMatch(asset, /\/(new-tab|modules|settings)\.js$/, 'Regular script');
  }
  assert.equal(await page.js(`new Promise(done => {
    const image = new Image();
    image.onload = () => done(true);
    image.onerror = () => done(false);
    image.src = 'fern/lockup-dark.svg';
  })`), false, 'Regular artwork must not be served to a private window');
}

async function checkNarrow(page, width = 320) {
  await resize(page, width);
  const [content, visible] = await page.js(
      '[document.documentElement.scrollWidth, document.documentElement.clientWidth]');
  assert.ok(content <= visible, 'Private window overflows: ' + content + ' > ' + visible);
  for (const selector of ['#lockup', '#query', '#go']) {
    assert.ok(await page.js(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      element.scrollIntoView({block: 'center'});
      const {left, right, top, width, height} = element.getBoundingClientRect();
      const hit = document.elementFromPoint(left + width / 2, top + height / 2);
      return width > 0 && height > 0 && left >= 0 && right <= innerWidth &&
          (hit === element || element.contains(hit));
    })()`), selector + ' must be visible and uncovered in a narrow window');
  }
}

const nativeSearch = 'chrome://settings/search/privateSearch';
const picker = 'document.querySelector("#privateSearchEngine")';
const confirming = '!document.querySelector("#private-search-actions").hidden';
// Providers load after the page does, so also wait for both usable lists.
const settingsReady = 'location.host === "wayfinch-settings" && document.readyState === "complete" && ' +
    'document.documentElement.hasAttribute("data-ready") && !pending.length && !readNext && ' +
    'saved.searchEngine?.editable && saved.privateSearchEngine?.editable && ' + picker + '.matches(":enabled")';

async function openSettings(open) {
  const page = await open('chrome://wayfinch-settings/#browsing');
  await page.wait(settingsReady);
  return page;
}

// Resolve with the host's next reply, which the page still receives.
const ask = (...message) => `new Promise(done => {
  const receive = window.wayfinchSettings;
  window.wayfinchSettings = state => {
    window.wayfinchSettings = receive;
    receive(state);
    done(state);
  };
  chrome.send(...${JSON.stringify(message)});
})`;
const setting = (key, value) => ask('wayfinchSet', [key, value]);

// Run an expression from a real click on the inert heading. The host uses up
// the activation with each message, so every attempt needs its own click.
async function onClick(page, expression) {
  await page.wait(settingsReady);
  await page.js(`document.addEventListener('click', event => {
    window.attempt = {trusted: event.isTrusted && navigator.userActivation.isActive};
    Promise.resolve(${expression}).then(state => { window.attempt.state = state; });
  }, {once: true})`);
  await page.press('h1');
}

async function setByClick(page, key, value) {
  await page.js('window.attempt = undefined');
  await onClick(page, setting(key, value));
  await page.wait('!!window.attempt?.state');
  const {trusted, state} = await page.js('window.attempt');
  assert.ok(trusted, 'The click must carry a user gesture');
  return state;
}

// The host's current state, which the settled picker must show.
async function readPrivate(page) {
  await page.wait(settingsReady);
  const state = await page.js(ask('wayfinchSettings'));
  const {value, options, editable, managed, loading} = state.privateSearchEngine;
  assert.ok(!state.error, state.error);
  assert.deepEqual({editable, managed, loading}, {editable: true, managed: false, loading: false});
  assert.ok(options.every(option => typeof option.value === 'string' && option.value && option.name.trim()));
  assert.equal(new Set(options.map(option => option.value)).size, options.length, 'Values must be unique');
  assert.equal(options.find(option => option.value === value)?.name, state.privateSearchName);
  assert.deepEqual(await page.js('[...' + picker + '.options].map(({value, textContent}) => ' +
      '({value, name: textContent}))'), options);
  return state;
}

async function checkPicker(page, value) {
  await page.wait(settingsReady + ' && !(' + confirming + ') && ' + picker + '.value === ' + JSON.stringify(value));
  const state = await readPrivate(page);
  assert.equal(state.privateSearchEngine.value, value);
  assert.ok(await page.js(picker + '.checkVisibility()'), 'The private search engine must be visible');
  assert.equal(await page.js('document.querySelector("[data-open=privateSearch]").checkVisibility()'), false,
      'The fallback must stay hidden when the list is usable');
  return state;
}

// Use the arrow keys, which move a closed select one option at a time. Nothing
// along the way may be saved without confirmation.
async function propose(page, value) {
  await page.wait(settingsReady);
  const before = (await readPrivate(page)).privateSearchEngine;
  await page.call('Page.bringToFront');
  await page.wait('!document.hidden');
  const target = before.options.findIndex(option => option.value === value);
  for (let i = 0; i < before.options.length; ++i) {
    const step = target - await page.js(picker + '.selectedIndex');
    if (!step) break;
    assert.ok(await page.js(picker + '.focus(), document.activeElement === ' + picker));
    const [key, code] = step > 0 ? ['ArrowDown', 40] : ['ArrowUp', 38];
    for (const type of ['rawKeyDown', 'keyUp']) {
      await page.call('Input.dispatchKeyEvent',
          {type, key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code});
    }
  }
  await page.wait(confirming + ' && ' + picker + '.value === ' + JSON.stringify(value));
  assert.deepEqual((await readPrivate(page)).privateSearchEngine, before, 'Choosing must wait for confirmation');
}

const nativeReady = 'location.href === "' + nativeSearch + '" && document.readyState === "complete" && ' +
    '!!document.querySelector("settings-ui")?.shadowRoot';
// Reload the browser's own dialog, an independent view of the same setting.
async function readNative(page) {
  await page.call('Page.navigate', {url: nativeSearch});
  await arrive(page, nativeReady);
  await page.js(`window.findSearch = function findSearch(root = document) {
    const search = root.querySelector('settings-brave-search-page');
    if (search) return search;
    for (const node of root.querySelectorAll('*')) {
      if (!node.shadowRoot) continue;
      const found = findSearch(node.shadowRoot);
      if (found) return found;
    }
  };
  window.dialog = () => findSearch()?.shadowRoot.querySelector('settings-private-search-engine-list-dialog');
  void 0`);
  await page.wait('!!findSearch()?.privateSearchEngines_?.length && ' +
      '!!dialog()?.shadowRoot.querySelector("cr-radio-button")');
  return page.js('findSearch().privateSearchEngines_.map(({id, name, url, default: selected}) => ' +
      '({id, name, url, selected}))');
}

async function chooseNative(page, engine) {
  const id = JSON.stringify(engine.id);
  await page.js(`[...dialog().shadowRoot.querySelectorAll('cr-radio-button')]
      .find(item => !item.hidden && item.name === ${id}).click()`);
  await page.wait('dialog().selectedEngineId_ === ' + id);
  await page.js('dialog().shadowRoot.querySelector("#setAsDefaultButton").click()');
  await page.wait('findSearch().privateSearchEngines_.some(item => item.id === ' + id + ' && item.default)');
}

const selectedName = list => list.find(item => item.selected)?.name;

// Choose with the Wayfinch picker. The browser's dialog is only the oracle for
// the list, selection and search address, and a second place to change them.
async function choosePrivateSearch(open, send) {
  const home = await open();
  await home.wait('document.documentElement.hasAttribute("data-ready") && current.palette === "Fern"');
  assert.ok(await home.js('document.querySelector("#welcome").hidden'),
      'Existing Wayfinch data must suppress first-use setup even before Preferences exists');
  // Separate windows keep both visible. Hidden settings tabs defer updates.
  const native = await open(nativeSearch, undefined, true);
  const list = await readNative(native);
  const page = await openSettings(open);
  const first = await checkPicker(page, await page.js('saved.privateSearchEngine.value'));
  const {value: initial, options} = first.privateSearchEngine;
  // The native dialog uses its own identifiers and may sort the regional
  // engines differently. This fresh profile has no custom engines.
  const names = options.map(option => option.name);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual(names.sort(), list.map(item => item.name).sort());
  const offered = list.map(item => options.find(option => option.name === item.name));
  assert.equal(first.privateSearchName, selectedName(list));

  const index = list.findIndex(item => !item.selected && item.name !== first.searchName &&
      item.url.startsWith('https://') && item.url.includes('=%s'));
  assert.ok(index >= 0, 'Need a different private HTTPS search engine in the regional list');
  const chosen = offered[index];
  const host = new URL(list[index].url).host;
  const other = list.findIndex((item, i) => !item.selected && i !== index);
  assert.ok(other >= 0, 'Need a third private search engine in the regional list');

  const refused = async (state, reason) => {
    assert.ok(state.error, reason);
    for (const current of [state, await checkPicker(page, initial)]) {
      assert.deepEqual(current.privateSearchEngine, first.privateSearchEngine, reason);
      assert.deepEqual(current.searchEngine, first.searchEngine, reason);
    }
  };
  // This must precede every real key press or click on the page.
  assert.equal(await page.js('navigator.userActivation.isActive'), false,
      'This check needs a page without a recent gesture');
  await refused(await page.js(setting('privateSearchEngine', chosen.value)), 'Saving must require a user gesture');
  // An accepted click proves that the refusals below are about the value.
  const accepted = await setByClick(page, 'home', first.home.value);
  assert.ok(!accepted.error, accepted.error);
  for (const invalid of ['', 'not-an-engine', chosen.value + 'x', ' ' + chosen.value, chosen.name, 1, null]) {
    // A provider could be named after its own value.
    if (options.some(option => option.value === invalid)) continue;
    await refused(await setByClick(page, 'privateSearchEngine', invalid), 'Must refuse ' + JSON.stringify(invalid));
  }

  // Neither a scripted confirmation nor Cancel may save the choice.
  await propose(page, chosen.value);
  await page.js('document.querySelector("#apply-private-search").click()');
  assert.equal((await readPrivate(page)).privateSearchEngine.value, initial, 'Confirming must need a real click');
  assert.ok(await page.js(confirming));
  await page.press('#cancel-private-search');
  await checkPicker(page, initial);

  // A change made elsewhere replaces an unconfirmed choice without a reload.
  await propose(page, chosen.value);
  await page.js('document.querySelector("#apply-private-search").focus()');
  await chooseNative(native, list[other]);
  assert.equal(await page.js('document.hidden'), false, 'The settings window must stay visible');
  await checkPicker(page, offered[other].value);
  assert.equal(await page.js('document.activeElement === ' + picker), true,
      'Replacing a pending choice must preserve keyboard focus');

  // A private window that is already open must pick up a later change too.
  const live = await openPrivate(open, send, page);
  await propose(page, chosen.value);
  await page.press('#apply-private-search');
  const saved = await checkPicker(page, chosen.value);
  assert.equal(await page.js('document.querySelector("#message").textContent'), '');
  assert.equal(selectedName(await readNative(native)), chosen.name);
  assert.deepEqual(saved.searchEngine, first.searchEngine, 'The regular provider must stay unchanged');
  assert.equal(saved.searchName, first.searchName);
  await live.call('Page.bringToFront');
  await checkSearch(live, 'live private check', host);
  await send('Target.closeTarget', {targetId: live.targetId});

  // Changing the regular provider must leave the private one alone too.
  const regular = first.searchEngine.options.find(option =>
      option.value !== first.searchEngine.value && option.name !== chosen.name);
  assert.ok(regular, 'Need another regular search engine');
  const changed = await setByClick(page, 'searchEngine', regular.value);
  assert.ok(!changed.error, changed.error);
  assert.equal(changed.searchName, regular.name);
  assert.deepEqual((await checkPicker(page, chosen.value)).privateSearchEngine, saved.privateSearchEngine);
  assert.equal(selectedName(await readNative(native)), chosen.name);

  // So must a choice in Quick setup, which has no private picker of its own.
  const setup = await chooseInSetup(open, send, ({options}) => {
    const others = options.filter(option => option.value !== regular.value && option.name !== chosen.name);
    return others.find(option => option.value !== first.searchEngine.value) ?? others[0];
  });
  await page.call('Page.bringToFront');
  await page.wait('!document.hidden && saved.searchName === ' + JSON.stringify(setup.name));
  assert.deepEqual((await checkPicker(page, chosen.value)).privateSearchEngine, saved.privateSearchEngine);
  assert.equal(selectedName(await readNative(native)), chosen.name);

  // The hidden fallback's destination must still work for unsupported lists.
  await onClick(page, 'chrome.send("wayfinchOpen", ["privateSearch"])');
  await arrive(page, nativeReady);
  return {host, privateName: chosen.name, regularName: setup.name};
}

async function checkSavedSearch(open, {privateName, regularName}) {
  const page = await openSettings(open);
  const state = await checkPicker(page, await page.js('saved.privateSearchEngine.value'));
  assert.equal(state.privateSearchName, privateName, 'The private provider must survive a restart');
  assert.equal(state.searchName, regularName, 'The regular provider must survive a restart');
}

const siteState = page => page.js('[localStorage.getItem("marker"), document.cookie]');
async function markSite(page, value) {
  await page.js('localStorage.setItem("marker", ' + JSON.stringify(value) + '); ' +
      'document.cookie = ' + JSON.stringify('test=' + value + '; Max-Age=3600; Path=/'));
  assert.deepEqual(await siteState(page), [value, 'test=' + value]);
}

async function checkWindow(open, send, requests, site, provider) {
  const page = await open();
  await send('Target.activateTarget', {targetId: page.targetId});
  await page.wait('!document.hidden && ' + settled);

  async function checkContext() {
    const {defaultBrowserContextId} = await send('Target.getBrowserContexts');
    assert.ok(defaultBrowserContextId, 'The regular profile must be identifiable');
    const {targetInfos} = await send('Target.getTargets');
    const tab = targetInfos.find(target => target.targetId === page.targetId);
    assert.ok(tab?.browserContextId, 'The tab must still be open');
    assert.notEqual(tab.browserContextId, defaultBrowserContextId, 'The window must be private');
  }
  await checkContext();
  await checkPage(page);
  await visitPrivate(page, 'about:blank');
  await page.call('Page.navigate', {url: 'brave://welcome/'});
  await arrive(page, settled);
  await checkContext();
  assert.equal(await page.js('document.querySelector("#welcome, #setup-button, #search-choice")'), null);
  assert.deepEqual(await page.js('Object.getOwnPropertyNames(window).filter(name => /^wayfinch/i.test(name))'),
      ['wayfinchNavigationError']);
  await watch(page);

  // None of the regular page's refreshes.
  await page.js(`window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));`);
  assert.deepEqual(await page.js('sent'), []);

  // No trusted click or key yet, so the missing gesture is the only obstacle.
  // Each address would load if the host accepted it.
  assert.equal(await page.js('navigator.userActivation.isActive'), false);
  assert.equal(await page.js('document.hidden'), false);
  await page.js('rawSend("wayfinchPrivateNavigate", [' + JSON.stringify(site + 'raw') + '])');
  await fill(page, site + 'scripted-submit');
  await page.js('document.querySelector("#search").requestSubmit()');
  await fill(page, site + 'scripted-click');
  await page.js('document.querySelector("#go").click()');
  await delay(1000);
  assert.equal(await page.js('location.href'), newTab, 'Navigation must require a user gesture');
  assert.deepEqual(requests, []);

  // Typing sends nothing. Inserted text can count as a gesture, so this has to
  // follow the checks above.
  await fill(page, '');
  await page.js('sent = []; document.querySelector("#query").focus()');
  await page.call('Input.insertText', {text: 'balcony'});
  assert.equal(await page.js('document.querySelector("#query").value'), 'balcony');
  assert.deepEqual(await page.js('sent'), []);

  await resize(page, 1280, 620);
  assert.ok(await page.js('document.documentElement.scrollHeight <= innerHeight'),
      'The private page and artwork must fit a laptop viewport');
  // Refused addresses, using the real control at a narrow width.
  await checkNarrow(page, 701);
  await checkNarrow(page);
  const title = await page.js('document.title');
  const credentials = site.replace('//', '//name:secret@') + 'credentials';
  for (const address of ['chrome://settings/', 'brave://wayfinch/', 'chrome://wayfinch-settings/',
    'file:///C:/', 'javascript:document.title="ran"', 'javascript: test', 'C:\\local\\note.txt',
    'unregistered://host/path', 'custom:opaque', 'name: secret@site.invalid', 'name:secret@site.invalid', credentials]) {
    await fill(page, address);
    const before = await page.js('sent = []; refusals = 0; document.body.innerText');
    await page.press('#go');
    await page.wait('refusals > 0');
    assert.deepEqual(await page.js('sent'), [['wayfinchPrivateNavigate', [address]]]);
    assert.equal(await page.js('refusals'), 1, address);
    assert.notEqual(await page.js('document.body.innerText'), before, 'A refusal must be explained');
    assert.equal(await page.js('location.href'), newTab, address);
    assert.equal(await page.js('document.title'), title, address);
  }
  await checkNarrow(page);
  await resize(page, 1140);
  assert.deepEqual(requests, []);

  // Go and Enter each reach a real page in the same private tab.
  for (const [name, act] of [
    ['click', () => page.press('#go')],
    ['enter', async () => {
      await page.js('document.querySelector("#query").focus()');
      const key = {key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13};
      await page.call('Input.dispatchKeyEvent', {type: 'keyDown', text: '\r', ...key});
      // The key press may already have replaced the page.
      await page.call('Input.dispatchKeyEvent', {type: 'keyUp', ...key});
    }],
  ]) {
    const address = site + name + '?from=private';
    await fill(page, address.slice('http://'.length));
    await act();
    await arrive(page, 'document.readyState === "complete" && document.title === "Local"');
    assert.equal(await page.js('location.href'), address);
    assert.equal(await page.js('typeof chrome?.send'), 'undefined');
    assert.ok(requests.includes('/' + name + '?from=private'), JSON.stringify(requests));
    if (name === 'click') {
      assert.deepEqual(await siteState(page), [null, ''], 'Regular site data must stay out of a private window');
      await markSite(page, 'private');
    } else {
      assert.deepEqual(await siteState(page), ['private', 'test=private']);
    }
    await checkContext();
    await reopen(page);
  }

  for (const terms of ['balcony finch & seed \u00fc', 'filetype:pdf rust', 'TypeError: x',
    'site:example.com @finch', 'std::vector push_back']) {
    await checkSearch(page, terms, provider);
    await checkContext();
    await reopen(page);
  }

  // A later new tab in this window is just as separate from the regular profile.
  await checkPage(page);
  // Correcting an address before the first response arrives must work too.
  // Runtime.evaluate waits for a pending navigation. Prepare the edit and
  // measure the button now so the second click uses only browser input.
  const point = await page.js(`(() => {
    const go = document.querySelector('#go');
    go.scrollIntoView({block: 'center'});
    const {x, y, width, height} = go.getBoundingClientRect();
    document.querySelector('#search').addEventListener('submit', () => {
      document.querySelector('#query').value = ${JSON.stringify(site + 'corrected')};
    }, {once: true});
    return {x: x + width / 2, y: y + height / 2};
  })()`);
  await submit(page, site + 'waiting');
  for (let i = 0; i < 100 && !requests.includes('/waiting'); ++i) await delay(25);
  assert.ok(requests.includes('/waiting'));
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.call('Input.dispatchMouseEvent', {type, ...point, button: 'left', clickCount: 1});
  }
  for (let i = 0; i < 100 && !requests.includes('/corrected'); ++i) await delay(25);
  assert.ok(requests.includes('/corrected'), 'The second click did not replace the slow navigation');
  await arrive(page, 'location.pathname === "/corrected" && document.title === "Local"');
  await checkContext();
  // Bypass the search box. The browser must also refuse the regular WebUIs
  // when navigating directly to them in the same private tab.
  for (const url of ['chrome://wayfinch/', 'chrome://wayfinch-settings/']) {
    const result = await page.call('Page.navigate', {url});
    assert.equal(result.errorText, 'net::ERR_INVALID_URL', url);
    await arrive(page, 'location.protocol === "chrome-error:" && document.readyState === "complete"');
    assert.deepEqual(await page.js('Object.getOwnPropertyNames(window).filter(name => /^wayfinch/i.test(name))'), []);
    assert.equal(await page.js('document.querySelector("#settings, #features, #new-tab, [data-open]")'), null);
    await checkContext();
  }
  // Late enough to catch any scripted attempt that was only slow.
  assert.deepEqual(requests, ['/click?from=private', '/enter?from=private', '/waiting', '/corrected']);
}

export async function checkPrivate(browser, data) {
  assert.ok(!fs.existsSync(data), 'Private window checks need a new profile');
  // A regular appearance that a private window must neither show nor change.
  const profile = path.join(data, 'Default', 'Wayfinch');
  fs.mkdirSync(profile, {recursive: true});
  fs.writeFileSync(path.join(profile, 'appearance.json'),
      JSON.stringify({version: 1, appearance: {palette: 'Fern', mode: 'dark'}}));
  const before = snapshot(profile);

  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/waiting') return;  // The second navigation cancels this one.
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Cache-Control', 'no-store');
    res.end('<!doctype html><link rel="icon" href="data:,"><title>Local</title>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const site = 'http://127.0.0.1:' + server.address().port + '/';
  try {
    let search;
    await browser(async (open, send) => {
      search = await choosePrivateSearch(open, send);
      await markSite(await open(site + 'regular'), 'regular');
    }, false, data);
    assert.deepEqual(snapshot(profile), before, 'Reading setup and setting search must leave appearance alone');
    requests.length = 0;
    await browser(async (open, send, loaded) => {
      const unloaded = () => assert.ok(!loaded('blocking') && !loaded('recall'),
          'A private window must not load optional features');
      unloaded();
      await checkWindow(open, send, requests, site, search.host);
      unloaded();
      assert.deepEqual(snapshot(profile), before, 'Private browsing must not write to the regular Wayfinch folder');
    }, false, data, ['--incognito']);
    assert.deepEqual(snapshot(profile), before, 'Closing a private window must leave the profile alone');
    await browser(async (open, send) => {
      await checkSavedSearch(open, search);
      const regular = await open(site + 'return');
      assert.deepEqual(await siteState(regular), ['regular', 'test=regular']);
      const another = await openPrivate(open, send, regular);
      await visitPrivate(another, site + 'return-private');
      assert.deepEqual(await siteState(another), [null, ''], 'Private site data survived a restart');
      await markSite(another, 'temporary');
      await send('Target.closeTarget', {targetId: another.targetId});
      await regular.wait('!document.hidden');
      assert.deepEqual(await siteState(regular), ['regular', 'test=regular']);
      const reopened = await privateFromHome(open, send);
      await visitPrivate(reopened, site + 'reopened');
      assert.deepEqual(await siteState(reopened), [null, ''], 'Closing the last private window must clear site data');
    }, false, data);
  } finally {
    server.close();
    server.closeAllConnections();
  }

  // Closing must not write either, there or in another profile's folder.
  assert.deepEqual(snapshot(profile), before, 'Closing must not write to the regular Wayfinch folder');
  assert.deepEqual(fs.readdirSync(data, {recursive: true}).filter(name => path.basename(name) === 'Wayfinch'),
      [path.join('Default', 'Wayfinch')]);

  // The upstream config also owns guest browsing. Its page must remain
  // usable without inheriting either of the Wayfinch new-tab handlers.
  await browser(async (open, send, loaded) => {
    const guest = await open();
    await guest.wait('document.readyState === "complete" && !!document.body?.innerText.trim()');
    assert.equal(await guest.js('location.href'), newTab);
    assert.deepEqual(await guest.js('Object.getOwnPropertyNames(window).filter(name => /^wayfinch/i.test(name))'), []);
    assert.equal(await guest.js('document.querySelector(' +
        '"#welcome, #setup-button, #search-choice, script[src*=private-tab]")'), null);
    assert.ok(!loaded('blocking') && !loaded('recall'));
  }, false, data + '-guest', ['--guest']);
  // Exercise the disabled value through a disposable preference without
  // changing policy on the test machine. A forged click must fail too.
  const restricted = data + '-no-private';
  fs.mkdirSync(path.join(restricted, 'Default'), {recursive: true});
  fs.writeFileSync(path.join(restricted, 'Default', 'Preferences'), JSON.stringify({incognito: {mode_availability: 1}}));
  await browser(async (open, send) => {
    const home = await open();
    await home.wait('document.documentElement.hasAttribute("data-ready")');
    assert.equal(await home.js('document.querySelector("#private-window").hidden'), true);
    await home.js(`document.querySelector('h1').addEventListener('click', () =>
        chrome.send('wayfinchPrivateWindow'), {once: true})`);
    await home.press('h1');
    await delay(300);
    assert.equal((await send('Target.getTargets')).targetInfos.filter(t => t.type === 'page').length, 1);
    const page = await open('chrome://wayfinch-settings/#browsing');
    await page.wait('document.documentElement.hasAttribute("data-ready") && ' +
        'saved.searchEngine?.editable && !pending.length && !readNext');
    assert.deepEqual(await page.js('saved.privateSearchEngine'), {unavailable: true});
    assert.equal(await page.js('"privateSearchName" in saved'), false);
    assert.equal(await page.js(picker + '.disabled && document.querySelector("#private-search-more").hidden'), true);
    // Even a valid engine identifier and real activation cannot override this.
    const id = await page.js('saved.searchEngine.value');
    assert.ok(id);
    await page.press('h1');
    assert.ok((await page.js(setting('privateSearchEngine', id))).error);
    await page.press('h1');
    await page.js('chrome.send("wayfinchOpen", ["privateSearch"])');
    await delay(300);
    assert.equal(await page.js('location.host'), 'wayfinch-settings');
  }, false, restricted);
  console.log('Private shortcut, disabled command, isolation, gestures, navigation, search, layout, accessibility and guest handling passed');
}

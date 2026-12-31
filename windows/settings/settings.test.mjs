// SPDX-License-Identifier: MPL-2.0
// Run with node --test windows/settings/settings.test.mjs
// Covers page logic with stand-in elements, plus markup, IDs and resources.
// test-settings.mjs checks saving, gestures and layout in a real browser.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const html = read('index.html');
const css = read('settings.css');
const script = read('settings.js');
const switches = ['windowColors', 'verticalTabs', 'tabSearch', 'wideAddress', 'fullUrls', 'home',
  'bookmarkButton', 'featuresButton', 'sidebarButton', 'askDownload', 'searchSuggestions'];
const destinations = ['newtab', 'startup', 'privateSearch', 'search', 'downloads', 'clearData', 'permissions', 'security',
  'privacy', 'features', 'advanced', 'components', 'credits', 'maintenance', 'defaultApps'];
const windowsActions = {maintenance: 'installed', defaultApps: 'registered'};
const opens = [...html.matchAll(/data-open="([^"]+)"/g)].map(match => match[1]);
const plain = value => JSON.parse(JSON.stringify(value));

function state({appearance, ...rest} = {}) {
  const setting = value => ({value, editable: true});
  return {
    appearance: {palette: 'Saffron', mode: 'system', ...appearance},
    home: setting(false), bookmarks: {...setting('newtab'), canHide: true},
    wideAddress: setting(false), bookmarkButton: setting(true), sidebar: setting('always'),
    verticalTabs: setting(false), tabSearch: setting(true), fullUrls: setting(false),
    windowColors: setting(true), featuresButton: setting(true), askDownload: setting(false),
    sidebarButton: setting(false), searchSuggestions: setting(false),
    build: {brave: '1.2.3', chromium: '4.5.6.7', credits: true},
    privateSearchName: 'Other Search',
    privateSearchEngine: {...setting('31'), options: [{value: '30', name: 'Example Search'},
      {value: '31', name: 'Other Search'}]},
    startup: setting('newtab'), searchName: 'Example Search',
    searchEngine: {...setting('30'), options: [{value: '30', name: 'Example Search'},
      {value: '31', name: 'Other Search'}]}, ...rest,
  };
}

function load() {
  const sent = [];
  const nodes = new Map();
  const radios = [];
  const element = (attributes = '') => ({
    dataset: {}, handlers: {}, children: [], attributes: {}, value: '', textContent: '',
    disabled: /\sdisabled\b/.test(attributes), hidden: /\shidden\b/.test(attributes),
    addEventListener(name, run) { this.handlers[name] = run; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    focus() {},
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; },
  });
  const radio = group => {
    let checked = false;
    const node = Object.assign(element(), {name: group});
    Object.defineProperty(node, 'checked', {
      get: () => checked,
      set(on) {
        if (on) for (const other of radios) if (other !== node && other.name === node.name) other.checked = false;
        checked = on;
      },
    });
    radios.push(node);
    return node;
  };
  for (const [, tag, id] of html.matchAll(/(<\w+[^>]*\sid="([^"]+)"[^>]*>)/g)) nodes.set('#' + id, element(tag));
  for (const mode of ['system', 'light', 'dark']) {
    nodes.set('#mode-' + mode, Object.assign(radio('mode'), {value: mode}));
  }
  nodes.set('#palettes .choices', Object.assign(element(), {
    append(label) {
      const [input, tile] = label.children;
      nodes.set('#' + input.id, input);
      nodes.set('#' + input.id + ' + .tile img', tile.children[0]);
    },
  }));
  const buttons = opens.map(open => Object.assign(element(), {dataset: {open}}));
  const document = Object.assign(element(), {
    hidden: false, documentElement: element(),
    createElement: tag => tag === 'input' ? radio('') : element(),
    querySelector(selector) {
      const group = /^input\[name="(\w+)"\]:checked$/.exec(selector)?.[1];
      const node = group ? radios.find(item => item.name === group && item.checked) : nodes.get(selector);
      assert(node, 'Missing ' + selector);
      return node;
    },
    activeElement: null,
    querySelectorAll: selector => selector === '[data-open]' ? buttons : [],
  });
  const window = Object.assign(element(), {matchMedia: () => Object.assign(element(), {matches: false})});
  const chrome = {send: (name, args = []) => sent.push(plain([name, ...args]))};
  vm.runInNewContext(script, {window, document, chrome});
  const get = selector => document.querySelector(selector);
  const page = {
    sent, document, get, buttons, root: document.documentElement,
    show: () => window.handlers.pageshow(),
    changed: () => window.wayfinchChanged(),
    reply: data => window.wayfinchSettings(data),
    setupFailed: name => window.wayfinchSetupFailed(name),
    take: () => sent.splice(0),
    message: () => get('#message').textContent,
    look(key, value) {
      const target = get('#' + key + '-' + value.toLowerCase());
      target.checked = true;
      get('#' + key + 's').handlers.change({target});
    },
    toggle(id, on) { get('#' + id).checked = on; get('#' + id).handlers.change(); },
    startup(value) { get('#startup').value = value; get('#startup').handlers.change(); },
  };
  return page;
}

function ready(data = state()) {
  const page = load();
  page.show();
  page.reply(data);
  page.take();
  return page;
}

const set = (...args) => ['wayfinchSet', ...args];
const readRequest = ['wayfinchSettings'];

test('controls stay disabled until a complete state arrives', () => {
  const page = load();
  const controls = ['palettes', 'modes', 'startup', 'bookmarks', 'sidebar', 'searchEngine',
    'privateSearchEngine', ...switches];
  const disabled = () => controls.filter(id => page.get('#' + id).disabled);
  assert.deepEqual(page.sent, []);
  page.show();
  assert.deepEqual(page.sent, [readRequest]);
  assert.equal(page.get('#settings').attributes['aria-busy'], 'true');
  for (const bad of [undefined, {}, state({appearance: {palette: '../other'}}), state({appearance: {mode: 'sepia'}})]) {
    page.reply(bad);
    assert.deepEqual(disabled(), controls);
    assert.equal(page.root.dataset.ready, undefined);
    assert.equal(page.root.dataset.palette, 'Saffron');
    assert.match(page.message(), /Could not read settings/);
  }
  page.show();
  page.reply(state({appearance: {palette: 'Harbor', mode: 'dark'}}));
  assert.deepEqual(disabled(), []);
  assert.equal(page.root.dataset.ready, '');
  assert.equal(page.message(), '');
  assert.equal(page.get('#lockup').src, 'harbor/lockup-dark.svg');
  assert.equal(page.get('#searchEngine').value, '30');
  assert.equal(page.get('#searchEngine').children[0].textContent, 'Example Search');
  assert.equal(page.get('#settings').attributes['aria-busy'], 'false');
});

test('the provider selector uses only host choices and shows enforced defaults as text', () => {
  const page = ready();
  const control = page.get('#searchEngine');
  control.value = '31';
  control.handlers.change();
  assert.deepEqual(page.take(), []);
  assert.equal(page.get('#search-actions').hidden, false);
  page.get('#cancel-search').handlers.click();
  assert.equal(control.value, '30');
  assert.equal(page.get('#search-actions').hidden, true);
  control.value = '31';
  control.handlers.change();
  page.get('#apply-search').handlers.click({isTrusted: true});
  assert.deepEqual(page.take(), [set('searchEngine', '31')]);
  const name = '<untrusted search engine name>';
  page.reply(state({searchName: name, searchEngine: {value: '', managed: true, editable: false, options: []}}));
  assert.equal(control.disabled, true);
  assert.equal(control.children.length, 1);
  assert.equal(control.children[0].textContent, name);
  assert.match(page.get('#searchEngine-note').textContent, /managed/);
  page.reply(state());
  assert.equal(control.disabled, false);
  assert.equal(control.value, '30');
  assert.equal(page.get('#searchEngine-note').hidden, true);
});

test('regular and private choices wait for separate confirmations and follow other windows', () => {
  const page = ready();
  const regular = page.get('#searchEngine');
  const privateSelect = page.get('#privateSearchEngine');
  regular.value = '31';
  regular.handlers.change();
  privateSelect.value = '30';
  privateSelect.handlers.change();
  assert.equal(page.get('#current-search').textContent, 'Not saved yet. Regular windows still use Example Search.');
  assert.equal(page.get('#current-private-search').textContent, 'Not saved yet. Private windows still use Other Search.');
  page.get('#apply-private-search').handlers.click({isTrusted: false});
  assert.deepEqual(page.take(), []);
  page.changed();
  page.reply(state({home: {value: true, editable: true}}));
  assert.deepEqual(page.take(), [readRequest]);
  assert.equal(privateSelect.value, '30');
  page.get('#apply-private-search').handlers.click({isTrusted: true});
  assert.deepEqual(page.take(), [set('privateSearchEngine', '30')]);
  const updated = state({privateSearchName: 'Example Search'});
  updated.privateSearchEngine.value = '30';
  page.reply(updated);
  assert.equal(page.get('#private-search-actions').hidden, true);
  assert.equal(page.get('#search-actions').hidden, false);
  assert.equal(regular.value, '31');
  assert.equal(page.message(), '');
  // A choice removed by a different window cannot be confirmed later.
  privateSelect.value = '31';
  privateSelect.handlers.change();
  page.reply(state({privateSearchEngine: {managed: true, editable: false, value: '', options: []}}));
  assert.equal(privateSelect.disabled, true);
  assert.equal(page.get('#private-search-actions').hidden, true);
  assert.equal(page.get('#private-search-more').hidden, true);
  page.get('#apply-private-search').handlers.click({isTrusted: true});
  assert.deepEqual(page.take(), []);
});

test('a missing private engine can be replaced without assuming a default', () => {
  const page = ready(state({
    privateSearchName: '',
    privateSearchEngine: {value: '', editable: true, options: [{value: '30', name: 'Example Search'}]},
  }));
  const select = page.get('#privateSearchEngine');
  assert.equal(select.value, '');
  assert.equal(select.children[0].textContent, 'Choose a search engine');
  assert.equal(select.children[0].disabled, true);
  select.value = '30';
  select.handlers.change();
  assert.equal(page.get('#current-private-search').textContent, 'Not saved yet. No search engine is selected.');
  page.get('#cancel-private-search').handlers.click();
  assert.equal(select.value, '');
  assert.deepEqual(page.take(), []);
  page.reply(state({privateSearchEngine: {editable: false, value: '', options: []}}));
  assert.equal(page.get('#private-search-more').hidden, false);
  assert.match(page.get('#privateSearchEngine-note').textContent, /More private search settings/);
  page.reply(state({privateSearchEngine: {loading: true}}));
  assert.equal(page.get('#private-search-more').hidden, true);
  page.reply(state({privateSearchEngine: {unavailable: true}}));
  assert.equal(select.disabled, true);
  assert.match(page.get('#privateSearchEngine-note').textContent, /Private windows are unavailable/);
  assert.equal(page.get('#private-search-more').hidden, true);
});

test('site defaults follow policy and show only available permissions', () => {
  const page = ready();
  assert.equal(page.get('#permissions').hidden, true);
  const available = {
    camera: {value: 'ask', editable: true}, microphone: {value: 'block', editable: false},
    location: {value: 'custom', editable: true}, notifications: {value: 'allow', editable: false},
  };
  page.reply(state(available));
  assert.equal(page.get('#permissions').hidden, false);
  for (const [id, {value, editable}] of Object.entries(available)) {
    assert.equal(page.get('#' + id + '-row').hidden, false);
    assert.equal(page.get('#' + id).value, value);
    assert.equal(page.get('#' + id).disabled, !editable);
    assert.equal(page.get('#' + id + '-note').hidden, editable);
  }
  assert.equal(page.get('#localNetwork-row').hidden, true);
  assert.equal(page.get('#loopback-row').hidden, true);
  assert.equal(page.get('#notifications-other').textContent, 'Allowed');
  assert.equal(page.get('#location-other').textContent, 'Custom');
  assert.ok(page.get('#notifications-other').disabled && page.get('#location-other').disabled);
  assert.deepEqual(page.take(), []);
  page.get('#location').value = 'block';
  page.get('#location').handlers.change();
  assert.deepEqual(page.take(), [set('location', 'block')]);
  page.reply(state({location: {value: 'block', editable: true}}));
  assert.equal(page.get('#location-other').hidden, true);
  assert.equal(page.get('#camera-row').hidden, true);
  assert.equal(page.message(), '');
});

test('the reporting summary follows browser-wide values', () => {
  const page = ready();
  const summary = page.get('#reporting');
  assert.equal(summary.hidden, true);
  page.reply(state({reporting: {analytics: true, usage: false}}));
  assert.equal(summary.hidden, false);
  assert.match(summary.textContent, /All profiles.*analytics on.*Usage reporting off/);
  page.reply(state({reporting: {analytics: false, usage: true}}));
  assert.match(summary.textContent, /All profiles.*analytics off.*Usage reporting on/);
  assert.deepEqual(page.take(), []);
});

test('reporting actions only stop an active, editable choice on a trusted click', () => {
  const page = ready();
  const analytics = page.get('#stop-analytics');
  const usage = page.get('#stop-usage');
  assert.ok(analytics.hidden && usage.hidden);
  const canStopReporting = {analytics: true, usage: false};
  page.reply(state({reporting: {analytics: true, usage: true}, canStopReporting}));
  assert.equal(analytics.hidden, false);
  assert.equal(usage.hidden, true);
  analytics.handlers.click({isTrusted: false});
  usage.handlers.click({isTrusted: true});
  assert.deepEqual(page.take(), []);
  analytics.handlers.click({isTrusted: true});
  analytics.handlers.click({isTrusted: true});
  assert.deepEqual(page.take(), [set('analytics', false)]);
  page.reply(state({reporting: {analytics: false, usage: true}, canStopReporting}));
  assert.equal(analytics.hidden, true);
  assert.equal(page.message(), '');
  analytics.handlers.click({isTrusted: true});
  assert.deepEqual(page.take(), []);
});

test('About shows build numbers as text and follows the profile appearance', () => {
  const page = ready();
  assert.equal(page.get('#brave-version').textContent, '1.2.3');
  assert.equal(page.get('#chromium-version').textContent, '4.5.6.7');
  assert.equal(page.get('#credits').hidden, false);
  page.reply(state({build: undefined, appearance: {palette: 'Fern', mode: 'dark'}}));
  assert.equal(page.get('#about-mark').src, 'fern/mark-dark.svg');
  assert.equal(page.get('#brave-version').textContent, '—');
  assert.equal(page.get('#chromium-version').textContent, '—');
  assert.equal(page.get('#credits').hidden, true);
  assert.deepEqual(page.take(), []);
});

test('Windows actions appear only when this copy is installed or registered', () => {
  for (const name of Object.keys(windowsActions)) {
    assert.match(html, new RegExp(`<div id="${name}-row" class="row" hidden>`));
  }
  const page = ready();
  const shown = () => Object.keys(windowsActions).filter(name => !page.get('#' + name + '-row').hidden);
  // An unpacked copy omits the fields. Only a real true can offer an action.
  for (const [build, expected] of [
    [undefined, []], [{}, []], [{installed: false, registered: false}, []], [{installed: 'true', registered: 1}, []],
    [{installed: true}, ['maintenance']], [{registered: true}, ['defaultApps']],
    [{installed: true, registered: true}, ['maintenance', 'defaultApps']], [undefined, []],
  ]) {
    page.reply(state({build}));
    assert.deepEqual(shown(), expected, JSON.stringify(build));
    for (const button of page.buttons.filter(item => item.dataset.open in windowsActions)) {
      button.handlers.click({isTrusted: false});
      assert.deepEqual(page.take(), [], 'A scripted click must do nothing');
      button.handlers.click({isTrusted: true});
      const name = button.dataset.open;
      assert.deepEqual(page.take(), expected.includes(name) ? [['wayfinchOpen', name]] : []);
    }
    assert.equal(page.message(), '');
  }
});

test('About shows the release version only when an installed copy reports one', () => {
  assert.match(html, /<p id="release-version" hidden><\/p>/);
  const page = ready();
  const release = page.get('#release-version');
  for (const [build, expected] of [
    [undefined, ''], [{version: '0.1.0.1'}, ''], [{installed: false, version: '0.1.0.1'}, ''],
    [{installed: 'true', version: '0.1.0.1'}, ''], [{installed: true}, ''], [{installed: true, version: ''}, ''],
    [{installed: true, version: '0.1.0.1'}, 'Version 0.1.0.1'], [{installed: true, version: '0.1.0.2'}, 'Version 0.1.0.2'],
    [{installed: false}, ''],
  ]) {
    page.reply(state({build}));
    assert.equal(release.textContent, expected, JSON.stringify(build));
    assert.equal(release.hidden, !expected, JSON.stringify(build));
  }
});

test('a failed Setup launch is announced without settling a pending save', () => {
  assert.match(html, /<p id="message" role="alert"><\/p>/);
  const build = {installed: true, registered: true};
  const page = ready(state({build}));
  const press = name => page.buttons.find(item => item.dataset.open === name).handlers.click({isTrusted: true});
  page.toggle('home', true);
  press('maintenance');
  assert.deepEqual(page.take(), [set('home', true), ['wayfinchOpen', 'maintenance']]);
  page.setupFailed('maintenance');
  assert.match(page.message(), /Wayfinch Setup didn’t open.*Installed apps/);
  assert.equal(page.get('#settings').attributes['aria-busy'], 'true');
  assert.equal(page.get('#home').checked, true);
  // The host asks for a fresh state too. It has to wait for the save's own reply.
  page.changed();
  assert.deepEqual(page.take(), []);
  page.reply(state({build, home: {value: true, editable: true}}));
  assert.deepEqual(page.take(), [readRequest]);
  page.reply(state({home: {value: true, editable: true}}));
  assert.equal(page.get('#home').checked, true);
  assert.equal(page.get('#maintenance-row').hidden, true);
  assert.equal(page.get('#settings').attributes['aria-busy'], 'false');
  assert.match(page.message(), /Wayfinch Setup didn’t open/);

  // Trying again clears the old text, so that a repeat is announced.
  page.changed();
  page.reply(state({build}));
  press('defaultApps');
  assert.equal(page.message(), '');
  page.setupFailed('defaultApps');
  assert.match(page.message(), /Windows Settings didn’t open.*Default apps/);
  const text = page.message();
  for (const name of [undefined, 'constructor', 'features', '<b>']) page.setupFailed(name);
  assert.equal(page.message(), text);
});

test('an action that disappears hands its focus to the About heading', () => {
  const both = state({build: {installed: true, registered: true}});
  for (const name of Object.keys(windowsActions)) {
    const page = ready(both);
    let moved = 0;
    page.get('#about-title').focus = () => ++moved;
    page.document.activeElement = page.get('#' + name);
    page.reply(both);
    assert.equal(moved, 0, name);
    page.reply(state());
    assert.equal(moved, 1, name);
  }
  assert.match(html, /<h2 id="about-title" tabindex="-1">/);
});

test('About names the build, keeps its warning and separates component updates', () => {
  const about = html.slice(html.indexOf('<section id="about"')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(about, /Wayfinch Development Windows x64 test build/);
  assert.match(about, /unsigned and has no automatic Wayfinch updates/);
  assert.match(about, /signed update file \(\.wfu\) from this PC/);
  assert.match(about, /Choose your default browser in Windows\. Wayfinch won’t change it/);
  assert.match(about, /They don’t update Wayfinch or the engine versions above/);
  // Nothing here checks online or knows which browser is the default.
  assert.doesNotMatch(about, /check(?:ing)? for (?:Wayfinch )?updates|up to date|is your default/i);
});

test('managed and missing settings show their value, explain why and stay locked', () => {
  const {askDownload, ...rest} = state({
    home: {value: true, editable: false}, startup: {value: 'restore', editable: false},
  });
  const page = ready(rest);
  assert.equal(page.get('#home').checked, true);
  assert.equal(page.get('#startup').value, 'restore');
  for (const id of ['home', 'startup']) {
    assert.equal(page.get('#' + id).disabled, true, id);
    assert.equal(page.get(`#${id}-note`).hidden, false, id);
    assert.match(page.get(`#${id}-note`).textContent, /managed/, id);
  }
  assert.equal(page.get('#askDownload').checked, false);
  assert.equal(page.get('#askDownload').disabled, true);
  assert.match(page.get('#askDownload-note').textContent, /unavailable/);
  assert.equal(page.get('#bookmarks').disabled, false);
  assert.equal(page.get('#bookmarks-note').hidden, true);
  // Lifting the policy unlocks the open page.
  page.changed();
  page.reply(state());
  assert.equal(page.get('#home').disabled, false);
  assert.equal(page.get('#home-note').hidden, true);
  assert.equal(page.get('#home-note').textContent, '');
});

test('tab and URL switches save their own setting and respect policy', () => {
  const page = ready();
  for (const [id, value] of [['verticalTabs', true], ['tabSearch', false], ['fullUrls', true]]) {
    assert.equal(page.get('#' + id).checked, !value, id);
    page.toggle(id, value);
    assert.deepEqual(page.take(), [set(id, value)]);
    page.reply(state({[id]: {value, editable: true}}));
    assert.equal(page.get('#' + id).checked, value, id);
    assert.equal(page.message(), '');
    page.changed();
    page.take();
    page.reply(state({[id]: {value, editable: false}}));
    assert.equal(page.get('#' + id).checked, value, id);
    assert.equal(page.get('#' + id).disabled, true, id);
    assert.match(page.get(`#${id}-note`).textContent, /managed/, id);
    // A policy explains itself. Only an unsupported setting disappears.
    assert.equal(page.get('#verticalTabs-row').hidden, false);
    page.changed();
    page.take();
    page.reply(state());
  }
});

test('window colors are saved apart from the palette and mode', () => {
  const look = {palette: 'Fern', mode: 'dark'};
  const page = ready(state({appearance: look}));
  const control = page.get('#windowColors');
  const kept = () => {
    assert.deepEqual(plain(page.root.dataset), {...look, ready: ''});
    assert.equal(page.get('#palette-fern').checked, true);
    assert.equal(page.get('#mode-dark').checked, true);
    for (const id of ['palettes', 'modes']) assert.equal(page.get('#' + id).disabled, false, id);
  };
  assert.equal(control.checked, true);
  page.toggle('windowColors', false);
  assert.deepEqual(page.take(), [set('windowColors', false)]);
  page.reply(state({appearance: look, windowColors: {value: false, editable: true}}));
  assert.equal(control.checked, false);
  assert.equal(page.message(), '');
  kept();
  // Changing the look leaves the switch off.
  page.look('palette', 'Iris');
  assert.deepEqual(page.take(), [set('palette', 'Iris')]);
  page.reply(state({appearance: {...look, palette: 'Iris'}, windowColors: {value: false, editable: true}}));
  assert.equal(page.root.dataset.palette, 'Iris');
  assert.equal(control.checked, false);
  // A managed or missing switch locks itself, not the palette and mode.
  for (const [windowColors, reason] of [[{value: false, editable: false}, /managed/], [undefined, /unavailable/]]) {
    page.changed();
    page.reply(state({appearance: look, windowColors}));
    assert.equal(control.checked, false);
    assert.equal(control.disabled, true);
    assert.equal(page.get('#windowColors-note').hidden, false);
    assert.match(page.get('#windowColors-note').textContent, reason);
    kept();
  }
});

test('vertical tabs disappear only where they are unsupported', () => {
  const page = ready(state({verticalTabs: {value: false, editable: false, unavailable: true}}));
  assert.equal(page.get('#verticalTabs-row').hidden, true);
  assert.equal(page.get('#verticalTabs').disabled, true);
  for (const id of ['tabSearch', 'fullUrls']) assert.equal(page.get('#' + id).disabled, false, id);
  assert.equal(page.message(), '');
  page.changed();
  page.reply(state());
  assert.equal(page.get('#verticalTabs-row').hidden, false);
  assert.equal(page.get('#verticalTabs').disabled, false);
  assert.equal(page.get('#verticalTabs-note').hidden, true);
});

test('custom startup is shown but edited elsewhere', () => {
  const page = ready();
  assert.equal(page.get('#startup-custom').hidden, true);
  assert.equal(page.get('#startup-link').textContent, 'Choose specific startup pages');
  const custom = editable => {
    page.changed();
    page.reply(state({startup: {value: 'custom', editable}}));
    assert.equal(page.get('#startup').value, 'custom');
    assert.equal(page.get('#startup').disabled, true);
    assert.equal(page.get('#startup-custom').hidden, false);
    assert.equal(page.get('#startup-link').textContent, 'Edit startup pages');
    return page.get('#startup-note').textContent;
  };
  assert.match(custom(true), /startup pages below/);
  assert.match(custom(false), /managed/);
  page.changed();
  page.reply(state());
  assert.equal(page.get('#startup').disabled, false);
  assert.equal(page.get('#startup-custom').hidden, true);
  assert.equal(page.get('#startup-note').hidden, true);
});

test('unreadable appearance locks only appearance', () => {
  const page = ready(state({appearance: {unreadable: true}}));
  for (const id of ['palettes', 'modes']) assert.equal(page.get('#' + id).disabled, true);
  assert.equal(page.get('#appearance-note').hidden, false);
  assert.match(page.get('#appearance-note').textContent, /left intact/);
  for (const id of ['windowColors', 'home']) assert.equal(page.get('#' + id).disabled, false, id);
  assert.deepEqual(page.sent, []);
  page.changed();
  page.reply(state());
  assert.equal(page.get('#palettes').disabled, false);
  assert.equal(page.get('#appearance-note').hidden, true);
});

test('a denied save returns to the saved value and says so', () => {
  const page = ready();
  const denied = (act, request, restored, reply = state()) => {
    act();
    assert.equal(page.message(), '');
    assert.deepEqual(page.take(), [request]);
    page.reply(reply);
    assert(restored(), 'Not rolled back: ' + request);
    assert.match(page.message(), reply?.error ? /^Disk full$/ : /Could not save/);
    assert.deepEqual(page.take(), []);
  };
  denied(() => page.toggle('home', true), set('home', true), () => !page.get('#home').checked);
  denied(() => page.startup('restore'), set('startup', 'restore'), () => page.get('#startup').value === 'newtab');
  denied(() => page.look('palette', 'Fern'), set('palette', 'Fern'),
      () => page.root.dataset.palette === 'Saffron' && page.get('#mode-system').checked);
  denied(() => page.toggle('home', true), set('home', true), () => !page.get('#home').checked,
      {...state(), error: 'Disk full'});
  // A malformed reply is not proof of a save.
  denied(() => page.toggle('home', true), set('home', true), () => !page.get('#home').checked, undefined);
  page.toggle('home', true);
  page.reply(state({home: {value: true, editable: true}}));
  assert.equal(page.get('#home').checked, true);
  assert.equal(page.message(), '');
});

test('each choice is sent with its own gesture and older replies do not clobber it', () => {
  const page = ready();
  page.look('palette', 'Fern');
  page.look('palette', 'Iris');
  page.look('mode', 'dark');
  assert.deepEqual(page.take(), [set('palette', 'Fern'), set('palette', 'Iris'), set('mode', 'dark')]);
  // Neither the older success nor a silent denial may move the visible choice.
  page.reply(state());
  assert.equal(page.root.dataset.palette, 'Iris');
  assert.equal(page.get('#mode-dark').checked, true);
  assert.equal(page.message(), '');
  assert.equal(page.get('#settings').attributes['aria-busy'], 'true');
  page.reply(state({appearance: {palette: 'Iris', mode: 'system'}}));
  assert.equal(page.get('#mode-dark').checked, true);
  page.reply(state({appearance: {palette: 'Iris', mode: 'dark'}}));
  assert.equal(page.root.dataset.palette, 'Iris');
  assert.deepEqual(page.take(), []);
  assert.equal(page.get('#settings').attributes['aria-busy'], 'false');
});

test('a stale tab changes only its own field and accepts a newer choice from another window', () => {
  const page = ready();
  page.changed();
  page.look('mode', 'dark');
  assert.deepEqual(page.take(), [readRequest, set('mode', 'dark')]);
  page.reply(state({appearance: {palette: 'Harbor'}}));
  page.reply(state({appearance: {palette: 'Harbor', mode: 'dark'}}));
  assert.equal(page.root.dataset.palette, 'Harbor');
  assert.equal(page.root.dataset.mode, 'dark');
  assert.equal(page.message(), '');
  page.look('palette', 'Iris');
  assert.deepEqual(page.take(), [set('palette', 'Iris')]);
  page.reply(state({appearance: {palette: 'Iris', mode: 'light'}}));
  assert.equal(page.root.dataset.mode, 'light');
  assert.equal(page.message(), '');
});

test('choices made during a read or another save survive those replies', () => {
  const page = ready();
  page.changed();
  page.toggle('home', true);
  page.startup('restore');
  assert.deepEqual(page.take(), [readRequest, set('home', true), set('startup', 'restore')]);
  page.reply(state());
  assert.equal(page.get('#home').checked, true);
  assert.deepEqual(page.take(), []);
  page.reply(state({home: {value: true, editable: true}}));
  assert.equal(page.get('#startup').value, 'restore');
  assert.deepEqual(page.take(), []);
  // The failed save settles last, and must not undo the one that worked.
  page.reply(state({home: {value: true, editable: true}}));
  assert.equal(page.get('#startup').value, 'newtab');
  assert.equal(page.get('#home').checked, true);
  assert.match(page.message(), /Could not save/);
});

test('live updates are merged, wait for saves and skip hidden pages', () => {
  const page = ready();
  page.toggle('home', true);
  page.changed();
  page.changed();
  assert.deepEqual(page.take(), [set('home', true)]);
  page.reply(state({home: {value: true, editable: true}}));
  assert.deepEqual(page.take(), [readRequest]);
  page.reply(state({appearance: {palette: 'Canyon', mode: 'light', recording: true},
    bookmarks: {value: 'always', editable: true, canHide: false}}));
  assert.equal(page.root.dataset.palette, 'Canyon');
  assert.equal(page.get('#bookmarks').value, 'always');
  assert.equal(page.get('#bookmarks-never').hidden, true);
  assert.equal(page.get('#home').checked, false);
  assert.match(page.get('#feature-summary').textContent, /recording pages/);
  assert.deepEqual(page.take(), []);

  page.document.hidden = true;
  page.changed();
  page.document.handlers.visibilitychange();
  assert.deepEqual(page.take(), []);
  page.document.hidden = false;
  page.document.handlers.visibilitychange();
  assert.deepEqual(page.take(), [readRequest]);
});

test('an outdated save error clears once the newer choice is saved', () => {
  const page = ready();
  page.startup('restore');
  page.startup('newtab');
  page.reply({...state(), error: 'Could not save'});
  page.reply(state());
  assert.equal(page.message(), '');
});

test('buttons send only fixed destination names, even before settings load', () => {
  assert.deepEqual([...opens].sort(), [...destinations].sort());
  const page = load();
  for (const button of page.buttons) button.handlers.click({isTrusted: false});
  assert.deepEqual(page.sent, []);
  for (const button of page.buttons) button.handlers.click({isTrusted: true});
  // The two actions outside the browser wait for the host's installation state.
  assert.deepEqual(page.sent, opens.filter(name => !(name in windowsActions)).map(name => ['wayfinchOpen', name]));
  // The host owns every address and every privileged action.
  const messages = [...script.matchAll(/chrome\.(\w+)(?:\('(\w+)')?/g)].map(match => match[1] + ':' + match[2]);
  assert.deepEqual([...new Set(messages)].sort(), ['send:wayfinchOpen', 'send:wayfinchSet', 'send:wayfinchSettings']);
  // The permission name is the sole use of 'location' on this page.
  assert.doesNotMatch(script.replace("'location'", ''), /location|window\.open|history\.|postMessage/);
});

test('markup is self-contained, locked by default and correctly linked', () => {
  assert.doesNotMatch(html, /\sstyle=|<style|\son\w+=|<script(?![^>]*\bsrc=)|<(?:iframe|form|object|embed)|https?:/);
  assert.doesNotMatch(css + script, /https?:|url\(|@import|innerHTML|insertAdjacentHTML|eval\(|fetch\(|localStorage/);
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const [, list] of html.matchAll(/\s(?:for|aria-labelledby|aria-describedby)="([^"]+)"/g)) {
    for (const id of list.split(/\s+/)) assert(ids.includes(id), 'Missing ' + id);
  }
  // Links may only jump within the page.
  const links = [...html.matchAll(/<a\s[^>]*href="([^"]+)"/g)].map(match => match[1]);
  const sections = [...html.matchAll(/<section id="([^"]+)"/g)].map(match => '#' + match[1]);
  assert.deepEqual(links, sections);
  for (const [tag] of html.matchAll(/<(?:select|fieldset|input[^>]*type="checkbox")[^>]*>/g)) {
    assert.match(tag, /\sdisabled\b/);
  }
  for (const [tag] of html.matchAll(/<button[^>]*>/g)) assert.match(tag, /type="button"/);
});

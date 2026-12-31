// SPDX-License-Identifier: MPL-2.0
// Run with node --test windows/new_tab/new-tab.test.mjs
// Covers page logic with stand-in elements, plus colors, IDs and resources.
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const html = read('index.html');
const css = read('../palettes.css') + read('new-tab.css');
const script = read('new-tab.js');
const brand = JSON.parse(read('../../brand/Colors.json'));
const names = ['Saffron', 'Harbor', 'Bluejay', 'Fern', 'Bramble', 'Iris', 'Canyon', 'Graphite'];

function load(systemDark = false) {
  const sent = [];
  const nodes = new Map();
  const radios = [];
  const element = () => ({
    dataset: {}, handlers: {}, children: [], value: '', focused: 0, attributes: {}, scrolled: 0,
    addEventListener(name, run) { this.handlers[name] = run; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute(name, value) { this.attributes[name] = value; },
    scrollIntoView() { this.scrolled++; },
    toggleAttribute(name, on) { this[name] = on; },
    contains(node) { return node === this || this.children.some(child => child.contains(node)); },
    focus() { this.focused++; document.activeElement = this; }, select() {}, hidePopover() { this.hidden = true; },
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
  for (const [, id] of html.matchAll(/id="([^"]+)"/g)) nodes.set('#' + id, element());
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
  nodes.set('#engines .choices', element());
  nodes.get('#search-choice').append(...['#engines .choices', '#apply-engine', '#cancel-engine', '#search-settings']
      .map(selector => nodes.get(selector)));
  for (const [, id] of html.matchAll(/id="([^"]+)"[^>]*\shidden/g)) nodes.get('#' + id).hidden = true;
  const document = Object.assign(element(), {
    hidden: false, documentElement: element(),
    createElement: tag => tag === 'input' ? radio('') : element(),
    querySelector(selector) {
      const group = /^input\[name="(\w+)"\]:checked$/.exec(selector)?.[1];
      const node = group ? radios.find(item => item.name === group && item.checked) : nodes.get(selector);
      assert(node, 'Missing ' + selector);
      return node;
    },
  });
  const media = Object.assign(element(), {matches: systemDark});
  const window = Object.assign(element(), {
    matchMedia: () => media,
    location: {pathname: '/', hash: ''},
    history: {replaceState(_state, _title, path) {
      assert.equal(path, '/');
      window.location.hash = '';
    }},
  });
  const chrome = {send: (name, args = []) => sent.push([name, ...args])};
  vm.runInNewContext(script, {window, document, chrome});
  const get = selector => document.querySelector(selector);
  return {
    sent, media, document, window, get, root: document.documentElement,
    show: () => window.handlers.pageshow(),
    changed: () => window.wayfinchChanged(),
    provider: name => window.wayfinchProvider(name),
    reply: (palette, mode, extra) => window.wayfinchHome({palette, mode, ...extra}),
    choose(selector) {
      const target = get(selector);
      target.checked = true;
      get('#appearance').handlers.change({target});
    },
    submit(text) { get('#query').value = text; get('#search').handlers.submit({preventDefault() {}}); },
  };
}

test('an explicit setup address opens once even on an existing new tab', () => {
  const page = load();
  page.window.location.hash = '#quick-setup';
  page.show();
  page.reply('Saffron', 'system');
  assert.equal(page.get('#welcome').hidden, false);
  assert.equal(page.window.location.hash, '');
  page.get('#dismiss-welcome').handlers.click();
  page.show();
  page.reply('Saffron', 'system');
  assert.equal(page.get('#welcome').hidden, true);
  page.window.location.hash = '#unrelated';
  page.window.handlers.hashchange();
  assert.equal(page.get('#welcome').hidden, true);
  page.window.location.hash = '#quick-setup';
  page.window.handlers.hashchange();
  assert.equal(page.get('#welcome').hidden, false);
  assert.equal(page.window.location.hash, '');
  assert.deepEqual(page.sent, [['wayfinchHome'], ['wayfinchHome']]);
});

test('requests state and applies matching brand assets', () => {
  const page = load(true);
  page.show();
  assert.deepEqual(page.sent, [['wayfinchHome']]);
  assert.equal(page.get('#lockup').src, 'saffron/lockup-dark.svg');
  page.reply('Harbor', 'light');
  assert.equal(page.root.dataset.palette, 'Harbor');
  assert.equal(page.get('#lockup').src, 'harbor/lockup.svg');
  assert.equal(page.get('#palettes').disabled, false);
  page.reply('Harbor', 'system');
  assert.equal(page.get('#lockup').src, 'harbor/lockup-dark.svg');
  page.media.matches = false;
  page.media.handlers.change();
  assert.equal(page.get('#lockup').src, 'harbor/lockup.svg');
  page.reply('../other', 'dark');
  assert.equal(page.root.dataset.palette, 'Harbor');
});

test('quick choices ignore stale replies and a failed save goes back', () => {
  const page = load();
  page.show();
  page.reply('Saffron', 'system');
  page.choose('#palette-fern');
  page.choose('#mode-dark');
  assert.deepEqual(page.sent.slice(1), [
    ['wayfinchAppearance', 'palette', 'Fern'], ['wayfinchAppearance', 'mode', 'dark'],
  ]);
  page.reply('Fern', 'system');
  assert.equal(page.root.dataset.mode, 'dark');
  page.reply('Fern', 'dark');
  assert.equal(page.get('#appearance-status').textContent, '');
  page.choose('#palette-iris');
  page.reply('Fern', 'dark');
  assert.equal(page.get('#palette-fern').checked, true);
  assert.match(page.get('#appearance-status').textContent, /Could not save/);
});

function opened() {
  const page = load();
  page.show();
  page.reply('Saffron', 'system');
  page.sent.length = 0;
  return page;
}
const status = page => page.get('#appearance-status').textContent;
const look = page => [page.root.dataset.palette, page.root.dataset.mode];

test('a stale tab sends only its own change and adopts the rest', () => {
  const page = opened();
  // Another window saved Iris, but this tab has not heard about it.
  page.choose('#mode-dark');
  assert.deepEqual(page.sent, [['wayfinchAppearance', 'mode', 'dark']]);
  page.reply('Iris', 'dark');
  assert.deepEqual(look(page), ['Iris', 'dark']);
  assert.equal(page.get('#palette-iris').checked, true);
  assert.equal(status(page), '');
});

test('an outside change between quick choices is not a failed save', () => {
  const page = opened();
  page.choose('#palette-fern');
  page.choose('#mode-dark');
  page.reply('Fern', 'system');
  // Another window chose Iris after Fern was saved.
  page.reply('Iris', 'dark');
  assert.deepEqual(look(page), ['Iris', 'dark']);
  assert.equal(status(page), '');
});

test('each refused field is reported unless a newer choice for it is saved', () => {
  const page = opened();
  page.choose('#palette-fern');
  page.choose('#mode-dark');
  page.reply('Saffron', 'system');
  page.reply('Saffron', 'dark');
  assert.deepEqual(look(page), ['Saffron', 'dark']);
  assert.match(status(page), /Could not save/);

  page.choose('#palette-fern');
  assert.equal(status(page), '');
  page.choose('#palette-iris');
  page.reply('Saffron', 'dark');
  page.reply('Iris', 'dark');
  assert.deepEqual(look(page), ['Iris', 'dark']);
  assert.equal(status(page), '');
});

test('notifications during a read or write cause one later read', () => {
  const page = load();
  page.show();
  page.changed();
  page.changed();
  assert.equal(page.sent.length, 1);
  page.reply('Saffron', 'system');
  assert.deepEqual(page.sent, [['wayfinchHome'], ['wayfinchHome']]);
  page.reply('Harbor', 'light');
  assert.deepEqual(look(page), ['Harbor', 'light']);
  assert.equal(page.sent.length, 2);

  page.sent.length = 0;
  page.choose('#palette-fern');
  page.choose('#mode-dark');
  page.changed();
  page.reply('Fern', 'light');
  assert.equal(page.sent.length, 2);
  page.changed();
  page.reply('Fern', 'dark');
  assert.deepEqual(page.sent.slice(2), [['wayfinchHome']]);
  page.reply('Iris', 'dark');
  assert.deepEqual(look(page), ['Iris', 'dark']);
  assert.equal(page.sent.length, 3);

  // An idle tab reads at once.
  page.changed();
  assert.equal(page.sent.length, 4);
  page.reply('Canyon', 'dark');
  assert.deepEqual(look(page), ['Canyon', 'dark']);
});

test('an unusable reply does not lose a pending refresh', () => {
  const page = load();
  page.show();
  page.changed();
  page.reply('../other', 'dark');
  assert.equal(page.sent.length, 2);
  page.reply('Fern', 'dark');
  assert.deepEqual(look(page), ['Fern', 'dark']);
});

test('a request sent after the notification needs no extra read', () => {
  const page = load();
  page.show();
  page.changed();
  page.choose('#mode-dark');
  page.reply('Saffron', 'system');
  assert.equal(page.root.dataset.mode, 'dark');
  page.reply('Harbor', 'dark');
  assert.deepEqual(look(page), ['Harbor', 'dark']);
  assert.deepEqual(page.sent, [['wayfinchHome'], ['wayfinchAppearance', 'mode', 'dark']]);
});

test('a refusal survives the read its own notification causes', () => {
  const page = opened();
  page.choose('#palette-fern');
  page.changed();
  page.reply('Saffron', 'system');
  assert.equal(page.sent.length, 2);
  page.reply('Saffron', 'system');
  assert.deepEqual(look(page), ['Saffron', 'system']);
  assert.match(status(page), /Could not save/);

  // A new choice clears it, even while such a read is unanswered.
  page.changed();
  page.choose('#mode-dark');
  page.reply('Saffron', 'system');
  page.reply('Saffron', 'dark');
  assert.equal(status(page), '');
});

test('hidden tabs wait, then showing one rereads and clears an old refusal', () => {
  const page = opened();
  page.choose('#palette-fern');
  page.reply('Saffron', 'system');
  assert.match(status(page), /Could not save/);
  page.document.hidden = true;
  page.changed();
  assert.equal(page.sent.length, 1);
  page.document.hidden = false;
  page.document.handlers.visibilitychange();
  assert.equal(page.sent.length, 2);
  page.reply('Iris', 'light');
  assert.deepEqual(look(page), ['Iris', 'light']);
  assert.equal(status(page), '');

  // Coming back must not hide a save that is still unanswered.
  page.choose('#palette-fern');
  page.document.handlers.visibilitychange();
  page.reply('Iris', 'light');
  page.reply('Iris', 'light');
  assert.match(status(page), /Could not save/);
});

test('unreadable settings lock the choices until they can be read', () => {
  const page = load();
  page.show();
  page.reply('Saffron', 'system', {unreadable: true});
  assert.match(status(page), /Could not read/);
  assert.equal(page.get('#modes').disabled, true);
  page.changed();
  page.reply('Fern', 'dark');
  assert.equal(status(page), '');
  assert.equal(page.get('#modes').disabled, false);
});

test('navigation, features and the search shortcut act only on request', () => {
  const page = load();
  page.submit('   ');
  assert.deepEqual(page.sent, []);
  page.submit('  example.com/a b ');
  page.get('#features').handlers.click();
  assert.deepEqual(page.sent, [['wayfinchNavigate', 'example.com/a b'], ['wayfinchFeatures']]);
  let prevented = 0;
  const key = extra => page.document.handlers.keydown({key: '/', preventDefault() { prevented++; }, ...extra});
  const before = page.get('#query').focused;
  key({ctrlKey: true});
  key({target: page.get('#query')});
  assert.equal(prevented, 0);
  key({});
  assert.equal(prevented, 1);
  assert.equal(page.get('#query').focused, before + 1);
});

test('Settings is a labeled button that opens only on a real click', () => {
  assert.match(html, /<button id="settings"[^>]* type="button">Settings<\/button>\s*<button id="appearance-button"/);
  const page = load();
  // Settings must work before the saved appearance arrives.
  const click = page.get('#settings').handlers.click;
  click({isTrusted: false});
  assert.deepEqual(page.sent, []);
  click({isTrusted: true});
  assert.deepEqual(page.sent, [['wayfinchOpenSettings']]);
});

test('setup belongs to one document, including across pending replies', () => {
  const page = load();
  page.show();
  page.document.handlers.visibilitychange();
  page.reply('Saffron', 'system', {welcome: true});
  page.reply('Harbor', 'light', {searchName: 'Example'});
  assert.equal(page.get('#welcome').hidden, false);
  assert.equal(page.get('#setup-button').hidden, true);
  assert.equal(page.get('#look-name').textContent, 'Harbor · Light');
  assert.equal(page.get('#provider-name').textContent, 'Example');
  page.provider('<img src=x>');
  assert.equal(page.get('#provider-name').textContent, '<img src=x>');
  page.provider('');
  assert.equal(page.get('#provider-name').textContent, 'Review search settings');

  page.changed();
  page.get('#dismiss-welcome').handlers.click();
  page.reply('Iris', 'dark', {welcome: true});
  assert.equal(page.get('#query').focused, 1);
  assert.equal(page.get('#welcome').hidden, true);
  assert.equal(page.get('#setup-button').hidden, false);
  assert.deepEqual(page.sent, Array(3).fill(['wayfinchHome']));
});

test('setup reopens locally and only a real click can request search settings', () => {
  const page = opened();
  assert.equal(page.get('#welcome').hidden, true);
  page.get('#setup-button').handlers.click();
  assert.equal(page.get('#welcome').hidden, false);
  assert.equal(page.get('#welcome-title').focused, 1);
  page.get('#welcome-search').handlers.click();
  page.sent.length = 0;
  const click = page.get('#search-settings').handlers.click;
  click({isTrusted: false});
  assert.deepEqual(page.sent, []);
  click({isTrusted: true});
  assert.deepEqual(page.sent, [['wayfinchSearchSettings']]);
});

const engineList = (value, names = {'db:1': 'One', 'db:2': 'Two', 'db:3': 'Three'}, extra) => ({
  searchName: names[value] ?? '',
  searchEngine: {
    loading: false, managed: false, editable: true, value,
    options: Object.entries(names).map(([id, name]) => ({value: id, name})), ...extra,
  },
});

function choosing() {
  const page = opened();
  page.get('#setup-button').handlers.click();
  page.get('#welcome-search').handlers.click();
  assert.deepEqual(page.sent, [['wayfinchSearchChoices']]);
  page.sent.length = 0;
  const radios = () => page.get('#engines .choices').children.map(label => label.children[0]);
  return Object.assign(page, {
    engines: (value, names, extra) => page.window.wayfinchSearchChoices(
        {...engineList(value, names, extra)}),
    settle: (chosen, value, names) => page.window.wayfinchSearchChoices({...engineList(value, names), chosen}),
    radios,
    names: () => page.get('#engines .choices').children.map(label => label.children[1].children[0].textContent),
    checked: () => radios().filter(input => input.checked).map(input => input.value),
    pick(value) {
      const target = radios().find(input => input.value === value);
      target.checked = true;
      target.focus();
      page.get('#engines .choices').handlers.change({target});
    },
    apply: (isTrusted = true) => page.get('#apply-engine').handlers.click({isTrusted}),
    note: () => page.get('#engine-status').textContent,
    open: () => !page.get('#search-choice').hidden,
  });
}

test('search engines are read only on request and nothing is saved until confirmed', () => {
  const page = choosing();
  assert.equal(page.open(), true);
  assert.equal(page.get('#welcome-search').attributes['aria-expanded'], 'true');
  assert.match(page.note(), /Loading/);
  assert.equal(page.get('#apply-engine').hidden, true);
  page.engines('', {}, {loading: true, editable: false});
  assert.match(page.note(), /Loading/);
  assert.equal(page.get('#search-choice').scrolled, 0);
  page.window.wayfinchSearchChanged();
  page.engines('db:1');
  assert.equal(page.get('#search-choice').scrolled, 1);
  assert.deepEqual(page.names(), ['One', 'Two', 'Three']);
  assert.deepEqual(page.checked(), ['db:1']);
  assert.equal(page.note(), '');
  assert.equal(page.get('#apply-engine').disabled, true);
  page.sent.length = 0;

  page.apply();
  page.pick('db:2');
  assert.equal(page.get('#apply-engine').disabled, false);
  assert.match(page.note(), /Not saved yet.*One/);
  page.apply(false);
  assert.deepEqual(page.sent, []);
  // Going back to the current engine withdraws the proposal.
  page.pick('db:1');
  assert.equal(page.get('#apply-engine').disabled, true);
  assert.equal(page.note(), '');

  page.pick('db:3');
  page.apply();
  page.apply();
  assert.deepEqual(page.sent, [['wayfinchSetSearchEngine', 'db:3']]);
  // The change notification and its read can overtake the reply.
  page.window.wayfinchSearchChanged();
  page.settle(true, 'db:3');
  assert.equal(page.open(), false);
  assert.equal(page.get('#provider-name').textContent, 'Three');
  assert.equal(page.document.activeElement, page.get('#welcome-search'));
  assert.equal(page.get('#welcome').hidden, false);
  page.engines('db:3');
  assert.equal(page.open(), false);
});

test('keeping the current engine, Escape and Done discard a proposal', () => {
  const page = choosing();
  page.engines('db:1');
  const leave = [
    () => page.get('#cancel-engine').handlers.click(),
    () => page.get('#search-choice').handlers.keydown({key: 'Escape', preventDefault() {}}),
    () => page.get('#welcome-search').handlers.click(),
  ];
  for (const act of leave) {
    page.pick('db:2');
    act();
    assert.equal(page.open(), false);
    assert.equal(page.get('#welcome-search').attributes['aria-expanded'], 'false');
    page.get('#welcome-search').handlers.click();
    page.engines('db:1');
    assert.deepEqual(page.checked(), ['db:1']);
    assert.equal(page.get('#apply-engine').disabled, true);
  }
  page.pick('db:2');
  page.get('#dismiss-welcome').handlers.click();
  assert.equal(page.open(), false);
  assert.equal(page.document.activeElement, page.get('#query'));
  assert(page.sent.every(([name]) => name === 'wayfinchSearchChoices'));
  // A closed list ignores notifications.
  page.sent.length = 0;
  page.window.wayfinchSearchChanged();
  assert.deepEqual(page.sent, []);
});

test('a live change discards a stale proposal and keeps the user in place', () => {
  const page = choosing();
  page.engines('db:1');
  page.pick('db:2');
  const kept = page.radios()[1];
  page.window.wayfinchSearchChanged();
  page.engines('db:1');
  assert.equal(page.radios()[1], kept, 'An unrelated change must not rebuild the list');
  assert.deepEqual(page.checked(), ['db:2']);

  const stale = [
    ['db:3', undefined],
    ['db:1', {'db:1': 'One', 'db:3': 'Three'}],
    ['db:1', {'db:1': 'One', 'db:2': 'Renamed'}],
  ];
  for (const [value, names] of stale) {
    page.engines('db:1');
    page.pick('db:2');
    page.get('#apply-engine').focus();
    page.engines(value, names);
    assert.deepEqual(page.checked(), [value]);
    assert.equal(page.get('#apply-engine').disabled, true);
    assert.match(page.note(), /changed.*choose again/);
    assert.equal(page.document.activeElement.value, value);
    // A later read of the same list must not erase the reason.
    page.engines(value, names);
    assert.match(page.note(), /changed/);
  }
  page.sent.length = 0;
  page.apply();
  assert.deepEqual(page.sent, []);
});

test('several notifications need at most one more read', () => {
  const page = choosing();
  for (let i = 0; i < 3; i++) page.window.wayfinchSearchChanged();
  assert.deepEqual(page.sent, []);
  page.engines('db:1');
  assert.deepEqual(page.sent, [['wayfinchSearchChoices']]);
  page.engines('db:1');
  assert.equal(page.sent.length, 1);
  page.document.hidden = true;
  page.window.wayfinchSearchChanged();
  assert.equal(page.sent.length, 1);
  page.document.hidden = false;
  page.document.handlers.visibilitychange();
  assert.deepEqual(page.sent.slice(1), [['wayfinchHome'], ['wayfinchSearchChoices']]);
});

test('a refused engine is reported, unless it is already the saved one', () => {
  const page = choosing();
  page.engines('db:1');
  page.pick('db:2');
  page.get('#apply-engine').focus();
  page.apply();
  page.settle(false, 'db:1', {'db:1': 'One', 'db:3': 'Three'});
  assert.equal(page.open(), true);
  assert.match(page.note(), /Could not change/);
  assert.deepEqual(page.checked(), ['db:1']);
  assert.equal(page.document.activeElement.value, 'db:1');
  page.engines('db:1', {'db:1': 'One', 'db:3': 'Three'});
  assert.match(page.note(), /Could not change/);
  page.pick('db:3');
  assert.match(page.note(), /Not saved yet/);
  // Another window saved the same engine first.
  page.apply();
  page.settle(false, 'db:3');
  assert.equal(page.open(), false);
});

test('a delayed save keeps the panel and focus until its result is known', () => {
  const locked = ['#apply-engine', '#cancel-engine', '#search-settings', '#welcome-search', '#dismiss-welcome'];
  for (const outcome of ['saved', 'refused', 'unanswered']) {
    const page = choosing();
    page.engines('db:1');
    page.pick('db:2');
    page.get('#apply-engine').focus();
    page.apply();
    const request = ['wayfinchSetSearchEngine', 'db:2'];
    const waiting = () => {
      assert.equal(page.open(), true);
      assert.equal(page.get('#welcome').hidden, false);
      assert.equal(page.get('#welcome-search').attributes['aria-expanded'], 'true');
      assert.match(page.note(), /Saving/);
      assert.deepEqual(page.checked(), ['db:2']);
      for (const control of [...locked.map(page.get), ...page.radios()]) {
        assert.equal(control.attributes['aria-disabled'], 'true');
        assert(!control.disabled, 'Disabling a control would drop keyboard focus');
      }
    };
    waiting();
    page.get('#cancel-engine').handlers.click();
    page.get('#search-choice').handlers.keydown({key: 'Escape', preventDefault() {}});
    page.get('#welcome-search').handlers.click();
    page.get('#dismiss-welcome').handlers.click();
    page.get('#search-settings').handlers.click({isTrusted: true});
    page.apply();
    assert.equal(page.document.activeElement, page.get('#apply-engine'));
    assert.deepEqual(page.sent, [request]);
    page.pick('db:3');
    waiting();
    page.get('#apply-engine').focus();

    // The change notification and its read must not redraw or settle anything.
    page.window.wayfinchSearchChanged();
    assert.deepEqual(page.sent, [request, ['wayfinchSearchChoices']]);
    waiting();
    if (outcome === 'saved') page.settle(true, 'db:2');
    else if (outcome === 'refused') page.settle(false, 'db:1');
    // A later read answered first means that no reply to the save will come.
    else page.engines('db:1');
    for (const selector of locked) assert.equal(page.get(selector).attributes['aria-disabled'], 'false');

    if (outcome === 'saved') {
      assert.equal(page.open(), false);
      assert.equal(page.get('#provider-name').textContent, 'Two');
      assert.equal(page.document.activeElement, page.get('#welcome-search'));
      page.engines('db:2');
      assert.equal(page.open(), false);
    } else {
      assert.equal(page.open(), true);
      assert.match(page.note(), /Could not change/);
      assert.deepEqual(page.checked(), ['db:1']);
      assert.equal(page.document.activeElement.value, 'db:1');
      page.engines('db:1');
      assert.match(page.note(), /Could not change/);
      assert(page.radios().every(input => input.attributes['aria-disabled'] !== 'true'));
      page.get('#cancel-engine').handlers.click();
      assert.equal(page.open(), false);
    }
  }
});

test('a read sent before the save does not settle it, and success leaves focus elsewhere alone', () => {
  const page = choosing();
  page.engines('db:1');
  page.pick('db:2');
  page.window.wayfinchSearchChanged();
  page.get('#apply-engine').focus();
  page.apply();
  page.engines('db:1', {}, {managed: true, editable: false});
  assert.match(page.note(), /Saving/);
  assert.equal(page.document.activeElement, page.get('#apply-engine'));
  page.get('#query').focus();
  page.settle(true, 'db:2');
  assert.equal(page.open(), false);
  assert.equal(page.document.activeElement, page.get('#query'));
});

test('managed, unsupported and single choices offer only search settings', () => {
  const page = choosing();
  const locked = [
    [{searchName: 'Policy', searchEngine: {managed: true, editable: false, value: '', options: []}}, /managed/],
    [{}, /No other search engine/],
    [engineList('db:1', {'db:1': 'One'}, {editable: false}), /No other search engine/],
  ];
  for (const [state, text] of locked) {
    page.engines('db:1');
    page.pick('db:2');
    page.window.wayfinchSearchChoices(state);
    assert.match(page.note(), text);
    assert.equal(page.get('#apply-engine').hidden, true);
    assert.equal(page.get('#cancel-engine').hidden, true);
    assert(page.radios().every(input => input.disabled));
    assert.equal(page.document.activeElement, page.get('#welcome-search'));
  }
  page.sent.length = 0;
  page.get('#search-settings').handlers.click({isTrusted: true});
  assert.deepEqual(page.sent, [['wayfinchSearchSettings']]);
});

test('Private window stays hidden until the host offers it and follows later replies', () => {
  assert.match(html, /<button id="private-window"[^>]* type="button" hidden>Private window<kbd id="private-shortcut" aria-hidden="true"><\/kbd><\/button>/);
  const page = load();
  const button = page.get('#private-window');
  const hint = page.get('#private-shortcut');
  const offer = {privateWindow: true, privateShortcut: 'Ctrl+Shift+N'};
  page.show();
  page.reply('Saffron', 'system');
  assert.equal(button.hidden, true);
  page.changed();
  page.reply('Saffron', 'system', offer);
  assert.equal(button.hidden, false);
  assert.equal(hint.textContent, 'Ctrl+Shift+N');
  assert.equal(button.title, 'New private window (Ctrl+Shift+N)');
  // Quick setup stays available beside it.
  assert.equal(page.get('#setup-button').hidden, false);

  // A removed shortcut must not leave a wrong hint.
  page.changed();
  page.reply('Saffron', 'system', {...offer, privateShortcut: ''});
  assert.equal(button.hidden, false);
  assert.equal(hint.textContent, '');
  assert.equal(button.title, 'New private window');

  // A withdrawn command hides at once, even while a newer reply is due.
  page.choose('#palette-fern');
  page.choose('#mode-dark');
  page.reply('Fern', 'system');
  assert.equal(button.hidden, true);
  page.reply('Fern', 'dark', offer);
  assert.equal(button.hidden, false);
  page.changed();
  page.reply('Fern', 'dark', {privateWindow: 'yes'});
  assert.equal(button.hidden, true);
});

test('Private window sends no data and only on a real click', () => {
  const page = opened();
  page.get('#query').value = 'secret.example';
  const click = page.get('#private-window').handlers.click;
  click({isTrusted: false});
  assert.deepEqual(page.sent, []);
  click({isTrusted: true});
  assert.deepEqual(page.sent, [['wayfinchPrivateWindow']]);
});

test('the Features page has the same Settings control', () => {
  const page = read('../ui/index.html');
  assert.match(page, /<button id="settings"[^>]* type="button">Settings<\/button>\s*<button id="new-tab"/);
  assert.equal(page.match(/id="settings"/g).length, 1);
  assert.match(read('../ui/modules.js'), /if \(event\.isTrusted\) chrome\.send\('wayfinchOpenSettings'\);/);
});

test('page is self-contained and every asset exists in the brand kit', () => {
  assert.doesNotMatch(html, /\sstyle=|<style|\son\w+=|<script(?![^>]*\bsrc=)|https?:/);
  assert.doesNotMatch(css + script, /https?:|url\(|@import|innerHTML|fetch\(|localStorage/);
  const ids = [...html.matchAll(/id="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const [, id] of html.matchAll(/(?:popovertarget|aria-labelledby|aria-controls|aria-describedby)="([^"]+)"/g)) assert(ids.includes(id));
  const folders = {Harbor: '01', Bluejay: '02', Fern: '03', Bramble: '04', Iris: '05', Saffron: '06', Canyon: '07', Graphite: '08'};
  for (const name of names) for (const file of ['mark', 'mark-dark', 'lockup', 'lockup-dark']) {
    assert(existsSync(new URL(`../../brand/${folders[name]}-${name}/${file}.svg`, import.meta.url)));
  }
  // The hills are the same drawing used by every brand folder.
  const art = read('../../brand/06-Saffron/new-tab.svg');
  for (const [, path] of html.matchAll(/<path[^>]* d="([^"]+)"/g)) assert(art.includes(path));
});

test('palette colors match the brand and text and controls have contrast', () => {
  const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const mix = (a, b, share) => a.map((value, i) => value * share + b[i] * (1 - share));
  const light = color => color.map(value => value / 255)
      .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
      .reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
  const ratio = (a, b) => {
    const [low, high] = [light(a), light(b)].sort((x, y) => x - y);
    return (high + .05) / (low + .05);
  };
  const share = pattern => Number(css.match(pattern)[1]) / 100;
  const muted = share(/--muted:.*?(\d+)%/);
  const edge = share(/--edge:.*?(\d+)%/);
  const fields = css.match(/--field:.*?(\d+)%.*?(\d+)%/).slice(1).map(value => value / 100);
  const hover = share(/button:hover.*?(\d+)%/);
  const keys = {head: 'Head', wing: 'Wing', accent: 'Beak and tick', detail: 'Eye and stripe', ink: 'Lettering', paper: 'Background'};
  for (const name of names) {
    const block = css.match(new RegExp(`\\[data-palette="${name}"\\] \\{([^}]+)`))[1];
    ['light', 'dark'].forEach((mode, index) => {
      const color = {};
      for (const [key, source] of Object.entries(keys)) {
        const value = block.match(new RegExp(`--${key === "paper" ? "tint" : key}: light-dark\\((#\\w+), (#\\w+)\\)`))[index + 1];
        assert.equal(value.toUpperCase(), brand[name][mode][source]);
        color[key] = rgb(value);
      }
      const field = mix([255, 255, 255], color.paper, fields[index]);
      const check = (label, a, b, least) =>
          assert(ratio(a, b) >= least, `${name} ${mode} ${label} ${ratio(a, b).toFixed(2)}`);
      for (const back of [color.paper, field]) {
        check('ink', color.ink, back, 4.5);
        check('muted', mix(color.ink, color.paper, muted), back, 4.5);
        check('edge', mix(color.ink, color.paper, edge), back, 3);
      }
      check('button', color.detail, color.head, 4.5);
      check('button hover', color.detail, mix(color.head, color.wing, hover), 4.5);
    });
  }
});

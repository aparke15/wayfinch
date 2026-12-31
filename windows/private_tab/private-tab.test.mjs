// SPDX-License-Identifier: MPL-2.0
// Unit tests for the private document. test-private.mjs checks the actual
// browser context, gesture enforcement, provider and storage lifetime.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const script = read('private-tab.js');

function load() {
  const sent = [];
  const control = () => ({
    handlers: {}, focused: false, selected: false,
    addEventListener(name, handler) { this.handlers[name] = handler; },
    focus() { this.focused = true; },
    select() { this.selected = true; },
  });
  const query = control();
  const search = control();
  const status = control();
  const elements = {'#query': query, '#search': search, '#navigation-status': status};
  const document = {...control(), querySelector: key => elements[key]};
  const chrome = {send: (name, args) => sent.push([name, ...args])};
  const window = {};
  vm.runInNewContext(script, {window, document, chrome});
  return {
    sent, query, status, window,
    submit(value, isTrusted = true) {
      query.value = value;
      let prevented = false;
      search.handlers.submit({isTrusted, preventDefault() { prevented = true; }});
      assert.ok(prevented, 'Never submit the browser form directly');
    },
    shortcut(overrides = {}) {
      let prevented = false;
      document.handlers.keydown({key: '/', preventDefault() { prevented = true; }, ...overrides});
      return prevented;
    },
  };
}

test('opening, typing and synthetic submissions never send host commands', () => {
  const page = load();
  assert.deepEqual(Object.keys(page.window), ['wayfinchNavigationError']);
  page.query.value = 'unsent';
  page.query.handlers.input();
  page.submit('ignored', false);
  page.submit('   ');
  assert.equal(page.query.focused, true);
  assert.deepEqual(page.sent, []);
  page.submit('  test & seed ü  ');
  assert.deepEqual(page.sent, [['wayfinchPrivateNavigate', 'test & seed ü']]);
});

test('an error returns focus, preserves the input and clears on editing', () => {
  const {query, status, window, sent} = load();
  query.value = 'invalid:link';
  window.wayfinchNavigationError();
  assert.equal(query.focused, true);
  assert.equal(query.value, 'invalid:link');
  assert.ok(status.textContent);
  query.handlers.input();
  assert.equal(status.textContent, '');
  assert.deepEqual(sent, []);
});

test('slash focuses search without intercepting typing, shortcuts or composition', () => {
  const {query, shortcut, sent} = load();
  for (const event of [{key: 'a'}, {target: query}, {ctrlKey: true}, {altKey: true}, {metaKey: true},
    {isComposing: true}, {repeat: true}, {defaultPrevented: true}]) {
    assert.equal(shortcut(event), false);
  }
  assert.equal(query.focused, false);
  assert.ok(shortcut());
  assert.ok(query.focused && query.selected);
  assert.deepEqual(sent, []);
});

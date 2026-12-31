// SPDX-License-Identifier: MPL-2.0
// The rules the stand-in host must keep, so the prototype can't demonstrate
// something the feature forbids. This doesn't test the real host.
import assert from 'node:assert/strict';
import test from 'node:test';
import './host.js';

const NOW = Date.UTC(2026, 0, 1);

function setup(scene) {
  const answers = [];
  const host = createRecallHost({now: () => NOW, later: run => run()});
  host.listen((name, value) => answers.push([name, value]));
  host.scene(scene);
  return {host, state: host.state, ask: (...message) => {
    host.send(...message);
    return answers.at(-1)[1];
  }};
}

test('adding, turning on and restarting never start recording', () => {
  const {host, state, ask} = setup('absent');
  for (const step of ['install', 'enable']) {
    assert.equal(ask('change', step).changed, true);
    assert.equal(state.recording, false);
    assert.equal(ask('inspect').data.present, false, 'No file before the first session');
  }
  assert.equal(host.visit(), false);
  assert.equal(ask('start', 'bank.example', '').capture.recording, true);
  host.restart();
  assert.equal(ask('inspect').capture.recording, false);
  assert.equal(ask('inspect').data.present, true, 'An empty session still leaves files');
});

test('every way to end a session stops saving at once', () => {
  for (const end of [
    ({ask}) => ask('stop'), ({host}) => host.menuStop(), ({host}) => host.restart(),
    ({ask}) => ask('change', 'disable'), ({ask}) => ask('change', 'remove'),
    ({ask}) => ask('erase', false), ({ask}) => ask('erase', true),
  ]) {
    const all = setup('recording');
    assert.equal(all.host.visit(), true);
    end(all);
    assert.equal(all.state.recording, false);
    assert.equal(all.host.visit(), false);
  }
  const {host, state} = setup('recording');
  state.failing = true;
  host.visit();
  assert.equal(state.recording, false);
});

test('turning off and removing keep data, and only a delete removes it', () => {
  const {state, ask} = setup('on');
  const count = state.pages.length;
  for (const step of ['disable', 'remove', 'install', 'enable']) {
    assert.equal(ask('change', step).data.present, true);
    assert.equal(state.pages.length, count);
  }
  assert.equal(ask('clear').data.present, true, 'The file, key and lists outlive the history');
  assert.equal(state.pages.length, 0);
  assert.equal(ask('erase', false).data.present, false);
});

test('nothing but a stop is allowed to change saved pages while recording', () => {
  const {state, ask} = setup('recording');
  ask('search', 'after:1970-01-01');
  const count = state.pages.length;
  assert.equal(ask('forget', 0, 'page').forgotten, false);
  assert.equal(ask('clear').forgotten, false);
  assert.equal(ask('retain', 7).retained, false);
  assert.equal(state.pages.length, count);
});

test('a check names the bad line and counts without deleting', () => {
  const {state, ask} = setup('on');
  const count = state.pages.length;
  assert.deepEqual(ask('check', 1, '', '# note\ngarden.example\nbad..domain'),
      {token: 1, invalid: {list: 1, line: 3}, matches: 0});
  assert.equal(ask('check', 2, '', 'garden.example').matches, 2);
  assert.equal(state.pages.length, count);
  ask('start', '', 'garden.example');
  assert.equal(state.pages.length, count - 2);
});

test('forgetting keeps the other positions valid', () => {
  const {state, ask} = setup('on');
  const hits = JSON.parse(ask('search', 'after:1970-01-01'));
  assert.deepEqual(hits.map(hit => hit.title), ['Balcony garden', 'Seed swap notes', 'Slow bread', 'Tide tables']);
  assert.deepEqual(ask('forget', 2, 'page').removed, [2]);
  assert.equal(ask('forget', 2, 'page').forgotten, false, 'A used position is dead');
  assert.deepEqual(ask('forget', 0, 'site').removed, [0, 1]);
  assert.deepEqual(state.pages.map(page => page.title), ['Tide tables']);
});

test('an age limit asks first, then deletes only older pages', () => {
  const {host, state, ask} = setup('on');
  assert.deepEqual(ask('age', 30), {days: 30, matches: 2});
  assert.equal(state.pages.length, 4);
  assert.equal(ask('retain', 30).count, 2);
  // Off means off. Old pages wait until Recall runs again.
  ask('change', 'disable');
  state.pages[0].at = NOW - 31 * 864e5;
  host.restart();
  assert.equal(state.pages.length, 2);
  ask('change', 'enable');
  assert.equal(state.pages.length, 1);
});

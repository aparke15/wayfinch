// SPDX-License-Identifier: MPL-2.0
// The rules the stand-in host must keep, so the prototype can't demonstrate
// something the feature forbids. This doesn't test the real host.
import assert from 'node:assert/strict';
import test from 'node:test';
import '../features/states.js';
import '../features/fixtures.js';
import '../features/host.js';
import './host.js';

const NOW = Date.UTC(2026, 0, 1);

function setup(scene) {
  const answers = [];
  const host = createRecallHost({now: () => NOW, later: run => run()});
  host.listen((name, value) => answers.push([name, value]));
  host.scene(scene);
  const all = {host, state: host.state, facts: () => host.state.facts, last: () => answers.at(-1)[1]};
  all.revision = () => {
    host.send('inspect');
    return all.last().revision;
  };
  all.ask = (op, more) => {
    host.send(op, {revision: all.revision(), ...more});
    return all.last();
  };
  return all;
}
const lists = excluded => ({lists: ['bank.example', excluded]});
const everything = {query: 'after:1970-01-01'};

test('adding, turning on, resuming, retrying and restarting never start recording', () => {
  const {host, facts, ask} = setup('absent');
  for (const op of ['install', 'enable']) {
    assert.equal(ask(op).result.ok, true);
    assert.equal(facts().recording, false);
    assert.equal(facts().data, 'none', 'No file before the first session');
  }
  assert.equal(host.visit(), false);
  assert.equal(ask('start', lists('')).features.recall.recording, true);
  assert.equal(facts().data, 'present', 'An empty session still leaves files');
  host.restart();
  assert.equal(facts().recording, false);
  for (const [scene, op] of [['paused', 'resume'], ['failed', 'retry']]) {
    const other = setup(scene);
    assert.equal(other.ask(op).features.recall.running, true);
    assert.equal(other.facts().recording, false);
  }
});

test('every way to end a session stops saving at once, even if the change fails', () => {
  for (const failing of [false, true]) for (const end of [
    ({ask}) => ask('stop'), ({host}) => host.menuStop(), ({host}) => host.restart(),
    ({ask}) => ask('disable'), ({ask}) => ask('remove'),
  ]) {
    const all = setup('recording');
    assert.equal(all.host.visit(), true);
    all.state.failing = failing;
    end(all);
    assert.equal(all.facts().recording, false);
    assert.equal(all.host.visit(), false);
  }
  const {host, state, facts} = setup('recording');
  state.failing = true;
  host.visit();
  assert.equal(facts().recording, false);
});

test('an outdated page can stop recording and change nothing else', () => {
  const {host, state, facts, last, revision} = setup('recording');
  const old = revision() - 1;
  for (const op of ['clear', 'disable', 'remove']) {
    host.send(op, {revision: old});
    assert.equal(last().result.code, 'stale');
  }
  assert.equal(facts().recording, true);
  assert.equal(state.pages.length, 4);
  host.send('stop', {revision: old});
  assert.equal(facts().recording, false);
});

test('turning off and removing keep data', () => {
  const {state, facts, ask} = setup('on');
  for (const op of ['disable', 'remove', 'install', 'enable']) {
    assert.equal(ask(op).result.ok, true);
    assert.equal(facts().data, 'present');
    assert.equal(state.pages.length, 4);
  }
  assert.equal(ask('clear').result.ok, true);
  assert.equal(facts().data, 'present', 'The file, key and lists outlive the history');
  assert.equal(state.pages.length, 0);
});

test('data can be deleted whenever Recall is not running, and only then', () => {
  for (const [scene, allowed] of [
    ['removed', true], ['off', true], ['paused', true], ['failed', true],
    ['on', false], ['recording', false], ['lists', false],
    // The feature manager refuses every change while its settings can't be read.
    ['settings', false],
  ]) {
    const {state, facts, ask} = setup(scene);
    const before = structuredClone(facts());
    const {result} = ask('deleteData');
    assert.equal(result.ok, allowed, scene);
    assert.equal(facts().data, allowed ? 'none' : 'present', scene);
    assert.equal(state.pages.length, allowed ? 0 : 4, scene);
    assert.deepEqual({...facts(), data: before.data}, before, 'Nothing else changes: ' + scene);
  }
  const {state, facts, ask} = setup('off');
  state.failing = true;
  assert.equal(ask('deleteData').result.code, 'delete');
  assert.equal(facts().data, 'present', 'A failed deletion can be tried again');
});

test('nothing but a stop is allowed to change saved pages while recording', () => {
  const {state, ask} = setup('recording');
  ask('search', everything);
  for (const [op, more] of [['forget', {position: 0, scope: 'page'}], ['clear'], ['retain', {days: 7}]]) {
    assert.equal(ask(op, more).result.ok, false, op);
  }
  assert.equal(state.pages.length, 4);
});

test('a check names the bad line and counts without deleting', () => {
  const {state, ask} = setup('on');
  assert.deepEqual(ask('check', {token: 1, ...lists('# note\ngarden.example\nbad..domain')}),
      {token: 1, invalid: {list: 1, line: 3}, matches: 0});
  assert.equal(ask('check', {token: 2, ...lists('garden.example')}).matches, 2);
  assert.equal(state.pages.length, 4);
  ask('start', lists('garden.example'));
  assert.equal(state.pages.length, 2);
});

test('forgetting keeps the other positions valid', () => {
  const {state, ask} = setup('on');
  const hits = JSON.parse(ask('search', everything));
  assert.deepEqual(hits.map(hit => hit.title), ['Balcony garden', 'Seed swap notes', 'Slow bread', 'Tide tables']);
  assert.deepEqual(ask('forget', {position: 2, scope: 'page'}).result.removed, [2]);
  assert.equal(ask('forget', {position: 2, scope: 'page'}).result.ok, false, 'A used position is dead');
  assert.deepEqual(ask('forget', {position: 0, scope: 'site'}).result.removed, [0, 1]);
  assert.deepEqual(state.pages.map(page => page.title), ['Tide tables']);
});

test('an age limit asks first, then deletes only older pages', () => {
  const {host, state, ask} = setup('on');
  assert.deepEqual(ask('age', {days: 30}), {days: 30, matches: 2});
  assert.equal(state.pages.length, 4);
  assert.equal(ask('retain', {days: 30}).result.count, 2);
  // Off means off. Old pages wait until Recall runs again.
  ask('disable');
  state.pages[0].at = NOW - 31 * 864e5;
  host.restart();
  assert.equal(state.pages.length, 2);
  ask('enable');
  assert.equal(state.pages.length, 1);
});

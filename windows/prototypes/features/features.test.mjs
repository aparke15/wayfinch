// SPDX-License-Identifier: MPL-2.0
// Run with node --test windows/prototypes/features/features.test.mjs
// Checks the state rules, every transition and the published tables.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {load, readDoc, render} from './tables.mjs';

const {FeatureStates: S, FeatureFixtures: F, FeatureHost: H} = load();
const ids = ['blocking', 'recall'];
const plain = value => JSON.parse(JSON.stringify(value));
const view = (id, key) => {
  const {feature, network} = F.make(id, key);
  return {feature, ...S.describe(id, feature, {network})};
};

test('each fixture shows its own variant, and all seven states exist', () => {
  for (const id of ids) for (const key of F.keys) {
    const shown = view(id, key);
    assert.equal(shown.key, key);
    assert.ok(shown.status && shown.label, key);
    assert.doesNotMatch(JSON.stringify([shown.status, shown.detail, shown.storage]), /undefined|null|NaN/);
  }
  assert.deepEqual([...new Set(F.keys.map(key => key.split('/')[0]))].sort(), Object.keys(S.labels).sort());
});

test('every combination of host facts has one honest state', () => {
  let count = 0;
  for (const profile of ['absent', 'off', 'on', 'unreadable'])
  for (const pause of [null, 'incompatible', 'missing', 'withdrawn'])
  for (const file of ['none', 'ready', 'damaged'])
  for (const supply of ['included', 'download', 'none', 'withdrawn'])
  for (const running of [false, true])
  for (const job of [null, {phase: 'waiting', received: 0, mine: true}, {phase: 'receiving', received: 1, mine: false}])
  for (const failure of [null, {during: 'download', code: 'disk'}, {during: 'start', code: 'start'}])
  for (const data of ['none', 'present', 'unknown'])
  for (const id of ids) {
    const f = {profile, pause, file, supply, running, job, failure, data, others: 0, bytes: 1e6};
    const shown = S.describe(id, f);
    assert.ok(F.keys.includes(shown.key) && shown.status, shown.key);
    // A saved choice alone never looks like a running service.
    if (shown.state === 'active') assert.ok(running);
    if (!running) assert.doesNotMatch(shown.status, /^On/);
    const operations = S.operations(id, f);
    assert.equal(new Set(operations).size, operations.length, 'Duplicate action in ' + shown.key);
    if (running) assert.ok(!operations.includes('deleteData'));
    if (file !== 'ready') assert.ok(!operations.some(op => ['enable', 'resume'].includes(op)), shown.key);
    if (supply === 'withdrawn' && !running) {
      assert.ok(!operations.some(op => ['enable', 'resume', 'repair', 'install'].includes(op) &&
          !(failure?.during === 'download')), shown.key);
    }
    count++;
  }
  assert.equal(count, 4 * 4 * 3 * 4 * 2 * 3 * 3 * 3 * 2);
});

test('every listed transition works for both features', () => {
  for (const id of ids) for (const row of H.transitions) {
    const label = `${id}: ${row.from} ${row.event}`;
    const {before, feature, result, to, network} = H.run(id, row);
    assert.equal(to, row.to, label);
    assert.ok(row.host && H.eventNames[row.event], label);
    if (row.by === 'person') {
      assert.ok(S.operations(id, before, {network}).includes(row.event), label + ' is not offered');
    } else {
      // Without a person, only a feature already saved as on may start.
      assert.ok(!feature.running || before.profile === 'on', label + ' started a feature');
      assert.equal(feature.data, before.data, label);
      if (before.profile === 'absent' && row.event !== 'finish') assert.equal(feature.profile, 'absent', label);
    }
    if (result) assert.ok(S.resultText(id, feature, result), label);
    if (row.event !== 'deleteData' && row.event !== 'enable') assert.equal(feature.data, before.data, label);
  }
});

test('each offered action and each state is covered by the table', () => {
  const listed = new Set(H.transitions.filter(row => row.by === 'person').map(row => row.from + ' ' + row.event));
  for (const row of H.transitions) assert.ok(F.keys.includes(row.from) && F.keys.includes(row.to));
  // These two apply across states and have their own section in the document.
  const separate = ['deleteData', 'openSetup'];
  for (const key of F.keys) {
    const {feature, network} = F.make('recall', key);
    for (const op of S.operations('recall', feature, {network})) {
      if (!separate.includes(op)) assert.ok(listed.has(key + ' ' + op), `${key} ${op} is missing`);
    }
    // An offline bundle starts out as included. Nothing turns into it.
    if (key !== 'available/included') assert.ok(H.transitions.some(row => row.to === key), key + ' is never reached');
    assert.ok(H.transitions.some(row => row.from === key), key + ' has no way out');
  }
});

test('the three removals change three different things', () => {
  const {feature} = F.make('recall', 'off/ready');
  const removed = H.step('recall', feature, 'remove').feature;
  assert.deepEqual([removed.profile, removed.file, removed.data], ['absent', 'ready', 'present']);
  const fileless = H.step('recall', feature, 'fileRemoved').feature;
  assert.deepEqual([fileless.profile, fileless.file, fileless.data], ['off', 'none', 'present']);
  const cleared = H.step('recall', feature, 'deleteData').feature;
  assert.deepEqual([cleared.profile, cleared.file, cleared.data], ['off', 'ready', 'none']);
  // Data can still be deleted after the feature and its file have gone.
  const orphan = {...removed, file: 'none', supply: 'none'};
  assert.deepEqual(plain(S.operations('recall', orphan)), ['deleteData']);
});

test('recording ends whenever Recall stops and never starts by itself', () => {
  const {feature} = F.make('recall', 'active/on');
  feature.recording = true;
  for (const [event, arg] of [['disable'], ['disable', 'save'], ['remove', 'save'], ['updateNoMatch'],
    ['updateNeedsFile'], ['withdraw'], ['fileRemoved'], ['fileDamaged'], ['startFails']]) {
    assert.equal(H.step('recall', feature, event, arg).feature.recording, false, event);
  }
  assert.equal(H.step('recall', F.make('recall', 'paused/ready').feature, 'resume').feature.recording, false);
});

function host(options) {
  const replies = [];
  let wake;
  const instance = H.createHost({network: 'online', delay: 0, ...options,
    notify(value) { replies.push(plain(value)); wake?.(); }});
  const until = async check => {
    while (!replies.some(check)) await new Promise(resolve => { wake = resolve; });
    return replies.find(check);
  };
  return {...instance, replies, until};
}

test('the simulated host refuses stale and invalid requests', async () => {
  const both = {blocking: F.make('blocking', 'off/ready').feature, recall: F.make('recall', 'off/ready').feature};
  const page = host(both);
  page.changeQuietly();
  page.send('remove', {id: 'recall', revision: 1});
  const stale = await page.until(({result}) => result?.code === 'stale');
  assert.equal(stale.features.recall.profile, 'off');
  page.send('resume', {id: 'recall', revision: stale.revision});
  await page.until(({result}) => result?.code === 'refused');
  page.send('enable', {id: 'blocking', revision: stale.revision, rules: '  '});
  await page.until(({result}) => result?.code === 'rules-empty');
  page.send('enable', {id: 'blocking', revision: stale.revision, rules: 'x'.repeat(128 * 1024 + 1)});
  await page.until(({result}) => result?.code === 'rules-long');
});

test('a download finishes off, and progress never makes a click stale', async () => {
  const page = host({blocking: F.make('blocking', 'available/download').feature,
    recall: F.make('recall', 'off/ready').feature});
  page.send('install', {id: 'blocking', revision: 1});
  const moving = await page.until(({features}) => features.blocking.job?.received > 1e6);
  assert.equal(moving.features.blocking.profile, 'absent', 'Saved before the file was ready');
  const ready = await page.until(({result}) => result?.op === 'install');
  assert.deepEqual([ready.features.blocking.profile, ready.features.blocking.running], ['off', false]);
  const during = page.replies.filter(({features}) => features.blocking.job?.phase === 'receiving');
  assert.equal(new Set(during.map(({revision}) => revision)).size, 1);
});

test('the document matches the code', () => {
  assert.equal(readDoc(), render(readDoc()), 'Run node windows/prototypes/features/tables.mjs --write');
});

test('the prototype stays outside the build and works from its own files', () => {
  const html = readFileSync(new URL('index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /https?:|<dl|<dt|<dd|style=|\son\w+=/);
  for (const [, path] of html.matchAll(/(?:href|src|srcset)="([^"]+)"/g)) {
    readFileSync(new URL(path, import.meta.url));
  }
  const prepare = readFileSync(new URL('../../prepare.py', import.meta.url), 'utf8');
  assert.doesNotMatch(prepare, /prototypes/);
});

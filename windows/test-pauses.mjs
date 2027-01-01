// SPDX-License-Identifier: MPL-2.0
// Lose, restore and explicitly resume packages only in the disposable copy.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ids = ['blocking', 'recall'];
const choices = (blocking, recall) => [{id: 'blocking', enabled: blocking}, {id: 'recall', enabled: recall}];
const filters = '/promoted.js$script';

export async function checkPauses({browser, settings, profile, installed, kit, offer, state, changeOneByte}) {
  const pins = JSON.parse(fs.readFileSync(path.join(kit, 'catalog.json')));
  const saved = path.join(profile, 'modules.json');
  const records = path.join(profile, 'module-pauses.json');
  const list = path.join(profile, 'blocking.txt');
  const pauses = () => JSON.parse(fs.readFileSync(records)).paused;
  const shared = id => path.join(installed, id + '.dll');
  const status = (ui, id) => ui.js('find("#' + id + ' .status").textContent');
  const noRecording = () => {
    for (const name of ['recall.key', 'recall.db']) assert.ok(!fs.existsSync(path.join(profile, name)));
  };

  if (ids.every(id => !pins[id])) {
    fs.mkdirSync(profile, {recursive: true});
    fs.writeFileSync(saved, JSON.stringify({version: 1, installed: choices(true, true)}));
    fs.writeFileSync(list, filters);
    await browser(async (open, send, loaded) => {
      const ui = await settings(open);
      assert.deepEqual(state(), choices(false, false));
      assert.deepEqual(pauses(), ids.map(id => ({id, reason: 'incompatible'})));
      for (const id of ids) {
        assert.match(await status(ui, id), /does not support/);
        assert.ok(!loaded(id));
      }
      assert.equal(await ui.js('document.querySelectorAll(".enable,.install,.import,.restore").length'), 0);
      await ui.click('#blocking .remove');
      await ui.click('#recall .disable');
      assert.deepEqual(pauses(), []);
      assert.equal(fs.readFileSync(list, 'utf8'), filters);
      noRecording();
    });
    console.log('Core-only host paused both unsupported choices and preserved profile data');
    return;
  }

  assert.ok(ids.every(id => pins[id]), 'Use a kit built with both modules or an empty catalog');
  for (const id of ids) offer(id);
  await browser(async (open, send) => {
    const ui = await settings(open);
    for (const id of ids) await ui.click('#' + id + ' .install');
    await ui.js('rules.value = ' + JSON.stringify(filters) + '; rules.dispatchEvent(new Event("input"))');
    for (const id of ids) await ui.click('#' + id + ' .enable');
    assert.deepEqual(state(), choices(true, true));
    assert.equal(await ui.js('recording'), false);
    assert.ok(!fs.existsSync(records));
    const {browserContextId} = await send('Target.createBrowserContext');
    const other = await open('chrome://wayfinch/', browserContextId);
    assert.equal(await other.js('typeof wayfinchStatus'), 'undefined');
    await send('Target.disposeBrowserContext', {browserContextId});
    noRecording();
  });

  for (const id of ids) fs.unlinkSync(shared(id));
  const missing = ids.map(id => ({id, reason: 'missing'}));
  await browser(async (open, send, loaded) => {
    const ui = await settings(open);
    assert.deepEqual(state(), choices(false, false));
    assert.deepEqual(pauses(), missing);
    for (const id of ids) {
      assert.match(await status(ui, id), /Paused.*missing/);
      assert.ok(!fs.existsSync(shared(id)));
      await ui.click('#' + id + ' .restore');
      assert.ok(fs.existsSync(shared(id)) && !loaded(id));
      assert.match(await status(ui, id), /Paused.*restored/);
    }
    assert.deepEqual(pauses(), missing);
    assert.deepEqual(state(), choices(false, false));
    noRecording();
  });

  await browser(async (open, send, loaded) => {
    const ui = await settings(open);
    assert.ok(!loaded('blocking') && !loaded('recall'));
    assert.equal(await ui.js('rules.value'), filters);
    assert.equal(await ui.js('find("#blocking .enable").textContent'), 'Resume');
    await ui.click('#blocking .enable');
    assert.ok(loaded('blocking') && !loaded('recall'));
    assert.deepEqual(pauses(), missing.slice(1));
    await ui.click('#recall .disable');
    assert.deepEqual(pauses(), []);
    assert.equal(await status(ui, 'recall'), 'Off');
    assert.deepEqual(state(), choices(true, false));
    await ui.click('#recall .enable');
    assert.equal(await ui.js('recording'), false);
    noRecording();
  });

  // Losing power just before clearing a pause must leave the service off.
  fs.writeFileSync(records, JSON.stringify({version: 1, paused: missing.slice(1)}));
  await browser(async (open, send, loaded) => {
    const ui = await settings(open);
    assert.ok(loaded('blocking') && !loaded('recall'));
    assert.deepEqual(state(), choices(true, false));
    assert.equal(await ui.js('find("#recall .enable").textContent'), 'Resume');
    await ui.click('#recall .enable');
    assert.ok(loaded('recall'));
    assert.equal(await ui.js('recording'), false);
    assert.deepEqual(pauses(), []);
    noRecording();
  });

  const registry = fs.readFileSync(saved);
  const future = '{"version":2,"paused":[]}';
  fs.writeFileSync(records, future);
  await browser(async (open, send, loaded) => {
    const ui = await settings(open);
    assert.ok(!loaded('blocking') && !loaded('recall'));
    for (const id of ids) assert.match(await status(ui, id), /could not read/i);
    assert.equal(await ui.js('document.querySelectorAll(".actions button").length'), 0);
    assert.equal(fs.readFileSync(records, 'utf8'), future);
    assert.deepEqual(fs.readFileSync(saved), registry);
    assert.equal(fs.readFileSync(list, 'utf8'), filters);
  });

  // A present but changed file is a distinct failure, never an invitation to
  // overwrite it. The other service and the saved choice remain independent.
  fs.unlinkSync(records);
  changeOneByte(shared('blocking'));
  const altered = fs.readFileSync(shared('blocking'));
  await browser(async (open, send, loaded) => {
    const ui = await settings(open);
    assert.ok(!loaded('blocking') && loaded('recall'));
    assert.match(await status(ui, 'blocking'), /could not verify/i);
    assert.deepEqual(state(), choices(true, true));
    assert.equal(await ui.js('!!find("#blocking :is(.import,.restore,.enable,.install)")'), false);
    assert.ok(!fs.existsSync(records));
    await ui.click('#blocking .disable');
    assert.deepEqual(fs.readFileSync(shared('blocking')), altered);
    assert.deepEqual(state(), choices(false, true));
    noRecording();
  });
  console.log('Missing file, restore, restart, explicit resume, interrupted resume and damaged settings passed');
}

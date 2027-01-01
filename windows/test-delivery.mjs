// SPDX-License-Identifier: MPL-2.0
// Exercise the opt-in portable host. Only the test driver's file chooser
// receives a path. The Features handler receives the selected bytes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

async function choose(ui, file, ready = true) {
  const {root} = await ui.call('DOM.getDocument');
  const {nodeId} = await ui.call('DOM.querySelector', {nodeId: root.nodeId, selector: '#import-file'});
  await ui.call('DOM.setFileInputFiles', {nodeId, files: [file]});
  if (ready) await ui.wait('!find("#import-confirm").disabled');
}

async function prepare(ui, id, file) {
  await ui.press('#' + id + ' .import');
  await ui.wait('find("#import").open && find("#import-confirm").disabled');
  assert.ok(await ui.js('find("#import-file") === document.activeElement'));
  await choose(ui, file);
}

export async function checkDelivery({browser, settings, profile, installed, kit, temp, state, changeOneByte}) {
  const source = id => path.join(kit, 'packages', id + '.dll');
  const shared = id => path.join(installed, id + '.dll');
  const copied = () => fs.existsSync(installed) ? fs.readdirSync(installed).sort() : [];
  const bytes = id => fs.readFileSync(source(id));
  const file = path.join(temp, 'different name.dll');
  fs.copyFileSync(source('blocking'), file);
  changeOneByte(file);
  const registry = path.join(profile, 'modules.json');

  await browser(async (open, send, loaded) => {
    const ui = await settings(open);
    assert.equal(await ui.js('document.querySelectorAll(".import").length'), 2,
        'Use a host built with --portable-build and both optional features');
    assert.equal(await ui.js('document.querySelectorAll(".install").length'), 0);
    assert.deepEqual(copied(), []);
    const length = Math.ceil(bytes('blocking').length / 3) * 4;
    await ui.js('chrome.send("wayfinchImport", ["blocking", "A".repeat(' + length + '), revision])');
    await ui.wait('!message.hidden && message.textContent.includes("from this page")');
    assert.ok(!fs.existsSync(registry));

    await ui.press('#blocking .import');
    await ui.wait('find("#import").open');
    await choose(ui, source('recall'), false);
    await ui.wait('find("#import-status").textContent.includes("wrong size") && find("#import-confirm").disabled');
    await choose(ui, source('blocking'));
    for (const width of [320, 560, 1140]) {
      await ui.call('Emulation.setDeviceMetricsOverride', {width, height: 800, deviceScaleFactor: 1, mobile: false});
      await ui.wait('innerWidth === ' + width);
      assert.ok(await ui.js('find("#import").scrollWidth <= find("#import").clientWidth'));
    }
    const {nodes} = await ui.call('Accessibility.getFullAXTree');
    assert.ok(nodes.some(n => !n.ignored && n.role?.value === 'dialog' && n.name?.value === 'Install Request blocking'));
    await ui.press('#import-cancel');
    await ui.wait('!find("#import").open && !find("#import-file").value');
    assert.deepEqual(copied(), []);

    // An altered file of the right size reaches the native checker.
    await prepare(ui, 'blocking', file);
    await ui.press('#import-confirm');
    await ui.wait('!busy && !message.hidden && message.textContent.includes("doesn’t match")');
    assert.deepEqual(copied(), []);
    assert.ok(!fs.existsSync(registry));

    // If a different file arrives between selection and confirmation, refuse
    // to replace it. A same-name, untrusted file must never satisfy the check.
    await prepare(ui, 'blocking', source('blocking'));
    fs.mkdirSync(installed);
    fs.copyFileSync(file, shared('blocking'));
    await ui.press('#import-confirm');
    await ui.wait('!busy && !message.hidden && message.textContent.includes("free space")');
    assert.deepEqual(fs.readFileSync(shared('blocking')), fs.readFileSync(file));
    assert.ok(!fs.existsSync(registry));
    fs.unlinkSync(shared('blocking'));
    fs.rmdirSync(installed);
    await ui.js('refresh()');
    await ui.wait('!busy');

    // A file obstructs the private destination directory. Nothing may
    // overwrite it or commit a profile choice. Retry after clearing it.
    await prepare(ui, 'blocking', source('blocking'));
    fs.writeFileSync(installed, 'untouched', {flag: 'wx'});
    await ui.press('#import-confirm');
    await ui.wait('!busy && !message.hidden && message.textContent.includes("free space")');
    assert.equal(fs.readFileSync(installed, 'utf8'), 'untouched');
    assert.ok(!fs.existsSync(registry));
    fs.unlinkSync(installed);
    await ui.js('refresh()');
    await ui.wait('!busy');
    await prepare(ui, 'blocking', source('blocking'));
    await ui.click('#import-confirm');
    assert.deepEqual(copied(), ['blocking.dll']);
    assert.deepEqual(fs.readFileSync(shared('blocking')), bytes('blocking'));
    assert.deepEqual(state(), [{id: 'blocking', enabled: false}]);
    assert.ok(!loaded('blocking') && !loaded('recall'));
  });

  await browser(async (open, send, loaded) => {
    const ui = await settings(open);
    await ui.wait('!!find("#blocking .enable")');
    assert.ok(!loaded('blocking'));
    // Simulate a delayed Features reply while the host has a newer revision.
    await ui.js('window.previousStatus = window.wayfinchStatus; ' +
        'window.wayfinchStatus = data => { window.wayfinchStatus = previousStatus; ' +
        'previousStatus({...data, revision: "9999"}); }; refresh()');
    await ui.wait('!busy && revision === "9999"');
    await prepare(ui, 'recall', source('recall'));
    await ui.press('#import-confirm');
    await ui.wait('!busy && !message.hidden && message.textContent.includes("another window")');
    assert.deepEqual(copied(), ['blocking.dll']);
    await ui.js('rules.value = "/banner.js$script"; rules.dispatchEvent(new Event("input"))');
    await ui.click('#blocking .enable');
    assert.ok(loaded('blocking'));
    assert.deepEqual(copied(), ['blocking.dll']);
    await ui.click('#blocking .remove');
    assert.ok(!loaded('blocking'));
    assert.deepEqual(state(), []);
    assert.deepEqual(copied(), ['blocking.dll']);
  });

  // Simultaneous first use by independent regular profiles must publish a
  // single complete copy. Neither profile starts Recall or creates its data.
  const other = path.join(temp, 'other profile');
  const both = Promise.withResolvers();
  let waiting = 0;
  async function add(data) {
    try {
      await browser(async (open, send, loaded) => {
        const ui = await settings(open);
        await prepare(ui, 'recall', source('recall'));
        if (++waiting === 2) both.resolve();
        await both.promise;
        await ui.click('#import-confirm');
        assert.ok(!loaded('recall') && !loaded('blocking'));
      }, false, data);
    } catch (error) {
      both.resolve();
      throw error;
    }
  }
  const attempts = await Promise.allSettled([add(), add(other)]);
  for (const attempt of attempts) if (attempt.status === 'rejected') throw attempt.reason;
  assert.deepEqual(copied(), ['blocking.dll', 'recall.dll']);
  assert.deepEqual(fs.readFileSync(shared('recall')), bytes('recall'));
  for (const folder of [profile, path.join(other, 'Default', 'Wayfinch')]) {
    const saved = JSON.parse(fs.readFileSync(path.join(folder, 'modules.json')));
    assert.deepEqual(saved.installed, [{id: 'recall', enabled: false}]);
    for (const name of ['recall.key', 'recall.db']) assert.ok(!fs.existsSync(path.join(folder, name)));
  }
  fs.unlinkSync(shared('recall'));
  await browser(async (open, send, loaded) => {
    const ui = await settings(open);
    await prepare(ui, 'recall', source('recall'));
    assert.equal(await ui.js('find("#import-confirm").textContent'), 'Restore file');
    await ui.click('#import-confirm');
    assert.deepEqual(state(), [{id: 'recall', enabled: false}]);
    assert.ok(!loaded('recall'));
    await ui.click('#recall .remove');
    await ui.click('#blocking .install');
    assert.deepEqual(state(), [{id: 'blocking', enabled: false}]);
    assert.equal(await ui.js('rules.value'), '/banner.js$script');
  });
  console.log('Offline feature delivery passed, including cancellation, refusal, retry, restart and simultaneous profiles');
}

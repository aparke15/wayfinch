// SPDX-License-Identifier: MPL-2.0
// Run two developer hosts against one synthetic profile. Each host has its
// own executable and shared files. Neither input installation is modified.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {choosePermission, openPermissionSettings} from './test-permissions.mjs';

const names = ['blocking', 'recall'];
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const json = file => JSON.parse(fs.readFileSync(file));
const rules = '/banner.js$script';

export function supplyBothHosts({previousApp, app, oldKit, kit}, chosen) {
  const hosts = [{dir: previousApp, source: oldKit}, {dir: app, source: kit}];
  for (const host of hosts) {
    host.pins = json(path.join(host.source, 'catalog.json'));
    const supply = path.join(path.dirname(host.dir), 'packages');
    fs.mkdirSync(supply, {recursive: true});
    for (const id of chosen) {
      const from = path.join(host.source, 'packages', id + '.dll');
      assert.equal(digest(from), host.pins[id], 'Source must match this test host');
      fs.copyFileSync(from, path.join(supply, id + '.dll'));
    }
    assert.deepEqual(fs.readdirSync(supply).sort(), chosen.map(id => id + '.dll'));
  }
  for (const id of ['base', ...chosen]) {
    assert.notEqual(hosts[0].pins[id], hosts[1].pins[id], id + ' must differ between the two kits');
  }
  return hosts;
}

export async function checkTransition({
  browser, settings, networkService, app, previousApp, kit, oldKit, userData, profile, selection, site,
}) {
  assert.ok(['base', ...names, 'both'].includes(selection));
  const chosen = names.filter(id => selection === 'both' || selection === id);
  const hosts = supplyBothHosts({previousApp, app, oldKit, kit}, chosen);

  function files(host, present) {
    const folder = path.join(host.dir, 'wayfinch-modules');
    assert.deepEqual(fs.existsSync(folder) ? fs.readdirSync(folder).sort() : [], present.map(id => id + '.dll'));
    for (const id of present) assert.equal(digest(path.join(folder, id + '.dll')), host.pins[id]);
  }

  function persisted(enabled, paused = false) {
    const registry = path.join(profile, 'modules.json');
    const pauses = path.join(profile, 'module-pauses.json');
    const list = path.join(profile, 'blocking.txt');
    const entries = fs.existsSync(registry) ? json(registry).installed : [];
    assert.deepEqual(entries, chosen.map(id => ({id, enabled})));
    assert.deepEqual(fs.existsSync(pauses) ? json(pauses).paused : [],
        paused ? chosen.map(id => ({id, reason: 'missing'})) : []);
    assert.equal(fs.existsSync(list), chosen.includes('blocking'));
    if (chosen.includes('blocking')) assert.equal(fs.readFileSync(list, 'utf8'), rules);
    for (const file of ['recall.key', 'recall.db']) assert.ok(!fs.existsSync(path.join(profile, file)));
  }

  async function verify(open, send, loaded, phase, enabled, configure = false) {
    const prefs = await openPermissionSettings(open);
    if (configure && await prefs.js('saved.location.value !== "block"')) {
      await choosePermission(send, prefs, 'location', 'block');
    }
    assert.equal(await prefs.js('saved.location.value'), 'block', phase + ' lost the location default');
    const page = await open(site, undefined, true);
    assert.equal(await page.js('navigator.permissions.query({name:"geolocation"}).then(p => p.state)'), 'denied');
    assert.equal(await page.js('!!window.control'), true);
    assert.equal(await page.js('!!window.banner'), !(enabled && chosen.includes('blocking')), phase);
    await networkService(await open('chrome://sandbox/', undefined, true), phase);
    for (const id of names) assert.equal(loaded(id), enabled && chosen.includes(id), id + ' in ' + phase);
    const {browserContextId} = await send('Target.createBrowserContext');
    try {
      const privatePage = await open(site, browserContextId);
      assert.ok(await privatePage.js('!!window.banner && !!window.control'));
      const privateFeatures = await open('chrome://wayfinch/', browserContextId);
      assert.equal(await privateFeatures.js('typeof wayfinchStatus'), 'undefined');
    } finally {
      await send('Target.disposeBrowserContext', {browserContextId});
    }
  }

  const earlier = test => browser(test, false, userData, [], null, {previous: true});
  await earlier(async (open, send, loaded) => {
    const page = await settings(open);
    for (const id of chosen) {
      await page.click('#' + id + ' .install');
      if (id === 'blocking') await page.js('rules.value = ' + JSON.stringify(rules) +
          '; rules.dispatchEvent(new Event("input"))');
      await page.click('#' + id + ' .enable');
    }
    await verify(open, send, loaded, 'Earlier host', true, true);
    persisted(true);
  });
  files(hosts[0], chosen);

  // The new browser must still work with none of the old executables copied.
  // Only after an explicit restore can a file from this build be installed.
  await browser(async (open, send, loaded) => {
    await verify(open, send, loaded, 'Changed build without shared files', false);
    persisted(false, true);
    files(hosts[1], []);
    const page = await settings(open);
    for (const id of chosen) await page.click('#' + id + ' .restore');
    persisted(false, true);
    files(hosts[1], chosen);
  });

  // The older reader sees "off" even if it predates module-pauses.json.
  await earlier(async (open, send, loaded) => {
    await verify(open, send, loaded, 'Return to earlier host', false);
    persisted(false, true);
  });

  await browser(async (open, send, loaded) => {
    await verify(open, send, loaded, 'Return to newer host', false);
    const page = await settings(open);
    for (const id of chosen) {
      assert.equal(await page.js('find("#' + id + ' .enable").textContent'), 'Resume');
      await page.click('#' + id + ' .enable');
    }
    if (chosen.includes('recall')) assert.equal(await page.js('recording'), false);
    persisted(true);
  });
  await browser(async (open, send, loaded) => {
    await verify(open, send, loaded, 'Restart after explicit resume', true);
    const page = await settings(open);
    for (const id of chosen) await page.click('#' + id + ' .remove');
    for (const id of names) assert.ok(!loaded(id));
    if (chosen.length) assert.deepEqual(json(path.join(profile, 'modules.json')).installed, []);
    if (chosen.includes('blocking')) assert.equal(fs.readFileSync(path.join(profile, 'blocking.txt'), 'utf8'), rules);
    files(hosts[1], chosen);
    files(hosts[0], chosen);
  });
  console.log('Profile transitions, permission, sandbox, private isolation, restart and removal passed for ' + selection);
}

// SPDX-License-Identifier: MPL-2.0
// Check the two independent filtering layers on synthetic loopback origins.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {openPrivate, visitPrivate} from './test-private.mjs';
import {closeTab} from './test-startup.mjs';

// Each filter explicitly allows the other filter's exclusive block. They
// also both block a third script. No rule should affect the control.
const shieldsRules = '/d4-shields.js$script\n/d4-both.js$script\n@@/d4-wayfinch.js$script';
const wayfinchRules = '/d4-wayfinch.js$script\n/d4-both.js$script\n@@/d4-shields.js$script';
const ids = ['control', 'wayfinch', 'shields', 'both'];
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

// This is a fresh profile owned by the harness. Change only the synthetic
// host's Shields preference, with every browser process closed.
function setShields(userData, enabled) {
  const file = path.join(userData, 'Default', 'Preferences');
  const preferences = read(file);
  const exceptions = preferences.profile.content_settings.exceptions;
  const sites = (exceptions.braveShields ??= {});
  if (enabled) delete sites['regular.test,*'];
  else sites['regular.test,*'] = {setting: 2};
  fs.writeFileSync(file, JSON.stringify(preferences));
}

export async function checkShields({browser, settings, userData, profile, upgrade}) {
  const requests = [];
  const scripts = http.createServer((request, response) => {
    const id = /^\/d4-(\w+)\.js\?\d+$/.exec(request.url)?.[1];
    if (!ids.includes(id)) return response.writeHead(404).end();
    requests.push(id);
    response.writeHead(200, {'Content-Type': 'application/javascript', 'Cache-Control': 'no-store'});
    response.end('window.results.push(' + JSON.stringify(id) + ')');
  });
  const server = http.createServer((request, response) => {
    response.writeHead(200, {'Content-Type': 'text/html', 'Cache-Control': 'no-store'});
    response.end('<!doctype html><link rel="icon" href="data:,"><body>Script fixture');
  });
  try {
    server.listen(0, '127.0.0.1');
    scripts.listen(0, '127.0.0.2');
    await Promise.all([once(server, 'listening'), once(scripts, 'listening')]);
    const origin = 'http://regular.test:' + server.address().port;
    const peer = 'http://peer.test:' + server.address().port;
    const remote = 'http://assets.test:' + scripts.address().port;
    const localState = path.join(userData, 'Local State');
    fs.mkdirSync(userData, {recursive: true});
    fs.writeFileSync(localState, JSON.stringify({brave: {ad_block: {custom_filters: shieldsRules}}}), {flag: 'wx'});

    let attempt = 0;
    async function probe(page) {
      requests.length = 0;
      const urls = ids.map(id => remote + '/d4-' + id + '.js?' + ++attempt);
      const result = await page.js(`(async () => {
        window.results = [];
        for (const url of ${JSON.stringify(urls)}) await new Promise(done => {
          const s = document.createElement('script');
          s.onload = s.onerror = done;
          s.src = url;
          document.body.append(s);
        });
        return window.results;
      })()`);
      assert.deepEqual(result, requests, 'Executed scripts and requests reaching loopback differ');
      assert.equal(result[0], 'control', 'The unfiltered script must always execute');
      return result;
    }

    async function check(page, label, {wayfinch = true, shields = true, starting = false} = {}) {
      const allowed = ['control'];
      if (!wayfinch) allowed.push('wayfinch');
      if (!shields) allowed.push('shields');
      if (!wayfinch && !shields) allowed.push('both');
      // Shields starts asynchronously. Wait for a positive control on the
      // first protected page of each launch, allowing no late Wayfinch start.
      if (starting) {
        assert.ok(shields);
        for (let n = 0; n < 40; ++n) {
          const result = await probe(page);
          assert.equal(result.includes('wayfinch'), !wayfinch, label);
          if (wayfinch) assert.ok(!result.includes('both'), label);
          if (!result.includes('shields')) break;
          await delay(50);
        }
      }
      assert.deepEqual(await probe(page), allowed, label);
    }

    function noRecording() {
      for (const name of ['recall.db', 'recall.key']) {
        assert.ok(!fs.existsSync(path.join(profile, name)), name + ' created without consent');
      }
    }
    const previous = Boolean(upgrade);
    await browser(async (open, send, loaded) => {
      const ui = await settings(open);
      await ui.click('#recall .install');
      await ui.click('#recall .enable');
      assert.equal(await ui.js('recording'), false);
      await ui.click('#blocking .install');
      await ui.js('rules.value = ' + JSON.stringify(wayfinchRules) + '; rules.dispatchEvent(new Event("input"))');
      await ui.click('#blocking .enable');
      assert.ok(loaded('blocking') && loaded('recall'));
      // With component updates disabled the stock cache may still be waiting
      // for a catalog. The Wayfinch-only and overlapping blocks must hold.
      const initial = await probe(await open(origin + '/'));
      assert.ok(!initial.includes('wayfinch') && !initial.includes('both'));
      console.log('Cold offline start, Wayfinch active. Shields canary ' +
          (initial.includes('shields') ? 'reached loopback' : 'blocked'));
    }, false, userData, [], null, {previous});
    noRecording();

    // Require a positive Shields control without a downloaded component
    // catalog. The direct list path is scoped to these disposable launches.
    const direct = (test, older = false) => browser(
        test, false, userData, ['--disable-features=AdblockDATCache'], null, {previous: older});
    await direct(async (open, send, loaded) => {
      const ui = await settings(open, true);
      const page = await open(origin + '/');
      assert.ok(loaded('blocking') && loaded('recall'));
      assert.equal(await ui.js('recording'), false);
      await check(page, 'Both filters active', {starting: true});
      await ui.click('#refresh-block');
      assert.equal(await ui.js('find("#matched-rule").textContent'), '/d4-both.js$script');
      const privateTab = await openPrivate(open, send, page);
      await visitPrivate(privateTab, origin + '/private');
      await check(privateTab, 'Private uses only Shields', {wayfinch: false});
      await closeTab(send, privateTab);
      await ui.click('#open-sites');
      assert.deepEqual(await ui.js('[...document.querySelectorAll("#site-choices bdi")].map(s => s.textContent)'),
          [origin]);
      await ui.click('#site-choices button');
      await check(page, 'Exception leaves Shields active', {wayfinch: false});
      console.log('Both filters, private isolation and a Wayfinch-only exception passed');
    }, previous);

    if (upgrade) upgrade();
    await direct(async (open, send, loaded) => {
      const ui = await settings(open, true);
      assert.ok(loaded('blocking') && loaded('recall'));
      assert.equal(await ui.js('recording'), false);
      assert.equal(await ui.js('find("#exceptions bdi").textContent'), origin);
      const page = await open(origin + '/');
      await check(page, 'Exception survived the build change or restart', {wayfinch: false, starting: true});
      await ui.click('#exceptions button');
      await check(page, 'Undo exception');
      noRecording();
      console.log('Exception retained and undone after ' + (upgrade ? 'changing builds' : 'restarting'));
    });
    setShields(userData, false);
    await direct(async open => {
      const ui = await settings(open, true);
      await check(await open(peer + '/'), 'Shields still on for another host', {starting: true});
      const page = await open(origin + '/');
      await check(page, 'Shields off leaves Wayfinch active', {shields: false});
      await ui.click('#blocking .disable');
      await check(page, 'Both off', {wayfinch: false, shields: false});
      await ui.click('#blocking .enable');
      await check(page, 'Wayfinch resumed', {shields: false});
    });
    setShields(userData, true);
    await direct(async (open, send, loaded) => {
      const ui = await settings(open, true);
      const page = await open(origin + '/');
      await check(page, 'Shields restored', {starting: true});
      await ui.click('#blocking .remove');
      assert.ok(!loaded('blocking') && loaded('recall'));
      await check(page, 'Shields after Wayfinch removal', {wayfinch: false});
      assert.equal(await ui.js('recording'), false);
      await ui.click('#recall .remove');
      assert.ok(!loaded('recall'));
    });
    noRecording();
    assert.equal(read(localState).brave.ad_block.custom_filters, shieldsRules);
    assert.equal(fs.readFileSync(path.join(profile, 'blocking.txt'), 'utf8'), wayfinchRules);
    console.log('Independent controls, removal and Recall without recording passed');
  } finally {
    scripts.close();
    server.close();
  }
}

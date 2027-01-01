// SPDX-License-Identifier: MPL-2.0
// Real Features controls, optional blocking library and loopback requests.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {openPrivate, visitPrivate} from './test-private.mjs';
import {closeTab} from './test-startup.mjs';

const good = '! local\n\n/banner.js$script';
const bad = good + '\n||ads.example^$scripts';
const edit = (ui, text) => ui.js('rules.value = ' + JSON.stringify(text) +
    '; rules.dispatchEvent(new Event("input"))');
const selected = ui => ui.js('rules.value.slice(rules.selectionStart, rules.selectionEnd)');
const origins = ui => ui.js('[...document.querySelectorAll("#site-choices bdi")].map(e => e.textContent)');
const allowed = page => page.js('new Promise(resolve => { const s = document.createElement("script");' +
    's.onload = () => resolve(true); s.onerror = () => resolve(false); s.src = "/banner.js";' +
    'document.body.append(s); })');

async function checkLayout(ui) {
  for (const width of [320, 560, 1140]) {
    await ui.call('Emulation.setDeviceMetricsOverride', {width, height: 920, deviceScaleFactor: 1, mobile: false});
    await ui.wait('innerWidth === ' + width);
    assert.ok(await ui.js('document.documentElement.scrollWidth <= innerWidth'), 'Overflow at ' + width);
    assert.ok(await ui.js('[...find("#blocking").querySelectorAll("button")].every(b => ' +
        '!b.getClientRects().length || (b.getBoundingClientRect().left >= 0 && b.getBoundingClientRect().right <= innerWidth))'));
  }
  const {nodes} = await ui.call('Accessibility.getFullAXTree');
  const controls = nodes.filter(n => !n.ignored && ['button', 'textbox'].includes(n.role?.value));
  assert.ok(controls.length && controls.every(n => n.name?.value?.trim()), 'Every visible control needs a name');
}

function fixture() {
  return http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/banner.js') {
      res.writeHead(200, {'Content-Type': 'text/javascript'}).end('window.banner = true;');
    } else {
      res.writeHead(200, {'Content-Type': 'text/html'}).end(
          '<!doctype html><link rel="icon" href="data:,"><body><script src="/banner.js"></script>');
    }
  });
}

export async function checkRuleEditor(browser, settings, profile) {
  const file = path.join(profile, 'blocking.txt');
  const sites = path.join(profile, 'blocking-exceptions.json');
  const servers = [fixture(), fixture()];
  try {
    const [origin, peer] = await Promise.all(servers.map(async server => {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      return 'http://127.0.0.1:' + server.address().port;
    }));
    const address = origin + '/secret-path?secret=do-not-save#fragment';
    await browser(async (open, send, loaded) => {
      const ui = await settings(open, true);
      assert.equal(await ui.js('find("#blocking-tools").hidden'), true);
      await ui.click('#blocking .install');
      await edit(ui, 'ads.example');
      await ui.click('#check-rules');
      assert.match(await ui.js('find("#rule-issues").textContent'), /anywhere/);
      assert.equal(loaded('blocking'), false);
      assert.ok(!fs.existsSync(file) && !fs.existsSync(sites));
      await edit(ui, bad);
      await ui.click('#blocking .enable');
      assert.equal(await selected(ui), '||ads.example^$scripts');
      await checkLayout(ui);
      assert.match(await ui.js('find("#rule-issues").textContent'), /Line 4/);
      assert.equal(await ui.js('rules.value'), bad);
      assert.ok(!fs.existsSync(file) && !loaded('blocking'));
      await edit(ui, good);
      await ui.click('#blocking .enable');
      assert.equal(fs.readFileSync(file, 'utf8'), good);
      assert.ok(loaded('blocking') && !loaded('recall'));
      const page = await open(address);
      assert.equal(await page.js('!!window.banner'), false);
      assert.equal(await page.js('typeof chrome?.send'), 'undefined');
      await ui.click('#refresh-block');
      assert.match(await ui.js('find("#last-block").textContent'), /Line 3 blocked a script/);
      assert.equal(await ui.js('find("#matched-rule").textContent'), '/banner.js$script');
      assert.doesNotMatch(await ui.js('document.body.innerText'), /127\.0\.0|secret-path|do-not-save/);
      await ui.click('#edit-rules');
      assert.equal(await selected(ui), '/banner.js$script');
      await edit(ui, '/broken(/');
      await ui.click('#save-rules');
      assert.equal(fs.readFileSync(file, 'utf8'), good);
      assert.equal(await allowed(page), false);
      await edit(ui, '/other.js$script');
      await ui.click('#save-rules');
      assert.equal(await allowed(page), true);
      await ui.click('#edit-rules');
      await edit(ui, good);
      await ui.click('#save-rules');
      assert.equal(await allowed(page), false);
      console.log('Checked drafts without activation, showed the matched line and replaced rules live');

      // No tab can supply an origin via a string. Even a previously offered
      // token must expire when the chosen document goes away.
      await ui.js('chrome.send("wayfinchOpenSites")');
      await ui.wait('!message.hidden');
      assert.deepEqual(await origins(ui), []);
      await ui.click('#refresh-block');
      await ui.click('#open-sites');
      assert.deepEqual(await origins(ui), [origin]);
      await closeTab(send, page);
      await ui.press('#site-choices button');
      await ui.wait('!busy && !message.hidden');
      assert.ok(!fs.existsSync(sites));
      await ui.click('#refresh-block');
      const again = await open(address);
      const privateTab = await openPrivate(open, send, again);
      await visitPrivate(privateTab, peer + '/private');
      await ui.click('#open-sites');
      assert.deepEqual(await origins(ui), [origin], 'Private sites must never be offered');
      await checkLayout(ui);
      assert.doesNotMatch(await ui.js('document.body.innerText'), /secret-path|do-not-save/);
      await ui.click('#site-choices button');
      assert.deepEqual(JSON.parse(fs.readFileSync(sites, 'utf8')), [origin]);
      assert.equal(await allowed(again), true);
      const other = await open(peer + '/');
      assert.equal(await allowed(other), false, 'Another port must stay protected');
      // Don't let a legitimately restored non-exempt tab create a fresh
      // verdict in the next process, where we check for forgotten activity.
      await closeTab(send, other);
      assert.equal(await allowed(await visitPrivate(privateTab, origin + '/private')), true);
      await closeTab(send, privateTab);
      console.log('Rechecked live documents and kept site choices confined to this regular profile');
    });

    await browser(async (open, send, loaded) => {
      const page = await open(address);
      assert.equal(await page.js('window.banner'), true);
      const ui = await settings(open, true);
      assert.equal(await ui.js('find("#exceptions bdi").textContent'), origin);
      assert.doesNotMatch(await ui.js('find("#last-block").textContent'), /Line 3/);
      await ui.click('#exceptions button');
      assert.equal(await allowed(page), false);
      await ui.click('#open-sites');
      await ui.click('#site-choices button');
      await ui.click('#blocking .disable');
      assert.equal(loaded('blocking'), false);
      await ui.click('#blocking .remove');
      assert.equal(await ui.js('find("#blocking-tools").hidden'), true);
      await ui.click('#blocking .install');
      assert.equal(await ui.js('find("#exceptions bdi").textContent'), origin);
      await ui.click('#exceptions button');
      assert.equal(loaded('blocking'), false);
      assert.deepEqual(JSON.parse(fs.readFileSync(sites, 'utf8')), []);
      await ui.click('#blocking .enable');
      assert.equal(await allowed(page), false);
      await checkLayout(ui);
      console.log('Restored exact exceptions, removed them live and while off, and kept the DLL unloaded');

      // Force an old control to outlive the second editor's change. The
      // native revision check must work even if its refresh event is missed.
      await ui.click('#edit-rules');
      await edit(ui, '/draft.js$script');
      await ui.js('window.wayfinchChanged = () => {}');
      const second = await settings(open, true);
      await second.click('#edit-rules');
      const newer = good + '\n||new.example^';
      await edit(second, newer);
      await second.click('#save-rules');
      await ui.press('#save-rules');
      await ui.wait('!busy && !message.hidden');
      assert.match(await ui.js('message.textContent'), /changed in another window/);
      assert.equal(fs.readFileSync(file, 'utf8'), newer);
      assert.equal(await ui.js('rules.value'), '/draft.js$script');
      assert.equal(await ui.js('find("#save-rules").disabled'), true);
      await ui.click('#cancel-rules');
      assert.equal(await ui.js('rules.value'), newer);
      console.log('Rejected stale edits without losing a draft, checked layout and accessible control names');
    });

    // A previously saved list can contain lines the new editor refuses.
    // Repair must be explicit. Never overwrite a corrupt exceptions file.
    const corrupt = JSON.stringify([origin, origin + '/unexpected/path']);
    fs.writeFileSync(file, bad);
    fs.writeFileSync(sites, corrupt);
    await browser(async open => {
      const page = await open(address);
      assert.equal(await allowed(page), false);
      const ui = await settings(open, true);
      assert.match(await ui.js('find("#rule-storage").textContent'), /exceptions could not be read/);
      assert.equal(await ui.js('find("#site-tools").hidden'), true);
      assert.equal(await ui.js('rules.value'), bad);
      assert.equal(fs.readFileSync(file, 'utf8'), bad);
      await edit(ui, good);
      await ui.click('#save-rules');
      assert.equal(fs.readFileSync(file, 'utf8'), good);
      assert.equal(fs.readFileSync(sites, 'utf8'), corrupt);
    });
    fs.writeFileSync(file, Buffer.from([255, 254, 0]));
    await browser(async (open, send, loaded) => {
      const ui = await settings(open, true);
      assert.match(await ui.js('find("#rule-storage").textContent'), /rules could not be read/);
      assert.equal(loaded('blocking'), false);
      await ui.click('#blocking .disable');
      assert.equal(await ui.js('find("#blocking .enable").disabled'), true);
      assert.deepEqual(fs.readFileSync(file), Buffer.from([255, 254, 0]));
      console.log('Recovered valid legacy lines and preserved unreadable rule and exception files');
    });
  } finally {
    for (const server of servers) {
      server.close();
      server.closeAllConnections();
    }
  }
}

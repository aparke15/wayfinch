// SPDX-License-Identifier: MPL-2.0
// Use a separate synthetic profile. The timed checks require a continuously
// active, unlocked Windows session or an explicitly idle desktop.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {openPrivate, visitPrivate} from './test-private.mjs';

const exclusions = '127.0.0.1/excluded\npersonal.example';
const dwell = 7500;

async function search(ui, send, text) {
  await send('Target.activateTarget', {targetId: ui.targetId});
  await ui.wait('!document.hidden && !busy');
  await ui.js('query.value = ' + JSON.stringify(text));
  await ui.click('#search button');
  return ui.js('results.innerText');
}

async function approve(ui) {
  await ui.click('#agree');
  await ui.click('#start');
  assert.ok(await ui.js('!find("#stop").hidden && captureError.hidden'),
      await ui.js('captureError.textContent'));
}

async function checkReview(ui, profile, loaded) {
  const names = () => fs.readdirSync(profile);
  await ui.click('#recall .install');
  assert.ok(!loaded('recall'));
  await ui.click('#recall .enable');
  assert.equal(await ui.js('find("#stop").hidden'), true);
  assert.deepEqual(names(), ['modules.json']);
  await ui.js('chrome.send("wayfinchStartRecording", ["", ""])');
  await ui.wait('!message.hidden');
  await ui.js('refresh()');
  await ui.wait('!busy');
  await ui.click('#review');
  assert.match(await ui.js('find("#sensitive").value'), /mail\.google\.com/);
  await ui.click('#start');
  assert.ok(await ui.js('!!find("#agree-error").textContent'));
  assert.deepEqual(names(), ['modules.json']);
  await ui.js('find("#excluded").value="bad..domain"; find("#excluded").dispatchEvent(new Event("input"))');
  await ui.click('#agree');
  await ui.click('#start');
  assert.ok(await ui.js('find("#stop").hidden && !captureError.hidden'));
  assert.deepEqual(names(), ['modules.json'], 'Invalid review must create no files');
  await ui.js('find("#excluded").value = ' + JSON.stringify(exclusions) +
      '; find("#excluded").dispatchEvent(new Event("input"))');
  assert.ok(await ui.js('!agree.checked'), 'A change invalidates approval');
  await approve(ui);
  for (const file of ['recall.rules', 'recall.db', 'recall.key']) {
    assert.ok(names().includes(file));
  }
  assert.ok(!fs.readFileSync(path.join(profile, 'recall.rules')).includes('personal.example'));
}

async function exerciseCapture(open, send, ui, site, active) {
  const visit = async (route, context) => {
    const page = await open(site + route, context);
    await send('Target.activateTarget', {targetId: page.targetId});
    await page.wait('!document.hidden');
    await delay(dwell);
    return page;
  };
  await visit('/article');
  const hit = await search(ui, send, 'apricot');
  if (!active) {
    assert.equal(hit, '', 'An idle session must not record the article');
    console.log('No capture while the desktop was idle');
    return;
  }
  assert.match(hit, /Orchard notes/, 'Use an active, unlocked Windows desktop for the timed checks');
  assert.match(hit, /harvestmoon/);
  assert.ok(await ui.js('find("#clear-history").disabled && find("#results .forget").disabled'));
  assert.equal(await search(ui, send, 'privatemarker'), '');
  const home = await open('chrome://newtab/');
  await home.wait('document.documentElement.hasAttribute("data-ready")');
  assert.match(await home.js('find("#feature-summary").textContent'), /recording pages/);

  // Each refusal case gets as much foreground time as the positive control.
  await visit('/excluded/story');
  const incognito = await openPrivate(open, send, ui);
  assert.equal(await incognito.js('document.querySelector("#feature-summary")'), null);
  await visitPrivate(incognito, site + '/private-window');
  await incognito.wait('!document.hidden && document.body.innerText.includes("windowmarker")');
  await delay(dwell);
  assert.equal(await search(ui, send, 'windowmarker'), '', 'The primary private window must never record');
  await send('Target.closeTarget', {targetId: incognito.targetId});
  const {browserContextId} = await send('Target.createBrowserContext');
  try {
    await visit('/private', browserContextId);
  } finally {
    await send('Target.disposeBrowserContext', {browserContextId});
  }
  await visit('/password');
  // A sandboxed child with a masked field can be missing from the browser's
  // password cache. Its containing page must still be left out.
  await visit('/framed');
  const source = await open('view-source:' + site + '/markup');
  await send('Target.activateTarget', {targetId: source.targetId});
  await source.wait('document.body.innerText.includes("refusalmarker")');
  await delay(dwell);
  assert.equal(await search(ui, send, 'refusalmarker'), '');
  const briefly = await open(site + '/brief');
  await briefly.call('Page.navigate', {url: site + '/replacement'});
  await briefly.wait('location.pathname === "/replacement" && document.readyState === "complete"');
  await delay(dwell);
  assert.equal(await search(ui, send, 'refusalmarker'), '');
  assert.match(await search(ui, send, 'replacementmarker'), /replacementmarker/);

  // A password field arriving after an earlier read must remove that read.
  const login = await visit('/eventual-login');
  assert.match(await search(ui, send, 'loginmarker'), /loginmarker/);
  await send('Target.activateTarget', {targetId: login.targetId});
  await login.js('document.body.append(Object.assign(document.createElement("input"), {type:"password"}))');
  await delay(dwell);
  assert.equal(await search(ui, send, 'loginmarker'), '');
  assert.match(await search(ui, send, 'apricot'), /Orchard notes/);
  console.log('Foreground capture, form omission, private, exclusion, source view, frames, navigation and late password checks passed');
}

async function historyActions(ui, send, site) {
  assert.match(await search(ui, send, 'apricot'), /Orchard notes/);
  await ui.click('#results .forget');
  assert.ok(await ui.js('find("#forget-dialog").open && document.activeElement.id === "forget-cancel"'));
  await ui.click('#forget-cancel');
  assert.match(await search(ui, send, 'apricot'), /Orchard notes/);
  await ui.click('#results .forget');
  await ui.click('#forget-confirm');
  assert.match(await ui.js('find("#search-status").textContent'), /removed/);
  assert.equal(await search(ui, send, 'apricot'), '');
  assert.match(await search(ui, send, 'replacementmarker'), /replacementmarker/);
  await ui.press('#results .open');
  await ui.wait('location.href === ' + JSON.stringify(site + '/replacement'));
}

async function closeRegularWindows(open, send, settings, ui) {
  // Keep the same process alive with only a private window. A fresh normal
  // window must require review again, even without a process restart.
  const incognito = await openPrivate(open, send, ui);
  const {defaultBrowserContextId} = await send('Target.getBrowserContexts');
  try {
    const normalTabs = async () => (await send('Target.getTargets')).targetInfos
        .filter(t => t.type === 'page' && t.browserContextId === defaultBrowserContextId);
    const tabs = await normalTabs();
    assert.ok(tabs.some(t => t.targetId === ui.targetId));
    for (const {targetId} of tabs) await send('Target.closeTarget', {targetId});
    for (let i = 0; i < 100 && (await normalTabs()).length; ++i) await delay(50);
    assert.equal((await normalTabs()).length, 0);
    await incognito.wait('!document.hidden && !!document.querySelector("#about")');
    const reopened = await settings(open, true);
    assert.ok(await reopened.js('recording === false && !find("#review").hidden && !agree.checked'));
    return reopened;
  } finally {
    await send('Target.closeTarget', {targetId: incognito.targetId});
  }
}

export async function checkRecall(browser, settings, data, mode, invokeMenu) {
  const profile = path.join(data, 'Default', 'Wayfinch');
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    const body = req.url === '/article'
      ? '<title>Orchard notes</title><p>apricot harvestmoon</p>' +
        '<form><span>privatemarker</span><input value="privatemarker"><textarea>privatemarker</textarea></form>' +
        '<div contenteditable>privatemarker</div><div hidden>privatemarker</div>' +
        '<iframe sandbox srcdoc="<p>privatemarker</p>"></iframe>' +
        '<script>Object.defineProperty(Document.prototype, "title", {get(){return "privatemarker"}})</script>'
      : req.url === '/private-window' ? '<p>windowmarker</p>'
      : req.url === '/eventual-login' ? '<p>loginmarker</p>'
      : req.url === '/replacement' ? '<p>replacementmarker</p>'
      : req.url === '/framed' ? '<p>refusalmarker</p><iframe sandbox srcdoc="<input style=-webkit-text-security:disc>"></iframe>'
      : req.url === '/markup' ? '<input type="hidden" value="refusalmarker">'
      : '<p>refusalmarker</p>' + (req.url === '/password' ? '<input type=password hidden>' : '');
    res.end('<!doctype html><link rel="icon" href="data:,">' + body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const site = 'http://127.0.0.1:' + server.address().port;
  try {
    await browser(async (open, send, loaded, pid) => {
      const ui = await settings(open);
      await checkReview(ui, profile, loaded);
      if (mode) await exerciseCapture(open, send, ui, site, mode === 'active');
      // Corrupt appearance data may disable the picker, never the recording
      // notice. This file exists only in this disposable profile.
      const appearance = path.join(profile, 'appearance.json');
      fs.writeFileSync(appearance, 'damaged', {flag: 'wx'});
      const home = await open('chrome://newtab/', undefined, true);
      const preferences = await open('chrome://wayfinch-settings/', undefined, true);
      const second = await settings(open, true);
      await home.wait('!document.hidden && find("#feature-summary").textContent.includes("recording pages")');
      assert.ok(await home.js('find("#palettes").disabled && message.textContent.includes("Could not read")'));
      await preferences.wait('!document.hidden && find("#feature-summary").textContent.includes("recording pages")');
      assert.ok(await preferences.js('find("#palettes").disabled && find("#modes").disabled'));
      assert.equal(fs.readFileSync(appearance, 'utf8'), 'damaged');
      await second.wait('!document.hidden && recording');
      await ui.click('#stop');
      assert.ok(await ui.js('find("#stop").hidden && captureError.hidden'));
      await home.wait('!document.hidden && find("#feature-summary").textContent.includes("Recording is off")');
      await preferences.wait('find("#feature-summary").textContent.includes("Recording is off")');
      assert.equal(fs.readFileSync(appearance, 'utf8'), 'damaged');
      await send('Target.closeTarget', {targetId: preferences.targetId});
      await second.wait('!document.hidden && recording === false && !busy');
      await ui.click('#review');
      assert.equal(await ui.js('find("#excluded").value'), exclusions);
      await approve(ui);
      await second.wait('recording && !busy');
      await send('Target.closeTarget', {targetId: second.targetId});
      await ui.js('refresh()');
      await ui.wait('!busy && recording');
      await ui.click('#recall .disable');
      assert.ok(!loaded('recall'));
      await ui.click('#recall .enable');
      assert.ok(await ui.js('find("#stop").hidden'));
      await ui.click('#review');
      await approve(ui);
      const reopened = await closeRegularWindows(open, send, settings, ui);
      console.log('Cross-window recording status and last regular window revocation passed');
      await reopened.click('#review');
      await approve(reopened);
      await invokeMenu(reopened, pid);
      await reopened.wait('recording === false && !busy');
      console.log('Native menu recording stop passed');
      await reopened.click('#review');
      const {nodes} = await reopened.call('Accessibility.getFullAXTree');
      const headings = nodes.filter(node => node.role.value === 'heading').map(node => node.name.value);
      for (const label of ['Saved', 'Skipped', 'Kept']) assert.ok(headings.includes(label), label);
      await approve(reopened);
      // Exit with recording active. Restart must require fresh approval.
    }, false, data);
    await browser(async (open, send) => {
      let ui = await settings(open);
      assert.ok(await ui.js('find("#stop").hidden && !find("#review").hidden'));
      await ui.click('#review');
      assert.equal(await ui.js('find("#excluded").value'), exclusions);
      assert.equal(await ui.js('agree.checked'), false);
      await ui.click('#cancel');
      if (mode === 'active') {
        assert.ok(!fs.readFileSync(path.join(profile, 'recall.db')).includes('harvestmoon'));
        await historyActions(ui, send, site);
        ui = await settings(open);
      }
      await ui.click('#clear-history');
      await ui.click('#forget-confirm');
      assert.match(await ui.js('find("#search-status").textContent'), /history cleared/);
      assert.equal(await search(ui, send, 'replacementmarker'), '');
      assert.ok(fs.existsSync(path.join(profile, 'recall.key')));
      await ui.click('#recall .remove');
    }, false, data);
    console.log('Recording review, encrypted lists, revocation, restart and deletion passed');
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

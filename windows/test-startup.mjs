// SPDX-License-Identifier: MPL-2.0
// Startup and session restore checks for test-browser.mjs. `data` is a disposable
// user data directory that must not exist yet. Pages come from a loopback server.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {openPrivate} from './test-private.mjs';

const newTab = 'chrome://newtab/';
const upstream = 'chrome://settings/getStarted';
const upstreamReady = 'location.host === "settings" && document.readyState === "complete" && ' +
    '!!document.querySelector("settings-ui")?.shadowRoot && !!chrome.settingsPrivate';
const wayfinchHome = 'document.documentElement.hasAttribute("data-ready") && typeof window.wayfinchHome === "function"';
// SessionStartupPref::PrefValue
const modes = {restore: 1, custom: 4, newtab: 5, restoreAndCustom: 6};

export async function checkStartup(browser, data) {
  assert.ok(!fs.existsSync(data), 'Startup checks need a new profile');
  let requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Cache-Control', 'no-store');
    res.end('<!doctype html><link rel="icon" href="data:,"><title>' + req.url +
        '</title><a href="/orchard" target="_blank">Orchard</a>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const site = name => origin + '/' + name;
  const custom = [site('custom-one'), site('custom-two')];
  const session = [site('garden'), site('orchard')];

  // The next launch can only be judged if this one saved its session cleanly.
  async function launch(name, test, {start = false, flags = []} = {}) {
    requests = [];
    try {
      await browser(test, start, data, flags);
    } catch (error) {
      error.message = name + ': ' + error.message;
      throw error;
    }
    const prefs = JSON.parse(fs.readFileSync(path.join(data, 'Default', 'Preferences'), 'utf8'));
    assert.equal(prefs.profile?.exit_type, 'Normal', name + ': the browser did not exit cleanly');
  }

  try {
    // Headless mode always suppresses first run, so ask for it explicitly.
    await launch('First run', async (open, send) => {
      const [tab] = await expectTabs(send, [newTab]);
      const page = await attach(open, send, tab);
      await page.wait(wayfinchHome);
      assert.deepEqual(requests, []);
      await setStartup(open, send, modes.newtab);
      await visit(send, page, site('ordinary'));
      await expectTabs(send, [site('ordinary')]);
    }, {flags: ['--force-first-run']});

    await launch('Regular launch', async (open, send) => {
      const [tab] = await expectTabs(send, [newTab]);
      const page = await attach(open, send, tab);
      await page.wait(wayfinchHome);
      assert.deepEqual(requests, [], 'Ordinary browsing must not come back');
      await setStartup(open, send, modes.custom, custom);
    });

    // The URL must also win over the launcher's own Settings switch.
    await launch('Explicit URL', async (open, send) => {
      await expectTabs(send, [site('explicit')]);
      expectRequests(['/explicit'], ['/custom-one', '/custom-two', '/ordinary']);
    }, {start: 'settings', flags: [site('explicit')]});

    let historyLength;
    await launch('Custom startup pages', async (open, send) => {
      const tabs = await expectTabs(send, custom);
      expectRequests(['/custom-one', '/custom-two'], ['/explicit', '/ordinary']);
      await setStartup(open, send, modes.restore);

      // Leave a session that differs from the custom list. A click opens the
      // second tab because Target.createTarget may use another window.
      const garden = await attach(open, send, tabs.find(tab => tab.url === custom[0]));
      await visit(send, garden, site('garden'));
      await garden.press('a');
      await expectTabs(send, [...session, custom[1]]);
      await closeTab(send, tabs.find(tab => tab.url === custom[1]));
      const saved = await expectTabs(send, session);
      assert.equal(saved[0].windowId, saved[1].windowId, 'Both session tabs must share one window');
      historyLength = await garden.js('history.length');
      assert.ok(historyLength > 1, 'The first tab needs history to restore');

      // Leave a real private window open alongside the regular tabs at exit.
      const privatePage = await openPrivate(open, send, garden);
      await visit(send, privatePage, site('private-tab'));
      const all = await expectTabs(send, [...session, site('private-tab')]);
      const hidden = all.find(tab => tab.url === site('private-tab'));
      assert.equal(hidden.targetId, privatePage.targetId);
      assert.ok(all.every(tab => tab === hidden || tab.browserContextId !== hidden.browserContextId));
    });

    await launch('Restored session', async (open, send) => {
      const tabs = await expectTabs(send, session);
      assert.equal(tabs[0].windowId, tabs[1].windowId, 'The tabs must return to one window');
      // Background tabs can stay unloaded until they are selected.
      for (const tab of tabs) {
        const page = await attach(open, send, tab);
        assert.equal(await page.js('document.title'), new URL(tab.url).pathname);
        if (tab.url === site('garden')) {
          assert.equal(await page.js('history.length'), historyLength, 'The tab must keep its history');
        }
      }
      await expectTabs(send, session);
      expectRequests(['/garden', '/orchard'], ['/private-tab', '/custom-one', '/custom-two']);
    });

    // Chromium adds an explicit page to a restored session.
    await launch('Explicit URL with restore', async (open, send) => {
      const tabs = await expectTabs(send, [...session, site('explicit')]);
      expectRequests(['/explicit'], ['/private-tab', '/custom-one', '/custom-two']);
      await closeTab(send, tabs.find(tab => tab.url === site('explicit')));
      await setStartup(open, send, modes.restoreAndCustom, custom);
      await expectTabs(send, session);
    }, {flags: [site('explicit')]});

    await launch('Restore with custom pages', async (open, send) => {
      await expectTabs(send, [...session, ...custom]);
      expectRequests(['/custom-one', '/custom-two'], ['/private-tab', '/explicit']);
      await setStartup(open, send, modes.restore);
    });

    // A private launch must neither restore the regular session nor save its own.
    await launch('Private launch', async (open, send) => {
      const [tab] = await expectTabs(send, [newTab]);
      const {defaultBrowserContextId} = await send('Target.getBrowserContexts');
      assert.ok(defaultBrowserContextId, 'The regular profile must be identifiable');
      assert.notEqual(tab.browserContextId, defaultBrowserContextId, 'The window must be private');
      const page = await attach(open, send, tab);
      assert.equal(await page.js('typeof window.wayfinchHome'), 'undefined');
      assert.deepEqual(requests, []);
      await visit(send, page, site('private-window'));
      await expectTabs(send, [site('private-window')]);
    }, {flags: ['--incognito']});

    await launch('Launch after private browsing', async (open, send) => {
      const tabs = await expectTabs(send, [...session, ...custom]);
      const {defaultBrowserContextId} = await send('Target.getBrowserContexts');
      assert.ok(tabs.every(tab => tab.browserContextId === defaultBrowserContextId));
      expectRequests([], ['/private-window', '/private-tab']);
    });
  } finally {
    server.close();
    server.closeAllConnections();
  }
  console.log('First run, explicit and custom startup pages, regular browsing, session restore and private tab exclusion passed');

  function expectRequests(present, absent) {
    for (const url of present) assert.ok(requests.includes(url), 'Not requested: ' + url);
    for (const url of absent) assert.ok(!requests.includes(url), 'Unexpected request: ' + url);
  }
}

// Every page in a tab strip, in any window or profile. Browser UI can also be
// reported as a page, but it has no window here.
async function readTabs(send) {
  const {targetInfos} = await send('Target.getTargets');
  const tabs = await Promise.all(targetInfos.filter(target => target.type === 'page').map(async target => {
    try {
      const {windowId} = await send('Browser.getWindowForTarget', {targetId: target.targetId});
      return {...target, windowId};
    } catch (error) {
      if (/timed out/.test(error.message)) throw error;
    }
  }));
  return tabs.filter(Boolean);
}

// Startup can add a tab late, so the result must hold for a second.
async function steadyTabs(send, matches, description) {
  let since;
  let tabs;
  for (const deadline = Date.now() + 15000; Date.now() < deadline;) {
    tabs = await readTabs(send);
    if (!matches(tabs.map(tab => tab.url))) since = undefined;
    else if (Date.now() - (since ??= Date.now()) >= 1000) return tabs;
    await delay(50);
  }
  assert.fail('Expected ' + description + ', found ' + JSON.stringify(tabs.map(tab => tab.url)));
}

function expectTabs(send, urls) {
  const expected = JSON.stringify([...urls].sort());
  return steadyTabs(send, found => JSON.stringify(found.sort()) === expected, expected);
}

// A tab that is still loading can replace its context while it is being read.
async function retry(action) {
  let last;
  for (const deadline = Date.now() + 15000; Date.now() < deadline;) {
    try {
      return await action();
    } catch (error) {
      last = error;
    }
    await delay(100);
  }
  throw last;
}

async function attach(open, send, {targetId, url}) {
  await send('Target.activateTarget', {targetId});
  return retry(async () => {
    const page = await open(undefined, undefined, undefined, targetId);
    assert.equal(await page.js('location.href'), url);
    return page;
  });
}

async function visit(send, page, url) {
  await send('Target.activateTarget', {targetId: page.targetId});
  await page.call('Page.navigate', {url});
  await retry(async () => assert.equal(
      await page.js('document.readyState === "complete" && location.href'), url));
}

export async function closeTab(send, {targetId}) {
  await send('Target.closeTarget', {targetId});
  await retry(async () => assert.ok(!(await readTabs(send)).some(tab => tab.targetId === targetId),
      'The tab did not close'));
}

// Startup preferences are protected on Windows, so the browser must write them.
async function setStartup(open, send, mode, urls) {
  const page = await open(upstream, undefined, true);
  await retry(async () => assert.ok(await page.js(upstreamReady)));
  const values = {'session.restore_on_startup': mode};
  if (urls) values['session.startup_urls'] = urls;
  for (const [name, value] of Object.entries(values)) {
    const key = JSON.stringify(name);
    assert.equal(await page.js('new Promise(done => chrome.settingsPrivate.setPref(' + key + ', ' +
        JSON.stringify(value) + ', "", done))'), true, name + ' was not accepted');
    assert.deepEqual(await page.js('new Promise(done => chrome.settingsPrivate.getPref(' + key +
        ', pref => done(pref.value)))'), value, name);
  }
  // Its own window must not become part of the saved session.
  await closeTab(send, page);
}

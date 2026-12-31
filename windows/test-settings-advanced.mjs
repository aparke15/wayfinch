// SPDX-License-Identifier: MPL-2.0
// Advanced destinations and custom startup checks for test-browser.mjs. `data`
// is a disposable user data directory that must not exist yet. Destinations are
// only opened. Nothing on them is submitted or cleared.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';

const address = 'chrome://wayfinch-settings/';
const settled = 'location.host === "wayfinch-settings" && document.readyState === "complete" && ' +
    'document.documentElement.hasAttribute("data-ready")';
const upstreamReady = 'location.host === "settings" && document.readyState === "complete" && ' +
    '!!document.querySelector("settings-ui")?.shadowRoot && !!chrome.settingsPrivate';
const newTabReady = 'location.host === "newtab" && document.readyState === "complete" && ' +
    'document.documentElement.hasAttribute("data-ready")';
// test-settings.mjs covers search and features.
const destinations = {
  startup: ['/getStarted'],
  downloads: ['/downloads'],
  privacy: ['/privacy'],
  permissions: ['/content'],
  security: ['/security'],
  clearData: ['/clearBrowserData'],
  // Brave may send its settings root to the first section.
  advanced: ['/', '/getStarted'],
};
const modePref = 'session.restore_on_startup';
const urlsPref = 'session.startup_urls';

// A same-tab navigation can destroy the context while an expression runs.
async function arrive(page, expression) {
  let last;
  for (let i = 0; i < 200; i++) {
    try {
      if (await page.js(expression)) return;
      last = undefined;
    } catch (error) {
      last = error;
    }
    await delay(50);
  }
  throw new Error(expression + ' was not reached', {cause: last});
}

async function checkDestinations(page) {
  const back = async () => {
    await page.call('Page.navigate', {url: address});
    await arrive(page, settled);
  };
  for (const [name, paths] of Object.entries(destinations)) {
    await page.press('[data-open="' + name + '"]');
    await arrive(page, upstreamReady);
    // An unknown route loads first and is then rewritten to the root.
    await delay(300);
    const url = await page.js('location.href');
    assert.ok(paths.some(path => url === 'chrome://settings' + path), name + ' opened ' + url);
    await back();
  }
  await page.press('[data-open="newtab"]');
  await arrive(page, newTabReady);
  await back();
  await page.press('[data-open="components"]');
  // This suite disables the updater. The network test checks the live list.
  await arrive(page, 'location.href === "chrome://components/" && !!document.querySelector("#component-placeholder")');
  await back();
  const credits = await page.js('saved.build.credits');
  assert.equal(typeof credits, 'boolean');
  assert.equal(await page.js('document.querySelector("#credits").hidden'), !credits);
  if (credits) {
    await page.press('[data-open="credits"]');
    await arrive(page, 'location.href === "chrome://credits/" && document.readyState === "complete"');
    assert.ok(await page.js('document.querySelectorAll(".product .license pre").length > 100'),
        'About must link to generated browser licenses, never the sample page');
    await back();
  } else {
    await activate(page);
    await page.js('chrome.send("wayfinchOpen", ["credits"])');
    await delay(300);
    assert.equal(await page.js('location.href'), address, 'The sample credits route must stay disabled');
  }
}

// This suite runs an unpacked copy. Show synthetic states to check the page,
// but never press these two buttons or send their messages: the real host
// could open Windows Settings or Wayfinch Setup.
async function checkWindowsActions(page) {
  const names = ['maintenance', 'defaultApps'];
  const shown = () => page.js(JSON.stringify(names) +
      '.filter(name => document.getElementById(name).checkVisibility())');
  const show = async build => {
    await page.wait('!pending.length && !readNext');
    await page.js('window.wayfinchSettings({...saved, build: {...saved.build, ...' + JSON.stringify(build) + '}})');
  };
  const build = await page.js('saved.build');
  for (const key of ['installed', 'registered']) {
    assert.ok([undefined, false].includes(build[key]), 'An unpacked copy must not report ' + key);
  }
  assert.equal(build.version, undefined, 'An unpacked copy must not report a release version');
  assert.deepEqual(await shown(), []);
  const release = () => page.js('(node => node.checkVisibility() ? node.textContent : "")(' +
      'document.querySelector("#release-version"))');
  assert.equal(await release(), '');
  await show({installed: true, registered: false});
  assert.equal(await release(), '');
  assert.deepEqual(await shown(), ['maintenance']);
  await show({installed: false, registered: true});
  assert.deepEqual(await shown(), ['defaultApps']);
  await show({installed: true, registered: true, version: '65535.65535.65535.65535'});
  assert.equal(await release(), 'Version 65535.65535.65535.65535');
  assert.deepEqual(await shown(), names);
  for (const width of [1140, 660, 420, 320]) {
    await page.call('Emulation.setDeviceMetricsOverride', {width, height: 920, deviceScaleFactor: 1, mobile: false});
    await page.wait('innerWidth === ' + width);
    assert.deepEqual(await page.js(`(names => names.filter(name => {
      const button = document.getElementById(name);
      const row = document.getElementById(name + '-row').getBoundingClientRect();
      const {left, right, height} = button.getBoundingClientRect();
      button.focus();
      return document.activeElement !== button || height < 38 || left < row.left - .5 || right > row.right + .5 ||
          button.scrollWidth > button.clientWidth ||
          document.documentElement.scrollWidth > document.documentElement.clientWidth;
    }))(${JSON.stringify(names)})`), [], 'Windows actions do not fit at ' + width);
  }
  // The host's separate failure signal shows a message and answers no request.
  for (const name of names) {
    await page.js('window.wayfinchSetupFailed(' + JSON.stringify(name) + ')');
    assert.ok(await page.js(`(node => {
      const {top, bottom} = node.getBoundingClientRect();
      return node.textContent.includes('didn’t open') && top >= 0 && bottom <= innerHeight && !pending.length &&
          document.documentElement.scrollWidth <= document.documentElement.clientWidth;
    })(document.querySelector('#message'))`), name + ' failure is not shown');
  }
  await page.js('say("")');
  await page.call('Emulation.setDeviceMetricsOverride', {width: 1140, height: 920, deviceScaleFactor: 1, mobile: false});
  await show({installed: false, registered: false});
  assert.equal(await release(), '');
  assert.deepEqual(await shown(), []);
  assert.equal(await page.js('document.activeElement.id'), 'about-title');
  assert.equal(await page.js('location.href'), address);
}

const getPref = (page, name) => page.js('new Promise(done => chrome.settingsPrivate.getPref(' +
    JSON.stringify(name) + ', pref => done(pref?.value)))');

async function setPref(page, name, value) {
  assert.equal(await page.js('new Promise(done => chrome.settingsPrivate.setPref(' +
      JSON.stringify(name) + ', ' + JSON.stringify(value) + ', "", done))'), true, name + ' was not accepted');
  assert.deepEqual(await getPref(page, name), value, name);
}

// Click a heading, which has no handler, so a raw message carries a real gesture.
// The host uses up the gesture, so every message needs its own click.
async function activate(page) {
  await page.press('#browsing-title');
  assert.equal(await page.js('navigator.userActivation.isActive'), true, 'The click must activate the page');
}

// Resolve only on a refusal. Replies to the page's own reads pass through.
async function refused(page, args) {
  await activate(page);
  await page.js(`new Promise((done, fail) => {
    const receive = window.wayfinchSettings;
    const finish = settle => {
      clearTimeout(timer);
      window.wayfinchSettings = receive;
      settle();
    };
    const timer = setTimeout(() => finish(() => fail(new Error('Not refused: ' + ${
        JSON.stringify(JSON.stringify(args))}))), 5000);
    window.wayfinchSettings = state => {
      receive(state);
      if (state.error) finish(done);
    };
    chrome.send('wayfinchSet', ${JSON.stringify(args)});
  })`);
}

async function checkCustomStartup(open, send, page) {
  const upstream = await open('chrome://settings/getStarted', undefined, true);
  await arrive(upstream, upstreamReady);
  const checkControl = () => page.wait(`(select => select.value === 'custom' && select.matches(':disabled') &&
      !document.querySelector('#startup-custom').hidden)(document.querySelector('#startup'))`);

  // The upstream editor's two custom modes: open pages, or restore and open pages.
  for (const mode of [4, 6]) {
    const urls = ['https://startup-' + mode + '.invalid/'];
    await setPref(upstream, urlsPref, urls);
    await setPref(upstream, modePref, mode);
    await send('Target.activateTarget', {targetId: page.targetId});
    await page.wait('!document.hidden');
    await checkControl();

    // An accepted save proves that these raw messages carry a usable gesture.
    const home = !await page.js('document.querySelector("#home").checked');
    await activate(page);
    await page.js('chrome.send("wayfinchSet", ' + JSON.stringify(['home', home]) + ')');
    await page.wait('document.querySelector("#home").checked === ' + home);

    for (const args of [
      ['startup', 'newtab'],
      ['startup', 'restore'],
      ['startup', 5],
      ['startup', ['https://replacement.invalid/']],
      ['startup', 'newtab', ['https://replacement.invalid/']],
      [urlsPref, 'https://replacement.invalid/'],
    ]) {
      await refused(page, args);
      assert.equal(await getPref(upstream, modePref), mode, JSON.stringify(args));
      assert.deepEqual(await getPref(upstream, urlsPref), urls, JSON.stringify(args));
    }
    await checkControl();
  }
}

export async function checkAdvancedSettings(browser, data) {
  assert.ok(!fs.existsSync(data), 'Advanced settings checks need a new profile');
  await browser(async (open, send) => {
    const page = await open();
    await page.wait(settled);
    const reporting = await page.js('saved.reporting');
    assert.deepEqual(reporting, {analytics: false, usage: false});
    for (const key of ['reporting', 'analytics', 'usage', 'brave.p3a.enabled', 'brave.stats.reporting_enabled']) {
      await refused(page, [key, true]);
    }
    assert.deepEqual(await page.js('saved.reporting'), reporting);
    await checkWindowsActions(page);
    await checkDestinations(page);
    await checkCustomStartup(open, send, page);
  }, 'settings', data);
  console.log('Advanced settings destinations and protected custom startup passed');
}

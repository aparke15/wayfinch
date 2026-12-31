// SPDX-License-Identifier: MPL-2.0
// New tab checks for test-browser.mjs. `profile` is the Wayfinch folder inside
// the browser profile and must not exist yet. The harness must keep mapping
// every host except 127.0.0.1 to NOTFOUND, so no search leaves the machine.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const settled = 'location.host === "newtab" && document.readyState === "complete" && ' +
    'document.documentElement.hasAttribute("data-ready") && typeof awaiting !== "undefined" && awaiting === 0';
const imagesLoaded = '[...document.images].every(image => image.complete && image.naturalWidth > 0)';
const stylesLoaded = 'document.styleSheets.length === 2 && ' +
    '[...document.styleSheets].every(sheet => sheet.cssRules.length > 0)';
const appearance = '(({palette, mode}) => ({palette, mode}))(document.documentElement.dataset)';

// A same-tab navigation can destroy the context while an expression runs.
async function arrive(page, expression) {
  for (let attempt = 0;; ++attempt) {
    try {
      return await page.wait(expression);
    } catch (error) {
      const interrupted = !error.message.startsWith(expression) &&
          /context|navigated|documentElement|innerText/i.test(error.message);
      if (!interrupted || attempt === 10) throw error;
    }
  }
}

async function resize(page, width) {
  await page.call('Emulation.setDeviceMetricsOverride',
      {width, height: 920, deviceScaleFactor: 1, mobile: false});
  await page.wait('innerWidth === ' + width);
}

async function checkWidth(page, name) {
  const [content, visible] = await page.js(
      '[document.documentElement.scrollWidth, document.documentElement.clientWidth]');
  assert.ok(content <= visible, name + ' overflows: ' + content + ' > ' + visible);
}

async function submit(page, text) {
  await page.js('query.value = ' + JSON.stringify(text) + '; query.dispatchEvent(new Event("input"))');
  await page.press('#go');
}

export async function checkHome(open, send, profile) {
  const saved = () => JSON.parse(fs.readFileSync(path.join(profile, 'appearance.json'), 'utf8'));
  const chosen = {palette: 'Fern', mode: 'dark'};

  // First run: our page, all of its artwork, and nothing on disk.
  const home = await open();
  await send('Target.activateTarget', {targetId: home.targetId});
  await home.wait('!document.hidden && ' + settled);
  assert.equal(await home.js('document.title'), 'New tab');
  assert.deepEqual(await home.js(appearance), {palette: 'Saffron', mode: 'system'});
  await home.wait(imagesLoaded);
  assert.ok(await home.js(stylesLoaded), 'Both stylesheets must load');
  // Covers the tab icon and the variants that are not on screen.
  assert.deepEqual(await home.js(`Promise.all(palettes.flatMap(palette =>
    ['mark', 'lockup'].flatMap(name => [false, true].map(dark => new Promise(done => {
      const image = new Image();
      const src = asset(palette, name, dark);
      image.onload = () => done(image.naturalWidth ? '' : src);
      image.onerror = () => done(src);
      image.src = src;
    }))))).then(all => all.filter(Boolean))`), [], 'Artwork that did not load');
  assert.ok(!fs.existsSync(profile), 'Opening a new tab must not write to the profile');

  // A script alone cannot save. The host answers with the stored appearance.
  assert.deepEqual(await home.js(`new Promise(done => {
    const receive = window.wayfinchHome;
    window.wayfinchHome = state => {
      window.wayfinchHome = receive;
      receive(state);
      done({palette: state.palette, mode: state.mode});
    };
    chrome.send('wayfinchAppearance', ['palette', 'Fern']);
  })`), {palette: 'Saffron', mode: 'system'});
  assert.ok(!fs.existsSync(profile), 'Saving must require a user gesture');

  // Use the real controls at a narrow width.
  await resize(home, 320);
  await checkWidth(home, 'New tab');
  await home.press('#appearance-button');
  await home.wait('panel.matches(":popover-open")');
  assert.ok(await home.js(`(() => {
    const {left, right} = panel.getBoundingClientRect();
    return left >= 0 && right <= innerWidth && panel.scrollWidth <= panel.clientWidth;
  })()`), 'The appearance panel must fit a narrow window');
  await home.press('label:has(#palette-fern)');
  await home.wait(settled + ' && current.palette === "Fern"');
  assert.deepEqual(saved(), {version: 1, appearance: {palette: 'Fern', mode: 'system'}});
  await home.press('label:has(#mode-dark)');
  await home.wait(settled + ' && current.mode === "dark"');
  assert.deepEqual(saved(), {version: 1, appearance: chosen});
  assert.equal(await home.js('message.textContent'), '');
  await home.press('#appearance-button');
  await home.wait('!panel.matches(":popover-open")');
  await resize(home, 1140);

  async function checkInherited(page) {
    assert.deepEqual(await page.js(appearance), chosen);
    assert.equal(await page.js('getComputedStyle(document.documentElement).colorScheme'), 'dark');
    await page.wait(imagesLoaded);
    assert.match(await page.js('document.querySelector("#lockup, header img").currentSrc'),
        /\/fern\/lockup-dark\.svg$/);
  }
  await checkInherited(home);
  const next = await open('chrome://newtab/');
  await next.wait(settled);
  await checkInherited(next);

  // The feature manager opens in the same tab, inherits, and leads back.
  await next.press('#features');
  await arrive(next, 'location.host === "wayfinch" && document.readyState === "complete" && ' +
      'typeof busy !== "undefined" && !busy');
  await checkInherited(next);
  assert.ok(await next.js(stylesLoaded), 'Both feature manager stylesheets must load');
  assert.equal(await next.js('find("#summary").textContent'), '0 of 2 on');
  assert.equal(await next.js('document.querySelectorAll(".enable, .disable, .remove").length'), 0,
      'No optional feature may be in the profile');
  await resize(next, 320);
  await checkWidth(next, 'Feature manager');
  await resize(next, 1140);
  await next.press('#new-tab');
  await arrive(next, settled);
  await checkInherited(next);

  for (const address of ['chrome://settings/', 'brave://wayfinch/', 'javascript:document.title="ran"',
    'javascript: test', 'file:///C:/', 'C:\\local\\note.txt', 'custom:opaque', 'unregistered://host/path',
    'name: secret@site.invalid', 'name:secret@site.invalid', 'https://name:secret@site.invalid/']) {
    await submit(next, address);
    await next.wait('find("#navigation-status").textContent !== ""');
    assert.equal(await next.js('location.href'), 'chrome://newtab/', address);
    assert.equal(await next.js('document.title'), 'New tab', address);
  }

  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><link rel="icon" href="data:,"><title>Local</title>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = '127.0.0.1:' + server.address().port + '/garden?from=tab';
    await submit(next, address);
    await arrive(next, 'document.readyState === "complete" && document.title === "Local"');
    assert.equal(await next.js('location.href'), 'http://' + address);
    assert.ok(requests.includes('/garden?from=tab'), JSON.stringify(requests));
  } finally {
    server.close();
    server.closeAllConnections();
  }

  // DNS isolation fails the search, but its history entry keeps the address.
  // The default provider varies by region, so check the terms and not the host.
  for (const terms of ['balcony finch & seed \u00fc', 'site:example.com garden', 'filetype:pdf rust',
    'TypeError: x', 'C++: templates', 'define:finch', 'site:example.com @finch', 'TypeError: foo @bar',
    'std::vector push_back']) {
    await submit(home, terms);
    await arrive(home, 'location.protocol === "chrome-error:"');
    const {currentIndex, entries} = await home.call('Page.getNavigationHistory');
    const search = new URL(entries[currentIndex].url);
    assert.equal(search.protocol, 'https:', search.href);
    assert.ok([...search.searchParams.values()].includes(terms), search.href);
    await home.call('Page.navigate', {url: 'chrome://newtab/'});
    await arrive(home, settled);
  }

  const {browserContextId} = await send('Target.createBrowserContext');
  try {
    const page = await open('chrome://newtab/', browserContextId);
    // The headless off-the-record context may use Chromium's blank new tab.
    assert.equal(await page.js('location.href'), 'chrome://newtab/');
    assert.ok(await page.js('!!document.title && !document.title.includes("Wayfinch")'));
    assert.equal(await page.js('typeof wayfinchHome'), 'undefined');
    assert.equal(await page.js('document.querySelector("#installable, #appearance-button, #search-choice")'), null);
  } finally {
    await send('Target.disposeBrowserContext', {browserContextId});
  }

  assert.deepEqual(fs.readdirSync(profile), ['appearance.json']);
  assert.deepEqual(saved(), {version: 1, appearance: chosen});
  console.log('New tab assets, appearance, navigation, narrow layout and other off-the-record context passed');
}

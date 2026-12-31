// SPDX-License-Identifier: MPL-2.0
// Check the prototype in a headless Chromium browser with a throwaway profile.
//   node windows/prototypes/features/check-browser.mjs <browser.exe> [screenshot folder] [--contrast-theme]
// The last option checks colors in the browser's forced high contrast mode instead.
// Every page is a local file. The browser gets no working name lookup.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {load} from './tables.mjs';

const {FeatureStates: S, FeatureFixtures: F} = load();
const [exe, shots] = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
assert.ok(exe, 'Pass the path to a Chromium browser');
if (shots) fs.mkdirSync(shots, {recursive: true});
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'feature-prototype-'));
// A contrast theme changes colors for the whole browser, so it needs its own.
const forced = process.argv.includes('--contrast-theme');
const browser = spawn(exe, [...(forced ? ['--force-high-contrast'] : []), '--headless', '--remote-debugging-pipe', '--no-first-run',
  '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND', '--hide-scrollbars',
  '--user-data-dir=' + profile], {stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe']});
const pending = new Map();
const problems = [];
let serial = 0;
let buffer = '';
browser.stdio[4].setEncoding('utf8').on('data', chunk => {
  buffer += chunk;
  for (let end; (end = buffer.indexOf('\0')) >= 0; buffer = buffer.slice(end + 1)) {
    const reply = JSON.parse(buffer.slice(0, end));
    if (reply.method === 'Runtime.exceptionThrown') problems.push(reply.params.exceptionDetails.exception?.description);
    const waiting = pending.get(reply.id);
    pending.delete(reply.id);
    if (reply.error) waiting?.reject(new Error(reply.error.message));
    else waiting?.resolve(reply.result);
  }
});
function call(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    pending.set(++serial, {resolve, reject});
    browser.stdio[3].write(JSON.stringify({id: serial, method, params, sessionId}) + '\0');
  });
}

const index = new URL('index.html', import.meta.url).href;
async function open(width = 1000, height = 1000) {
  const {targetId} = await call('Target.createTarget', {url: 'about:blank'});
  const {sessionId} = await call('Target.attachToTarget', {targetId, flatten: true});
  const send = (method, params) => call(method, params, sessionId);
  await send('Runtime.enable');
  await send('Page.enable');
  const page = {
    send,
    async js(expression) {
      const {result, exceptionDetails} = await send('Runtime.evaluate',
          {expression, awaitPromise: true, returnByValue: true, userGesture: true});
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    },
    async wait(expression) {
      for (let i = 0; i < 400; i++) {
        if (await page.js(`!!(${expression})`)) return;
        await new Promise(resolve => setTimeout(resolve, 15));
      }
      throw new Error('Timed out: ' + expression);
    },
    size: (w, h = height) => send('Emulation.setDeviceMetricsOverride', {width: w, height: h, deviceScaleFactor: 1, mobile: false}),
    async show(params) {
      const query = '?' + new URLSearchParams(params);
      await send('Page.navigate', {url: index + query});
      await page.wait(`location.search === ${JSON.stringify(query)} && document.readyState === 'complete' && typeof snapshot === 'object'`);
    },
    async key(key, code, text) {
      for (const type of [text ? 'keyDown' : 'rawKeyDown', 'keyUp']) {
        await send('Input.dispatchKeyEvent', {type, key, code: key === ' ' ? 'Space' : key,
          windowsVirtualKeyCode: code, ...(text && type === 'keyDown' ? {text} : {})});
      }
    },
    enter: () => page.key('Enter', 13, '\r'),
    focused: () => page.js(`document.activeElement.getAttribute('aria-label') || document.activeElement.textContent.trim() || document.activeElement.id`),
    async shot(name) {
      if (!shots) return;
      const {cssContentSize} = await send('Page.getLayoutMetrics');
      const {data} = await send('Page.captureScreenshot', {captureBeyondViewport: true,
        clip: {x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height, scale: 1}});
      fs.writeFileSync(path.join(shots, name + '.png'), data, 'base64');
    },
  };
  await page.size(width);
  return page;
}

// Nothing may stick out of the window or be cut off inside its own box.
const overflow = `[...document.querySelectorAll('main *')].filter(e => {
  if (!e.checkVisibility() || e.closest('svg')) return false;
  const {left, right, width} = e.getBoundingClientRect();
  return width && (left < -.5 || right > document.documentElement.clientWidth + .5) ||
    e.localName !== 'textarea' && getComputedStyle(e).display !== 'inline' && e.scrollWidth > e.clientWidth + 1;
}).map(e => e.localName + '.' + e.className + ': ' + e.textContent.trim().slice(0, 40))`;

async function layouts(keys) {
  const page = await open();
  for (const key of keys) {
    const expected = ['blocking', 'recall'].map(id => {
      const {feature, network} = F.make(id, key);
      const view = S.describe(id, feature, {network});
      return [view.state, view.status, view.detail, view.actions.map(({label}) => label)];
    });
    await page.show({blocking: key, recall: key, hold: 1, open: 'blocking,recall'});
    assert.deepEqual(await page.js(`['blocking', 'recall'].map(id => { const s = document.getElementById(id);
      return [s.querySelector('.status').dataset.state, s.querySelector('.status').textContent, s.querySelector('.detail').textContent,
        [...s.querySelectorAll('.actions button')].map(b => b.textContent)]; })`), JSON.parse(JSON.stringify(expected)), key);
    await page.show({blocking: key, recall: key, hold: 1, open: 'blocking,recall', text: 'long'});
    for (const width of [1000, 701, 590, 420, 320]) {
      await page.size(width);
      assert.deepEqual(await page.js(overflow), [], `${key} at ${width}`);
    }
    await page.size(1000);
  }
}

// Resolve colors through a canvas, so color-mix() and light-dark() are exact.
const contrast = `(() => {
  const canvas = new OffscreenCanvas(1, 1).getContext('2d', {willReadFrequently: true});
  const rgba = color => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = color; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data]; };
  const light = ([r, g, b]) => [r, g, b].map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const behind = e => { for (; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] === 255) return c; } };
  const ratio = (a, b) => { const [x, y] = [light(a), light(b)]; return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
  const low = [];
  let least = 99;
  const test = (e, color, back, need) => {
    const value = ratio(rgba(color), back);
    least = Math.min(least, value / need * 4.5);
    if (value < need) low.push([e.localName, e.className, e.textContent.trim().slice(0, 30), value.toFixed(2)]);
  };
  for (const e of document.querySelectorAll('main *')) {
    if (!e.checkVisibility() || e.closest('svg')) continue;
    if ([...e.childNodes].some(n => n.nodeType === 3 && n.data.trim())) test(e, getComputedStyle(e).color, behind(e), 4.5);
    if (e.matches('textarea, button.secondary')) test(e, getComputedStyle(e).borderTopColor, behind(e.parentElement), 3);
  }
  return {low, least};
})()`;

async function colors(palettes) {
  const page = await open();
  let least = 99;
  for (const palette of palettes) for (const mode of ['light', 'dark']) {
    for (const [blocking, recall] of [['off/ready', 'active/on'], ['paused/ready', 'failed/download'], ['downloading/receiving', 'unavailable/version']]) {
      await page.show({palette, mode, blocking, recall, hold: 1, open: 'blocking,recall'});
      await page.js(`showNotice('blocking', 'Example message', false); showNotice('recall', 'Example problem', true)`);
      const result = await page.js(contrast);
      assert.deepEqual(result.low, [], `${palette} ${mode}`);
      least = Math.min(least, result.least);
    }
  }
  return least;
}

async function keyboard() {
  const page = await open();
  await page.show({blocking: 'off/ready', recall: 'available/download', delay: 25});
  // Reach the button with Tab alone, in reading order.
  await page.js(`find('#recall-name').focus()`);
  const order = [];
  for (let i = 0; i < 2; i++) { await page.key('Tab', 9); order.push(await page.focused()); }
  assert.deepEqual(order, ['What Recall sees and keeps', 'Install Recall']);
  await page.enter();
  await page.wait(`snapshot.features.recall.job`);
  assert.equal(await page.focused(), 'Recall');
  await page.enter();  // A repeated Enter must not cancel.
  await page.wait(`snapshot.features.recall.job?.phase === 'receiving'`);
  await page.js(`find('#recall .cancel').focus()`);
  assert.equal(await page.focused(), 'Cancel Recall download');
  await page.wait(`snapshot.features.recall.profile === 'off'`);
  assert.equal(await page.focused(), 'Recall', 'Focus was lost when the download finished');
  assert.match(await page.js(`find('#recall .notice').textContent`), /installed and off/);
  await page.js(`find('#recall .actions button').focus()`);
  await page.key(' ', 32, ' ');
  await page.wait(`snapshot.features.recall.running`);
  assert.equal(await page.focused(), 'Turn off Recall');

  // Deleting asks first, starts on Cancel, and Escape changes nothing.
  await page.js(`find('#blocking .storage').open = true; find('#blocking [data-op=deleteData]').focus()`);
  await page.enter();
  await page.wait('dialog.open');
  assert.equal(await page.focused(), 'Cancel');
  await page.key('Escape', 27);
  await page.wait('!dialog.open');
  assert.equal(await page.focused(), 'Delete filter list Request blocking');
  assert.equal(await page.js('snapshot.features.blocking.data'), 'present');
  await page.enter();
  await page.wait('dialog.open');
  await page.js('host.happen("recall", "startFails")');  // Another change closes the question.
  await page.wait('!dialog.open');
  assert.match(await page.js(`find('#blocking [role=alert]').textContent`), /nothing was done/);
  assert.equal(await page.js('snapshot.features.blocking.data'), 'present');
  await page.js(`find('#blocking [data-op=deleteData]').focus()`);
  await page.enter();
  await page.wait('dialog.open');
  await page.key('Tab', 9);
  await page.enter();
  await page.wait(`snapshot.features.blocking.data === 'none'`);
  assert.equal(await page.js('snapshot.features.blocking.profile'), 'off');
  assert.match(await page.focused(), /^Remove Request blocking/);

  // An empty list explains itself and moves to the field.
  await page.js(`rules.value = ''; find('#blocking [data-op=enable]').focus()`);
  await page.enter();
  await page.wait(`document.activeElement === rules`);
  assert.match(await page.js(`find('#blocking [role=alert]').textContent`), /at least one filter/);
  // A change this page has not seen makes the next click do nothing.
  await page.js(`host.changeQuietly(); find('#blocking [data-op=remove]').click()`);
  await page.wait(`/another window/.test(find('#blocking [role=alert]').textContent)`);
  assert.equal(await page.js('snapshot.features.blocking.profile'), 'off');

  for (const code of ['offline', 'interrupted', 'server', 'disk', 'altered', 'write']) {
    await page.show({recall: 'available/download', next: code, delay: 5});
    await page.js(`find('#recall [data-op=install]').focus()`);
    await page.enter();
    await page.wait(`snapshot.features.recall.failure`);
    assert.equal(await page.js(`find('#recall .detail').textContent`), S.downloadErrors[code]);
    assert.equal(await page.js(`find('#recall .status').textContent`), 'Not installed · Download failed');
  }
}

// What Chromium exposes to a screen reader. This is not a screen reader test.
async function accessibility() {
  const page = await open();
  const unnamed = ['caption', 'code', 'definition', 'emphasis', 'generic', 'mark', 'paragraph', 'strong', 'term', 'time'];
  for (const [blocking, recall] of [['off/ready', 'downloading/receiving'], ['paused/needs-file', 'failed/damaged'], ['active/on', 'available/on-device']]) {
    await page.show({blocking, recall, hold: 1, open: 'blocking,recall', bare: 1});
    const {nodes} = await page.send('Accessibility.getFullAXTree');
    const shown = nodes.filter(node => !node.ignored);
    const names = role => shown.filter(node => node.role?.value === role).map(node => node.name?.value);
    assert.deepEqual(shown.filter(node => unnamed.includes(node.role?.value) && node.name?.value), []);
    assert.ok(!shown.some(node => ['term', 'definition'].includes(node.role?.value)));
    const buttons = names('button');
    assert.ok(buttons.every(Boolean));
    assert.equal(new Set(buttons).size, buttons.length, 'Buttons need different names: ' + buttons);
    assert.deepEqual(names('heading'), ['Features', 'Request blocking', 'Recall']);
    if (recall === 'downloading/receiving') {
      const [bar] = shown.filter(node => node.role?.value === 'progressbar');
      assert.equal(bar.name.value, 'Recall download');
      assert.ok(Number(bar.value.value) > 0);
      assert.ok(buttons.includes('Cancel Recall download'));
    }
    // Every visible label is part of the spoken name.
    assert.deepEqual(await page.js(`[...document.querySelectorAll('main button[aria-label]')].filter(b =>
      !b.getAttribute('aria-label').startsWith(b.textContent.replace('…', ''))).map(b => b.textContent)`), []);
    assert.equal(await page.js(`document.querySelectorAll('#features [role=status], #features [role=alert]').length`), 6);
  }
}

async function contrastTheme() {
  const page = await open();
  for (const mode of ['light', 'dark']) for (const [blocking, recall] of
    [['active/on', 'paused/ready'], ['failed/start', 'off/ready'], ['available/download', 'unavailable/version'], ['off/ready', 'downloading/receiving']]) {
    await page.show({blocking, recall, mode, hold: 1, open: 'blocking,recall'});
    // Prove that system colors really replaced the palette.
    assert.deepEqual(await page.js(`(() => { const probe = document.createElement('i'); document.body.append(probe);
      probe.style.color = 'CanvasText'; const text = getComputedStyle(probe).color; probe.remove();
      return [matchMedia('(forced-colors: active)').matches, getComputedStyle(find('.intro')).color === text,
        getComputedStyle(find('section svg')).stroke === text]; })()`), [true, true, true]);
    // The marks are borders, because backgrounds disappear here.
    assert.ok(await page.js(`['blocking', 'recall'].every(id => {
      const mark = getComputedStyle(find('#' + id + ' .status'), '::before');
      return (parseFloat(mark.borderLeftWidth) || parseFloat(mark.borderTopWidth)) &&
        mark.borderLeftColor === getComputedStyle(find('.intro')).color;
    })`), blocking);
    assert.deepEqual((await page.js(contrast)).low, [], blocking);
    if (mode === 'light' && blocking === 'active/on') await page.shot('contrast-theme');
    if (mode === 'dark' && recall === 'downloading/receiving') await page.shot('contrast-theme-download');
  }
}

async function pictures() {
  if (!shots) return;
  const page = await open();
  const base = {hold: 1, bare: 1};
  const views = [
    ['light', 1000, {mode: 'light', blocking: 'off/ready', recall: 'available/download', open: 'blocking'}],
    ['dark', 1000, {mode: 'dark', blocking: 'active/on', recall: 'downloading/receiving', open: 'blocking'}],
    ['paused-light', 1000, {mode: 'light', palette: 'Harbor', blocking: 'paused/ready', recall: 'paused/needs-file'}],
    ['failed-dark', 1000, {mode: 'dark', palette: 'Iris', blocking: 'failed/start', recall: 'failed/damaged'}],
    ['narrow-long', 320, {mode: 'light', palette: 'Graphite', blocking: 'paused/needs-file', recall: 'downloading/receiving', open: 'blocking', text: 'long'}],
  ];
  for (const [name, width, params] of views) {
    await page.size(width);
    await page.show({...base, ...params});
    await page.shot(name);
  }
  await page.size(1000);
  await page.show({...base, mode: 'dark', palette: 'Fern', recall: 'off/ready'});
  await page.js(`ask('deleteData', 'recall')`);
  await page.shot('delete');
}

const started = Date.now();
const watchdog = setTimeout(() => { console.error('Timed out'); browser.kill(); process.exit(1); }, 90_000);
try {
  if (forced) {
    await contrastTheme();
    assert.deepEqual(problems, []);
    console.log('Passed: forced high contrast mode in both page modes');
  } else {
    const half = Math.ceil(F.keys.length / 2);
    const palettes = ['Saffron', 'Harbor', 'Bluejay', 'Fern', 'Bramble', 'Iris', 'Canyon', 'Graphite'];
    // Separate tabs, so the groups can run together in one browser.
    const [, , low1, low2] = await Promise.all([layouts(F.keys.slice(0, half)), layouts(F.keys.slice(half)),
      colors(palettes.slice(0, 4)), colors(palettes.slice(4)), accessibility()]);
    // Focus follows the active tab, so keyboard use and pictures run alone.
    await keyboard();
    await pictures();
    assert.deepEqual(problems, []);
    console.log(`Passed: ${F.keys.length} variants at 5 widths, 8 palettes in 2 modes (lowest text contrast ` +
        `${Math.min(low1, low2).toFixed(2)}, borders scaled to match), keyboard, accessibility tree. ${((Date.now() - started) / 1000).toFixed(0)} s`);
  }
} finally {
  clearTimeout(watchdog);
  const closed = once(browser, 'exit');
  call('Browser.close').catch(() => {});
  await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 5000).unref())]);
  if (browser.exitCode === null) browser.kill();
  // Helper processes can hold the profile for a moment after the browser exits.
  for (let attempt = 0; ; attempt++) {
    try {
      fs.rmSync(profile, {recursive: true, force: true});
      break;
    } catch (error) {
      if (attempt === 40) throw error;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
}

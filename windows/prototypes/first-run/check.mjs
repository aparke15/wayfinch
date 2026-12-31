// SPDX-License-Identifier: MPL-2.0
// node windows/prototypes/first-run/check.mjs <headless browser> [screenshot folder]
// Use chrome-headless-shell. Some full browsers hand over to another process and exit.
// Drives the prototype with real key and mouse input in headless browsers. Each
// gets a disposable profile and no DNS. Parts are independent and run together.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const parts = 3;
const [exe, shots, part] = process.argv.slice(2);
assert.ok(exe, 'Pass the path to a Chromium-based browser');
if (shots) fs.mkdirSync(shots, {recursive: true});

const keys = {Tab: 9, Enter: 13, Escape: 27, ' ': 32, ArrowDown: 40, '/': 191};
const address = new URL('index.html', import.meta.url).href;
const ready = 'document.documentElement.hasAttribute("data-ready")';
const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
const inputs = (id, count) => `document.querySelectorAll("#${id}-panel input").length === ${count}`;
const pending = new Map();
const problems = [];
const requests = [];
let proc, sessionId, nextId = 0;

function send(method, params = {}, session = sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(method + ' got no answer'));
    }, 10000);
    pending.set(id, {resolve, reject, timer});
    proc.stdio[3].write(JSON.stringify({id, method, params, ...(session && {sessionId: session})}) + '\0');
  });
}
function listen() {
  let buffer = '';
  proc.stdio[4].setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf('\0')) >= 0;) {
      const {id, result, error, method, params} = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (method === 'Runtime.exceptionThrown') problems.push(params.exceptionDetails.exception?.description ?? 'Exception');
      if (method === 'Log.entryAdded' && params.entry.level === 'error') problems.push(params.entry.text);
      if (method === 'Network.requestWillBeSent') requests.push(params.request.url);
      const waiting = pending.get(id);
      if (!waiting) continue;
      pending.delete(id);
      clearTimeout(waiting.timer);
      if (error) waiting.reject(new Error(error.message)); else waiting.resolve(result);
    }
  });
}
async function js(expression) {
  const {result, exceptionDetails} = await send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
  if (exceptionDetails) throw new Error(expression + '\n' + (exceptionDetails.exception?.description ?? exceptionDetails.text));
  return result.value;
}
async function wait(expression) {
  const end = Date.now() + 6000;
  while (Date.now() < end) {
    if (await js(expression).catch(() => false)) return;
    await delay(30);
  }
  throw new Error('Not reached: ' + expression + '\nFocus: ' + await js('document.activeElement.id') +
      '\nNotes: ' + await js('JSON.stringify([...document.querySelectorAll(".note, #setup-note")].map(n => n.textContent))'));
}
const text = selector => js(q(selector) + '.textContent.trim()');
const visible = selector => js(`!!${q(selector)}?.checkVisibility()`);
const focused = selector => wait(`document.activeElement === ${q(selector)}`);
const says = (selector, words) => wait(`${q(selector)}.textContent.includes(${JSON.stringify(words)})`);
const sent = () => js('prototypeHost.sent');
async function key(name) {
  const event = {key: name, code: {' ': 'Space', '/': 'Slash'}[name] ?? name, windowsVirtualKeyCode: keys[name]};
  const typed = {Enter: '\r', ' ': ' ', '/': '/'}[name];
  await send('Input.dispatchKeyEvent', {type: typed ? 'keyDown' : 'rawKeyDown', ...event, ...(typed && {text: typed})});
  await send('Input.dispatchKeyEvent', {type: 'keyUp', ...event});
}
async function click(selector) {
  const {x, y} = await js(`(() => {
    const node = ${q(selector)};
    node.scrollIntoView({block: 'center'});
    const box = node.getBoundingClientRect();
    const point = {x: box.x + box.width / 2, y: box.y + box.height / 2};
    if (!node.contains(document.elementFromPoint(point.x, point.y))) throw new Error('Covered or hidden');
    return point;
  })()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', {type, x, y, button: 'left', clickCount: 1});
  }
}
const pick = (id, value) => click(`#${id}-panel input[value="${value}"]`);
const size = (width, height = 900) =>
    send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
const media = (scheme, forced = 'none') => send('Emulation.setEmulatedMedia', {features: [
  {name: 'prefers-color-scheme', value: scheme}, {name: 'forced-colors', value: forced},
  {name: 'prefers-reduced-motion', value: 'reduce'}]});
async function open(scenario) {
  await js('sessionStorage.clear(); window.kept = true').catch(() => {});
  await send('Page.navigate', {url: address + '?scenario=' + scenario});
  await wait(`!window.kept && location.search === "?scenario=${scenario}" && ${ready}`);
}
async function reloaded(selector) {
  await js('window.kept = true');
  await click(selector);
  await wait(`!window.kept && ${ready}`);
}
async function openSearch(id) {
  await click(`#${id}-row`);
  await wait(inputs(id, 7));
}
async function openBookmarks(count = 4) {
  await click('#bookmarks-row');
  await wait(inputs('bookmarks', count));
}
// Make the window as tall as the page. A capture beyond the window reflows it.
async function shot(name, full = true) {
  if (!shots) return;
  const {width, height} = await js('({width: innerWidth, height: innerHeight})');
  if (full) await size(width, await js('document.documentElement.scrollHeight'));
  const {data} = await send('Page.captureScreenshot', {format: 'png'});
  fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(data, 'base64'));
  if (full) await size(width, height);
}

async function fits(scheme) {
  await media(scheme);
  const overflow = `[...document.querySelectorAll('body *')]
      .filter(node => node.checkVisibility() && !node.closest('#scene, #prototype, h1'))
      .filter(node => { const box = node.getBoundingClientRect();
        return box.width && (box.left < 0 || box.right > document.documentElement.clientWidth + .5); })
      .map(node => node.id || node.className || node.tagName)`;
  for (const width of [1280, 600, 320]) {
    await size(width);
    await open('fresh');
    assert.deepEqual(await js(overflow), [], width + ' closed');
    await shot(`fresh-${scheme}-${width}`);
    await openBookmarks();
    await openSearch('regular');
    await openSearch('private');
    await click('#features-row');
    assert.deepEqual(await js(overflow), [], width + ' open');
    await shot(`open-${scheme}-${width}`);
  }
}

const tests = {
  async 'the first visit is optional and is offered once'() {
    await open('fresh');
    assert.ok(await visible('#welcome') && await visible('#query'));
    assert.deepEqual(await sent(), [['wayfinchHome']]);
    await click('#dismiss-welcome');
    await focused('#query');
    assert.deepEqual(await sent(), [['wayfinchHome']], 'Skipping sends nothing');
    await reloaded('#another-tab');
    assert.equal(await visible('#welcome'), false);
    await click('#setup-button');
    await focused('#welcome-title');
    await open('returning');
    assert.equal(await visible('#welcome'), false);
    await js('location.hash = "#quick-setup"');
    await wait(`!${q('#welcome')}.hidden && location.hash === ""`);
  },

  async 'the flow works from the keyboard'() {
    await open('fresh');
    await js(q('#query') + '.focus()');
    for (const id of ['go', 'dismiss-welcome', 'bookmarks-row', 'regular-row', 'private-row', 'look-row', 'features-row']) {
      await key('Tab');
      assert.equal(await js('document.activeElement.id'), id);
    }
    await js(q('#regular-row') + '.focus()');
    await key('Enter');
    await wait(inputs('regular', 7) + ` && !!${q('#regular-panel :checked')}`);
    await key('Tab');
    await key('ArrowDown');
    await says('#regular-panel .note', 'Not saved yet. Regular windows still use Brave.');
    await key('Tab');
    await focused('#regular-panel .apply');
    await key(' ');
    await wait(q('#regular-panel') + '.hidden');
    await focused('#regular-row');
    assert.equal(await text('#regular-value'), 'Google');
    assert.equal(await text('#private-value'), 'Brave');
    await key('Tab');
    await key('Enter');
    await wait(inputs('private', 7) + ` && !!${q('#private-panel :checked')}`);
    await key('Tab');
    await key('ArrowDown');
    await says('#private-panel .note', 'Not saved yet');
    await key('Escape');
    await focused('#private-row');
    assert.equal(await text('#private-value'), 'Brave');
    await key('Tab');
    await key('Enter');
    await focused('#palette-saffron');
    await key('ArrowDown');
    await wait('document.documentElement.dataset.palette === "Harbor"');
    await key('Escape');
    await focused('#look-row');
    await key('/');
    await focused('#query');
  },

  async 'private search is saved on its own'() {
    await open('fresh');
    await openSearch('private');
    await pick('private', 'db:3');
    await click('#private-panel .apply');
    await wait(q('#private-value') + '.textContent === "DuckDuckGo"');
    assert.equal(await text('#regular-value'), 'Brave');
    assert.deepEqual((await sent()).filter(([name]) => name.startsWith('wayfinchSet')),
        [['wayfinchSetPrivateSearchEngine', 'db:3']]);
  },

  async 'unsaved choices are independent and Done says what it dropped'() {
    await open('fresh');
    for (const id of ['regular', 'private']) {
      await openSearch(id);
      await pick(id, 'db:4');
      await says(`#${id}-panel .note`, 'Not saved yet');
    }
    await js('prototypeHost.changeElsewhere("regular", "db:2")');
    await says('#regular-panel .note', 'choices changed');
    await says('#private-panel .note', 'Not saved yet');
    await click('#dismiss-welcome');
    assert.equal(await text('#setup-note'), 'Private windows still use Brave. Your search choice wasn’t saved.');
    assert.ok(!(await sent()).some(([name]) => name.startsWith('wayfinchSet')));
  },

  async 'refused and unanswered saves return to the saved choice'() {
    for (const scenario of ['save-refused', 'no-reply']) {
      await open(scenario);
      await openSearch('regular');
      await pick('regular', 'db:2');
      await click('#regular-panel .apply');
      if (scenario === 'no-reply') {
        await says('#regular-panel .note', 'Saving');
        await click('#regular-row');
        await click('#regular-row');
      }
      await says('#regular-panel .note', 'Could not change the search engine');
      assert.equal(await js(q('#regular-panel input:checked') + '.value'), 'db:1');
    }
    await pick('regular', 'db:2');
    await click('#regular-panel .apply');
    await click('#dismiss-welcome');
    await focused('#query');
  },

  async 'bookmarks need a source and a second click'() {
    await open('fresh');
    await click('#bookmarks-row');
    await says('#bookmarks-panel .note', 'Looking for');
    await wait(inputs('bookmarks', 4));
    assert.equal(await js(q('#bookmarks-panel :checked')), null);
    assert.equal(await js(q('#import-start') + '.disabled'), true);
    await pick('bookmarks', 'file');
    assert.equal(await text('#import-start'), 'Choose file…');
    await pick('bookmarks', 'src:1');
    assert.ok(!(await sent()).some(([name]) => name === 'wayfinchImport'));
    await click('#import-start');
    await says('#bookmarks-panel .note', 'Importing bookmarks from Microsoft Edge Personal');
    await focused('#import-later');
    await click('#dismiss-welcome');
    await says('#setup-note', 'Importing bookmarks');
    await says('#setup-note', 'Added 142 bookmarks from Microsoft Edge Personal to your bookmarks bar.');
    await click('#setup-button');
    assert.equal(await text('#bookmarks-value'), '142 added');
    await click('#bookmarks-row');
    await says('#bookmarks-panel .note', 'adds copies');
  },

  async 'an import can be canceled, outlives its tab and reports a cut-off'() {
    await open('import-running');
    assert.equal(await text('#bookmarks-value'), 'Importing…');
    await reloaded('#another-tab');
    await click('#setup-button');
    await click('#bookmarks-row');
    await click('#import-cancel');
    await says('#bookmarks-panel .note', 'Import canceled. Nothing was added.');
    await wait(inputs('bookmarks', 4));
    await focused('#import-later');
    await open('import-running');
    await reloaded('#restart');
    assert.equal(await text('#welcome-title'), 'Welcome back');
    await openBookmarks();
    await says('#bookmarks-panel .note', 'closed before the import');
    await shot('interrupted');
    await click('#dismiss-welcome');
    await reloaded('#restart');
    assert.equal(await visible('#welcome'), false, 'One interruption earns one more offer');
  },

  async 'import problems say that nothing was added'() {
    for (const [scenario, words] of [['import-empty', 'No bookmarks found'], ['import-busy', 'is open'],
      ['import-failed', 'Could not read']]) {
      await open(scenario);
      await openBookmarks();
      await pick('bookmarks', 'src:3');
      await click('#import-start');
      await wait(`${q('#bookmarks-panel .note')}.textContent.includes(${JSON.stringify(words)})`);
      await says('#bookmarks-panel .note', 'Nothing was added.');
      assert.equal(await visible('#import-start'), true);
    }
    await open('no-browsers');
    await openBookmarks(1);
    await says('#bookmarks-panel .note', 'No other browsers found');
  },

  async 'managed and unavailable steps explain themselves and offer no choice'() {
    await open('managed');
    for (const id of ['bookmarks', 'regular', 'private']) {
      await click(`#${id}-row`);
      await says(`#${id}-panel .note`, 'managed');
      assert.ok(await js(inputs(id, 0)));
    }
    await says('#private-panel .note', 'Private windows use Qwant.');
    for (const control of ['#regular-panel .apply', '#private-panel .apply', '#import-start']) {
      assert.equal(await visible(control), false);
    }
    await shot('managed');
    await open('private-off');
    assert.equal(await text('#private-value'), 'Unavailable');
    assert.equal(await visible('#private-window'), false);
    await click('#private-row');
    await says('#private-panel .note', 'unavailable in this profile');
  },

  async 'features start off and setup cannot install, turn on or record'() {
    await open('fresh');
    await click('#features-row');
    assert.equal(await text('#blocking-state'), 'Off');
    assert.equal(await text('#recall-state'), 'Off');
    assert.match(await text('#features-panel'), /never starts recording/);
    assert.deepEqual(await js(`[...document.querySelectorAll('#features-panel :is(button, input, a)')].map(n => n.id)`),
        ['setup-features']);
    await click('#setup-features');
    assert.deepEqual((await sent()).at(-1), ['wayfinchFeatures']);
    await open('features-on');
    assert.equal(await text('#feature-summary'), 'Recall is recording pages for this session.');
  },

  async 'a required choice holds setup back until the browser clears it'() {
    await open('required');
    await shot('required');
    assert.ok(await visible('#required-choice') && !await visible('#welcome'));
    await reloaded('#restart');
    assert.equal(await visible('#required-choice'), true, 'It returns after an interruption');
    await open('required');
    await click('#finish-required');
    await wait(q('#required-choice') + '.hidden');
    assert.equal(await visible('#welcome'), true, 'The offer of setup was kept');
  },

  'fits 1280, 600 and 320 pixels in light mode': () => fits('light'),
  'fits 1280, 600 and 320 pixels in dark mode': () => fits('dark'),

  async 'fits a laptop window and works in high contrast'() {
    await size(1280, 620);
    await open('fresh');
    await js(q('#prototype') + '.style.display = "none"');
    await shot('laptop', false);
    assert.ok(await js('document.documentElement.scrollHeight') <= 620, 'Closed steps must fit');
    await size(1280);
    await media('dark', 'active');
    await open('fresh');
    await openSearch('regular');
    await pick('regular', 'db:2');
    await click('#features-row');
    await shot('high-contrast');
  },

  async 'every palette can be chosen in both modes'() {
    for (const scheme of ['light', 'dark']) {
      await media(scheme);
      await open('fresh');
      await click('#features-row');
      for (const palette of ['harbor', 'bluejay', 'fern', 'bramble', 'iris', 'canyon', 'graphite', 'saffron']) {
        await click('#look-row');
        await click('#palette-' + palette);
        await key('Escape');
        await wait(`document.documentElement.dataset.palette.toLowerCase() === "${palette}" && [...document.images].every(i => i.complete)`);
        await shot(`palette-${palette}-${scheme}`);
      }
    }
  },
};

if (part === undefined) {
  const runs = Array.from({length: parts}, (_, index) =>
    spawn(process.execPath, [fileURLToPath(import.meta.url), exe, shots ?? '', String(index)], {stdio: 'inherit'}));
  const codes = await Promise.all(runs.map(async run => (await once(run, 'exit'))[0]));
  process.exitCode = codes.every(code => code === 0) ? 0 : 1;
} else {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'wayfinch-first-run-'));
  proc = spawn(exe, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions',
    '--host-resolver-rules=MAP * ~NOTFOUND', '--user-data-dir=' + data, '--remote-debugging-pipe', 'about:blank'],
  {stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true});
  const exited = once(proc, 'exit');
  listen();
  proc.stdio[3].on('error', () => {});
  proc.on('exit', () => {
    for (const {reject, timer} of pending.values()) {
      clearTimeout(timer);
      reject(new Error('The browser exited. Use chrome-headless-shell.'));
    }
    pending.clear();
  });
  try {
    let page;
    for (let i = 0; i < 100 && !page; i++) {
      page = (await send('Target.getTargets', {}, null)).targetInfos.find(target => target.type === 'page');
      if (!page) await delay(50);
    }
    ({sessionId} = await send('Target.attachToTarget', {targetId: page.targetId, flatten: true}, null));
    for (const domain of ['Page', 'Runtime', 'Log', 'Network']) await send(domain + '.enable');
    for (const [name, run] of Object.entries(tests).filter((_, index) => index % parts === Number(part))) {
      try {
        await size(1280);
        await media('light');
        await run();
        assert.deepEqual(problems.splice(0), [], 'The page reported errors');
        console.log('ok      ' + name);
      } catch (error) {
        process.exitCode = 1;
        problems.length = 0;
        console.log('FAILED  ' + name + '\n' + error.stack);
      }
    }
    assert.ok(requests.length, 'Requests must be observed');
    assert.deepEqual(requests.filter(url => !/^(file|data):/.test(url)), [], 'The page must load only local files');
  } finally {
    await send('Browser.close', {}, null).catch(() => {});
    await Promise.race([exited, delay(5000)]);
    if (proc.exitCode === null) proc.kill();
    fs.rmSync(data, {recursive: true, force: true, maxRetries: 10, retryDelay: 200});
  }
}

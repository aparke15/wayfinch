// SPDX-License-Identifier: MPL-2.0
// Drives the prototype with real key and mouse events in a headless Edge or
// Chrome, using a new profile folder that is deleted afterwards.
//   node windows/prototypes/recall/check.mjs [--browser=file] [--shots=folder] [part…]
// Without a part it runs all of them. Parts are independent, so several
// copies can run at once.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const option = name => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const programs = ['ProgramFiles(x86)', 'ProgramFiles'].map(name => process.env[name]).filter(Boolean);
const browser = option('browser') ?? programs.flatMap(root => [
  path.join(root, 'Microsoft/Edge/Application/msedge.exe'), path.join(root, 'Google/Chrome/Application/chrome.exe'),
]).find(file => fs.existsSync(file));
assert.ok(browser, 'Pass the path of a Chromium browser');
const shots = path.resolve(option('shots') ?? path.join(here, '../../../target/recall-prototype'));
fs.mkdirSync(shots, {recursive: true});
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-prototype-'));
const child = spawn(browser, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
  '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
  '--disable-component-update', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', 'about:blank'], {stdio: 'ignore'});

let socket;
let next = 0;
const calls = new Map();
const problems = [];

async function connect() {
  const file = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 200 && !fs.existsSync(file); ++i) await delay(50);
  await delay(100);
  const [port] = fs.readFileSync(file, 'utf8').split('\n');
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  socket.addEventListener('message', ({data}) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown') problems.push(message.params.exceptionDetails.exception?.description);
    if (message.method === 'Log.entryAdded') problems.push(message.params.entry.text);
    if (!message.id) return;
    const {resolve, reject} = calls.get(message.id);
    calls.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  });
  for (const domain of ['Page', 'Runtime', 'Log', 'Accessibility']) await call(domain + '.enable');
}

function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    calls.set(++next, {resolve, reject});
    socket.send(JSON.stringify({id: next, method, params}));
  });
}

async function js(expression) {
  const {result, exceptionDetails} = await call('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? expression);
  return result.value;
}

async function wait(expression) {
  for (let i = 0; i < 100; ++i) {
    if (await js(expression)) return;
    await delay(25);
  }
  throw new Error(`Timed out: ${expression}\nFocus: ${await focus()}\nNotice: ${await text('notice')}\nProblem: ${await text('problem')}`);
}

const el = id => `document.getElementById(${JSON.stringify(id)})`;
const text = id => js(el(id) + '.textContent');
const focus = () => js('document.activeElement.id || document.activeElement.className || document.activeElement.localName');
const shown = id => js(`${el(id)}.checkVisibility()`);

const codes = {Tab: 9, Enter: 13, Escape: 27, ' ': 32, ArrowDown: 40};
async function press(key, shift = false) {
  const data = {key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: codes[key], modifiers: shift ? 8 : 0};
  const typed = {Enter: '\r', ' ': ' '}[key];
  await call('Input.dispatchKeyEvent', {type: typed ? 'keyDown' : 'rawKeyDown', ...data, ...(typed ? {text: typed} : {})});
  await call('Input.dispatchKeyEvent', {type: 'keyUp', ...data});
}

// Tab until the control has focus. This also proves it can be reached.
async function tabTo(id, shift = false) {
  for (let i = 0; i < 60; ++i) {
    if (await focus() === id) return;
    await press('Tab', shift);
  }
  throw new Error(`Could not reach ${id} with Tab, stopped at ${await focus()}`);
}
async function use(id, key = 'Enter') {
  await tabTo(id);
  await press(key);
}
const type = value => call('Input.insertText', {text: value});

async function open(scene, options = '') {
  const url = pathToFileURL(path.join(here, 'index.html')).href + '?scene=' + scene + options;
  await call('Page.navigate', {url});
  await wait(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete' && !!${el('status')}.textContent`);
}

const media = scheme => call('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: scheme}]});
const size = width => call('Emulation.setDeviceMetricsOverride', {width, height: 900, deviceScaleFactor: 1, mobile: false});
async function shoot(name) {
  const {data} = await call('Page.captureScreenshot', {format: 'png', captureBeyondViewport: true});
  fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(data, 'base64'));
}

// Lowest text contrast on the page, for text that sits on a plain background.
const contrast = `(() => {
  const context = Object.assign(document.createElement('canvas'), {width: 1, height: 1}).getContext('2d', {willReadFrequently: true});
  const rgba = color => { context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data]; };
  const light = color => { const [r, g, b] = rgba(color).map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * g + .0722 * b; };
  let worst = [99];
  for (const e of document.querySelectorAll('main *')) {
    if (!e.checkVisibility() || ![...e.childNodes].some(n => n.nodeType === 3 && n.data.trim()) || e.closest(':disabled')) continue;
    let base = e;
    while (base && rgba(getComputedStyle(base).backgroundColor)[3] < 255) base = base.parentElement;
    const a = light(getComputedStyle(e).color), b = light(getComputedStyle(base ?? document.documentElement).backgroundColor);
    const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    if (ratio < worst[0]) worst = [ratio, e.textContent.trim().slice(0, 40)];
  }
  return worst;
})()`;

async function firstSession() {
  await open('absent');
  assert.equal(await shown('saved'), false);
  await use('op-install');
  await wait(`${el('notice')}.textContent === 'Recall is installed and off.'`);
  assert.equal(await focus(), 'op-enable');
  await press('Enter');
  await wait(`${el('notice')}.textContent === 'Recall is on. It isn’t recording.'`);
  assert.equal(await shown('live'), false, 'Turning on must not record');
  await use('review');
  assert.equal(await focus(), 'consent-name');
  await wait(`${el('impact')}.textContent.includes('deletes nothing')`);
  await use('start');
  assert.match(await text('agree-error'), /reviewed both lists/);
  assert.equal(await focus(), 'agree');
  await press(' ');
  await tabTo('excluded', true);
  await type('# mine\nbad..domain');
  await wait(`${el('excluded-error')}.textContent.startsWith('Line 2')`);
  assert.equal(await js(el('agree') + '.checked'), false, 'An edit withdraws agreement');
  await use('agree', ' ');
  await use('start');
  assert.equal(await focus(), 'excluded', 'Start returns to the bad list');
  assert.equal(await shown('live'), false);
  // Hold back the answer, so that a slow PC can't decide what this step sees.
  await js(`(() => {
    const real = recallHost.send;
    recallHost.send = (...message) => {
      if (message[0] !== 'check') return real(...message);
      globalThis.release = () => { recallHost.send = real; real(...message); };
    };
    ${el('excluded')}.select();
  })()`);
  await type('bread.example');
  await use('agree', ' ');
  await use('start');
  assert.match(await text('agree-error'), /Still checking/);
  assert.equal(await shown('live'), false);
  await wait('!!globalThis.release');
  await js('release()');
  await wait(`${el('impact')}.textContent.includes('deletes nothing')`);
  await use('start');
  await wait(`!${el('live')}.hidden`);
  await wait(`document.activeElement.id === 'stop'`);
}

async function stopping() {
  await open('recording');
  await js('recallHost.visit()');
  await wait(`${el('live-count')}.textContent.includes('1 saved')`);
  for (const id of ['clear', 'keep', 'keep-save']) assert.ok(await js(el(id) + '.disabled'), id);
  assert.ok(await shown('stop-first'));
  // Stop answers even while another request is running.
  await tabTo('recent');
  assert.deepEqual(await js(`(() => {
    ${el('recent')}.click();
    const locked = [${el('recent')}.disabled, ${el('stop')}.disabled];
    ${el('stop')}.click();
    return locked;
  })()`), [true, false]);
  assert.equal(await js('recallHost.state.facts.recording'), false);
  await wait(`${el('live')}.hidden && ${el('notice')}.textContent.startsWith('Recording stopped. 1 saved page')`);
  await wait(`document.querySelectorAll('#results li').length === 5`);
  assert.equal(await js('recallHost.visit()'), false);

  // A stop from the app menu, with focus on the button that disappears.
  await open('recording');
  await tabTo('stop');
  await js('recallHost.menuStop()');
  await wait(`${el('live')}.hidden && ${el('notice')}.textContent.includes('Nothing was saved')`);
  assert.notEqual(await focus(), 'body');

  await open('recording');
  await js('recallHost.state.failing = true; recallHost.visit()');
  await wait(`${el('problem')}.textContent.includes('could not update')`);
  assert.equal(await shown('live'), false);
}

async function forgetting() {
  await open('on');
  await use('recent');
  await wait(`document.querySelectorAll('#results li').length === 4`);
  const forget = () => js(`document.querySelectorAll('#results .forget')[0].focus()`);
  await forget();
  await press('Enter');
  assert.equal(await focus(), 'confirm-cancel', 'The safe answer has focus');
  await press('Enter');
  assert.equal(await js(el('confirm') + '.open'), false);
  assert.equal(await js('recallHost.state.pages.length'), 4);
  assert.match(await focus(), /forget/, 'Focus returns to the result');
  await press('Enter');
  await press('Escape');
  assert.equal(await js('recallHost.state.pages.length'), 4);
  await forget();
  await press('Enter');
  await press('Tab', true);  // The radio group comes before Cancel.
  await press('ArrowDown');
  assert.equal(await js('document.activeElement.value'), 'site');
  await press('Enter');
  assert.equal(await js(el('confirm') + '.open'), true, 'Enter on a choice is not an answer');
  await shoot('forget-site');
  await use('confirm-yes');
  await wait(`${el('notice')}.textContent.startsWith('2 saved pages removed')`);
  assert.equal(await js(`document.querySelectorAll('#results li').length`), 2);
  assert.match(await focus(), /forget/, 'Focus moves to the next result');
  await press('Enter');
  await use('confirm-yes');
  await wait(`document.querySelectorAll('#results li').length === 1`);
  assert.deepEqual(await js('recallHost.state.pages.map(page => page.title)'), ['Tide tables']);

  await js('recallHost.state.failing = true');
  await use('clear');
  await use('confirm-yes');
  await wait(`${el('problem')}.textContent.includes('could not be cleared')`);
  assert.equal(await focus(), 'problem');
  await js('recallHost.state.failing = false');
  await use('clear');
  await use('confirm-yes');
  await wait(`${el('notice')}.textContent.includes('history cleared')`);
  await use('storage-summary');
  assert.match(await text('storage'), /their key and your site lists.*Turn this feature off before deleting it/);
}

async function limitsAndRemoval() {
  await open('on');
  await tabTo('keep');
  await js(`${el('keep')}.value = '30'`);
  await use('keep-save');
  await wait(`${el('confirm')}.open`);
  assert.match(await text('confirm-detail'), /deletes 2 saved pages now/);
  await press('Escape');
  await wait(`${el('keep')}.value === '0'`);
  assert.equal(await js('recallHost.state.pages.length'), 4);
  await js(`${el('keep')}.value = '30'`);
  await use('keep-save');
  await wait(`${el('confirm')}.open`);
  await use('confirm-yes');
  await wait(`${el('notice')}.textContent.includes('2 saved pages deleted')`);

  await use('review');
  await tabTo('excluded');
  await type('garden.example');
  await wait(`${el('impact')}.textContent.includes('delete 2 saved pages')`);
  assert.match(await text('kept'), /30 days/);
  await use('cancel');
  assert.equal(await focus(), 'review');

  // The card follows the feature manager. Nothing can delete data while on.
  await use('storage-summary');
  assert.equal(await js(`!!${el('op-deleteData')}`), false);
  await use('op-disable');
  await wait(`${el('notice')}.textContent === 'Recall is off. Your Recall data is still in this profile.'`);
  assert.equal(await focus(), 'op-enable');
  assert.equal(await shown('search'), false);
  await use('op-remove');
  assert.equal(await js(`${el('confirm')}.open`), false, 'Removing is immediate');
  await wait(`${el('notice')}.textContent.startsWith('Recall was removed from this profile. Still on this device: your Recall data')`);
  assert.equal(await focus(), 'storage-summary');
  assert.equal(await js('recallHost.state.pages.length'), 2);
  await use('op-deleteData');
  assert.equal(await focus(), 'confirm-cancel');
  await shoot('delete-data');
  await js('recallHost.state.failing = true');
  await use('confirm-yes');
  await wait(`${el('problem')}.textContent.startsWith('Couldn’t delete all of your Recall data')`);
  assert.ok(await shown('op-deleteData'), 'It can be tried again');
  await js('recallHost.state.failing = false');
  await use('op-deleteData');
  await use('confirm-yes');
  await wait(`${el('notice')}.textContent === 'Your Recall data was deleted from this profile.'`);
  assert.match(await text('storage'), /No Recall data in this profile/);
  assert.equal(await focus(), 'storage-summary');

  for (const scene of ['removed', 'paused', 'failed']) {
    await open(scene);
    await use('storage-summary');
    await use('op-deleteData');
    await use('confirm-yes');
    await wait(`${el('notice')}.textContent.includes('was deleted')`);
  }

  // Removing ends a session. A question about an older state closes itself.
  await open('recording');
  await use('storage-summary');
  await use('op-remove');
  await wait(`${el('notice')}.textContent.startsWith('Recall was removed')`);
  assert.equal(await js('recallHost.state.facts.recording'), false);
  assert.equal(await shown('live'), false);
  await open('off');
  await use('storage-summary');
  await use('op-deleteData');
  await js('recallHost.restart()');
  await wait(`!${el('confirm')}.open && ${el('problem')}.textContent.includes('changed in another window')`);
  assert.equal(await js('recallHost.state.pages.length'), 4);

  await open('lists');
  assert.equal(await shown('review'), false);
  assert.match(await text('capture-status'), /could not be read/);
  await open('settings');
  await use('storage-summary');
  assert.equal(await js(`!!${el('op-deleteData')}`), false, 'As the feature manager specifies');
}

async function looks() {
  for (const scheme of ['light', 'dark']) {
    await media(scheme);
    await size(1000);
    await open('recording');
    await js('recallHost.visit()');
    await wait(`${el('live-count')}.textContent.includes('1 saved')`);
    await js(`document.querySelector('.facts').open = true; ${el('recent')}.click()`);
    await wait(`document.querySelectorAll('#results li').length === 5`);
    await shoot('recording-' + scheme);
    await open('on');
    await js(`${el('review')}.click(); ${el('excluded')}.value = 'garden.example'; ${el('excluded')}.dispatchEvent(new Event('input'))`);
    await wait(`${el('impact')}.textContent.includes('delete 2')`);
    await shoot('review-' + scheme);
    for (const palette of ['Saffron', 'Harbor', 'Bluejay', 'Fern', 'Bramble', 'Iris', 'Canyon', 'Graphite']) {
      await js(`document.documentElement.dataset.palette = '${palette}'`);
      const [ratio, where] = await js(contrast);
      assert.ok(ratio >= 4.5, `${palette} ${scheme} contrast is ${ratio.toFixed(2)} at "${where}"`);
    }
    for (const scene of ['removed', 'paused']) {
      await open(scene);
      await js(`document.querySelector('.storage').open = true`);
      await shoot(scene + '-' + scheme);
    }
  }
  await media('light');
  await open('recording');
  await js(`document.querySelectorAll('details').forEach(e => { e.open = true; }); ${el('recent')}.click()`);
  await wait(`document.querySelectorAll('#results li').length === 4`);
  for (const width of [1000, 590, 420, 320]) {
    await size(width);
    assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'), 'No sideways scrolling at ' + width);
    await js('scrollTo(0, document.body.scrollHeight)');
    assert.ok(await js(`(({top, bottom}) => top >= 0 && bottom <= innerHeight)(${el('stop')}.getBoundingClientRect())`),
        'Stop stays in view at ' + width);
  }
  await js('scrollTo(0, 0)');
  await shoot('recording-320');
  await size(1000);
  const {nodes} = await call('Accessibility.getFullAXTree');
  const unnamed = nodes.filter(node => !node.ignored && ['button', 'textbox', 'searchbox', 'combobox', 'checkbox'].includes(node.role?.value) &&
      !node.name?.value);
  assert.deepEqual(unnamed.map(node => node.role.value), []);
}

const parts = {firstSession, stopping, forgetting, limitsAndRemoval, looks};
const chosen = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
try {
  for (const name of chosen) assert.ok(Object.hasOwn(parts, name), 'Unknown part ' + name);
  await connect();
  await size(1000);
  await media('light');
  for (const name of chosen.length ? chosen : Object.keys(parts)) {
    await parts[name]();
    console.log('Passed: ' + name);
  }
  assert.deepEqual(problems, []);
  console.log('Screenshots: ' + path.relative(process.cwd(), shots));
} catch (error) {
  // Report this before cleaning up, which can fail for its own reasons.
  console.error(error);
  process.exitCode = 1;
} finally {
  if (socket?.readyState === 1) {
    call('Browser.close').catch(() => {});
    await Promise.race([once(child, 'exit'), delay(5000)]);
  }
  if (child.exitCode === null) child.kill();
  // Helper processes can hold the folder for a few seconds after the exit.
  for (let i = 0; fs.existsSync(profile); ++i) {
    try {
      fs.rmSync(profile, {recursive: true, force: true});
    } catch (error) {
      if (i === 60) {
        console.error('Could not delete the temporary profile ' + profile + ': ' + error.code);
        process.exitCode = 1;
        break;
      }
      await delay(250);
    }
  }
}

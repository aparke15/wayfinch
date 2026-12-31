// SPDX-License-Identifier: MPL-2.0
// A small driver for the recording tests. It stages a disposable copy of a kit
// and controls it through a private DevTools pipe. Every host except loopback
// is unresolvable. test-browser.mjs runs the wider suite and exports nothing.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export function stage(source) {
  const kit = path.dirname(path.resolve(source));
  const target = path.join(root, 'target');
  fs.mkdirSync(target, {recursive: true});
  const temp = fs.mkdtempSync(path.join(target, 'wayfinch-recording-'));
  const app = path.join(temp, 'browser');
  execFileSync('python', [path.join(root, 'windows', 'packages.py'), '--kit', kit, 'stage',
    path.resolve(source), '--destination', app], {windowsHide: true});
  fs.mkdirSync(path.join(temp, 'packages'));
  fs.copyFileSync(path.join(kit, 'packages', 'recall.dll'), path.join(temp, 'packages', 'recall.dll'));
  return {
    exe: path.join(app, 'wayfinch.exe'),
    data: path.join(temp, 'profile'),
    async remove() {
      // Windows can hold a DLL for a while after the browser exits.
      for (let tries = 0; ; ++tries) {
        try {
          return fs.rmSync(temp, {recursive: true, force: true});
        } catch (error) {
          if (tries === 60) throw error;
          await delay(500);
        }
      }
    },
  };
}

function startDesktop(pid, exe) {
  const helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-File',
    path.join(root, 'windows', 'test-recording.ps1'), '-BrowserProcess', String(pid), '-Executable', exe],
      {stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true});
  const lines = createInterface({input: helper.stdout})[Symbol.asyncIterator]();
  const read = async () => {
    const {value, done} = await lines.next();
    assert.ok(!done, 'The desktop helper exited');
    return JSON.parse(value);
  };
  const ready = read();
  let queue = ready;
  return {
    ready,
    ask(command) {
      const reply = queue.then(async () => {
        helper.stdin.write(command + '\n');
        const {value, error} = await read();
        if (error) throw new Error(command + ': ' + error);
        return value;
      });
      queue = reply.catch(() => {});
      return reply;
    },
    close: () => helper.stdin.end(),
  };
}

export async function launch({exe, data}, test) {
  const proc = spawn(exe, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--disable-background-networking',
    '--disable-sync', '--disable-component-update', '--no-proxy-server',
    '--user-data-dir=' + data, '--remote-debugging-pipe'],
      {stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true});
  const exited = once(proc, 'exit');
  const pending = new Map();
  let next = 0;
  let buffer = '';
  exited.then(() => {
    for (const {reject} of pending.values()) reject(new Error('The browser exited'));
  });
  proc.stdio[3].on('error', () => {});
  proc.stdio[4].setEncoding('utf8');
  proc.stdio[4].on('data', chunk => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf('\0')) >= 0;) {
      const {id, result, error} = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      const call = pending.get(id);
      if (!call) continue;
      pending.delete(id);
      if (error) call.reject(new Error(error.message));
      else call.resolve(result);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (proc.exitCode !== null) return reject(new Error('The browser exited'));
    const id = ++next;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(method + ' timed out'));
    }, 30000);
    const settle = done => value => {
      clearTimeout(timer);
      done(value);
    };
    pending.set(id, {resolve: settle(resolve), reject: settle(reject)});
    proc.stdio[3].write(JSON.stringify({id, method, params, sessionId}) + '\0');
  });

  // Same shape as the page object in test-browser.mjs, so openPrivate works.
  async function open(url, browserContextId, newWindow, targetId) {
    if (!targetId) {
      ({targetId} = await send('Target.createTarget', {url: 'about:blank', browserContextId, newWindow}));
    }
    const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
    const call = (method, params) => send(method, params, sessionId);
    const js = async expression => {
      const reply = await call('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
      if (reply.exceptionDetails) {
        throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
      }
      return reply.result.value;
    };
    const wait = async expression => {
      for (let i = 0; i < 200; ++i) {
        if (await js(expression)) return;
        await delay(50);
      }
      throw new Error(expression + ' failed on ' + await js('document.body?.innerText'));
    };
    const activate = () => send('Target.activateTarget', {targetId});
    const press = async selector => {
      await activate();
      await wait('!document.hidden && (typeof busy === "undefined" || !busy)');
      const point = await js('(() => {const el = document.querySelector(' + JSON.stringify(selector) +
          '); if (!el || el.disabled) return; el.scrollIntoView({block:"center"});' +
          'const r = el.getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+r.height/2}})()');
      assert.ok(point, 'Missing or disabled control ' + selector);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await call('Input.dispatchMouseEvent', {type, ...point, button: 'left', clickCount: 1});
      }
    };
    const click = async selector => {
      await press(selector);
      await wait('!busy');
    };
    const close = () => send('Target.closeTarget', {targetId});
    if (url) {
      await call('Page.navigate', {url});
      await wait('location.href !== "about:blank" && document.readyState === "complete"');
    }
    return {targetId, call, js, wait, activate, press, click, close};
  }

  const desktop = startDesktop(proc.pid, exe);
  let passed = false;
  try {
    await desktop.ready;
    await test({open, send, desktop, pid: proc.pid});
    passed = true;
  } finally {
    desktop.close();
    if (proc.exitCode === null) send('Browser.close').catch(() => {});
    const clean = await Promise.race([exited.then(() => true), delay(15000, false, {ref: false})]);
    if (!clean) proc.kill();
    await exited;
    if (passed) assert.ok(clean, 'Timed out waiting for a clean browser shutdown');
  }
}

export function stopFromMenu(pid, exe) {
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File',
    path.join(root, 'windows', 'test-window.ps1'), '-BrowserProcess', String(pid),
    '-Executable', exe, '-CommandName', 'StopRecall'], {windowsHide: true, timeout: 15000});
}

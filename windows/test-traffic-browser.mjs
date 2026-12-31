// SPDX-License-Identifier: MPL-2.0
// Start one disposable browser with normal networking for test-traffic.mjs.
// Unlike test-browser.mjs, nothing here blocks DNS or suppresses services.
import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';

const run = promisify(execFile);

// These sources say what the updater asked for, how it fetched each package
// and which version it loaded. The reducer reads them. Nothing is printed.
const verbose = [
  'request_sender=2', 'crx_downloader=1', 'url_fetcher_downloader=1', 'background_downloader_win=1',
  'delivery_optimization_downloader_win=1', 'component_installer=1',
].join();

export async function launch(exe, {profile, netLog, flags = [], onLine}) {
  const proc = spawn(exe, [
    '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--user-data-dir=' + profile, '--remote-debugging-pipe', '--log-net-log=' + netLog,
    '--enable-logging=stderr', '--vmodule=' + verbose, ...flags,
  ], {stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true});
  const exited = once(proc, 'exit');
  const lines = createInterface({input: proc.stderr});
  lines.on('line', onLine);
  const drained = once(lines, 'close');
  const pending = new Map();
  const fail = error => {
    for (const {reject, timer} of pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    pending.clear();
  };
  exited.then(() => fail(new Error('The browser exited during the capture')), fail);
  proc.stdio[3].on('error', fail);
  let nextId = 0;
  let buffer = '';
  proc.stdio[4].setEncoding('utf8');
  proc.stdio[4].on('data', chunk => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf('\0')) >= 0;) {
      const {id, result, error} = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      const reply = pending.get(id);
      if (!reply) continue;
      pending.delete(id);
      clearTimeout(reply.timer);
      if (error) reply.reject(new Error(error.message));
      else reply.resolve(result);
    }
  });
  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(method + ' timed out'));
      }, 45000);
      pending.set(id, {resolve, reject, timer});
      proc.stdio[3].write(JSON.stringify({id, method, params, sessionId}) + '\0');
    });
  }
  async function attach(targetId) {
    const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
    const call = (method, params) => send(method, params, sessionId);
    const js = async expression => {
      const reply = await call('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
      if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? 'Page error');
      return reply.result.value;
    };
    return {call, js, targetId};
  }
  // Reuse the startup tab. A created target would be a regular tab even in a
  // browser started with --incognito.
  async function firstTab() {
    let seen = [];
    for (let i = 0; i < 400; ++i) {
      const {targetInfos} = await send('Target.getTargets');
      const tab = targetInfos.find(t => t.type === 'page' && t.url === 'chrome://newtab/');
      if (tab) return attach(tab.targetId);
      seen = targetInfos.map(t => t.type + ' ' + (/^chrome:\/\/[a-z-]+/.exec(t.url)?.[0] ?? 'other'));
      await delay(50);
    }
    assert.fail('The browser did not open its new tab. Open: ' + (seen.join(', ') || 'nothing'));
  }
  async function openTab(url) {
    const {targetId} = await send('Target.createTarget', {url});
    return attach(targetId);
  }
  // Compare NetLog with Windows. Count remote TCP connections by the role of
  // the owning process, never by address.
  async function sockets() {
    const {processInfo} = await send('SystemInfo.getProcessInfo');
    const roles = new Map(processInfo.map(p => [p.id, p.type]));
    const {stdout} = await run('netstat.exe', ['-ano'], {windowsHide: true, maxBuffer: 1 << 24});
    const counts = {};
    for (const line of stdout.split(/\r?\n/)) {
      const [protocol, , remote, , pid] = line.trim().split(/\s+/);
      const role = protocol === 'TCP' && roles.get(Number(pid));
      if (!role || /^(127\.|0\.0\.0\.0|\[::1?\])/.test(remote)) continue;
      counts[role] = (counts[role] ?? 0) + 1;
    }
    return counts;
  }
  async function close() {
    send('Browser.close').catch(() => {});
    const clean = await Promise.race([exited.then(() => true), delay(20000, false, {ref: false})]);
    if (!clean) proc.kill();
    await exited;
    await drained;
    assert.ok(clean, 'The browser did not close cleanly, so its NetLog may be incomplete');
  }
  return {send, firstTab, openTab, sockets, close};
}

// SPDX-License-Identifier: MPL-2.0
// Start a staged browser with a disposable profile and drive it through a
// private DevTools pipe. The returned function takes the same arguments as the
// one in test-browser.mjs and gives its test the same page helpers, so the
// checks exported by the other suites can run here too.
//
// Unlike that suite, this driver runs the supplied files in place. A release
// candidate is tested as the exact bytes that would ship.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const modifiers = {Alt: 1, Ctrl: 2, Shift: 8};
const named = {
  Tab: 9, Enter: 13, Escape: 27, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
  F5: 116, F11: 122,
};
const symbols = {'+': ['Equal', 187], '-': ['Minus', 189]};

// A key event the page does not cancel continues to the browser's shortcuts.
export async function keys(page, combination) {
  const parts = combination.split(/\+(?=.)/);
  const key = parts.pop();
  const flags = parts.reduce((sum, name) => sum | modifiers[name], 0);
  const [code, number] = named[key] ? [key, named[key]] : symbols[key] ??
      [(/\d/.test(key) ? 'Digit' : 'Key') + key, key.charCodeAt(0)];
  const event = {
    key: /^[A-Z]$/.test(key) && !(flags & modifiers.Shift) ? key.toLowerCase() : key,
    code, modifiers: flags, windowsVirtualKeyCode: number, nativeVirtualKeyCode: number,
  };
  await page.call('Input.dispatchKeyEvent', {type: 'rawKeyDown', ...event});
  // The shortcut may already have closed the tab or moved it to the background.
  await page.call('Input.dispatchKeyEvent', {type: 'keyUp', ...event}).catch(() => {});
}

// Keep every file the browser writes on its own inside the disposable folder,
// and choose Save as PDF so that no printer is ever the default destination.
export function prepareProfile(data, downloads) {
  assert.ok(!fs.existsSync(data), 'The daily-use pack needs a new profile');
  fs.mkdirSync(downloads, {recursive: true});
  fs.mkdirSync(path.join(data, 'Default'), {recursive: true});
  const pdf = {id: 'Save as PDF', origin: 'local', account: '', capabilities: null, displayName: 'Save as PDF',
    extensionId: '', extensionName: ''};
  fs.writeFileSync(path.join(data, 'Default', 'Preferences'), JSON.stringify({
    download: {default_directory: downloads, prompt_for_download: false},
    savefile: {default_directory: downloads},
    selectfile: {last_directory: downloads},
    printing: {print_preview_sticky_settings: {appState: JSON.stringify({
      version: 2, recentDestinations: [pdf], isHeaderFooterEnabled: false,
    })}},
  }));
}

export function command(data, flags = []) {
  return [
    '--no-first-run', '--no-default-browser-check',
    // Only the fixture site resolves. *.localhost names are always loopback.
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE *.localhost',
    '--disable-background-networking', '--disable-sync', '--disable-component-update', '--no-proxy-server',
    // Never open the computer's own camera, microphone or speakers.
    '--use-fake-device-for-media-stream', '--disable-audio-output',
    '--user-data-dir=' + data, ...flags,
  ];
}

export function driver(exe, {visible = false} = {}) {
  return async function browser(test, launch = false, data, flags = []) {
    const start = launch === 'settings' ? 'wayfinch-settings' : launch === 'features' ? 'wayfinch' : 'newtab';
    const proc = spawn(exe, [
      ...command(data, flags), '--remote-debugging-pipe',
      ...(visible ? [] : ['--headless', '--disable-gpu']),
      ...(launch ? ['--wayfinch-' + launch] : []),
    ], {stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true});
    const exited = once(proc, 'exit');
    const pending = new Map();
    const pages = new Map();
    const crashes = [];
    const events = [];
    function disconnected(error) {
      for (const {timer, reject} of pending.values()) {
        clearTimeout(timer);
        reject(error);
      }
      pending.clear();
    }
    const exitError = () => new Error('Browser exited during the test (' + (proc.signalCode ?? proc.exitCode) + ')');
    exited.then(() => disconnected(exitError()), disconnected);
    proc.stdio[3].on('error', disconnected);
    let nextId = 0;
    let buffer = '';
    proc.stdio[4].setEncoding('utf8');
    proc.stdio[4].on('data', chunk => {
      buffer += chunk;
      for (let end; (end = buffer.indexOf('\0')) >= 0;) {
        const {id, result, error, method, params, sessionId} = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (method) events.push({method, params, sessionId});
        if (method === 'Target.targetCreated' || method === 'Target.targetInfoChanged') {
          pages.set(params.targetInfo.targetId, params.targetInfo.url);
        }
        if (method === 'Target.targetCrashed') {
          crashes.push((pages.get(params.targetId) ?? params.targetId) + ' (' + params.status + ')');
          disconnected(new Error('Renderer crashed: ' + crashes.at(-1)));
        }
        if (!pending.has(id)) continue;
        const {resolve, reject, timer} = pending.get(id);
        pending.delete(id);
        clearTimeout(timer);
        if (error) reject(new Error(error.message));
        else resolve(result);
      }
    });
    function send(method, params = {}, sessionId) {
      if (proc.exitCode !== null || proc.signalCode) return Promise.reject(exitError());
      if (crashes.length && method !== 'Browser.close') {
        return Promise.reject(new Error('Renderer crashed: ' + crashes.join(', ')));
      }
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(method + ' timed out'));
        }, 20000);
        pending.set(id, {resolve, reject, timer});
        proc.stdio[3].write(JSON.stringify({id, method, params, sessionId}) + '\0');
      });
    }
    async function open(url, browserContextId, newWindow, targetId) {
      if (url) {
        ({targetId} = await send('Target.createTarget', {url: 'about:blank', browserContextId, newWindow}));
      } else if (!targetId) {
        const startup = 'chrome://' + start + '/';
        for (let i = 0; i < 200 && !targetId; ++i) {
          const {targetInfos} = await send('Target.getTargets');
          targetId = targetInfos.find(tab => tab.type === 'page' && tab.url === startup)?.targetId;
          if (!targetId) await delay(50);
        }
        assert.ok(targetId, 'The browser did not open its start page');
      }
      const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
      const call = (method, params) => send(method, params, sessionId);
      const js = async (expression, userGesture = false) => {
        const reply = await call('Runtime.evaluate',
            {expression, returnByValue: true, awaitPromise: true, userGesture}).catch(error => {
          // Name the step. A bare timeout says nothing about what stalled.
          if (/timed out/.test(error.message)) error.message += ': ' + expression.slice(0, 160);
          throw error;
        });
        if (reply.exceptionDetails) {
          throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
        }
        return reply.result.value;
      };
      const wait = async expression => {
        for (let i = 0; i < 160; i++) {
          if (await js(expression)) return;
          await delay(50);
        }
        throw new Error(expression + ' failed on ' + await js('document.body?.innerText'));
      };
      // A navigation can replace the page while an expression runs.
      const arrive = async expression => {
        for (let i = 0, last; i < 200; i++) {
          try {
            if (await js(expression)) return;
          } catch (error) {
            if (!/context|navigated|null/i.test(error.message)) throw error;
            last = error;
          }
          await delay(50);
          if (i === 199) {
            throw new Error(expression + ' failed at ' + await js('location.href + " " + document.body?.innerText')
                .catch(() => last?.message));
          }
        }
      };
      const go = async address => {
        const reply = await call('Page.navigate', {url: address});
        assert.equal(reply.errorText, undefined, 'Could not open ' + address);
        await arrive('location.href === ' + JSON.stringify(address) + ' && document.readyState === "complete"');
      };
      const show = async () => {
        // Also moves keyboard focus from the address bar to the page. Back,
        // full screen and other actions depend on it.
        await call('Page.bringToFront');
        await wait('!document.hidden');
      };
      const press = async (selector, {button = 'left', ctrl = false} = {}) => {
        await show();
        // Chromium ignores clicks until a new page has painted.
        await js('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
        const point = await js('(() => {const el = document.querySelector(' + JSON.stringify(selector) +
            '); if (!el || el.disabled) return; el.scrollIntoView({block:"center"});' +
            'const r = el.getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+r.height/2}})()');
        assert.ok(point, 'Missing or disabled control ' + selector + '\n' + await js('document.body.innerText'));
        for (const type of ['mousePressed', 'mouseReleased']) {
          const sent = call('Input.dispatchMouseEvent',
              {type, ...point, button, clickCount: 1, modifiers: ctrl ? modifiers.Ctrl : 0});
          // The click may close this tab or open a dialog that holds the reply.
          if (type === 'mousePressed') await sent;
          else await Promise.race([sent.catch(() => {}), delay(1000)]);
        }
      };
      // The other suites use click() for Wayfinch's own pages, which queue work.
      const click = async selector => {
        await press(selector);
        await wait('!busy');
      };
      if (url) await call('Page.navigate', {url});
      await arrive('location.href !== "about:blank" && document.readyState === "complete"');
      return {js, wait, arrive, go, show, press, click, call, targetId, sessionId};
    }
    let passed = false;
    try {
      await send('Target.setDiscoverTargets', {discover: true});
      await test(open, send, () => false, proc.pid, events);
      assert.deepEqual(crashes, [], 'Renderer crashed during the test');
      passed = true;
    } finally {
      if (proc.exitCode === null && !proc.signalCode) send('Browser.close').catch(() => {});
      const forced = !await Promise.race([exited, delay(15000, null, {ref: false})]);
      if (forced) proc.kill();
      const [code, signal] = await exited;
      for (const {timer} of pending.values()) clearTimeout(timer);
      if (passed) {
        assert.ok(!forced, 'Timed out waiting for a clean browser shutdown');
        assert.equal(signal, null, 'Browser was terminated');
        assert.equal(code, 0, 'Browser did not exit cleanly');
      }
    }
  };
}

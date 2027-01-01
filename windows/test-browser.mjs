// SPDX-License-Identifier: MPL-2.0
// Exercise the development browser using a private DevTools pipe and a
// disposable profile. Only the loopback fixture serves requests.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {EventEmitter, once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {checkRedirects} from './test-redirects.mjs';
import {checkBlocking} from './test-blocking.mjs';
import {checkShields} from './test-shields.mjs';
import {checkRuleEditor} from './test-rules.mjs';
import {checkDelivery} from './test-delivery.mjs';
import {checkPauses} from './test-pauses.mjs';
import {checkTransition, supplyBothHosts} from './test-transition.mjs';
import {checkFeatureDetails} from './test-feature-details.mjs';
import {checkHome} from './test-home.mjs';
import {checkNetwork} from './test-network.mjs';
import {checkRecall} from './test-recall.mjs';
import {checkSettings} from './test-settings.mjs';
import {checkAdvancedSettings} from './test-settings-advanced.mjs';
import {checkPermissions} from './test-permissions.mjs';
import {checkMedia} from './test-media.mjs';
import {checkSearch} from './test-search.mjs';
import {checkRegionalSearch} from './test-regional-search.mjs';
import {checkTabs} from './test-tabs.mjs';
import {checkTheme, checkSystemColors} from './test-theme.mjs';
import {checkRecovery, checkStartup} from './test-startup.mjs';
import {checkWelcome} from './test-welcome.mjs';
import {checkDefaults} from './test-defaults.mjs';
import {checkDistributionIdentity} from './test-distribution-identity.mjs';
import {checkPrivate, openPrivate, visitPrivate} from './test-private.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
assert.ok(process.argv[2], 'Pass the path to the staged browser directory');
const source = path.resolve(process.argv[2]);
const activity = process.argv[3];
const activities = ['active', 'idle', 'catalog', 'delivery', 'pauses', 'network', 'sandbox', 'permissions', 'identity',
  'startup', 'recovery', 'transition', 'blocking', 'rules', 'shields', 'integrity'];
assert.ok(!activity || activities.includes(activity), 'Expected one of ' + activities.join(', '));
const kit = path.dirname(source);
const target = path.join(root, 'target');
const temp = fs.mkdtempSync(path.join(target, 'wayfinch-test-'));
// The standalone sandbox check must see the permissions of the supplied
// runtime. Restaging it would silently fix a missing installer grant.
const app = activity === 'sandbox' ? source : path.join(temp, 'browser');
const previousApp = path.join(temp, 'previous', 'browser');
const exe = path.join(app, 'wayfinch.exe');
const packages = path.join(temp, 'packages');
const installed = path.join(app, 'wayfinch-modules');
const userData = path.join(temp, 'profile');
const toolbarData = path.join(temp, 'shell fixture', 'toolbar-profile');
const profile = path.join(userData, 'Default', 'Wayfinch');
const fixture = path.join(target, 'debug', 'examples', 'windows_recall.exe');
const state = () => JSON.parse(fs.readFileSync(path.join(profile, 'modules.json'))).installed;
function offer(name) {
  const file = name + '.dll';
  fs.copyFileSync(path.join(kit, 'packages', file), path.join(packages, file));
}
function changeOneByte(file) {
  const bytes = fs.readFileSync(file);
  bytes[bytes.length - 1] ^= 1;
  fs.writeFileSync(file, bytes);
}

// After a stalled shutdown, name only the roles of this browser's own children.
// Command lines stay inside the bounded query and its errors are never shown.
function childRoles(pid, executable) {
  const query = `$ErrorActionPreference = 'Stop'
    Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}' -OperationTimeoutSec 5 |
      Where-Object { $_.ExecutablePath -eq $env:WAYFINCH_TEST_EXE } | ForEach-Object {
        $role = if ($_.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { 'unknown' }
        if ($_.CommandLine -match '--utility-sub-type=([A-Za-z_.]+)') { $role += ':' + $Matches[1] }
        $role
      }`;
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], {
      encoding: 'utf8', windowsHide: true, timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'],
      env: {...process.env, WAYFINCH_TEST_EXE: executable},
    }).trim().split(/\s+/).join(', ') || 'none';
  } catch {
    return 'unavailable';
  }
}

function browserModules(pid, {renderers = [], expectNoCore = false, executable = exe} = {}) {
  const output = execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-File', path.join(root, 'windows/test-modules.ps1'),
    '-BrowserProcess', String(pid), '-Executable', executable,
    ...(renderers.length ? ['-Renderers', renderers.join(',')] : []),
    ...(expectNoCore ? ['-ExpectNoCore'] : []),
  ], {encoding: 'utf8', windowsHide: true, timeout: 15000});
  return output.trim().split(/\r?\n/).filter(Boolean).sort();
}

let launches = 0;
async function browser(test, launch = false, data = userData, flags = [], probe = null,
    {interrupt = false, previous = false} = {}) {
  if (previous) assert.ok(['transition', 'shields'].includes(activity));
  const executable = previous ? path.join(previousApp, 'wayfinch.exe') : exe;
  if (interrupt) {
    assert.equal(activity, 'recovery');
    assert.equal(app, path.join(temp, 'browser'));
    assert.equal(data, path.join(temp, 'recovery-profile'));
  }
  const start = launch === 'settings' ? 'wayfinch-settings' : launch === 'features' ? 'wayfinch' : 'newtab';
  const index = ++launches;
  const started = performance.now();
  const proc = spawn(executable, [
    '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--host-resolver-rules=' +
        (activity === 'shields' ?
          'MAP regular.test 127.0.0.1, MAP peer.test 127.0.0.1, MAP assets.test 127.0.0.2, ' : '') +
        'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1' + (activity === 'blocking' ? ', EXCLUDE 127.0.0.2' : ''),
    ...(probe ? probe.flags : ['--disable-background-networking', '--disable-sync',
      '--disable-component-update', '--no-proxy-server']),
    '--user-data-dir=' + data, '--remote-debugging-pipe',
    ...flags,
    ...(launch ? ['--wayfinch-' + launch] : []),
  ], {stdio: ['ignore', 'ignore', probe ? 'pipe' : 'inherit', 'pipe', 'pipe'], windowsHide: true});
  if (probe) probe.observe(proc.stderr);
  const exited = once(proc, 'exit');
  const pending = new Map();
  const tracing = new EventEmitter();
  // A utility startup failure can stop the browser between commands. Report
  // that exit directly instead of waiting for a DevTools reply that cannot come.
  function disconnected(error) {
    for (const {timer, reject} of pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    pending.clear();
  }
  const exitError = () => new Error('Browser exited during the test (' +
      (proc.signalCode ?? proc.exitCode) + ')');
  exited.then(() => disconnected(exitError()), disconnected);
  proc.stdio[3].on('error', disconnected);
  const exceptions = [];
  // A tab can abort without stopping the browser, and later steps might never
  // touch it again. Name the page now instead of timing out or passing.
  const pages = new Map();
  const crashes = [];
  let nextId = 0;
  let buffer = '';
  proc.stdio[4].setEncoding('utf8');
  proc.stdio[4].on('data', chunk => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf('\0')) >= 0;) {
      const {id, result, error, method, params} = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (method?.startsWith('Tracing.')) tracing.emit(method, params);
      if (method === 'Target.targetCreated' || method === 'Target.targetInfoChanged') {
        pages.set(params.targetInfo.targetId, params.targetInfo.url);
      }
      if (method === 'Target.targetCrashed') {
        crashes.push((pages.get(params.targetId) ?? params.targetId) + ' (' + params.status + ')');
        disconnected(new Error('Renderer crashed: ' + crashes.at(-1)));
      }
      if (method === 'Runtime.exceptionThrown') {
        const details = params.exceptionDetails;
        exceptions.push(details.exception?.description ?? details.text);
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
      for (let i = 0; i < 100 && !targetId; ++i) {
        const {targetInfos} = await send('Target.getTargets');
        const startup = 'chrome://' + start + '/';
        targetId = targetInfos.find(tab => tab.type === 'page' && tab.url === startup)?.targetId;
        if (!targetId) await delay(50);
      }
      assert.ok(targetId, 'The launcher did not open the expected Wayfinch page');
    }
    const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
    const call = (method, params) => send(method, params, sessionId);
    const js = async expression => {
      const reply = await call('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
      if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception.description);
      return reply.result.value;
    };
    const wait = async expression => {
      for (let i = 0; i < 160; i++) {
        if (await js(expression)) return;
        await delay(50);
      }
      throw new Error(expression + ' failed on ' + await js('document.body?.innerText'));
    };
    const press = async selector => {
      await send('Target.activateTarget', {targetId});
      await wait('!document.hidden && (typeof busy === "undefined" || !busy)');
      const point = await js('(() => {const el = document.querySelector(' + JSON.stringify(selector) +
          '); if (!el || el.disabled) return; el.scrollIntoView({block:"center"});' +
          'const r = el.getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+r.height/2}})()');
      assert.ok(point, 'Missing or disabled control ' + selector + '\n' + await js('document.body.innerText'));
      for (const type of ['mousePressed', 'mouseReleased']) {
        await call('Input.dispatchMouseEvent', {type, ...point, button: 'left', clickCount: 1});
      }
    };
    const click = async selector => {
      await press(selector);
      await wait('!busy');
      assert.ok(await js('message.hidden'), await js('document.body.innerText'));
    };
    await call('Emulation.setDeviceMetricsOverride', {width: 1140, height: 920, deviceScaleFactor: 1, mobile: false});
    if (url) await call('Page.navigate', {url});
    await wait('location.href !== "about:blank" && document.readyState === "complete"');
    if (await js('location.protocol === "chrome:" && ["wayfinch", "wayfinch-settings", "newtab"].includes(location.host)')) {
      await call('Runtime.enable');
    }
    return {js, wait, click, press, call, targetId};
  }
  let passed = false;
  try {
    // A filtered tasklist query can transiently report no match for a DLL
    // already in use. Check the process, base and package paths together.
    const loaded = name => browserModules(proc.pid, {executable}).includes(name);
    await send('Target.setDiscoverTargets', {discover: true});
    await test(open, send, loaded, proc.pid, tracing);
    assert.deepEqual(crashes, [], 'Renderer crashed during the test');
    assert.deepEqual(exceptions, [], 'Unexpected page errors in a tab with Runtime enabled');
    passed = true;
  } finally {
    // The pipe may close before the reply. The process exit tells us whether
    // the browser had a chance to write preferences and the saved session.
    let close = 'not sent';
    const closing = performance.now();
    if (passed && interrupt) {
      // Terminate only this launch's own disposable child. A normal close
      // would save the current session and erase the condition under test.
      assert.ok(proc.kill(), 'Could not interrupt the test browser');
    } else if (proc.exitCode === null && !proc.signalCode) {
      close = 'pending';
      send('Browser.close').then(() => { close = 'acknowledged'; }, () => { close = 'rejected'; });
    }
    const forced = !await Promise.race([exited, delay(15000, null, {ref: false})]);
    if (forced) {
      // Record this before the kill, which rejects a pending reply and ends the
      // children. Log it separately so an earlier test failure is still thrown.
      const now = performance.now();
      const seconds = since => ((now - since) / 1000).toFixed(1) + 's';
      console.error('Stalled browser shutdown: launch ' + index + ', profile ' + path.basename(data) +
          ', start ' + start + (probe ? ', network test' : '') + ', Browser.close ' + close +
          ', pid ' + proc.pid + ', ' + seconds(closing) + ' after close, ' + seconds(started) +
          ' after launch, children: ' + childRoles(proc.pid, executable));
      proc.kill();
    }
    const [code, signal] = await exited;
    for (const {timer} of pending.values()) clearTimeout(timer);
    if (passed && interrupt) {
      assert.ok(!forced && (signal || code !== 0), 'The simulated crash must end the test process');
    } else if (passed) {
      assert.ok(!forced, 'Timed out waiting for a clean browser shutdown');
      assert.equal(signal, null, 'Browser was terminated');
      assert.equal(code, 0, 'Browser did not exit cleanly');
    }
  }
}

let requests = [];
const server = http.createServer((req, res) => {
  requests.push(req.url);
  res.setHeader('Cache-Control', 'no-store');
  if (req.url.endsWith('.js')) {
    res.setHeader('Content-Type', 'text/javascript');
    res.end(req.url === '/banner.js' ? 'window.banner = true;' : 'window.control = true;');
  } else {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><script src="/banner.js"></script><script src="/control.js"></script>');
  }
});

async function checkRequest(open, blocked, context) {
  requests = [];
  const page = await open('http://127.0.0.1:' + server.address().port + '/', context);
  assert.equal(await page.js('typeof chrome?.send'), 'undefined');
  assert.equal(await page.js('window.control'), true, 'The control script must load');
  assert.equal(await page.js('!!window.banner'), !blocked, JSON.stringify(requests));
  assert.equal(requests.includes('/banner.js'), !blocked, 'Server-side check of the blocked request');
  return page;
}

async function networkService(diagnostics, name) {
  const service = await diagnostics.js(`(async () => {
    const {sendWithPromise} = await import('chrome://resources/js/cr.js');
    const {browser, policies} = await sendWithPromise('requestSandboxDiagnostics');
    const service = browser.find(p => p.metricsName === 'network.mojom.NetworkService');
    return service && {pid: Number(service.processId), type: service.sandboxType, appContainer:
        policies.some(p => p.processId === service.processId && !!p.appContainerSid)};
  })()`);
  assert.ok(service, name + ': no network service in the sandbox diagnostics');
  assert.ok(service.type === 'Network' && service.appContainer, name +
      ': the network service must run in an AppContainer by default, got ' + JSON.stringify(service));
  assert.ok(Number.isSafeInteger(service.pid) && service.pid > 0);
  return service.pid;
}

async function checkNetworkRestart() {
  assert.equal(activity, 'permissions');
  assert.equal(app, path.join(temp, 'browser'));
  const data = path.join(temp, 'network-restart');
  await browser(async (open, send, loaded, pid) => {
    const page = await checkRequest(open, false);
    const origin = await page.js('location.origin');
    await send('Browser.setPermission', {permission: {name: 'geolocation'}, setting: 'denied', origin});
    const permission = 'navigator.permissions.query({name:"geolocation"}).then(p => p.state)';
    assert.equal(await page.js(permission), 'denied');
    const diagnostics = await open('chrome://sandbox/');
    const service = await networkService(diagnostics, 'Before interruption');
    execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-File', path.join(root, 'windows/test-network-restart.ps1'),
      '-BrowserProcess', String(pid), '-ServiceProcess', String(service), '-TestFolder', path.basename(temp),
    ], {windowsHide: true, timeout: 20000});
    requests = [];
    await page.wait('fetch("/after-restart", {cache:"no-store"}).then(r => r.ok).catch(() => false)');
    assert.ok(requests.includes('/after-restart'));
    assert.notEqual(await networkService(diagnostics, 'After interruption'), service);
    assert.equal(await page.js(permission), 'denied');
    assert.ok(!loaded('blocking') && !loaded('recall'));
  }, false, data);
  await browser(async open => {
    await checkRequest(open, false);
    await networkService(await open('chrome://sandbox/'), 'Next clean launch after interruption');
  }, false, data);
  console.log('Network service recovered with permission still denied and retained AppContainer on restart');
}

// Require the product's own default. No launch here may name the sandbox feature.
async function checkSandbox() {
  const data = path.join(temp, 'sandbox-profile');
  // A failed sandboxed start can leave state that changes the next one, so
  // restart the same profile. Also start private browsing on a fresh profile.
  for (const [name, profile, flags] of [
    ['First start', data, []], ['Restart', data, []],
    ['Private first start', data + '-private', ['--incognito']],
  ]) {
    await browser(async (open, send, loaded) => {
      const start = flags.length ? await open() : null;
      if (start) await start.wait('!!document.querySelector("#about")'); // Only on the private new tab.
      const page = await checkRequest(start ? url => visitPrivate(start, url) : open, false);
      const {data: pdf} = await page.call('Page.printToPDF');
      assert.equal(Buffer.from(pdf, 'base64').subarray(0, 5).toString(), '%PDF-');
      const diagnostics = await open('chrome://sandbox/');
      await networkService(diagnostics, name);
      assert.ok(!loaded('blocking') && !loaded('recall'));
    }, false, profile, flags);
  }
  console.log('Default network AppContainer, loopback page and print to PDF passed on first start, restart and private start');
}

async function checkLeanBuild() {
  const data = path.join(temp, 'lean-profile');
  // An accidental return to the engine default would normally take three
  // minutes to start a local model benchmark on a fresh profile.
  await browser(async (open, send, loaded) => {
    await checkRequest(open, false);
    await delay(5000);
    const query = 'OptimizationGuide.ModelExecution.OnDeviceModelPerformanceClass';
    const {histograms} = await send('Browser.getHistograms', {query});
    assert.ok(!histograms.some(h => h.name === query && h.count),
        'Unexpected on-device model benchmark. Check the lean build arguments.');
    assert.ok(!loaded('blocking') && !loaded('recall'));
  }, false, data, ['--enable-features=LogOnDeviceMetricsOnStartup:on_device_startup_metric_delay/2s']);
  const state = JSON.parse(fs.readFileSync(path.join(data, 'Local State'), 'utf8'));
  assert.equal(state.optimization_guide?.on_device?.performance_class, undefined);
}

async function settings(open, newWindow) {
  const ui = await open('brave://wayfinch/', undefined, newWindow);
  await ui.wait('typeof busy !== "undefined" && !busy');
  return ui;
}

function nativeCommand(pid, command, script = 'test-window.ps1', extra = []) {
  const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File',
    path.join(root, 'windows', script), '-BrowserProcess', String(pid),
    '-Executable', exe, ...(command ? ['-CommandName', command] : []), ...extra],
      {encoding: 'utf8', windowsHide: true, timeout: 15000});
  if (result.trim()) return JSON.parse(result);
}

async function invokeMenu(page, pid, command = 'MenuFeatures') {
  for (const type of ['rawKeyDown', 'keyUp']) {
    await page.call('Input.dispatchKeyEvent', {
      type, key: 'f', code: 'KeyF', modifiers: 1, windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70,
    });
  }
  nativeCommand(pid, command);
}

async function singleTab(send, host) {
  for (let i = 0; i < 100; i++) {
    const {targetInfos} = await send('Target.getTargets');
    const pages = targetInfos.filter(t => t.type === 'page' && t.url === 'chrome://' + host + '/');
    if (pages.length === 1) return pages[0].targetId;
    await delay(50);
  }
  assert.fail('Expected exactly one ' + host + ' tab');
}

// Use the real bookmark store in this test profile. Only New Tab should gain
// a bookmarks bar when the first bookmark is saved.
async function checkBookmarkBar(home, open, send, pid) {
  const manager = await open('chrome://bookmarks/');
  async function check(page, visible) {
    await send('Target.activateTarget', {targetId: page.targetId});
    await page.wait('!document.hidden');
    assert.equal(nativeCommand(pid, 'Toolbar').bookmarks, visible);
  }
  // Make changes from a background tab, without a navigation or tab switch
  // after the edit to trigger a refresh in the active new tab.
  await check(home, false);
  const id = await manager.js(`(async () => {
    const [root] = await chrome.bookmarks.getTree();
    const bar = root.children.find(node => node.folderType === 'bookmarks-bar');
    const saved = await chrome.bookmarks.create({
      parentId: bar.id, title: 'Field guide', url: 'https://guide.invalid/',
    });
    return saved.id;
  })()`);
  assert.equal(nativeCommand(pid, 'Toolbar').bookmarks, true);
  await check(manager, false);
  await check(home, true);
  await manager.js('chrome.bookmarks.remove(' + JSON.stringify(id) + ')');
  assert.equal(nativeCommand(pid, 'Toolbar').bookmarks, false);
  await send('Target.closeTarget', {targetId: manager.targetId});
}

function checkTaskbar(pid, directory) {
  const shell = nativeCommand(pid, null, 'test-shell.ps1',
      ['-ProfileDirectory', path.join(toolbarData, directory)]);
  assert.equal(shell.fileDescription, 'Wayfinch');
  assert.equal(shell.productName, 'Wayfinch Development');
  assert.equal(shell.imageName, 'wayfinch.exe');
  const frame = shell.windows.find(w => w.title === 'New tab - Wayfinch');
  assert.equal(frame?.appUserModelId, 'Wayfinch.Development.toolbarprofile.' + directory.replaceAll(' ', ''));
  if (directory === 'Default') assert.equal(frame.relaunchDisplayName, 'Wayfinch Development');
  else assert.match(frame.relaunchDisplayName, /^.+ - Wayfinch Development$/);
  assert.equal(frame.matchesRelaunch, true, 'A taskbar pin must reopen this exact kit and profile');
}

async function checkWindow(open, send, pid) {
  // UI Automation and DevTools must be driving the very same native window.
  const home = await open();
  await send('Target.activateTarget', {targetId: home.targetId});
  await home.wait('document.documentElement.hasAttribute("data-ready")');
  const before = nativeCommand(pid, 'Toolbar');
  checkTaskbar(pid, 'Default');
  assert.equal(before.settings, 'Wayfinch settings');
  assert.equal(before.features, null);
  assert.equal(before.menu, 'Wayfinch menu');
  assert.equal(before.sidebar, false);
  assert.equal(before.sidebarButton, false);
  assert.equal(before.bookmarks, false);
  await checkBookmarkBar(home, open, send, pid);
  nativeCommand(pid, 'ToolbarSettings');
  const id = await singleTab(send, 'wayfinch-settings');
  const page = await open(undefined, undefined, undefined, id);
  await page.wait('document.documentElement.hasAttribute("data-ready")');
  // Hold the page's replies across three clicks. Each edit still needs to
  // reach the browser during the activation belonging to its own click.
  await page.js(`window.delayed = [];
    window.receive = window.wayfinchSettings;
    window.wayfinchSettings = data => delayed.push(data);`);
  for (const key of ['home', 'bookmarkButton', 'featuresButton']) {
    await page.press('#' + key);
  }
  await page.wait('delayed.length >= 3');
  assert.equal(await page.js(`window.wayfinchSettings = receive;
    delayed.forEach(receive);
    delayed.every(state => !state.error)`), true);
  await page.wait('document.querySelector("#settings").ariaBusy === "false"');
  const pinned = nativeCommand(pid, 'Toolbar');
  assert.equal(pinned.home, !before.home);
  assert.equal(pinned.bookmarkButton, !before.bookmarkButton);
  assert.equal(pinned.features, 'Wayfinch features');
  assert.equal(pinned.bookmarks, false);
  await page.press('label:has(#sidebarButton)');
  await page.wait('saved.sidebarButton.value');
  assert.equal(nativeCommand(pid, 'Toolbar').sidebarButton, true);
  nativeCommand(pid, 'ToolbarFeatures');
  const features = await singleTab(send, 'wayfinch');
  await page.wait('document.hidden');
  // Each matching menu command must reuse the toolbar's tab.
  await send('Target.activateTarget', {targetId: home.targetId});
  await home.wait('!document.hidden');
  await invokeMenu(home, pid, 'MenuSettings');
  await page.wait('!document.hidden');
  assert.equal(await singleTab(send, 'wayfinch-settings'), id);
  await page.press('#featuresButton');
  await page.wait('!saved.featuresButton.value');
  assert.equal(nativeCommand(pid, 'Toolbar').features, null);
  await invokeMenu(page, pid);
  await page.wait('document.hidden');
  assert.equal(await singleTab(send, 'wayfinch'), features);
  await send('Target.activateTarget', {targetId: home.targetId});
  await home.wait('!document.hidden');
  await invokeMenu(home, pid, 'MenuAbout');
  await page.wait('!document.hidden && location.hash === "#about"');
  await page.wait('document.querySelector("#about-title").getBoundingClientRect().top < innerHeight');
  const about = await page.js('saved.build');
  assert.match(about.chromium, /^\d+\.\d+\.\d+\.\d+$/);
  assert.match(about.brave, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(await page.js('[...document.querySelectorAll("#versions td")].map(el => el.textContent)'),
      [about.brave, about.chromium]);
  const {targetInfos} = await send('Target.getTargets');
  assert.deepEqual(targetInfos.filter(t => t.url.startsWith('chrome://wayfinch-settings/')).map(t => t.targetId),
      [id], 'Help must reuse the existing Settings tab');
  // Both engine commands should keep the open Wayfinch settings intact.
  for (const [command, route] of [['MenuAdvanced', /^\/(getStarted)?$/], ['MenuEngine', /^\/help$/]]) {
    await send('Target.activateTarget', {targetId: page.targetId});
    await page.wait('!document.hidden');
    await invokeMenu(page, pid, command);
    await page.wait('document.hidden');
    for (let tries = 0; ; ++tries) {
      const {targetInfos: tabs} = await send('Target.getTargets');
      const upstream = tabs.find(t => t.type === 'page' && t.url.startsWith('chrome://settings/') &&
          route.test(new URL(t.url).pathname));
      if (upstream) {
        const advanced = await open(undefined, undefined, undefined, upstream.targetId);
        await advanced.wait('!document.hidden && !!document.querySelector("settings-ui")?.shadowRoot');
        break;
      }
      assert.ok(tries < 100, command + ' did not reach the expected engine page');
      await delay(50);
    }
    assert.equal(await page.js('location.href'), 'chrome://wayfinch-settings/#about');
  }
  // Quick setup gets its own regular tab every time, even with one still open.
  const pageTargets = async () => (await send('Target.getTargets')).targetInfos.filter(t => t.type === 'page');
  const homeSetup = await home.js('document.querySelector("#welcome").hidden');
  const opened = [];
  for (let use = 0; use < 2; ++use) {
    const known = new Set((await pageTargets()).map(t => t.targetId));
    await send('Target.activateTarget', {targetId: page.targetId});
    await page.wait('!document.hidden');
    await invokeMenu(page, pid, 'MenuSetup');
    let tab;
    for (let tries = 0; !tab; ++tries) {
      assert.ok(tries < 100, 'Quick setup did not open a new tab');
      // Attach after the redirect, so it cannot interrupt the checks.
      tab = (await pageTargets()).find(t => !known.has(t.targetId) && t.url.startsWith('chrome://newtab/'));
      if (!tab) await delay(50);
    }
    opened.push(tab.targetId);
    const setup = await open(undefined, undefined, undefined, tab.targetId);
    await setup.wait('document.readyState === "complete" && !document.hidden && ' +
        'document.querySelector("#welcome")?.hidden === false && ' +
        'document.activeElement === document.querySelector("#welcome-title")');
    assert.equal(await setup.js('location.href'), 'chrome://newtab/');
    assert.equal((await pageTargets()).length, known.size + 1, 'Quick setup must open exactly one tab');
  }
  assert.equal(await home.js('document.querySelector("#welcome").hidden'), homeSetup);
  assert.equal(await page.js('location.href'), 'chrome://wayfinch-settings/#about');
  for (const targetId of opened) await send('Target.closeTarget', {targetId});
  console.log('Native Windows title, toolbar, bookmarks, shortcut visibility, About and menu commands passed');
}

async function checkCoreIntegrity() {
  // Corrupt only the test harness's disposable copy. Keep a real profile with
  // both features enabled so a successful fallback cannot be mistaken for a
  // fresh browser with no saved choices.
  assert.equal(app, path.join(temp, 'browser'));
  const core = path.join(app, 'wayfinch.dll');
  const original = fs.readFileSync(core);
  offer('blocking');
  offer('recall');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await browser(async open => {
    const ui = await settings(open, true);
    await ui.click('#blocking .install');
    await ui.js('rules.value = "/banner.js$script"; rules.dispatchEvent(new Event("input"))');
    await ui.click('#blocking .enable');
    await ui.click('#recall .install');
    await ui.click('#recall .enable');
    await checkRequest(open, true);
  });
  const choices = path.join(profile, 'modules.json');
  const saved = fs.readFileSync(choices);
  changeOneByte(core);
  for (const problem of ['modified', 'missing']) {
    if (problem === 'missing') fs.unlinkSync(core);
    await browser(async (open, send, loaded, pid) => {
      const ui = await settings(open, true);
      assert.ok(await ui.js('!message.hidden && message.textContent.includes("core")'), problem);
      assert.equal(await ui.js('document.querySelectorAll("#features .actions button").length'), 0);
      await checkRequest(open, false);
      browserModules(pid, {expectNoCore: true});
    });
    assert.deepEqual(fs.readFileSync(choices), saved, problem + ' core changed the profile');
  }
  fs.writeFileSync(core, original, {flag: 'wx'});
  await browser(async (open, send, loaded) => {
    await checkRequest(open, true);
    assert.ok(loaded('blocking') && loaded('recall'));
    assert.deepEqual(fs.readFileSync(choices), saved);
  });
  console.log('Modified and missing cores rejected, saved choices recovered with the original DLL');
}

async function checkCatalog() {
  const pins = JSON.parse(fs.readFileSync(path.join(kit, 'catalog.json')));
  const modules = ['blocking', 'recall'];
  // A single runtime should also work when only part of its catalog ships.
  // Vary the files in the disposable copy, leaving the kit and its pins alone.
  const available = modules.filter(name => Object.hasOwn(pins, name));
  const selection = process.argv.slice(4);
  assert.ok(selection.length <= 1 && selection.every(name => name === 'base' || available.includes(name)),
      'Pass base, a single package from the kit, or omit the selection for the full catalog');
  const offered = !selection.length ? available : selection[0] === 'base' ? [] : selection;
  for (const name of offered) offer(name);
  const off = 'No optional features are on.';
  const checkOff = loaded => {
    for (const name of modules) assert.ok(!loaded(name), name + ' loaded without activation');
    if (offered.length) {
      assert.deepEqual(state(), offered.map(id => ({id, enabled: false})));
    } else {
      assert.ok(!fs.existsSync(path.join(profile, 'modules.json')));
    }
    assert.ok(!fs.existsSync(path.join(profile, 'recall.db')));
    assert.ok(!fs.existsSync(path.join(profile, 'recall.key')));
  };
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await browser(async (open, send, loaded) => {
    const home = await open();
    await home.wait('document.documentElement.hasAttribute("data-ready") && !document.querySelector("#welcome").hidden');
    assert.ok(await home.js('document.querySelector("#private-window").checkVisibility()'));
    await home.press('#dismiss-welcome');
    await home.wait('document.querySelector("#setup-button").checkVisibility()');
    const preferences = await open('chrome://wayfinch-settings/', undefined, true);
    await preferences.wait('find("#feature-summary").textContent === ' + JSON.stringify(off));
    await preferences.wait('saved.privateSearchEngine?.editable && saved.searchEngine?.editable');
    assert.ok(await preferences.js('saved.build.chromium && saved.build.brave'));
    assert.equal(await preferences.js('saved.searchSuggestions.value'), false);
    // Both native appearance and navigation controls belong to the base build.
    for (const id of ['windowColors', 'fullUrls', 'sidebarButton']) {
      const before = await preferences.js('saved.' + id + '.value');
      await preferences.press('label:has(#' + id + ')');
      await preferences.wait('saved.' + id + '.value === ' + !before + ' && !pending.length');
    }
    const ui = await settings(open, true);
    await checkFeatureDetails(ui);
    assert.ok(!fs.existsSync(installed) && !fs.existsSync(profile));
    for (const name of modules) {
      assert.equal(await ui.js('!!find("#' + name + ' .install")'), offered.includes(name));
      assert.ok(!loaded(name));
    }
    await checkRequest(url => open(url, undefined, true), false);
    for (const name of offered) await ui.click('#' + name + ' .install');
    checkOff(loaded);
    assert.deepEqual(fs.existsSync(installed) ? fs.readdirSync(installed).sort() : [],
        offered.map(name => name + '.dll'));
  });
  // Installing a package and restarting must never activate it. Check
  // before opening any internal controls, then again after a page load.
  await browser(async (open, send, loaded, pid) => {
    checkOff(loaded);
    const openSite = url => open(url, undefined, true);
    await checkRequest(openSite, false);
    // Hidden Settings tabs intentionally defer updates until visible.
    const preferences = await open('chrome://wayfinch-settings/', undefined, true);
    const summary = text => preferences.wait(
        '!document.hidden && find("#feature-summary").textContent === ' + JSON.stringify(text));
    await summary(off);
    const ui = await settings(open, true);
    checkOff(loaded);
    for (const name of offered) {
      if (name === 'blocking') {
        await ui.js('rules.value = "/banner.js$script"; rules.dispatchEvent(new Event("input"))');
      }
      await ui.click('#' + name + ' .enable');
    }
    const {processInfo} = await send('SystemInfo.getProcessInfo');
    const renderers = processInfo.filter(p => p.type === 'renderer').map(p => p.id);
    assert.ok(renderers.length, 'The isolation check needs a live renderer');
    assert.deepEqual(browserModules(pid, {renderers}), offered, 'Only enabled modules in the browser');
    await summary(offered.length === 2 ? 'Request blocking and Recall search are on.'
        : offered.includes('blocking') ? 'Request blocking is on.'
        : offered.includes('recall') ? 'Recall search is on. Recording is off.' : off);
    await checkRequest(openSite, offered.includes('blocking'));
    for (const name of offered) await ui.click('#' + name + ' .remove');
    await summary(off);
    for (const name of modules) assert.ok(!loaded(name));
    assert.ok(!fs.existsSync(path.join(profile, 'recall.db')));
    assert.ok(!fs.existsSync(path.join(profile, 'recall.key')));
  });
  console.log('Browser catalog passed for ' + ['base', ...offered].join(' + '));
}

async function run() {
  if (activity === 'sandbox') {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return checkSandbox();
  }
  function copyRuntime(from, to) {
    execFileSync('python', [path.join(root, 'windows', 'packages.py'), '--kit', path.dirname(from),
      'stage', from, '--destination', to], {windowsHide: true});
  }
  function installDelivered(ids) {
    if (ids.length) execFileSync('python', [path.join(root, 'windows', 'packages.py'), '--kit', kit,
      'install', app, ...ids], {windowsHide: true});
  }
  copyRuntime(source, app);
  fs.mkdirSync(packages);
  if (activity === 'transition') {
    const delivered = process.argv[6] === 'delivered';
    assert.equal(process.argv.length, delivered ? 7 : 6,
        'Pass an earlier browser folder, base, blocking, recall or both, and optionally delivered');
    const earlier = path.resolve(process.argv[4]);
    copyRuntime(earlier, previousApp);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return checkTransition({
      browser, settings, networkService, previousApp, app, oldKit: path.dirname(earlier), kit, userData, profile,
      selection: process.argv[5], site: 'http://127.0.0.1:' + server.address().port + '/',
      installDelivered: delivered ? installDelivered : null,
    });
  }
  if (activity === 'blocking') {
    offer('blocking');
    return checkBlocking(browser, settings, userData);
  }
  if (activity === 'shields') {
    assert.ok(process.argv.length <= 5, 'Optionally pass an earlier browser folder');
    const both = ['blocking', 'recall'];
    let upgrade;
    if (process.argv[4]) {
      const earlier = path.resolve(process.argv[4]);
      copyRuntime(earlier, previousApp);
      supplyBothHosts({previousApp, app, oldKit: path.dirname(earlier), kit}, both);
      upgrade = () => installDelivered(both);
    } else {
      both.forEach(offer);
    }
    return checkShields({browser, settings, userData, profile, upgrade});
  }
  if (activity === 'rules') {
    offer('blocking');
    return checkRuleEditor(browser, settings, profile);
  }
  if (activity === 'catalog') return checkCatalog();
  if (activity === 'delivery') {
    return checkDelivery({browser, settings, profile, installed, kit, temp, state, changeOneByte});
  }
  if (activity === 'pauses') {
    return checkPauses({browser, settings, profile, installed, kit, offer, state, changeOneByte});
  }
  if (activity === 'integrity') return checkCoreIntegrity();
  if (activity === 'identity') return checkDistributionIdentity(browser, app, path.join(temp, 'identity-profile'));
  if (activity === 'startup') return checkStartup(browser, path.join(temp, 'startup-profile'));
  if (activity === 'recovery') return checkRecovery(browser, path.join(temp, 'recovery-profile'));
  if (activity === 'permissions') {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await checkNetworkRestart();
    await checkPermissions(browser, path.join(temp, 'permissions-profile'));
    return checkMedia(browser, path.join(temp, 'media-profile'), 'http://127.0.0.1:' + server.address().port + '/');
  }
  if (activity === 'network') return checkNetwork(browser, temp, {extended: true});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await checkSandbox();
  await checkLeanBuild();
  await checkNetwork(browser, temp);
  await checkWelcome(browser, path.join(temp, 'welcome-profile'));
  await checkDistributionIdentity(browser, app, path.join(temp, 'identity-profile'));
  await checkDefaults(browser, path.join(temp, 'defaults-profile'));
  await checkStartup(browser, path.join(temp, 'startup-profile'));
  await checkPrivate(browser, path.join(temp, 'private-profile'));
  await checkSettings(browser, path.join(temp, 'settings-profile'));
  await checkAdvancedSettings(browser, path.join(temp, 'advanced-settings-profile'));
  await checkPermissions(browser, path.join(temp, 'permissions-profile'));
  await checkMedia(browser, path.join(temp, 'media-profile'), 'http://127.0.0.1:' + server.address().port + '/');
  await checkSearch(browser, path.join(temp, 'search-profile'));
  await checkRegionalSearch(browser, path.join(temp, 'regional-search-profiles'));
  await checkTabs(browser, nativeCommand, path.join(temp, 'tabs-profile'));
  await checkTheme(browser, path.join(temp, 'theme-profile'));
  await checkSystemColors(browser, path.join(temp, 'contrast-profile'));
  await browser(async (open, send, loaded, pid) => {
    await checkWindow(open, send, pid);
    assert.ok(!loaded('blocking') && !loaded('recall'));
  }, false, toolbarData);
  // Like launch.cmd, pass a path containing "..". A pin should resolve it
  // and quote both the data path and a profile directory containing spaces.
  await browser(async (open, send, loaded, pid) => {
    const home = await open();
    await home.wait('document.documentElement.hasAttribute("data-ready")');
    checkTaskbar(pid, 'Profile 1');
    assert.ok(!loaded('blocking') && !loaded('recall'));
    console.log('Separate Windows taskbar group and relaunch command for a second profile passed');
  }, false, app + '\\..\\shell fixture\\toolbar-profile', ['--profile-directory=Profile 1']);
  const homeData = path.join(temp, 'home-profile');
  await browser(async (open, send, loaded) => {
    await checkHome(open, send, path.join(homeData, 'Default', 'Wayfinch'));
    assert.ok(!loaded('blocking') && !loaded('recall'));
  }, false, homeData);
  await browser(async (open, send, loaded) => {
    // The second launch should keep the profile appearance with no modules.
    const page = await open('chrome://newtab/');
    await page.wait('document.documentElement.hasAttribute("data-ready")');
    assert.deepEqual(await page.js('current'), {palette: 'Fern', mode: 'dark'});
    assert.ok(!loaded('blocking') && !loaded('recall'));
  }, false, homeData);
  offer('blocking');
  changeOneByte(path.join(packages, 'blocking.dll'));
  await browser(async (open, send, loaded) => {
    const ui = await open();
    await ui.wait('typeof busy !== "undefined" && !busy');
    assert.equal(await ui.js('document.querySelectorAll(".install").length'), 0);
    assert.ok(!fs.existsSync(profile) && !fs.existsSync(installed));
    assert.ok(!loaded('blocking') && !loaded('recall'));
    console.log('Missing and untrusted packages stayed unavailable without profile writes');
  }, 'features');
  offer('blocking');
  offer('recall');
  execFileSync(fixture, [profile], {windowsHide: true});
  await browser(async (open, send, loaded) => {
    const ui = await settings(open);
    assert.equal(await ui.js('document.querySelectorAll(".install").length'), 2);
    await ui.js('chrome.send("wayfinchChange", ["blocking", 0, "", revision])');
    await ui.wait('!message.hidden');
    assert.ok(!fs.existsSync(path.join(profile, 'modules.json')));
    await checkRequest(open, false);
    await ui.click('#blocking .install');
    assert.deepEqual(fs.readdirSync(installed), ['blocking.dll']);
    assert.ok(!loaded('blocking'), 'Installing should leave the DLL unloaded');
    assert.deepEqual(state(), [{id: 'blocking', enabled: false}]);
    await ui.js('rules.value = "/banner.js$script\\n/frame.html$subdocument\\n/only-ping$ping\\n/only-xhr$xmlhttprequest"; rules.dispatchEvent(new Event("input"))');
    await ui.click('#blocking .enable');
    assert.ok(loaded('blocking') && !loaded('recall'));
    assert.deepEqual(state(), [{id: 'blocking', enabled: true}]);
    await checkRequest(open, true);
    await checkRedirects(open, true);
    console.log('Off by default, gesture required, first page filtered');
  });
  await browser(async (open, send, loaded) => {
    const filtered = await checkRequest(open, true);
    const modules = path.join(profile, 'modules.json');
    const saved = fs.readFileSync(modules);
    const incognito = await openPrivate(open, send, filtered);
    const visit = url => visitPrivate(incognito, url);
    await checkRequest(visit, false);
    await checkRedirects(visit, false);
    await send('Target.closeTarget', {targetId: incognito.targetId});
    assert.deepEqual(fs.readFileSync(modules), saved);
    console.log('Private window bypassed regular request rules, including on redirects');
    const {browserContextId} = await send('Target.createBrowserContext');
    await checkRequest(open, false, browserContextId);
    await checkRedirects(open, false, browserContextId);
    const privatePage = await open('chrome://wayfinch/', browserContextId);
    assert.equal(await privatePage.js('typeof wayfinchStatus'), 'undefined');
    await send('Target.disposeBrowserContext', {browserContextId});
    const ui = await settings(open);
    await ui.click('#recall .install');
    assert.ok(!loaded('recall'));
    await ui.click('#recall .enable');
    assert.ok(loaded('recall'));
    await ui.js('query.value = "saffron"');
    await ui.click('#search button');
    assert.match(await ui.js('results.innerText'), /Balcony garden/);
    const second = await settings(open, true);
    await second.js('query.value = "saffron"');
    await second.click('#search button');
    await second.click('#results .forget');
    assert.ok(await ui.js('!document.hidden && results.childElementCount'));
    await second.click('#forget-confirm');
    await ui.wait('!document.hidden && !busy && !results.childElementCount');
    await send('Target.closeTarget', {targetId: second.targetId});
    console.log('Deletion removed stale snippets from the other window');
    await ui.click('#blocking .disable');
    assert.ok(!loaded('blocking'), 'Disabling should release the DLL');
    await filtered.js('document.head.append(Object.assign(document.createElement("script"), {src:"/banner.js"}))');
    await filtered.wait('!!window.banner');
    await checkRequest(open, false);
    await checkRedirects(open, false);
    await ui.click('#blocking .remove');
    assert.deepEqual(state(), [{id: 'recall', enabled: true}]);
    await ui.click('#recall .remove');
    assert.ok(!loaded('recall'), 'Removing should release the DLL');
    assert.deepEqual(state(), []);
    assert.ok(fs.existsSync(path.join(profile, 'recall.db')));
    assert.ok(fs.existsSync(path.join(profile, 'recall.key')));
    console.log('Restart, private window, protected search, disable and removal passed');
    await ui.click('#blocking .install');
    assert.equal(await ui.js('rules.value'), '/banner.js$script\n/frame.html$subdocument\n/only-ping$ping\n/only-xhr$xmlhttprequest');
    await ui.click('#blocking .enable');
  });
  changeOneByte(path.join(installed, 'blocking.dll'));
  await browser(async (open, send, loaded) => {
    await checkRequest(open, false);
    const ui = await settings(open);
    assert.match(await ui.js('find("#blocking .status").textContent'), /Could not start/);
    assert.ok(!loaded('blocking') && !loaded('recall'));
    await ui.click('#blocking .remove');
    assert.deepEqual(state(), []);
    assert.equal(await ui.js('find("#blocking .install")'), null);
    console.log('An altered installation was refused, stayed unloaded and could be removed');
  });
  await checkRecall(browser, settings, path.join(temp, 'recording-profile'), activity,
      async (page, pid) => {
        const {windowId, bounds} = await page.call('Browser.getWindowForTarget');
        await sendBounds(360);
        assert.equal(nativeCommand(pid, 'Toolbar').settings, 'Wayfinch settings, Recall is recording');
        await invokeMenu(page, pid, 'StopRecall');
        await page.wait('!recording && !busy');
        assert.equal(nativeCommand(pid, 'Toolbar').settings, 'Wayfinch settings');
        await sendBounds(bounds.width);
        async function sendBounds(width) {
          await page.call('Browser.setWindowBounds', {windowId, bounds: {width}});
        }
      });
}

let failure;
try {
  await run();
} catch (error) {
  failure = error;
}
server.close();
if (path.dirname(temp) === target && path.basename(temp).startsWith('wayfinch-test-')) {
  // Windows can hold a DLL or profile file for a while after the browser exits.
  // Keep trying, and never let a cleanup problem replace the test's own failure.
  for (let tries = 0; ; ++tries) {
    try {
      fs.rmSync(temp, {recursive: true, force: true});
      break;
    } catch (error) {
      if (tries < 60) {
        await delay(500);
        continue;
      }
      if (!failure) throw error;
      console.error('Could not remove ' + temp + ': ' + error.message);
      break;
    }
  }
}
if (failure) throw failure;

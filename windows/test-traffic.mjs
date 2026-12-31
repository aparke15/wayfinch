// SPDX-License-Identifier: MPL-2.0
// Connected traffic capture. Each session uses a new synthetic profile and the
// browser makes its normal requests. Offline sessions use a loopback proxy
// scoped to the browser process. Windows network settings stay unchanged.
//
//   node windows/test-traffic.mjs <browser directory> [options]
//     --sessions=regular,private  Run only these sessions
//     --idle-minutes=35           Longest idle session. It ends early after two list checks
//     --annotations=<file>        Chromium's annotations.xml, for more labels
//
// The control session never leaves the computer. The others contact real
// services. Raw logs and profiles are deleted when the run ends.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {launch} from './test-traffic-browser.mjs';
import {assertClean, folderOf, idOf, labelNames, reduce, toMarkdown, UpdaterLog} from './test-traffic-report.mjs';

const {positionals, values} = parseArgs({allowPositionals: true, options: {
  'sessions': {type: 'string'}, 'idle-minutes': {type: 'string', default: '35'}, 'annotations': {type: 'string'},
}});
assert.ok(positionals[0], 'Pass the path to the staged browser directory');
const root = fileURLToPath(new URL('../', import.meta.url));
const target = path.join(root, 'target');
const idleSeconds = Number(values['idle-minutes']) * 60;
assert.ok(idleSeconds > 0, 'Expected a positive number of minutes');
const names = labelNames(values.annotations ?
    [...fs.readFileSync(values.annotations, 'utf8').matchAll(/<item id="([^"]+)"/g)].map(match => match[1]) : []);

// The first dangerous-site list check starts one to five minutes after launch
// and the scheduled component check after one minute.
const listWait = 330;
const componentWait = 90;
const sites = ['https://example.com/', 'https://www.iana.org/domains/reserved',
  'https://en.wikipedia.org/wiki/Web_browser', 'https://developer.mozilla.org/en-US/docs/Web/HTTP'];

fs.mkdirSync(target, {recursive: true});
const temp = fs.mkdtempSync(path.join(target, 'traffic-run-'));
const app = path.join(temp, 'browser');
const exe = path.join(app, 'wayfinch.exe');

// A closed port gives the browser a failed connection, like a missing network.
// It does not send Windows network change notifications.
class Proxy {
  hosts = new Set();
  #sockets = new Set();
  #server = http.createServer((req, res) => {
    const url = new URL(req.url);
    this.hosts.add(url.hostname);
    const upstream = http.request(url, {method: req.method, headers: req.headers}, reply => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  constructor() {
    this.#server.on('connection', socket => this.#track(socket));
    this.#server.on('connect', (req, socket, head) => {
      const [, host, port] = /^\[?(.*?)\]?:(\d+)$/.exec(req.url);
      this.hosts.add(host);
      const upstream = this.#track(net.connect(Number(port), host, () => {
        socket.write('HTTP/1.1 200 Connection established\r\n\r\n');
        upstream.write(head);
        upstream.pipe(socket).pipe(upstream);
      }));
      upstream.on('error', () => socket.destroy());
      upstream.on('close', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
      socket.on('close', () => upstream.destroy());
    });
  }
  #track(socket) {
    this.#sockets.add(socket);
    socket.on('close', () => this.#sockets.delete(socket));
    socket.on('error', () => {});
    return socket;
  }
  async connect() {
    this.#server.listen(this.port ?? 0, '127.0.0.1');
    await once(this.#server, 'listening');
    this.port = this.#server.address().port;
  }
  async disconnect() {
    if (!this.#server.listening) return;
    const closed = once(this.#server, 'close');
    this.#server.close();
    for (const socket of this.#sockets) socket.destroy();
    await closed;
  }
}

function versionsOnDisk(profile) {
  const found = {};
  const folders = fs.readdirSync(profile, {withFileTypes: true}).filter(entry => entry.isDirectory());
  for (const {name} of folders) {
    const id = idOf(name);
    if (!/^[a-p]{32}$/.test(id)) continue;
    const versions = fs.readdirSync(path.join(profile, name)).filter(version => /^\d+(\.\d+)*$/.test(version) &&
        fs.existsSync(path.join(profile, name, version, 'manifest.json')));
    if (versions.length) found[id] = versions;
  }
  return found;
}

function listsOnDisk(profile) {
  const folder = path.join(profile, 'Safe Browsing');
  if (!fs.existsSync(folder)) return {files: 0, bytes: 0};
  const files = fs.readdirSync(folder).map(name => fs.statSync(path.join(folder, name))).filter(file => file.isFile());
  return {files: files.length, bytes: files.reduce((sum, file) => sum + file.size, 0)};
}

const webui = "(await import('chrome://resources/js/cr.js')).sendWithPromise";
async function readStatus(browser) {
  const page = await browser.openTab('chrome://components/');
  await delay(1000);
  const ids = await page.js(`(async () => (await ${webui}('requestComponentsData')).components.map(c => c.id))()`);
  const listPage = await browser.openTab('chrome://safe-browsing/');
  await delay(1000);
  const info = await listPage.js(`(async () => ${webui}('getDatabaseManagerInfo', []))()`);
  const status = {};
  for (const line of info.flat().filter(value => typeof value === 'string')) {
    const code = /^Update status: (-?\d+)/.exec(line)?.[1];
    if (code) status['code ' + code] = (status['code ' + code] ?? 0) + 1;
  }
  // Read the next check from the browser, as an interval instead of a date.
  const next = Date.parse(info[info.indexOf('Next update time') + 1]);
  return {registered: ids.length, status,
    nextCheckMinutes: Number.isFinite(next) ? Math.round((next - Date.now()) / 60000) : null};
}

const captures = [];
let serial = 0;
async function capture(session, name, {profile, isPrivate = false, flags = [], steps, proxy, status = !isPrivate}) {
  const netLog = path.join(temp, 'net-' + ++serial + '.json');
  const updater = new UpdaterLog();
  const started = Date.now();
  const phases = [{name: 'launch', at: started}];
  let connections = {};
  let seen;
  proxy?.hosts.clear();
  const browser = await launch(exe, {
    profile, netLog, onLine: line => updater.add(line),
    flags: [...(isPrivate ? ['--incognito'] : []), ...flags],
  });
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      const counts = await browser.sockets().catch(() => ({}));
      for (const [role, value] of Object.entries(counts)) {
        connections[role] = Math.max(connections[role] ?? 0, value);
      }
      await delay(3000);
    }
  })();
  try {
    const tab = await browser.firstTab();
    await steps({tab, wait: seconds => delay(seconds * 1000), netLog, mark: label => phases.push({name: label, at: Date.now()})});
    if (status) {
      // Opening these pages is an action of the test, so give it a phase.
      phases.push({name: 'status pages', at: Date.now()});
      seen = await readStatus(browser);
    }
  } finally {
    sampling = false;
    await sampler;
    await browser.close();
  }
  const text = fs.readFileSync(netLog, 'utf8');
  const result = reduce({
    log: JSON.parse(text), updater, phases, names, onDisk: versionsOnDisk(profile),
    session, launch: name, mode: isPrivate ? 'private' : 'regular',
    seconds: Math.round((Date.now() - started) / 1000), sockets: connections,
    lists: {...listsOnDisk(profile), ...(seen ? {status: seen.status, nextCheckMinutes: seen.nextCheckMinutes} : {})},
    ...(seen ? {registered: seen.registered} : {}), ...(proxy ? {proxyHosts: proxy.hosts.size} : {}),
  });
  if (proxy) {
    const logged = new Set(JSON.parse(text).events.map(event => event.params?.url).filter(Boolean)
        .filter(url => /^https?:/.test(url)).map(url => new URL(url).hostname));
    for (const host of proxy.hosts) assert.ok(logged.has(host), 'The proxy saw a host that NetLog missed');
  }
  assertClean(JSON.stringify(result), privateValues, text);
  fs.unlinkSync(netLog);
  // Keep finished captures even if a later one in the same session fails.
  captures.push(result);
  console.error('Finished ' + session + ' · ' + name);
  return result;
}

const privateValues = {
  'account name': os.userInfo().username, 'computer name': os.hostname(), 'home folder': os.homedir(),
  'run folder': temp,
};

// The new tab page needs a real click before it starts a search.
async function search(tab) {
  await tab.call('Emulation.setDeviceMetricsOverride', {width: 1140, height: 920, deviceScaleFactor: 1, mobile: false});
  const point = await tab.js(`(() => {
    const query = document.querySelector('#query');
    query.value = 'weather symbols';
    query.dispatchEvent(new Event('input'));
    const box = document.querySelector('#go').getBoundingClientRect();
    return {x: box.x + box.width / 2, y: box.y + box.height / 2};
  })()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await tab.call('Input.dispatchMouseEvent', {type, ...point, button: 'left', clickCount: 1});
  }
}

async function browse({tab, wait, mark}) {
  await wait(15);
  mark('search');
  await search(tab);
  await wait(12);
  assert.match(await tab.js('location.protocol'), /^https:$/, 'The search did not leave the new tab page');
  for (const [index, url] of sites.entries()) {
    mark('page ' + (index + 1));
    const {errorText} = await tab.call('Page.navigate', {url});
    assert.ok(!errorText, 'Page ' + (index + 1) + ' did not load: ' + errorText);
    await wait(12);
  }
  mark('after browsing');
  await wait(componentWait);
}

// A failed list check is repeated after 15 to 30 minutes. Stop soon after the
// second check so the desktop is not held longer than needed.
async function idle({wait, netLog}) {
  const deadline = Date.now() + idleSeconds * 1000;
  while (Date.now() < deadline) {
    await wait(20);
    const starts = fs.readFileSync(netLog, 'utf8').match(/"method":"GET".*\/v4\/threatListUpdates:fetch/g);
    if (starts?.length >= 2) return wait(30);
  }
}

function startAndReturn(session, isPrivate) {
  return async () => {
    const profile = path.join(temp, session);
    await capture(session, 'fresh', {profile, isPrivate, steps: ({wait}) => wait(listWait)});
    await capture(session, 'returning', {profile, isPrivate, steps: ({wait}) => wait(componentWait)});
  };
}

async function offline() {
  const proxy = new Proxy();
  // Reserve a port, then close it so the first launch has no connection.
  await proxy.connect();
  await proxy.disconnect();
  const flags = ['--proxy-server=http://127.0.0.1:' + proxy.port];
  const profile = path.join(temp, 'offline');
  try {
    await capture('offline', 'offline, then reconnected', {profile, flags, proxy,
      steps: async ({tab, wait, mark}) => {
        await wait(componentWait - 15);
        // A failed page load can start the captive portal check.
        mark('offline page load');
        const {errorText} = await tab.call('Page.navigate', {url: sites[0]});
        assert.ok(errorText, 'The page must not load while the proxy is closed');
        await wait(15);
        await proxy.connect();
        mark('reconnected');
        await wait(listWait - componentWait);
        // Closed tabs come back on the next launch, so leave a new tab.
        await tab.call('Page.navigate', {url: 'chrome://newtab/'});
      }});
    await proxy.disconnect();
    await capture('offline', 'returning offline', {profile, flags, proxy,
      steps: ({wait}) => wait(componentWait)});
  } finally {
    await proxy.disconnect();
  }
}

// Prove that the report separates the steps. A loopback update service offers
// one unsigned package, and another component is already saved in the profile.
async function control() {
  const offered = 'khaoiebndkojlmppeemjhbpbandiljpe';
  const saved = 'hfnkpimlhhgieaddgfemjhofmfblmnib';
  const body = Buffer.from('This is not a signed component package');
  const sha256 = createHash('sha256').update(body).digest('hex');
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET') return res.end(body);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const {request} = JSON.parse(Buffer.concat(chunks));
    const url = 'http://127.0.0.1:' + server.address().port + '/package.crx3';
    const apps = request.apps.map(({appid}) => ({appid, status: 'ok', updatecheck: appid === offered ? {
      status: 'ok', nextversion: '9999.1', pipelines: [{pipeline_id: 'full', operations: [
        {type: 'download', size: body.length, out: {sha256}, urls: [{url}]},
        {type: 'crx3', in: {sha256}},
      ]}],
    } : {status: 'noupdate'}}));
    res.setHeader('Content-Type', 'application/json');
    res.end(")]}'\n" + JSON.stringify({response: {protocol: '4.0', apps}}));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const profile = path.join(temp, 'control');
  const folder = path.join(profile, folderOf(saved), '9998.1');
  fs.mkdirSync(folder, {recursive: true});
  fs.writeFileSync(path.join(folder, 'manifest.json'),
      JSON.stringify({manifest_version: 2, name: 'Synthetic test component', version: '9998.1'}));
  // CRLSet is accepted when this file exists. Its contents are never valid here.
  fs.writeFileSync(path.join(folder, 'crl-set'), 'synthetic');
  try {
    const result = await capture('control', 'loopback update service', {profile, flags: [
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--no-proxy-server',
      '--component-updater=url-source=http://127.0.0.1:' + server.address().port + '/update,fast-update',
    ], steps: ({wait}) => wait(25)});
    const find = id => result.components.find(component => component.id === id);
    const rejected = find(offered);
    assert.deepEqual(rejected.offered, ['9999.1']);
    assert.ok(rejected.downloads.includes('HTTP 200'), 'The offered package must be downloaded');
    assert.deepEqual([rejected.installed, rejected.loaded], [[], []], 'An unsigned package must not be applied');
    const kept = find(saved);
    assert.deepEqual([kept.installed, kept.loaded], [['9998.1'], ['9998.1']], 'The saved component must be loaded');
    assert.deepEqual([kept.offered, kept.downloads], [[], []]);
    assert.ok(kept.noUpdate > 0);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

const sessions = {
  control,
  'regular': startAndReturn('regular', false),
  'private': startAndReturn('private', true),
  offline,
  'browsing': () => capture('browsing', 'ordinary pages', {profile: path.join(temp, 'browsing'), steps: browse}),
  'private-browsing': () => capture('private-browsing', 'ordinary pages',
      {profile: path.join(temp, 'private-browsing'), isPrivate: true, steps: browse}),
  'idle': () => capture('idle', 'untouched new tab', {profile: path.join(temp, 'idle'), steps: idle}),
};

const chosen = values.sessions?.split(',') ?? Object.keys(sessions);
for (const name of chosen) assert.ok(sessions[name], 'Unknown session. Expected ' + Object.keys(sessions).join(', '));
try {
  const source = path.resolve(positionals[0]);
  execFileSync('python', [path.join(root, 'windows', 'packages.py'), '--kit', path.dirname(source), 'stage', source,
    '--destination', app], {windowsHide: true, stdio: ['ignore', 'ignore', 'inherit']});
  // Sessions use separate profiles, so they can run side by side.
  const settled = await Promise.allSettled(chosen.map(name => sessions[name]()));
  captures.sort((a, b) => chosen.indexOf(a.session) - chosen.indexOf(b.session));
  if (captures.length) {
    const output = path.join(target, 'traffic-report');
    fs.mkdirSync(output, {recursive: true});
    const markdown = toMarkdown(captures);
    assertClean(markdown, privateValues);
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(captures, null, 2) + '\n');
    fs.writeFileSync(path.join(output, 'report.md'), markdown);
    console.log(captures.length + ' captures written to target/traffic-report');
  }
  settled.forEach((result, index) => {
    if (result.status === 'rejected') console.error('Failed ' + chosen[index] + ': ' + result.reason.stack);
  });
  if (settled.some(result => result.status === 'rejected')) process.exitCode = 1;
} finally {
  fs.rmSync(temp, {recursive: true, force: true, maxRetries: 10, retryDelay: 200});
}

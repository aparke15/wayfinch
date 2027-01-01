// SPDX-License-Identifier: MPL-2.0
// Run against an isolated, headless copy of the browser with only the
// blocking package on offer. No Windows desktop interaction is required.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import http from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {openPrivate, visitPrivate} from './test-private.mjs';
import {checkRedirects} from './test-redirects.mjs';
import {closeTab} from './test-startup.mjs';

const rules = [
  // Exercise startup with a real list close to the editor's 128 KiB limit.
  ...Array.from({length: 5000}, (_, i) => '||wf-' + i + '.invalid^$image'),
  '/banner.js$script', '/frame.html$subdocument', '/only-ping$ping', '/only-xhr$xmlhttprequest',
  '/wf-script.js|$script', '/wf-chain/end|$xmlhttprequest', '/wf-prefetch-deny',
  '/wf-deny$xmlhttprequest,domain=127.0.0.1', '/wf-ok$xmlhttprequest,domain=127.0.0.2',
  '/wf-start', '/wf-worker/', '/wf-socket', 'wayfinch-data', '|blob:',
].join('\n');
const pageHTML = '<!doctype html><link rel="icon" href="data:,">' +
    '<script src="/wf-script.js#fragment"></script><script src="/wf-control.js"></script>';

// Use a separate URL for each worker so a cached response or an unexpected
// request from a different worker cannot make the server check pass.
const workers = {
  dedicated: 'probe().then(value => postMessage(value))',
  shared: 'onconnect = event => probe().then(value => event.ports[0].postMessage(value))',
  service: 'onmessage = event => event.waitUntil(probe().then(value => event.ports[0].postMessage(value)))',
};

function workerScript(name) {
  return `async function read(path) {
    try { return await (await fetch(path + '?${name}')).text(); }
    catch { return 'failed'; }
  }
  function probe() { return Promise.all([read('/wf-ok'), read('/wf-deny')]); }
  ${workers[name]}`;
}

// Evaluated in the fixture page. A successful control request distinguishes a
// policy decision from a worker that cannot start or cannot reach loopback.
async function fromWorker(name) {
  const url = '/wf-worker/' + name + '.js';
  function receive(port, owner) {
    return new Promise((resolve, reject) => {
      port.onmessage = event => resolve(event.data);
      owner.onerror = () => reject(new Error(name + ' worker did not start'));
    });
  }
  if (name === 'dedicated') {
    const worker = new Worker(url);
    try { return await receive(worker, worker); } finally { worker.terminate(); }
  }
  if (name === 'shared') {
    const worker = new SharedWorker(url);
    try { return await receive(worker.port, worker); } finally { worker.port.close(); }
  }
  const registration = await navigator.serviceWorker.register(url);
  try {
    const worker = registration.installing || registration.waiting || registration.active;
    if (worker.state !== 'activated') {
      await new Promise((resolve, reject) => {
        worker.onstatechange = () => {
          if (worker.state === 'activated') resolve();
          if (worker.state === 'redundant') reject(new Error('Service worker installation failed'));
        };
      });
    }
    const channel = new MessageChannel();
    worker.postMessage('check', [channel.port2]);
    return await receive(channel.port1, worker);
  } finally {
    await registration.unregister();
  }
}

const names = Object.keys(workers);
const runWorkers = 'Promise.all(' + JSON.stringify(names) + '.map(' + fromWorker + '))';
const blank = '<!doctype html><link rel="icon" href="data:,">';

function fixture(hits, hold) {
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    res.setHeader('Cache-Control', 'no-store');
    function reply(type, text) {
      res.writeHead(200, {'Content-Type': type}).end(text);
    }
    const {pathname} = new URL(req.url, 'http://127.0.0.1');
    switch (pathname) {
      case '/wf-child':
        return reply('text/html', blank + '<script>' + runWorkers +
            '.then(result => parent.postMessage(result, "*"), e => parent.postMessage(String(e), "*"))</script>');
      case '/wf-cache':
        res.setHeader('Cache-Control', 'private, max-age=90');
        return reply('text/html', blank + '<script>window.visits = []; onpageshow = e => visits.push(e.persisted)</script>');
      case '/wf-away':
        return reply('text/html', blank + '<p>Away</p>');
      case '/wf-prefetch-allow':
      case '/wf-prefetch-deny':
        if (req.headers['sec-purpose'] !== 'prefetch') res.statusCode = 400;
        return res.end('fixture');
      case '/wf-opaque':
        res.setHeader('Content-Security-Policy', 'sandbox allow-scripts');
        return reply('text/html', pageHTML);
      case '/wf-start':
        return reply('text/html', pageHTML);
      case '/wf-control.js':
        return reply('text/javascript', 'window.control = true');
      case '/wf-script.js':
        return reply('text/javascript', 'window.matched = true');
      case '/wf-chain/one':
        return res.writeHead(302, {Location: '/wf-chain/two'}).end();
      case '/wf-chain/two':
        return res.writeHead(302, {Location: '/wf-chain/end#fragment'}).end();
      case '/wf-ok':
      case '/wf-deny':
      case '/wf-chain/end':
        return reply('text/plain', 'loaded');
      case '/wf-pending':
        return reply('text/html', '<link rel="icon" href="data:,"><script src="/wf-hold"></script>');
      case '/wf-hold':
        return hold(res);
      default: {
        const name = pathname.match(/^\/wf-worker\/(dedicated|shared|service)\.js$/)?.[1];
        if (name) return reply('text/javascript', workerScript(name));
        return res.writeHead(404).end();
      }
    }
  });
  server.on('upgrade', (req, socket) => {
    hits.push(req.url);
    // Receipt of the handshake proves the request passed. No socket service
    // or external connection is necessary.
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
  });
  return server;
}

async function checkPage(page, hits, blocked) {
  assert.deepEqual(await page.js('[!!window.control, !!window.matched]'), [true, !blocked]);
  const scripts = hits.filter(url => url.endsWith('.js')).sort();
  assert.deepEqual(scripts, blocked ? ['/wf-control.js'] : ['/wf-control.js', '/wf-script.js']);
  return await page.js('performance.getEntriesByType("navigation")[0].loadEventEnd');
}

// Measure in the page so these times exclude the DevTools round trip. A
// successful request includes the server's response. A block ends earlier.
async function measureFetch(page, mode, hits) {
  const blocked = mode === 'blocked';
  const path = blocked ? '/wf-deny' : '/wf-ok';
  hits.length = 0;
  const samples = await page.js(`(async () => {
    const times = [];
    for (let i = 0; i < 25; ++i) {
      const start = performance.now();
      const result = await fetch('${path}?' + i).then(r => r.text(), () => 'failed');
      times.push(performance.now() - start);
      if (result !== '${blocked ? 'failed' : 'loaded'}') throw new Error('Unexpected fetch result');
    }
    return times.sort((a, b) => a - b);
  })()`);
  assert.deepEqual(hits, blocked ? [] : samples.map((_, i) => path + '?' + i));
  console.log(mode + ' fetch p50/p95 ' + samples[12].toFixed(1) + '/' + samples[23].toFixed(1) + ' ms');
}

// Look up the tab the browser already navigated to on launch. Opening a new tab
// after DevTools connected would give the filter time to finish loading first.
async function startupTab(open, send, url) {
  for (let i = 0; i < 160; ++i) {
    const {targetInfos} = await send('Target.getTargets');
    const tab = targetInfos.find(t => t.type === 'page' && t.url === url);
    if (tab) return open(undefined, undefined, undefined, tab.targetId);
    await delay(50);
  }
  throw new Error('The browser did not open the requested page at startup');
}

// Count the actual checks, including a followed and a manual redirect.
// Never save a trace. Discard every event except the verdicts as it arrives.
async function checkDecisions(page, send, tracing, hits) {
  const decisions = [];
  function collect({value}) {
    for (const event of value) {
      if (event.name === 'Wayfinch.RequestChecked') decisions.push(event.args);
    }
  }
  hits.length = 0;
  tracing.on('Tracing.dataCollected', collect);
  try {
    await send('Tracing.start', {categories: '-*,disabled-by-default-network'});
    try {
      assert.deepEqual(await page.js(`(async () => {
        const first = await fetch('/wf-chain/one').then(r => r.type, () => 'failed');
        const second = await fetch('/wf-chain/one', {redirect: 'manual'});
        return [first, second.type];
      })()`), ['failed', 'opaqueredirect']);
    } finally {
      const [[complete]] = await Promise.all([
        once(tracing, 'Tracing.tracingComplete', {signal: AbortSignal.timeout(10000)}),
        send('Tracing.end'),
      ]);
      assert.ok(!complete.dataLossOccurred, 'A partial trace cannot prove the decision count');
    }
  } finally {
    tracing.off('Tracing.dataCollected', collect);
  }
  assert.deepEqual(hits, ['/wf-chain/one', '/wf-chain/two', '/wf-chain/one']);
  assert.deepEqual(decisions, [0, 0, 1, 0].map(decision => ({kind: 'xmlhttprequest', decision})),
      'Each attempted address must have exactly one verdict, and a manual redirect must stop at the first');
}

async function checkWorkers(page, open, peer, hits) {
  // Opposite rules on the two sites distinguish the frame's origin from the
  // top-level site. Repeat on the second site alone as a positive control.
  async function check(tab, expression, reversed, frame = []) {
    hits.length = 0;
    const loaded = reversed ? 'wf-deny' : 'wf-ok';
    const expected = names.flatMap(name => ['/wf-worker/' + name + '.js', '/' + loaded + '?' + name]);
    assert.deepEqual(await tab.js(expression),
        names.map(() => reversed ? ['failed', 'loaded'] : ['loaded', 'failed']));
    assert.deepEqual(hits.sort(), [...frame, ...expected].sort());
  }
  await check(page, runWorkers, false);
  await check(page, `new Promise(resolve => {
    const frame = document.createElement('iframe');
    frame.src = '${peer}/wf-child';
    window.addEventListener('message', function receive(event) {
      if (event.origin !== '${peer}' || event.source !== frame.contentWindow) return;
      window.removeEventListener('message', receive);
      frame.remove();
      resolve(event.data);
    });
    document.body.append(frame);
  })`, false, ['/wf-child']);
  await check(await open(peer + '/wf-start'), runWorkers, true);
}

async function checkPageLifecycle(open, base, hits) {
  const page = await open(base + '/wf-cache');
  await page.wait('window.visits?.length === 1');
  hits.length = 0;
  await page.call('Page.navigate', {url: base + '/wf-away'});
  await page.wait('location.pathname === "/wf-away" && document.readyState === "complete"');
  await page.js('history.back()');
  await page.wait('location.pathname === "/wf-cache" && window.visits?.length === 2');
  assert.deepEqual(await page.js('visits'), [false, true], 'Require a real back/forward cache restore');
  assert.deepEqual(await page.js(`Promise.all(['/wf-ok?back', '/wf-deny?back'].map(
      url => fetch(url).then(r => r.ok, () => false)))`), [true, false]);
  assert.deepEqual(hits, ['/wf-away', '/wf-ok?back']);

  hits.length = 0;
  assert.deepEqual(await page.js(`Promise.all(['/wf-prefetch-allow', '/wf-prefetch-deny'].map(
      href => new Promise(resolve => {
        const link = Object.assign(document.createElement('link'), {rel: 'prefetch', href});
        link.onload = () => resolve('loaded');
        link.onerror = () => resolve('failed');
        document.head.append(link);
      })))`), ['loaded', 'failed']);
  assert.deepEqual(hits, ['/wf-prefetch-allow']);
}

async function checkCoverage(page, open, base, hits) {
  hits.length = 0;
  assert.deepEqual(await page.js(`(async () => {
    const url = URL.createObjectURL(new Blob(['wayfinch-blob']));
    try {
      return [await (await fetch('data:text/plain,wayfinch-data')).text(), await (await fetch(url)).text()];
    } finally {
      URL.revokeObjectURL(url);
    }
  })()`), ['wayfinch-data', 'wayfinch-blob']);
  await page.js(`new Promise(resolve => {
    const ws = new WebSocket('ws://' + location.host + '/wf-socket');
    ws.onclose = () => resolve(true);
  })`);
  assert.deepEqual(hits, ['/wf-socket']);
  hits.length = 0;
  const opaque = await open(base + '/wf-opaque');
  assert.equal(await opaque.js('self.origin'), 'null');
  await checkPage(opaque, hits, false);
}

export async function checkBlocking(browser, settings, data) {
  const hits = [];
  const held = Promise.withResolvers();
  const servers = [fixture(hits, held.resolve), fixture(hits, held.resolve)];
  try {
    const [base, peer] = await Promise.all(servers.map(async (server, i) => {
      const host = '127.0.0.' + (i + 1);
      server.listen(0, host);
      await once(server, 'listening');
      return 'http://' + host + ':' + server.address().port;
    }));
    const url = base + '/wf-start';
    await browser(async (open, send, loaded) => {
      const ui = await settings(open, true);
      const before = await open(url);
      const off = await checkPage(before, hits, false);
      await measureFetch(before, 'off', hits);
      await closeTab(send, before);
      await ui.click('#blocking .install');
      assert.ok(!loaded('blocking'));
      await ui.js('rules.value = ' + JSON.stringify(rules) + '; rules.dispatchEvent(new Event("input"))');
      const start = performance.now();
      await ui.click('#blocking .enable');
      const enabled = performance.now() - start;
      hits.length = 0;
      const after = await open(url);
      const on = await checkPage(after, hits, true);
      assert.ok(loaded('blocking') && !loaded('recall'));
      console.log('Rules ' + rules.length + ' bytes, enable ' + enabled.toFixed(1) +
          ' ms, first page off/on ' + off.toFixed(1) + '/' + on.toFixed(1) + ' ms');
      await measureFetch(after, 'allowed', hits);
      await measureFetch(after, 'blocked', hits);
      const redirects = await checkRedirects(open, true);
      // Restore must not race the explicit startup URL with earlier fixtures.
      for (const tab of [after, redirects]) await closeTab(send, tab);
    }, false, data);

    hits.length = 0;
    const startup = url + '?restart';
    await browser(async (open, send, loaded, pid, tracing) => {
      const page = await startupTab(open, send, startup);
      assert.equal(hits[0], '/wf-start?restart');
      const restarted = await checkPage(page, hits, true);
      console.log('Restart page ' + restarted.toFixed(1) + ' ms, first script filtered');
      await checkDecisions(page, send, tracing, hits);
      await checkPageLifecycle(open, base, hits);
      await checkWorkers(page, open, peer, hits);
      await checkCoverage(page, open, base, hits);

      const privateTab = await openPrivate(open, send, page);
      try {
        hits.length = 0;
        await checkPage(await visitPrivate(privateTab, url), hits, false);
        await checkRedirects(url => visitPrivate(privateTab, url), false);
      } finally {
        await closeTab(send, privateTab);
      }
      // Keep an existing loader alive across Disable. Its next redirect must
      // pass even though the request began while the rule was active.
      const ui = await settings(open, true);
      hits.length = 0;
      const navigating = open(base + '/wf-pending');
      const response = await Promise.race([held.promise, navigating.then(() => {
        throw new Error('The delayed request never reached the server');
      })]);
      try {
        await ui.click('#blocking .disable');
      } finally {
        response.writeHead(302, {Location: '/wf-script.js'}).end();
      }
      const pending = await navigating;
      assert.equal(await pending.js('!!window.matched'), true);
      assert.deepEqual(hits, ['/wf-pending', '/wf-hold', '/wf-script.js']);
      assert.ok(!loaded('blocking'));
      await checkRedirects(open, false);
      console.log('Redirects, frames, workers, unsupported requests, opaque origins and disable passed');
    }, false, data, [startup]);
  } finally {
    for (const server of servers) {
      server.close();
      server.closeAllConnections();
    }
  }
}

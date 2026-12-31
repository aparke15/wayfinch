// SPDX-License-Identifier: MPL-2.0
// Observe startup without the suite's usual networking suppression. The
// browser still has blocked DNS, a disposable profile and a rejecting proxy.
// No external connection is needed. Never print request bodies or full URLs.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';

const updater = 'go-updater.brave.com';
const safeBrowsing = 'safebrowsing.brave.com';
const expected = {
  afalakplffnnnlkncjhbmahjfjhmlkal: 'Brave Local Data Updater',
  cemdlagocoimleflkfkjoihojfainiho: 'Query Filter',
  gcihkgpdnahakeljfpglfbajnkhnbpdo: 'Brave Malicious Extension List',
  gkboaolpopklhgplhaaiboijnklogmbc: 'Brave Ad Block List Catalog',
  hfnkpimlhhgieaddgfemjhofmfblmnib: 'CRLSet',
  khaoiebndkojlmppeemjhbpbandiljpe: 'File Type Policies',
  mfddibmblmbccpadfndgakiopmmhebop: 'Brave Ad Block Resources Library',
  nlpaeekllejnmhoonlpcefpfnpbajbpe: 'Brave User Agent Exceptions',
};

// NetLog sees the endpoint even if a request never reaches the proxy.
// Match by event name, since Chromium renumbers event types between builds.
function checkRequests(log, expectThreatLists) {
  const {constants, events} = JSON.parse(fs.readFileSync(log, 'utf8'));
  const start = constants.logEventTypes.URL_REQUEST_START_JOB;
  assert.equal(typeof start, 'number');
  let updates = 0;
  let threatLists = 0;
  for (const {type, params} of events) {
    if (type !== start || !/^(https?|wss?):/i.test(params?.url)) continue;
    const url = new URL(params.url);
    if (url.origin === 'https://' + safeBrowsing && url.pathname === '/v4/threatListUpdates:fetch' &&
        params.method === 'GET') {
      ++threatLists;
      continue;
    }
    assert.ok(url.origin === 'https://' + updater && url.pathname === '/extensions' &&
        params.method === 'POST', 'Review unexpected startup request to ' + url.hostname);
    ++updates;
  }
  assert.ok(updates > 0, 'The test must observe actual component checks');
  if (expectThreatLists) assert.ok(threatLists > 0, 'Missing Safe Browsing list update check');
}

// The default NetLog omits request contents. Read only updater component
// IDs from the development build's diagnostic stream, discarding each line.
function observe(stream, ids) {
  const reader = createInterface({input: stream});
  reader.on('line', line => {
    if (line.includes('Sending Omaha request: ')) {
      for (const [, id] of line.matchAll(/"appid"\s*:\s*"([a-p]{32})"/g)) ids.add(id);
    }
  });
  return once(reader, 'close');
}

export async function checkNetwork(browser, temp, {extended = false} = {}) {
  const regular = path.join(temp, 'network-profile');
  const incognito = path.join(temp, 'network-private-profile');
  assert.ok(!fs.existsSync(regular) && !fs.existsSync(incognito), 'The network check needs fresh profiles');
  const hosts = new Set();
  const reject = http.createServer((req, res) => {
    hosts.add(req.headers.host);
    res.writeHead(502, {Connection: 'close'});
    res.end();
  });
  reject.on('connect', (req, socket) => {
    hosts.add(req.headers.host);
    socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
  });
  reject.listen(0, '127.0.0.1');
  await once(reject, 'listening');
  try {
    // Failed downloads stay missing, so the same checks should run again.
    for (const [launch, data] of [
      ['first', regular], ['restart', regular],
      ['private', incognito], ['private-restart', incognito],
    ]) {
      hosts.clear();
      const ids = new Set();
      // On this engine the first list update normally starts after a
      // randomized delay of one to five minutes. Allow it on every run.
      const expectThreatLists = extended && launch === 'first';
      const log = path.join(temp, launch + '-netlog.json');
      let closed;
      const probe = {
        flags: [
          '--proxy-server=http://127.0.0.1:' + reject.address().port, '--proxy-bypass-list=<-loopback>',
          '--log-net-log=' + log, '--enable-logging=stderr', '--vmodule=request_sender=2',
        ],
        observe(stream) { closed = observe(stream, ids); },
      };
      await browser(async (open, send, loaded) => {
        const page = await open();
        await page.wait(data === incognito ?
            'document.querySelector("h1")?.textContent === "Private window"' :
            'document.documentElement.hasAttribute("data-ready")');
        await delay(extended ? 75000 : 5000);
        if (expectThreatLists) {
          const deadline = Date.now() + 245000;
          while (!hosts.has(safeBrowsing + ':443') && Date.now() < deadline) await delay(500);
        }
        assert.ok(!loaded('blocking') && !loaded('recall'));
        // Components can open a regular window. Keep private startup isolated.
        if (data === incognito) return;
        const components = await open('chrome://components/');
        await components.wait('!!document.querySelector(".button-check-update")');
        const installed = await components.js("(async () => (await (await import('chrome://resources/js/cr.js'))" +
            ".sendWithPromise('requestComponentsData')).components.map(item => item.id))()");
        assert.ok(!installed.includes('aoojcmojmmcbpfgoecoadbdpnagfchel'), 'Unexpected new-tab image service');
        for (const [id, name] of Object.entries(expected)) assert.ok(installed.includes(id), name);
      }, false, data, data === incognito ? ['--incognito'] : [], probe);
      await closed;
      checkRequests(log, expectThreatLists);
      fs.unlinkSync(log);
      assert.ok(hosts.has(updater + ':443'), 'No component updater connection');
      for (const host of hosts) {
        assert.ok(host === updater + ':443' || host === safeBrowsing + ':443', 'Unexpected connection to ' + host);
      }
      assert.deepEqual([...ids].sort(), Object.keys(expected).sort(),
          'Review startup component IDs on ' + launch + '. Expected ' + Object.values(expected).join(', '));
    }
  } finally {
    reject.close();
    reject.closeAllConnections();
  }
  console.log('Regular and private startup and restart used only expected update endpoints');
}

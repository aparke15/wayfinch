// SPDX-License-Identifier: MPL-2.0
// Redirect, subframe and beacon checks for the request hook. The profile under test
// must use exactly these filters whenever `blocked` is true:
//   /banner.js$script
//   /frame.html$subdocument
//   /only-ping$ping
//   /only-xhr$xmlhttprequest
import assert from 'node:assert/strict';
import {once} from 'node:events';
import http from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';

// Filters match anywhere in an address, so no redirecting path may contain a
// filtered name. The queries only tell requests for the same file apart.
const redirects = {
  '/hop/1': [302, '/hop/2'],
  '/hop/2': [302, '/banner.js?hops'],
  '/to/control': [302, '/control.js'],
  '/to/frame': [302, '/frame.html?redirected'],
  '/to/plain': [302, '/plain.html'],
  '/to/manual': [302, '/banner.js?manual'],
  '/to/fetch': [302, '/banner.js?fetch'],
  '/to/post': [307, '/echo'],
};
const body = 'saffron & 7 = \u00fc';

// Everything but the fetches holds back the load event, which open() awaits.
const html = `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">
<script>
window.seen = []; // Also filled in by the frames.
const get = (url, options) => fetch(url, options)
    .then(async r => [r.type, r.status, await r.text()], String);
// Each filtered path is requested both ways, so a wrong type fails twice. The
// address that should be blocked goes first.
navigator.sendBeacon('/only-ping?beacon');
navigator.sendBeacon('/only-xhr?beacon');
Object.assign(document.createElement('a'),
    {href: '#', ping: '/only-ping?link /only-xhr?link'}).click();
Promise.all([
  get('/to/manual', {redirect: 'manual'}),
  get('/to/fetch'),
  get('/to/post', {method: 'POST', body: ${JSON.stringify(body)}}),
  get('/only-xhr?fetch'),
  get('/only-ping?fetch'),
]).then(all => { window.fetched = all; });
</script>
<script src="/hop/1" onerror="seen.push('hops failed')"></script>
<script src="/to/control" onerror="seen.push('control failed')"></script>
<iframe src="/frame.html?direct"></iframe>
<iframe src="/to/frame"></iframe>
<iframe src="/to/plain"></iframe>`;

export async function checkRedirects(open, blocked, context) {
  const log = new Set();
  const server = http.createServer(async (req, res) => {
    let sent = '';
    req.setEncoding('utf8');
    for await (const chunk of req) sent += chunk;
    log.add([req.method, req.url, sent].join(' ').trim());
    res.setHeader('Cache-Control', 'no-store');
    if (redirects[req.url]) {
      const [status, location] = redirects[req.url];
      res.writeHead(status, {Location: location}).end();
      return;
    }
    const {pathname} = new URL(req.url, 'http://127.0.0.1');
    const [type, text] = {
      '/': ['text/html', html],
      '/banner.js': ['text/javascript', 'seen.push("banner");'],
      '/control.js': ['text/javascript', 'seen.push("control");'],
      '/frame.html': ['text/html', '<script>parent.seen.push(location.search)</script>'],
      '/plain.html': ['text/html', '<script>parent.seen.push("plain")</script>'],
      '/echo': ['text/plain', sent],
      '/only-ping': ['text/plain', 'ping'],
      '/only-xhr': ['text/plain', 'xhr'],
    }[pathname] ?? [];
    if (!type) res.statusCode = 404;
    else res.setHeader('Content-Type', type + '; charset=utf-8');
    res.end(text);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const page = await open('http://127.0.0.1:' + server.address().port + '/', context);
    await page.wait('!!window.fetched');
    const expected = [
      'GET /',
      'GET /hop/1',
      'GET /hop/2',
      'GET /to/control',
      'GET /control.js',
      'GET /to/frame',
      'GET /to/plain',
      'GET /plain.html',
      'GET /to/manual', // Its target must stay untouched in both modes.
      'GET /to/fetch',
      'GET /banner.js?fetch', // The filter covers scripts only.
      'POST /to/post ' + body,
      'POST /echo ' + body,
      'POST /only-xhr?beacon',
      'POST /only-xhr?link PING',
      'GET /only-ping?fetch',
      ...(blocked ? [] : ['GET /banner.js?hops', 'GET /frame.html?direct',
          'GET /frame.html?redirected', 'POST /only-ping?beacon',
          'POST /only-ping?link PING', 'GET /only-xhr?fetch']),
    ].sort();
    // The page cannot see when a beacon arrives. Wait for the expected ones,
    // then leave time for any that should have been blocked.
    for (let i = 0; i < 100 && !expected.every(line => log.has(line)); i++) await delay(50);
    await delay(250);
    const requests = [...log].filter(line => line !== 'GET /favicon.ico').sort();
    assert.deepEqual(requests, expected, 'Requests that reached the server');
    assert.deepEqual((await page.js('seen')).sort(), (blocked
        ? ['control', 'hops failed', 'plain']
        : ['?direct', '?redirected', 'banner', 'control', 'plain']).sort(),
        'Scripts and frames that ran');
    assert.deepEqual(await page.js('window.fetched'), [
      ['opaqueredirect', 0, ''],
      ['basic', 200, 'seen.push("banner");'],
      ['basic', 200, body],
      blocked ? 'TypeError: Failed to fetch' : ['basic', 200, 'xhr'],
      ['basic', 200, 'ping'],
    ], 'Fetch results: manual, followed, POST through 307, $xmlhttprequest, $ping');
    return page;
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

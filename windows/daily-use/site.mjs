// SPDX-License-Identifier: MPL-2.0
// The local site behind the daily-use pack. It listens only on 127.0.0.1.
// Browsers resolve *.localhost to loopback without DNS and treat it as secure,
// so these three names are separate sites with no certificate or hosts file.
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {accounts, clip, pattern, pdf, sha256} from './fixtures.mjs';

const hosts = ['garden', 'accounts', 'market'];
const types = {html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript',
  mp4: 'video/mp4', webm: 'video/webm'};
const large = pattern(4 * 1024 * 1024);
const html = body => '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/style.css">' + body;

async function body(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function cookies(req) {
  return Object.fromEntries((req.headers.cookie ?? '').split('; ').filter(Boolean).map(pair => {
    const [name, ...value] = pair.split('=');
    return [name, value.join('=')];
  }));
}

// Enough of multipart/form-data to name and hash each uploaded file.
function parts(req, data) {
  const boundary = Buffer.from('--' + /boundary=(.+)$/.exec(req.headers['content-type'])?.[1]);
  const files = [];
  for (let from = data.indexOf(boundary), next; (next = data.indexOf(boundary, from + 1)) > 0; from = next) {
    const split = data.indexOf('\r\n\r\n', from);
    const header = data.subarray(from, split).toString();
    const name = /filename="([^"]*)"/.exec(header)?.[1];
    if (!name) continue;
    const content = data.subarray(split + 4, next - 2);
    files.push({name, size: content.length, sha256: sha256(content)});
  }
  return files;
}

// Serve bytes with range support. `limit` drops the connection after that
// many bytes, and `pace` spreads the rest out so a download can be paused.
async function serve(req, res, bytes, {type, name, limit = Infinity, pace = 0} = {}) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Number(range[2]) + 1 : bytes.length;
  res.writeHead(range ? 206 : 200, {
    'Content-Type': type, 'Content-Length': end - start, 'Accept-Ranges': 'bytes', ETag: '"daily-use"',
    ...(range ? {'Content-Range': `bytes ${start}-${end - 1}/${bytes.length}`} : {}),
    ...(name ? {'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name)} : {}),
  });
  if (!pace && limit === Infinity) return res.end(bytes.subarray(start, end));
  for (let at = start; at < end && !res.destroyed; at += 65536) {
    if (at - start >= limit) {
      await delay(200); // Let the earlier bytes arrive before the failure.
      return res.destroy();
    }
    res.write(bytes.subarray(at, Math.min(end, at + 65536)));
    if (pace) await delay(pace);
  }
  res.end();
}

export async function createSite(port = 0) {
  const sessions = new Map();
  const requests = [];
  const interrupted = new Set();
  const server = http.createServer((req, res) => {
    handle(req, res).catch(error => {
      if (!res.headersSent) res.writeHead(500);
      res.end(String(error.message));
    });
  });

  async function handle(req, res) {
    const url = new URL(req.url, 'http://' + req.headers.host);
    const host = url.hostname.replace(/\.localhost$/, '');
    const jar = cookies(req);
    requests.push({host, method: req.method, path: url.pathname, query: url.search, cookies: jar,
      range: req.headers.range});
    res.setHeader('Cache-Control', 'no-store');
    const json = (value, status = 200) => {
      res.writeHead(status, {'Content-Type': 'application/json'});
      res.end(JSON.stringify(value));
    };
    const page = (content, status = 200) => {
      res.writeHead(status, {'Content-Type': types.html});
      res.end(html(content));
    };
    const redirect = to => {
      res.writeHead(303, {Location: to});
      res.end();
    };
    const session = sessions.get(jar['session_' + host]);
    const begin = email => {
      const id = randomUUID();
      sessions.set(id, email);
      res.setHeader('Set-Cookie', `session_${host}=${id}; HttpOnly; SameSite=Lax; Path=/`);
    };
    const notes = Buffer.from('Notes from a fictional garden.\n');

    switch (url.pathname) {
      // Downloads
      case '/file/notes.txt':
        return serve(req, res, notes, {type: 'text/plain', name: 'notes.txt'});
      case '/file/unicode':
        return serve(req, res, notes, {type: 'text/plain', name: 'données ☀ 日本.txt'});
      case '/file/unsafe-name':
        return serve(req, res, notes, {type: 'text/plain', name: '..\\..\\CON:notes?.txt'});
      case '/file/script':
        return serve(req, res, Buffer.from('rem This file does nothing.\r\n'),
            {type: 'application/octet-stream', name: 'does-nothing.bat'});
      case '/file/large.bin':
        return serve(req, res, large, {type: 'application/octet-stream', name: 'large.bin'});
      case '/file/slow.bin':
        return serve(req, res, large, {type: 'application/octet-stream', name: 'slow.bin', pace: 150});
      case '/file/cut.bin':
        return serve(req, res, large, {type: 'application/octet-stream', name: 'cut.bin', limit: 262144});
      case '/file/resume.bin': {
        // Fail once for each browser, then let it continue where it stopped.
        const key = url.search;
        const first = !interrupted.has(key);
        interrupted.add(key);
        return serve(req, res, large, {type: 'application/octet-stream', name: 'resume.bin',
          limit: first ? 262144 : Infinity});
      }
      case '/file/missing.txt':
        res.writeHead(404, {'Content-Disposition': 'attachment; filename=missing.txt'});
        return res.end('Not found');
      case '/file/forbidden.txt':
        res.writeHead(403, {'Content-Disposition': 'attachment; filename=forbidden.txt'});
        return res.end('Forbidden');

      // Uploads
      case '/upload':
        return json({files: parts(req, await body(req))});
      case '/upload/refuse':
        await body(req);
        return json({error: 'Too large'}, 413);
      case '/upload/cut':
        await once(req, 'data');
        return req.socket.destroy();

      // Documents
      case '/notes.pdf':
        return serve(req, res, pdf(), {type: 'application/pdf'});
      case '/notes-attachment.pdf':
        return serve(req, res, pdf(), {type: 'application/pdf', name: 'garden-notes.pdf'});
      case '/broken.pdf':
        return serve(req, res, Buffer.from('%PDF-1.7\nThis is not a document.'), {type: 'application/pdf'});

      // Media
      case '/clip.mp4':
      case '/clip.webm': {
        const extension = url.pathname.split('.')[1];
        return serve(req, res, clip(extension), {type: types[extension]});
      }
      case '/clip-cut.webm':
        return serve(req, res, pattern(2000), {type: types.webm});
      case '/captions.vtt':
        res.writeHead(200, {'Content-Type': 'text/vtt'});
        return res.end('WEBVTT\n\n00:00.000 --> 00:06.000\nA test pattern and a steady tone.\n');

      // Cookies
      case '/cookies/set':
        res.setHeader('Set-Cookie', [
          'visit=session; Path=/', 'kept=persistent; Path=/; Max-Age=86400', 'hidden=http; Path=/; HttpOnly',
          'strict=only; Path=/; SameSite=Strict', 'none=cross; Path=/; SameSite=None; Secure',
          'brief=gone; Path=/; Max-Age=1',
        ]);
        return json({set: true});
      case '/cookies/read':
        return json(jar);
      case '/cookies/clear':
        res.setHeader('Set-Cookie', ['visit', 'kept', 'hidden', 'strict', 'none', 'brief']
            .map(name => name + '=; Path=/; Max-Age=0'));
        return json({cleared: true});
      case '/cookies/embedded':
        // Runs inside another site's page and tells it what the browser allowed.
        res.setHeader('Set-Cookie', 'embedded=yes; Path=/; SameSite=None; Secure');
        return page(`<script>fetch('/cookies/read').then(r => r.json()).then(jar =>
          parent.postMessage({embedded: jar.embedded === 'yes', first: 'none' in jar}, '*'))</script>`);

      // Sign-in. The accounts host stands in for a separate identity provider.
      case '/session':
        return json({account: session ?? null});
      case '/signin': {
        const form = new URLSearchParams((await body(req)).toString());
        const match = accounts.find(item => item.email === form.get('email') && item.password === form.get('password'));
        if (!match) return page('<h1>Sign-in failed</h1><p id="result">Wrong email or password</p>', 401);
        begin(match.email);
        return redirect(host === 'accounts' ? '/authorize' + url.search : '/signin.html');
      }
      case '/signout':
        sessions.delete(jar['session_' + host]);
        res.setHeader('Set-Cookie', `session_${host}=; Path=/; Max-Age=0`);
        return redirect('/signin.html');
      case '/authorize': {
        const back = `http://garden.localhost:${server.address().port}/callback`;
        const state = encodeURIComponent(url.searchParams.get('state') ?? '');
        if (url.searchParams.has('cancel')) return redirect(back + '?error=cancelled&state=' + state);
        if (url.searchParams.has('approve') && session) {
          const code = randomUUID();
          sessions.set(code, session);
          return redirect(back + '?code=' + code + '&state=' + state);
        }
        if (session && !url.searchParams.has('switch')) {
          return page(`<h1>Continue to Garden?</h1><p id="account">${session}</p>
            <p><a id="approve" href="/authorize?approve&state=${state}">Continue</a>
            <a id="cancel" href="/authorize?cancel&state=${state}">Cancel</a>
            <a id="other" href="/authorize?switch&state=${state}">Use another account</a>`);
        }
        return page(`<h1>Garden accounts</h1><form method="post" action="/signin?state=${state}">
          <label>Email <input id="email" name="email" autocomplete="username"></label>
          <label>Password <input id="password" name="password" type="password" autocomplete="current-password"></label>
          <button id="submit">Sign in</button></form><p><a id="cancel" href="/authorize?cancel&state=${state}">Cancel</a>`);
      }
      case '/callback': {
        const email = sessions.get(url.searchParams.get('code'));
        sessions.delete(url.searchParams.get('code'));
        if (email) begin(email);
        // A popup reports to the page that opened it. A redirect continues.
        return page(`<p id="result">${email ? 'Signed in' : 'Sign-in cancelled'}</p><script>
          if (opener) { opener.postMessage({signIn: ${JSON.stringify(email ?? null)}}, location.origin); close(); }
          else location.replace('/signin.html${email ? '' : '?cancelled'}');</script>`);
      }

      // Tabs
      case '/closed-by-server':
        return req.socket.destroy();
      case '/redirect':
        return redirect('/tabs.html?redirected');
    }
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (/^[a-z]+\.(html|css|js)$/.test(name)) {
      const file = new URL('./pages/' + name, import.meta.url);
      if (fs.existsSync(file)) {
        res.writeHead(200, {'Content-Type': types[name.split('.')[1]]});
        return res.end(fs.readFileSync(file));
      }
    }
    page('<h1>Page not found</h1><p id="result">404 from the fixture site</p>', 404);
  }

  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const origins = Object.fromEntries(hosts.map(name =>
      [name, `http://${name}.localhost:${server.address().port}`]));
  return {
    ...origins, requests, port: server.address().port,
    async close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

// SPDX-License-Identifier: MPL-2.0
// Run with node --test windows/daily-use/pack.test.mjs
// Checks the fixtures and the local site without a browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {test} from 'node:test';
import {cases} from './cases.mjs';
import {accounts, bookmarkFile, bookmarks, clip, missingBookmarks, passwordFile, pattern, pdf,
  readBookmarkFile, sha256} from './fixtures.mjs';
import {createSite} from './site.mjs';

const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');

// Node's fetch does not resolve *.localhost everywhere, so name the host.
async function withSite(check) {
  const site = await createSite();
  try {
    await check((path, options = {}) => fetch('http://127.0.0.1:' + site.port + path, {redirect: 'manual', ...options}), site);
  } finally {
    await site.close();
  }
}

test('the guide lists exactly the automated cases, and every ID is unique', () => {
  const ids = cases.map(item => item.id);
  assert.equal(new Set(ids).size, ids.length);
  const guide = read('../../docs/daily-use-tests.md');
  const automated = guide.split('## Automated cases')[1].split('\n## ')[0];
  assert.deepEqual([...automated.matchAll(/^\| ([A-Z]+-\d+) \|/gm)].map(match => match[1]).sort(), [...ids].sort());
  const all = [...guide.matchAll(/^\| ([A-Z]+-[MH]?\d+) \|/gm)].map(match => match[1]);
  assert.equal(new Set(all).size, all.length, 'The guide repeats an ID');
});

test('the index links every page and shows the synthetic accounts', () => {
  const index = read('./pages/index.html');
  for (const file of fs.readdirSync(new URL('./pages/', import.meta.url))) {
    if (file.endsWith('.html') && file !== 'index.html') assert.ok(index.includes('href="/' + file + '"'), file);
  }
  for (const {email, password} of accounts) {
    assert.ok(index.includes(email) && index.includes(password));
    assert.match(email, /\.example$/);
    assert.ok(passwordFile().includes(email + ',' + password));
  }
});

test('bookmarks survive the exchange format, and changes are noticed', () => {
  const found = readBookmarkFile(bookmarkFile());
  assert.equal(found.length, bookmarks.length);
  assert.deepEqual(missingBookmarks(found), []);
  const moved = found.map(item => ({...item, folder: item.folder.replace('/Weather', '')}));
  assert.deepEqual(missingBookmarks(moved).map(item => item.title), ['Rainfall log']);
  assert.deepEqual(missingBookmarks(found.slice(1)).map(item => item.title), ['Seed calendar']);
});

test('the PDF has correct offsets and the clips are the expected formats', () => {
  const file = pdf().toString('latin1');
  const table = Number(/startxref\n(\d+)/.exec(file)[1]);
  assert.equal(file.slice(table, table + 4), 'xref');
  const offsets = [...file.slice(table).matchAll(/^(\d{10}) 00000 n/gm)].map(match => Number(match[1]));
  offsets.forEach((offset, i) => assert.ok(file.startsWith(`${i + 1} 0 obj`, offset)));
  assert.equal(clip('mp4').toString('latin1', 4, 8), 'ftyp');
  assert.equal(clip('webm').readUInt32BE(0), 0x1a45dfa3);
});

test('downloads can resume, and failures are real', () => withSite(async get => {
  const whole = pattern(4 * 1024 * 1024);
  const rest = await get('/file/large.bin', {headers: {Range: 'bytes=1000-'}});
  assert.equal(rest.status, 206);
  assert.equal(sha256(Buffer.from(await rest.arrayBuffer())), sha256(whole.subarray(1000)));
  await assert.rejects(get('/file/cut.bin').then(reply => reply.arrayBuffer()));
  await assert.rejects(get('/file/resume.bin?one').then(reply => reply.arrayBuffer()));
  assert.equal((await (await get('/file/resume.bin?one')).arrayBuffer()).byteLength, whole.length);
  assert.equal((await get('/file/missing.txt')).status, 404);
  assert.equal((await get('/file/forbidden.txt')).status, 403);
}));

test('uploads are named, sized and hashed, and can be refused or dropped', () => withSite(async get => {
  const form = () => {
    const body = new FormData();
    body.append('file', new Blob([pattern(3000)]), 'one.bin');
    body.append('file', new Blob([]), 'données.txt');
    return {method: 'POST', body};
  };
  assert.deepEqual((await (await get('/upload', form())).json()).files, [
    {name: 'one.bin', size: 3000, sha256: sha256(pattern(3000))}, {name: 'données.txt', size: 0, sha256: sha256('')},
  ]);
  assert.equal((await get('/upload/refuse', form())).status, 413);
  await assert.rejects(get('/upload/cut', form()));
}));

test('accounts sign in, sign out and reject a wrong password', () => withSite(async get => {
  const signIn = ({email, password}) => get('/signin', {method: 'POST', body: new URLSearchParams({email, password})});
  assert.equal((await signIn({...accounts[0], password: 'wrong'})).status, 401);
  for (const person of accounts) {
    const cookie = (await signIn(person)).headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/);
    const headers = {Cookie: cookie.split(';')[0]};
    assert.equal((await (await get('/session', {headers})).json()).account, person.email);
    await get('/signout', {headers});
    assert.equal((await (await get('/session', {headers})).json()).account, null);
  }
}));

test('the site serves only its own pages', () => withSite(async get => {
  assert.equal((await get('/')).status, 200);
  for (const path of ['/run.mjs', '/%2e%2e/run.mjs', '/..%2frun.mjs', '/media/clip.mp4']) {
    assert.equal((await get(path)).status, 404, path);
  }
}));

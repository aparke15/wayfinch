// SPDX-License-Identifier: MPL-2.0
// Recording boundary checks. See docs/recording-boundaries.md.
//   node windows/test-recording.mjs <kit>/browser pages|active|idle [case]
import assert from 'node:assert/strict';
import {once} from 'node:events';
import http from 'node:http';
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';
import {openPrivate, visitPrivate} from './test-private.mjs';
import {launch, stage, stopFromMenu} from './test-recording-browser.mjs';
import {checkExtractor} from './test-recording-extract.mjs';

const [, , source, mode, only] = process.argv;
assert.ok(source && ['pages', 'active', 'idle'].includes(mode),
    'Pass the staged browser directory, then pages, active or idle');

// Long enough for five seconds, the one-second timer and a slow read.
const dwell = 7500;
const routes = new Map([['/blank', '<title>Blank</title>']]);
const server = http.createServer((req, res) => {
  const body = routes.get(new URL(req.url, 'http://x').pathname);
  res.writeHead(body === undefined ? 404 : 200,
      {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
  res.end('<!doctype html><link rel=icon href="data:,">' + (body ?? ''));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const site = 'http://127.0.0.1:' + server.address().port;
const kit = stage(source);

function add(route, body) {
  routes.set(route, body);
  return site + route;
}

async function features(browser, newWindow) {
  const ui = await browser.open('chrome://wayfinch/', undefined, newWindow);
  await ui.wait('typeof busy !== "undefined" && !busy');
  return ui;
}

async function approve(ui) {
  await ui.click('#review');
  assert.equal(await ui.js('agree.checked'), false, 'Every review starts without approval');
  await ui.js('find("#excluded").value = "127.0.0.1/excluded"; ' +
      'find("#excluded").dispatchEvent(new Event("input"))');
  await ui.click('#agree');
  await ui.click('#start');
  assert.ok(await ui.js('recording === true && captureError.hidden'), await ui.js('captureError.textContent'));
}

async function search(ui, text) {
  await ui.activate();
  await ui.wait('!document.hidden && !busy');
  await ui.js('query.value = ' + JSON.stringify(text));
  await ui.click('#search button');
  const hits = await ui.js(`[...results.children].map(item => ({
    url: item.querySelector('small').textContent, text: item.querySelector('p').textContent}))`);
  const status = await ui.js('find("#search-status").textContent + searchError.textContent');
  assert.ok(hits.length || /^No (matching pages|index)/.test(status), 'Search failed: ' + status);
  return hits;
}

async function requireActive(desktop) {
  const idle = await desktop.ask('idle');
  assert.ok(idle < 100, 'INCONCLUSIVE: no input for ' + Math.round(idle) +
      ' seconds. Use the PC normally during the active run.');
}

// Every case returns the pages it opened. `refused` markers must not be in the
// index. `recorded` markers must be. A case with refusals pairs them with a
// control that differs only in the boundary being tested.
function cases(browser, ui) {
  const {open, send, desktop, pid} = browser;
  const page = (name, extra = '') => add('/' + name, `<p>${name}</p>${extra}`);
  const show = async (name, extra, context) => {
    const tab = await open(page(name, extra), context);
    await tab.activate();
    await delay(dwell);
    return tab;
  };
  // Upper bound on one stretch in the foreground, including the round trips.
  async function briefly(work, limit = 4900) {
    const from = performance.now();
    await work();
    await ui.activate();
    const spent = performance.now() - from;
    assert.ok(spent < limit, 'INCONCLUSIVE: the page stayed in front for ' + Math.round(spent) + ' ms');
  }
  // Leave at several points around the read. Either page may be recorded, but
  // text must stay with the address that showed it.
  async function races(first) {
    let recorded = 0;
    for (let ms = first; ms < first + 3000; ms += 600) {
      const landed = page('qrace' + ms + 'after');
      const tab = await open(page('qrace' + ms + 'before',
          `<script>setTimeout(() => location.replace(${JSON.stringify(landed)}), ${ms})</script>`));
      await tab.activate();
      await delay(ms + 400);
      await tab.wait('location.pathname.endsWith("after")');
      await tab.close();
      for (const hit of await search(ui, 'qrace' + ms + 'before')) {
        assert.equal(new URL(hit.url).pathname, '/qrace' + ms + 'before');
        ++recorded;
      }
      assert.deepEqual(await search(ui, 'qrace' + ms + 'after'), [], 'The next page inherited the wait');
    }
    assert.ok(recorded > 0, 'INCONCLUSIVE: every departure came before the read');
    return {};
  }
  const until = async (from, ms) => delay(Math.max(0, from + ms - performance.now()));

  return {
    async 'five seconds are required'() {
      await briefly(async () => {
        await open(page('qbrief'));
        await delay(3800);
      });
      await show('qlong');
      return {refused: ['qbrief'], recorded: ['qlong']};
    },

    async 'tab changes restart the wait'() {
      let tab;
      await briefly(async () => {
        tab = await open(page('qtabs'));
        await delay(3000);
      });
      for (let i = 0; i < 2; ++i) {
        await delay(500);
        await briefly(async () => {
          await tab.activate();
          await delay(3800);
        });
      }
      const refused = await search(ui, 'qtabs');
      assert.deepEqual(refused, [], 'Three short visits added up to a recording');
      await tab.activate();
      await delay(dwell);
      return {recorded: ['qtabs']};
    },

    async 'window changes restart the wait'() {
      const tab = await open(page('qwindow'), undefined, true);
      await delay(3000);
      const other = await features(browser, true);
      // The first window is still on screen but is no longer the active one.
      await delay(dwell);
      assert.deepEqual(await search(other, 'qwindow'), [], 'An inactive window was recorded');
      await other.close();
      await tab.activate();
      await delay(dwell);
      return {recorded: ['qwindow']};
    },

    async 'popup windows are not normal windows'() {
      const target = page('qpopup');
      const opener = await open(page('qopener'));
      const {result} = await opener.call('Runtime.evaluate', {userGesture: true, returnByValue: true,
        expression: `!!window.open(${JSON.stringify(target)}, '', 'popup,width=500,height=400')`});
      assert.equal(result.value, true, 'The popup did not open');
      await delay(dwell);
      assert.deepEqual(await search(ui, 'qpopup'), [], 'A popup was recorded');
      const {targetInfos} = await send('Target.getTargets');
      await send('Target.closeTarget', {targetId: targetInfos.find(t => t.url === target).targetId});
      // The same address in an ordinary tab is the control.
      await show('qpopup');
      return {recorded: ['qpopup']};
    },

    async 'a lock signal restarts the wait'() {
      const tab = await open(page('qlock'));
      await tab.activate();
      for (let i = 0; i < 4; ++i) {
        await delay(2800);
        assert.ok(await desktop.ask('lock') > 0, 'No browser window accepted the signal');
        await desktop.ask('unlock');
      }
      assert.deepEqual(await search(ui, 'qlock'), [], 'Lock signals did not restart the wait');
      await tab.activate();
      await delay(dwell);
      return {recorded: ['qlock']};
    },

    async 'suspended time is not foreground time'() {
      // Stands in for sleep. The page gets under 5 seconds of running time.
      const tab = await open(page('qfreeze'));
      await tab.activate();
      await briefly(async () => {
        await delay(1500);
        const frozen = await desktop.ask('freeze 6000');
        assert.ok(frozen >= 6000);
        await delay(1800);
      }, 6000 + 4900);
      return {refused: ['qfreeze']};
    },

    async 'same-document navigation restarts the wait'() {
      const tab = await open(page('qspa'));
      await tab.activate();
      for (let i = 0; i < 3; ++i) {
        await delay(3000);
        await tab.js(`history.pushState(0, '', '/qspa/${i}'); document.querySelector('p').textContent = 'qspa step${i}'`);
      }
      await delay(dwell);
      const hits = await search(ui, 'qspa');
      assert.deepEqual(hits.map(hit => new URL(hit.url).pathname), ['/qspa/2'],
          'Only the address that stayed for five seconds may be saved');
      assert.match(hits[0].text, /step2/);
      return {};
    },

    'navigation races, part 1': () => races(5400),
    'navigation races, part 2': () => races(5600),
    'navigation races, part 3': () => races(5800),

    async 'late and abandoned reads are discarded'() {
      // Block the page while the host waits for its text. The clock starts in
      // the page at load, at most about a second before the host's.
      const block = (from, ms, then = '') => `<script>setTimeout(() => {
        const end = performance.now() + ${ms}; while (performance.now() < end); ${then}}, ${from})</script>`;
      const held = async (name, extra, leave) => {
        const from = performance.now();
        const tab = await open(page(name, extra));
        await tab.activate();
        await until(from, leave);
        await ui.activate();
        return tab;
      };
      await held('qlate', block(4300, 6500), 11300);
      const gone = page('qgone');
      await held('qabandoned', block(4300, 3200, `location.replace(${JSON.stringify(gone)})`), 9500);
      await held('qslow', block(4300, 2300), 9500);
      return {refused: ['qlate', 'qabandoned', 'qgone'], recorded: ['qslow']};
    },

    async 'excluded and unsupported frames'() {
      add('/excluded/story', '<p>frame</p>');
      add('/ok', '<p>frame</p>');
      add('/nest', `<iframe src="/excluded/story"></iframe>`);
      const frames = {
        qframeok: '<iframe src="/ok"></iframe><iframe></iframe><iframe srcdoc="x"></iframe>',
        qframe32: '<iframe src="/ok"></iframe>'.repeat(32),
        qframe33: '<iframe src="/ok"></iframe>'.repeat(33),
        qframebad: '<iframe src="/excluded/story"></iframe>',
        qframenested: '<iframe src="/nest"></iframe>',
        qframedata: '<iframe src="data:text/html,x"></iframe>',
        qframeerror: '<iframe src="http://missing.invalid/"></iframe>',
        qframepassword: '<iframe sandbox srcdoc="<input type=password>"></iframe>',
        qframemasked: '<iframe sandbox srcdoc="<input style=-webkit-text-security:disc>"></iframe>',
      };
      for (const [name, html] of Object.entries(frames)) await show(name, html);
      const recorded = ['qframeok', 'qframe32'];
      return {refused: Object.keys(frames).filter(name => !recorded.includes(name)), recorded};
    },

    async 'excluded addresses'() {
      const spellings = ['/excluded/story', '/%65xcluded/story', '/Excluded/story'];
      for (const route of spellings) {
        const tab = await open(add(route, '<p>qexcluded</p>'));
        await tab.activate();
        await delay(dwell);
      }
      await show('qincluded');
      return {refused: ['qexcluded'], recorded: ['qincluded']};
    },

    async 'password fields'() {
      const closed = '<div id=h></div><script>h.attachShadow({mode: "closed"}).innerHTML = "<input type=password>"</script>';
      await show('qpassword', '<input type=password hidden>');
      await show('qrevealed', '<input autocomplete=current-password>');
      await show('qclosed', closed);
      await show('qplain', '<input value=draft>');
      const late = await show('qlater');
      assert.equal((await search(ui, 'qlater')).length, 1);
      await late.activate();
      await late.js('document.body.append(Object.assign(document.createElement("input"), {type: "password"}))');
      await delay(dwell);
      return {refused: ['qpassword', 'qrevealed', 'qclosed', 'qlater', 'draft'], recorded: ['qplain']};
    },

    async 'sensitive editors'() {
      await show('qeditors', `<div contenteditable>qdraft</div><div class=monaco-editor>qdraft</div>
        <div class=cm-editor>qdraft</div><div role=textbox>qdraft</div><textarea>qdraft</textarea>
        <div id=e>qdraft</div><script>e.editContext = new EditContext()</script>`);
      await show('qdesign', '<script>document.designMode = "on"</script>');
      return {refused: ['qdraft', 'qdesign'], recorded: ['qeditors']};
    },

    async 'private windows'() {
      const hidden = await openPrivate(open, send, ui);
      await visitPrivate(hidden, page('qprivate'));
      await hidden.wait('!document.hidden');
      await delay(dwell);
      await hidden.close();
      const {browserContextId} = await send('Target.createBrowserContext');
      await show('qcontext', '', browserContextId);
      await send('Target.disposeBrowserContext', {browserContextId});
      await show('qregular');
      return {refused: ['qprivate', 'qcontext'], recorded: ['qregular']};
    },

    async 'stop ends the session and approval is not reused'() {
      const tab = await open(page('qstopped'));
      await tab.activate();
      await delay(2000);
      for (const type of ['rawKeyDown', 'keyUp']) {
        await tab.call('Input.dispatchKeyEvent', {type, key: 'f', code: 'KeyF', modifiers: 1,
          windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70});
      }
      stopFromMenu(pid, kit.exe);
      await delay(dwell);
      await ui.activate();
      await ui.wait('!document.hidden && recording === false && !busy');
      assert.deepEqual(await search(ui, 'qstopped'), [], 'A page was recorded after Stop');
      // Neither a script nor an unapproved form can bring the session back.
      await ui.js('chrome.send("wayfinchStartRecording", ["", ""])');
      await ui.wait('!busy && !message.hidden');
      await ui.js('refresh()');
      await ui.wait('!busy');
      await ui.click('#review');
      await ui.click('#start');
      assert.ok(await ui.js('recording === false && !!find("#agree-error").textContent'));
      await ui.click('#cancel');
      await tab.activate();
      await delay(dwell);
      assert.deepEqual(await search(ui, 'qstopped'), [], 'A page was recorded without approval');
      await approve(ui);
      await tab.activate();
      await delay(dwell);
      return {recorded: ['qstopped']};
    },
  };
}

// Cases that fail on the current build. List each one in
// docs/recording-boundaries.md. A listed case that passes is an error.
const gaps = new Set([]);

// Headless windows are active independently in each browser process, so the
// cases can be shared out. Each browser has its own profile and session.
const workers = 5;

async function active() {
  const failures = [];
  const report = (name, problem) => {
    const known = gaps.has(name);
    console.log((problem ? known ? 'GAP   ' : 'FAIL  ' : 'ok    ') + name + (problem ? ': ' + problem : ''));
    if (problem && !known) failures.push(name);
    if (!problem && known) failures.push(name + ' passes now, so remove it from the known gaps');
  };
  const attempt = async (name, desktop, run) => {
    let problem;
    try {
      await requireActive(desktop);
      await run();
      await requireActive(desktop);
    } catch (error) {
      problem = error.message.split('\n')[0];
    }
    report(name, problem);
  };
  const names = Object.keys(cases({}, {})).filter(name => !only || name.includes(only));
  // Installing copies the shared package, so only setup is one at a time.
  let setup = Promise.resolve();
  const session = async index => {
    // The first browser only checks approval, before and after a restart.
    const profile = {exe: kit.exe, data: kit.data + index};
    await launch(profile, async browser => {
      let ui;
      const ready = setup.then(async () => {
        ui = await features(browser);
        await ui.click('#recall .install');
        await ui.click('#recall .enable');
      });
      setup = ready.catch(() => {});
      await ready;
      if (index === 0) {
        await attempt('nothing is recorded before approval', browser.desktop, async () => {
          const tab = await browser.open(add('/qearly', '<p>qearly</p>'));
          await tab.activate();
          await delay(dwell);
          assert.deepEqual(await search(ui, 'qearly'), []);
          await tab.close();
        });
      }
      await approve(ui);
      if (index === 0) return; // Exit with the session active.
      const all = cases(browser, ui);
      for (let name; (name = names.shift());) {
        await attempt(name, browser.desktop, async () => {
          const {refused = [], recorded = []} = await all[name]();
          for (const marker of refused) {
            assert.deepEqual(await search(ui, marker), [], marker + ' was recorded');
          }
          for (const marker of recorded) {
            assert.ok((await search(ui, marker)).length, marker + ' was not recorded');
          }
        });
      }
    });
    if (index !== 0) return;
    await launch(profile, async browser => {
      await attempt('a restart needs fresh approval', browser.desktop, async () => {
        const ui = await features(browser);
        assert.equal(await ui.js('recording'), false);
        const tab = await browser.open(add('/qrestart', '<p>qrestart</p>'));
        await tab.activate();
        await delay(dwell);
        assert.deepEqual(await search(ui, 'qrestart'), [], 'A restart kept the old approval');
        await approve(ui);
        await tab.activate();
        await delay(dwell);
        assert.ok((await search(ui, 'qrestart')).length, 'The control page was not recorded');
      });
    });
  };
  const done = await Promise.allSettled(
      Array.from({length: Math.min(workers, names.length) + 1}, (_, index) => session(index)));
  for (const {reason} of done) if (reason) failures.push(reason.message);
  if (names.length) failures.push('Not run: ' + names.join(', '));
  assert.deepEqual(failures, []);
}

async function idle() {
  await launch(kit, async browser => {
    const {desktop, open} = browser;
    const start = await desktop.ask('idle');
    assert.ok(start >= 120, 'INCONCLUSIVE: the desktop had input ' + Math.round(start) + ' seconds ago');
    const ui = await features(browser);
    await ui.click('#recall .install');
    await ui.click('#recall .enable');
    await approve(ui);
    const names = ['qidleone', 'qidletwo', 'qidlethree'];
    for (const name of names) {
      const tab = await open(add('/' + name, `<p>${name}</p>`));
      await tab.activate();
      await delay(dwell);
    }
    const end = await desktop.ask('idle');
    assert.ok(end > start, 'INCONCLUSIVE: someone used the desktop during the run');
    for (const name of names) assert.deepEqual(await search(ui, name), [], 'An idle page was recorded');
    console.log(`ok    no recording while idle for ${Math.round(start)} to ${Math.round(end)} seconds`);
  });
}

try {
  if (mode === 'pages') await launch(kit, browser => checkExtractor(browser, site, routes));
  else await (mode === 'active' ? active : idle)();
} finally {
  server.close();
  server.closeAllConnections();
  await kit.remove();
}

// SPDX-License-Identifier: MPL-2.0
// Run the automated daily-use cases, or start the fixture site for the manual
// ones. See docs/daily-use-tests.md.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {command, driver, prepareProfile} from './browser.mjs';
import {cases} from './cases.mjs';
import {createContext} from './context.mjs';
import {missingBookmarks, readBookmarkFile, sha256, writeFiles} from './fixtures.mjs';
import {createSite} from './site.mjs';

const usage = `Usage: node windows/daily-use/run.mjs <browser folder> [options]
  --only <text>     Run cases whose ID starts with this, such as DOWN or CALL-2. Repeat for more.
  --mode <kind>     regular or private. The default runs both.
  --jobs <count>    Browsers to run at once. The default is 4.
  --report <file>   Also write the results as JSON.
  --manual          Open a visible window with a disposable profile for the manual cases.
  --private         With --manual, open a private window.
  --serve           Start only the fixture site, for an installed browser.
  --check <file>    Compare an exported bookmark file with the fixture.`;
const {values: options, positionals: [folder]} = parseArgs({allowPositionals: true, options: {
  only: {type: 'string', multiple: true}, mode: {type: 'string'}, jobs: {type: 'string', default: '4'},
  report: {type: 'string'}, manual: {type: 'boolean'}, private: {type: 'boolean'}, serve: {type: 'boolean'},
  check: {type: 'string'}, help: {type: 'boolean'},
}});
const target = path.join(fileURLToPath(new URL('../../', import.meta.url)), 'target');
const manualPort = 47815;

async function remove(temp) {
  // Windows can hold a profile file briefly after the browser exits.
  for (let tries = 0; ; tries++) {
    try {
      return fs.rmSync(temp, {recursive: true, force: true});
    } catch (error) {
      if (tries === 60) return console.error('Could not remove ' + temp + ': ' + error.message);
      await delay(500);
    }
  }
}

function stopped() {
  return new Promise(resolve => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
}

async function serve(exe) {
  const site = await createSite(manualPort);
  fs.mkdirSync(target, {recursive: true});
  const temp = fs.mkdtempSync(path.join(target, 'daily-use-manual-'));
  try {
    const files = path.join(temp, 'files');
    writeFiles(files);
    console.log('Fixture site: ' + site.garden + '\nTest files:   ' + files);
    if (!exe) {
      console.log('Press Ctrl+C to stop. The test files are then deleted.');
      return await stopped();
    }
    const downloads = path.join(temp, 'downloads');
    const data = path.join(temp, 'profile');
    prepareProfile(data, downloads);
    console.log('Downloads:    ' + downloads + '\nClose every window to finish. The profile and files are then deleted.');
    const proc = spawn(exe, [...command(data, options.private ? ['--incognito'] : []), site.garden],
        {stdio: 'ignore'});
    await Promise.race([once(proc, 'exit'), stopped().then(() => proc.kill())]);
  } finally {
    await site.close();
    await remove(temp);
  }
}

async function runCase({test, mode, exe, temp}) {
  const base = path.join(temp, test.id + '-' + mode);
  const [data, downloads, scratch] = ['profile', 'downloads', 'files'].map(name => path.join(base, name));
  const notes = [];
  const started = performance.now();
  const outcome = {id: test.id, mode, title: test.title, result: 'pass', notes};
  const site = await createSite();
  const browser = driver(exe);
  try {
    prepareProfile(data, downloads);
    const launch = (step, flags = []) => browser(async (open, send, loaded, pid, events) => {
      const context = await createContext({open, send, pid, events, site, mode, downloads});
      await step(context);
    }, false, data, [...(mode === 'private' ? ['--incognito'] : []), ...flags]);
    await test.run({launch, mode, site, data, downloads, scratch, note: text => notes.push(text)});
  } catch (error) {
    outcome.result = 'fail';
    outcome.error = error.message.replaceAll(base, '<case folder>');
  } finally {
    await site.close();
    await remove(base);
  }
  outcome.seconds = Number(((performance.now() - started) / 1000).toFixed(1));
  return outcome;
}

async function runAll(exe) {
  const only = options.only ?? [''];
  const queue = cases.flatMap(test => (test.modes ?? ['regular', 'private'])
      .filter(mode => !options.mode || mode === options.mode)
      .filter(() => only.some(text => /\d$/.test(text) ? test.id === text : test.id.startsWith(text)))
      .map(mode => ({test, mode})));
  assert.ok(queue.length, 'No case matches');
  const jobs = Number(options.jobs);
  assert.ok(Number.isInteger(jobs) && jobs > 0, 'Expected a number of jobs');
  fs.mkdirSync(target, {recursive: true});
  const temp = fs.mkdtempSync(path.join(target, 'daily-use-'));
  const results = [];
  const started = performance.now();
  try {
    const next = queue.values();
    await Promise.all(Array.from({length: jobs}, async () => {
      for (const {test, mode} of next) {
        const outcome = await runCase({test, mode, exe, temp});
        results.push(outcome);
        console.log(`${outcome.result.toUpperCase()} ${outcome.id} ${mode} · ${outcome.title} (${outcome.seconds} s)` +
            outcome.notes.map(text => '\n     Note: ' + text).join('') +
            (outcome.error ? '\n     ' + outcome.error.replaceAll('\n', '\n     ') : ''));
      }
    }));
  } finally {
    await remove(temp);
  }
  const order = new Map(queue.map(({test, mode}, index) => [test.id + mode, index]));
  results.sort((a, b) => order.get(a.id + a.mode) - order.get(b.id + b.mode));
  const failed = results.filter(item => item.result === 'fail');
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed in ` +
      `${((performance.now() - started) / 1000).toFixed(0)} s` +
      (failed.length ? '\nFailed: ' + failed.map(item => item.id + ' ' + item.mode).join(', ') : ''));
  if (options.report) {
    // Hashes identify the build without recording where it was.
    const build = Object.fromEntries(['wayfinch.exe', 'chrome.dll'].map(name =>
        [name, sha256(fs.readFileSync(path.join(path.dirname(exe), name)))]));
    fs.writeFileSync(options.report, JSON.stringify({build, results}, null, 2) + '\n');
  }
  process.exitCode = failed.length ? 1 : 0;
}

if (options.check) {
  const missing = missingBookmarks(readBookmarkFile(fs.readFileSync(options.check, 'utf8')));
  console.log(missing.length ? 'Missing or changed: ' + JSON.stringify(missing, null, 2)
      : 'Every fixture bookmark is in the file, with its title, address and folder');
  process.exitCode = missing.length ? 1 : 0;
} else if (options.serve) {
  await serve();
} else if (options.help || !folder) {
  console.log(usage);
  process.exitCode = options.help ? 0 : 2;
} else {
  const exe = path.resolve(folder, 'wayfinch.exe');
  assert.ok(fs.existsSync(exe), 'No wayfinch.exe in ' + folder);
  await (options.manual ? serve(exe) : runAll(exe));
}

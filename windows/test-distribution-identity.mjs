// SPDX-License-Identifier: MPL-2.0
// Product identity of an unpacked copy for test-browser.mjs. `app` is the
// staged runtime and `data` a disposable directory that must not exist yet.
// Setup registers one exact executable, so this copy stays portable even when
// Wayfinch is installed for the user. Nothing here presses a button.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const PORTABLE = 'Install Wayfinch to make it your default browser.';
const PROG_ID = 'WayfinchDevelopmentHTML';

// Upstream's default browser query can write to the registry. The Wayfinch
// hook that makes it read-only also adds this name, so require it first.
function requireReadOnlyQuery(app) {
  assert.ok(fs.readFileSync(path.join(app, 'chrome.dll')).includes(Buffer.from(PROG_ID, 'utf16le')),
      'This kit predates the read-only default browser query. Rebuild it before running this check.');
}

async function checkAbout(page) {
  await page.wait('document.documentElement.hasAttribute("data-ready") && !!saved?.build && !pending.length');
  const {build, title, name, release, versions, actions} = await page.js(`(() => {
    const about = document.querySelector('#about');
    const text = selector => about.querySelector(selector).innerText.trim();
    return {
      build: saved.build,
      title: text('#about-title'),
      name: text('.build strong'),
      release: about.querySelector('#release-version').checkVisibility(),
      versions: [...about.querySelectorAll('#versions tr')]
          .map(row => [...row.cells].map(cell => cell.innerText.trim())),
      actions: [...about.querySelectorAll('button, a, input, select')]
          .filter(el => el.checkVisibility()).map(el => el.dataset.open ?? el.id),
    };
  })()`);
  assert.equal(title, 'About Wayfinch');
  assert.equal(name, 'Wayfinch Development');
  assert.equal(build.installed, false, 'A portable copy must not report an installation');
  assert.equal(build.registered, false, 'A portable copy must not report a Windows registration');
  assert.equal(release, false, 'A portable copy must not show a release version');
  // List every visible control, so a new installed-only action fails here too.
  assert.deepEqual(actions, ['components', ...(build.credits ? ['credits'] : [])],
      'About offers an unexpected action in a portable copy');
  assert.match(build.brave, /^\d+\.\d+\.\d+$/);
  assert.match(build.chromium, /^\d+\.\d+\.\d+\.\d+$/);
  assert.deepEqual(versions, [['Brave Core', build.brave], ['Chromium', build.chromium]]);
  return build;
}

async function checkEngine(open, build) {
  const page = await open('chrome://version/');
  const engine = await page.js(`Object.fromEntries(Object.entries({
    label: '#inner .label', version: '#copy-content', company: '#company', copyright: '#copyright',
  }).map(([key, selector]) => [key, document.querySelector(selector)?.innerText.trim()]))`);
  assert.equal(engine.label, 'Brave', 'The engine page must credit Brave');
  assert.match(engine.company ?? '', /^Brave Software/);
  assert.match(engine.copyright ?? '', /The Brave Authors/);
  const versions = engine.version?.match(/\d+(?:\.\d+)+/g) ?? [];
  assert.deepEqual(versions.slice(0, 2), [build.brave, build.chromium], 'About and the engine page disagree');
}

async function checkDefaultBrowser(open) {
  const page = await open('chrome://settings/defaultBrowser');
  await page.js(`window.defaultSection = function find(root = document) {
    const section = root.querySelector('settings-default-browser-page');
    if (section) return section.shadowRoot;
    for (const el of root.querySelectorAll('*')) {
      const found = el.shadowRoot && find(el.shadowRoot);
      if (found) return found;
    }
  }; void 0`);
  // Every message stays hidden until the browser answers. Wait for any of the
  // four outcomes, so that a wrong one is named instead of timing out.
  const shown = `[...(defaultSection()?.querySelectorAll(
      '#isDefault, #isSecondaryInstall, #isUnknownError, #makeDefaultLabel') ?? [])]
      .filter(el => el.checkVisibility())`;
  await page.wait(shown + '.length > 0');
  assert.deepEqual(await page.js(`({
    messages: ${shown}.map(el => [el.id, el.innerText.trim()]),
    actions: [...defaultSection().querySelectorAll('cr-button, button, a')].map(el => el.innerText.trim()),
  })`), {messages: [['isSecondaryInstall', PORTABLE]], actions: []});
}

export async function checkDistributionIdentity(browser, app, data) {
  assert.ok(!fs.existsSync(data), 'Identity checks need a new profile');
  requireReadOnlyQuery(app);
  await browser(async (open, send, loaded) => {
    const build = await checkAbout(await open());
    await checkEngine(open, build);
    await checkDefaultBrowser(open);
    assert.ok(!loaded('blocking') && !loaded('recall'), 'Identity checks must not load a module');
  }, 'settings', data, ['--lang=en-US']);
  console.log('Portable About, engine attribution and default browser guidance passed');
}

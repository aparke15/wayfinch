// SPDX-License-Identifier: MPL-2.0
// What a case can do with one browser launch. Regular and private windows get
// the same helpers, so a case behaves the same way in both.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {keys} from './browser.mjs';

const newTab = 'chrome://newtab/';

export async function until(check, message, tries = 160) {
  for (let i = 0; i < tries; i++) {
    const value = await check();
    if (value) return value;
    await delay(50);
  }
  assert.fail(typeof message === 'function' ? await message() : message);
}

export async function createContext({open, send, pid, events, site, mode, downloads}) {
  const start = await open();
  await start.wait('document.readyState === "complete"');
  const targets = async () => (await send('Target.getTargets')).targetInfos;
  const {defaultBrowserContextId} = await send('Target.getBrowserContexts');
  const own = (await targets()).find(target => target.targetId === start.targetId).browserContextId;
  assert.equal(own !== defaultBrowserContextId, mode === 'private', 'The start page is in the wrong kind of window');
  // Tabs of the window kind under test. Settings always open in a regular one.
  const tabs = async () => (await targets()).filter(target =>
      target.type === 'page' && target.browserContextId === own);

  async function attach(match, message = 'The expected tab did not open') {
    const target = await until(async () => (await tabs()).find(match),
        async () => message + '. Open: ' + (await tabs()).map(tab => tab.url).join(', '));
    return open(undefined, undefined, undefined, target.targetId);
  }

  // Open a tab the way a person does. Target.createTarget cannot reach the
  // private session, and in headless mode it can create another window.
  async function page(url) {
    const before = new Set((await tabs()).map(tab => tab.targetId));
    await start.show();
    await keys(start, 'Ctrl+T');
    const tab = await attach(target => !before.has(target.targetId) && target.url === newTab, 'Ctrl+T opened no tab');
    await tab.go(url);
    return tab;
  }

  // Click something and return the tab it opens.
  async function opened(action, match = () => true) {
    const before = new Set((await tabs()).map(tab => tab.targetId));
    await action();
    return attach(target => !before.has(target.targetId) && match(target));
  }

  const result = async (tab, pattern) => {
    await tab.arrive(`${pattern}.test(document.querySelector('#result')?.textContent)`);
    return tab.js('document.querySelector("#result").textContent');
  };

  // Answer for a site as the browser's own site settings page does. Private
  // windows ignore Allow from regular ones, so save the answer in the same kind.
  let settings;
  async function permit(type, setting, origin = site.garden, incognito = mode === 'private') {
    if (!settings) {
      settings = await open('chrome://settings/content', undefined, true);
      await settings.wait('!!document.querySelector("settings-ui")?.shadowRoot');
    }
    await settings.js(`chrome.send('setCategoryPermissionForPattern', ${
        JSON.stringify([origin + '/', '', type, setting, incognito])})`);
  }

  async function files() {
    return fs.readdirSync(downloads).filter(name => !name.endsWith('.crdownload')).sort();
  }
  const partial = () => fs.readdirSync(downloads).filter(name => name.endsWith('.crdownload'));

  // The downloads page is the person's view of a download. Its rows hold the
  // state and the reason for a failure.
  let list;
  async function downloadRows() {
    list ??= await page('chrome://downloads/');
    await list.show();
    return list.js(`(() => {
      const items = document.querySelector('downloads-manager')?.shadowRoot?.querySelectorAll('downloads-item') ?? [];
      return [...items].map(item => ({
        name: item.data?.fileName, state: item.data?.state, danger: item.data?.dangerType,
        text: item.data?.lastReasonText, percent: item.data?.percent, resume: item.data?.resume,
      }));
    })()`);
  }

  return {open, send, pid, events, site, mode, downloads, start, tabs, attach, page, opened, result, permit, files,
    partial, downloadRows, targets, keys, until,
    downloadsPage: () => list,
    saved: async (name, size) => {
      const file = path.join(downloads, name);
      await until(() => fs.existsSync(file) && (size === undefined || fs.statSync(file).size === size) && !partial().length,
          () => name + ' was not saved. Folder: ' + JSON.stringify(fs.readdirSync(downloads)), 400);
      return fs.readFileSync(file);
    }};
}

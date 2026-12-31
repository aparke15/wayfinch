// SPDX-License-Identifier: MPL-2.0
// First-use welcome checks for test-browser.mjs. `data` is a disposable
// directory that must not exist yet. Each scenario uses its own profile.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {checkSetupSearch} from './test-setup-search.mjs';

const newTab = 'chrome://newtab/';
const searchSettings = 'chrome://wayfinch-settings/#browsing';
const ready = 'document.readyState === "complete" && document.documentElement.hasAttribute("data-ready")';
const homeReady = 'location.host === "newtab" && ' + ready + ' && typeof awaiting !== "undefined" && awaiting === 0';
const settingsReady = 'location.host === "wayfinch-settings" && ' + ready + ' && !pending.length && !readNext && ' +
    'saved?.searchEngine?.editable === true';
const shown = selector => '!!document.querySelector(' + JSON.stringify(selector) + ')?.checkVisibility()';
const always = ['#query', '#private-window', '#features', '#appearance-button', '#settings'];
const actions = ['#dismiss-welcome', '#welcome-appearance', '#welcome-search'];

// A same-tab navigation can destroy the context while an expression runs.
async function arrive(page, expression) {
  let last;
  for (let i = 0; i < 200; i++) {
    try {
      if (await page.js(expression)) return;
      last = undefined;
    } catch (error) {
      last = error;
    }
    await delay(50);
  }
  throw new Error(expression + ' was not reached', {cause: last});
}

async function show(send, page, expression = homeReady) {
  await send('Target.activateTarget', {targetId: page.targetId});
  await arrive(page, '!document.hidden && ' + expression);
}

// Messages are handled in order, so this reply follows any earlier message.
async function roundTrip(page) {
  await page.js(`new Promise(done => {
    const receive = window.wayfinchHome;
    window.wayfinchHome = state => {
      window.wayfinchHome = receive;
      receive(state);
      done();
    };
    chrome.send('wayfinchHome');
  })`);
  await page.wait(homeReady);
}

async function checkControls(page) {
  for (const selector of always) {
    assert.ok(await page.js(shown(selector)), selector + ' must always be visible');
    // An overlay or an inert page would make another element the hit target.
    assert.ok(await page.js(`(() => {
      const control = document.querySelector(${JSON.stringify(selector)});
      control.scrollIntoView({block: 'center'});
      const {x, y, width, height} = control.getBoundingClientRect();
      return control.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    })()`), selector + ' must stay usable');
  }
}

async function checkHidden(send, page, reason) {
  await show(send, page);
  // A later reply must not reveal it either.
  await roundTrip(page);
  assert.equal(await page.js('document.querySelector("#welcome")?.hidden'), true, reason);
  assert.equal(await page.js(shown('#welcome')), false, reason);
  assert.ok(await page.js(shown('#setup-button')), 'Setup must be available to reopen');
  await checkControls(page);
}

async function checkShown(send, page) {
  await show(send, page);
  await page.wait(shown('#welcome'));
  await roundTrip(page);
  for (const selector of ['#welcome', '#provider-name', ...actions]) {
    assert.ok(await page.js(shown(selector)), selector + ' must be visible');
  }
  assert.ok(await page.js(`(() => {
    const welcome = document.querySelector('#welcome');
    return !welcome.matches(':modal, :popover-open') && welcome.ariaModal !== 'true' &&
        !['fixed', 'absolute'].includes(getComputedStyle(welcome).position);
  })()`), 'The welcome must be inline and not modal');
  await checkControls(page);
}

async function checkOnlyOne(pages, expected) {
  const visible = await Promise.all(pages.map(page => page.js(shown('#welcome'))));
  assert.deepEqual(visible, pages.map(page => page === expected), 'Only one page may show the welcome');
}

async function checkAccessible(page) {
  const buttons = ['#private-window', ...actions];
  for (const [selector, role] of [['#welcome', 'region'], ...buttons.map(id => [id, 'button'])]) {
    const {result} = await page.call('Runtime.evaluate',
        {expression: 'document.querySelector(' + JSON.stringify(selector) + ')'});
    const {nodes: [node]} = await page.call('Accessibility.getPartialAXTree',
        {objectId: result.objectId, fetchRelatives: false});
    assert.equal(node.ignored, false, selector + ' must be exposed to assistive technology');
    assert.equal(node.role.value, role, selector);
    assert.ok(node.name?.value.trim(), selector + ' needs an accessible name');
  }
}

async function resize(page, width, height = 920) {
  await page.call('Emulation.setDeviceMetricsOverride',
      {width, height, deviceScaleFactor: 1, mobile: false});
  await page.wait('innerWidth === ' + width + ' && innerHeight === ' + height);
}

async function checkNarrow(page) {
  await resize(page, 320);
  assert.deepEqual(await page.js(`(() => {
    const root = document.documentElement;
    const problems = root.scrollWidth > root.clientWidth ? ['page'] : [];
    for (const selector of ${JSON.stringify(['#welcome', '#provider-name', ...actions, ...always])}) {
      const element = document.querySelector(selector);
      const {left, right, width} = element.getBoundingClientRect();
      if (!width || left < 0 || right > innerWidth) problems.push(selector);
    }
    const welcome = document.querySelector('#welcome');
    if (welcome.scrollWidth > welcome.clientWidth) problems.push('welcome contents');
    return problems;
  })()`), [], 'The welcome must fit a narrow window');
  await checkControls(page);
  await resize(page, 1280, 620);
  assert.ok(await page.js('document.documentElement.scrollHeight <= innerHeight'),
      'The welcome and artwork must fit a laptop viewport');
  await resize(page, 1140);
}

async function checkHeader(page) {
  for (const width of [320, 410, 480, 481, 800]) {
    await resize(page, width);
    await page.press('#appearance-button');
    await page.wait('document.querySelector("#appearance").matches(":popover-open")');
    assert.deepEqual(await page.js(`(() => {
      const buttons = [...document.querySelectorAll('header button:not([hidden])')];
      const rows = {};
      for (const button of buttons) rows[button.offsetTop] = (rows[button.offsetTop] ?? 0) + 1;
      const panel = document.querySelector('#appearance').getBoundingClientRect();
      return [Object.values(rows), document.querySelector('header').getBoundingClientRect().bottom <= panel.top,
        document.documentElement.scrollWidth <= document.documentElement.clientWidth];
    })()`), [width <= 480 ? [2, 2] : [4], true, true], 'Header and appearance panel at ' + width);
    await page.js('document.querySelector("#appearance").hidePopover()');
  }
  await resize(page, 1140);
}

// The heading has no action of its own, so its click only provides a gesture.
async function clickHeading(page, action) {
  await page.js(`window.gesture = undefined;
    document.addEventListener('click', event => {
      if (!event.isTrusted) return;
      window.gesture = navigator.userActivation.isActive;
      ${action}
    }, {once: true});`);
  await page.press('h1');
  await page.wait('window.gesture !== undefined');
  assert.equal(await page.js('window.gesture'), true, 'The click must carry a user gesture');
}

async function checkGuards(page) {
  await page.js('window.kept = true');
  const before = await page.call('Page.getNavigationHistory');
  const refused = async reason => {
    await roundTrip(page);
    // A wrongly accepted request would navigate after its message returns.
    await delay(300);
    assert.equal(await page.js('location.href'), newTab, reason);
    assert.equal(await page.js('window.kept'), true, reason);
    const {currentIndex, entries} = await page.call('Page.getNavigationHistory');
    assert.deepEqual([currentIndex, entries.length], [before.currentIndex, before.entries.length], reason);
  };
  // These two must precede every real click in this document.
  assert.equal(await page.js('navigator.userActivation.hasBeenActive'), false,
      'This check needs a page without a gesture');
  await page.js('chrome.send("wayfinchSearchSettings")');
  await refused('The host must require a user gesture');
  await page.js('document.querySelector("#search-settings").click()');
  await refused('A scripted click without a gesture must be ignored');

  await clickHeading(page, 'document.querySelector("#search-settings").click();');
  await refused('A scripted click must be ignored during a gesture');
  await clickHeading(page, 'chrome.send("wayfinchSearchSettings", ["chrome://settings/"]);');
  await refused('The host must refuse arguments');
}

async function dismiss(page) {
  await page.press('#dismiss-welcome');
  await page.wait('document.querySelector("#welcome").hidden');
  await page.wait('document.activeElement === document.querySelector("#query")');
}

async function reopen(send, page) {
  await show(send, page);
  await page.press('#setup-button');
  await page.wait(shown('#welcome'));
}

async function reload(page) {
  await page.js('window.kept = true');
  await page.call('Page.reload');
  await arrive(page, 'window.kept === undefined && ' + homeReady);
}

async function followSearchSettings(page) {
  const before = await page.call('Page.getNavigationHistory');
  await page.press('#welcome-search');
  // The panel scrolls into view when its list arrives.
  await page.wait(shown('#search-settings') + ' && !reading && !!engines && !engines.loading && !reveal');
  await page.press('#search-settings');
  await arrive(page, 'location.href === ' + JSON.stringify(searchSettings) + ' && ' + settingsReady);
  const after = await page.call('Page.getNavigationHistory');
  assert.equal(after.currentIndex, before.currentIndex + 1, 'Search settings must open in the same tab');
  assert.equal(after.entries[after.currentIndex].url, searchSettings);
  assert.ok(await page.js(shown('#searchEngine')), 'The search engine control must be available');
  await page.js('window.kept = true');
  await page.call('Page.reload');
  await arrive(page, 'window.kept === undefined && location.href === ' + JSON.stringify(searchSettings) +
      ' && ' + settingsReady);
  await page.wait('document.querySelector("#searchEngine").getBoundingClientRect().top >= 0 && ' +
      'document.querySelector("#searchEngine").getBoundingClientRect().bottom <= innerHeight');
}

export async function checkWelcome(browser, data) {
  assert.ok(!fs.existsSync(data), 'Welcome checks need a new directory');
  fs.mkdirSync(data);

  // Check the profile again after exit, in case shutdown writes to it.
  async function launch(name, test, start = false, flags = []) {
    const userData = path.join(data, name);
    const profile = path.join(userData, 'Default', 'Wayfinch');
    const unchanged = () => assert.ok(!fs.existsSync(profile), 'Setup must not write to the Wayfinch profile');
    await browser(async (open, send, loaded) => {
      const check = () => {
        unchanged();
        for (const module of ['blocking', 'recall']) assert.ok(!loaded(module), module + ' must stay unloaded');
      };
      await test(open, send, check);
      check();
    }, start, userData, flags);
    unchanged();
  }

  await launch('dismissed', async (open, send, check) => {
    const first = await open();
    await checkShown(send, first);
    check();
    await checkGuards(first);
    await checkAccessible(first);
    await checkNarrow(first);

    const settings = await open('chrome://wayfinch-settings/');
    await show(send, settings, settingsReady);
    const provider = await settings.js('saved.searchName');
    assert.ok(provider, 'The browser must report its search provider');
    await send('Target.closeTarget', {targetId: settings.targetId});
    await show(send, first);
    await first.wait('document.querySelector("#provider-name").textContent.trim() === ' + JSON.stringify(provider.trim()));

    // More tabs and windows neither repeat the welcome nor take it away.
    const tab = await open(newTab);
    await checkHidden(send, tab, 'A second new tab must not show the welcome');
    const other = await open(newTab, undefined, true);
    await checkHidden(send, other, 'Another window must not show the welcome');
    const pages = [first, tab, other];
    await checkShown(send, first);
    await checkOnlyOne(pages, first);

    await first.press('#welcome-appearance');
    await first.wait('document.querySelector("#appearance").matches(":popover-open")');
    await first.js('document.querySelector("#appearance").hidePopover()');
    assert.ok(await first.js(shown('#welcome')), 'Appearance must leave the welcome open');
    check();

    await dismiss(first);
    await checkHeader(first);
    await checkOnlyOne(pages);
    for (const page of pages) await checkHidden(send, page, 'Dismissal must not open another welcome');
    check();

    // Reopening belongs to one document and does not survive a reload.
    await reopen(send, tab);
    await checkShown(send, tab);
    await checkOnlyOne(pages, tab);
    await reload(tab);
    await checkHidden(send, tab, 'A reload must not reopen the welcome');
    await reload(first);
    await checkHidden(send, first, 'A reload after dismissal must not reopen the welcome');
    await checkHidden(send, await open(newTab), 'A later new tab must not show the welcome');

    await reopen(send, first);
    await followSearchSettings(first);
    check();
  });

  await launch('dismissed', async (open, send, check) => {
    const page = await open();
    await checkHidden(send, page, 'A restart must not reopen the welcome');
    const other = await open(newTab, undefined, true);
    await checkHidden(send, other, 'A new window after a restart must not show the welcome');
    check();

    // The old setup address works from a different page and in place on an
    // existing New Tab. Neither the address nor its arguments should stick.
    const setup = await open('chrome://wayfinch-settings/');
    await setup.call('Page.navigate', {url: 'brave://welcome/'});
    await arrive(setup, homeReady);
    await checkShown(send, setup);
    assert.equal(await setup.js('location.href'), newTab);
    await dismiss(setup);
    await setup.call('Page.navigate', {url: 'chrome://welcome/old?choice=on#features'});
    await arrive(setup, homeReady + ' && !document.querySelector("#welcome").hidden');
    await checkShown(send, setup);
    assert.equal(await setup.js('location.href'), newTab);
    await reload(setup);
    await checkHidden(send, setup, 'The explicit setup address must be consumed once');
    await send('Target.closeTarget', {targetId: setup.targetId});
    check();

    // Another provider proves that the name is neither fixed nor stale.
    await reopen(send, page);
    const provider = await page.js('document.querySelector("#provider-name").textContent.trim()');
    await followSearchSettings(page);
    assert.equal(await page.js('saved.searchName.trim()'), provider);
    assert.deepEqual(await page.js('saved.reporting'), {analytics: false, usage: false});
    const chosen = await page.js(`(() => {
      const select = document.querySelector('#searchEngine');
      const {value, name} = saved.searchEngine.options.find(option => option.value !== saved.searchEngine.value);
      select.value = value;
      select.dispatchEvent(new Event('change'));
      return name;
    })()`);
    await page.press('#apply-search');
    await page.wait(settingsReady + ' && saved.searchName === ' + JSON.stringify(chosen));
    await reopen(send, other);
    await other.wait('document.querySelector("#provider-name").textContent.trim() === ' + JSON.stringify(chosen.trim()));
  });

  // In the first session, only a visible regular new tab gets the invitation.
  await launch('untouched', async (open, send, check) => {
    const settings = await open();
    await show(send, settings, settingsReady);
    const {browserContextId} = await send('Target.createBrowserContext');
    try {
      const hidden = await open(newTab, browserContextId);
      assert.equal(await hidden.js('location.href'), newTab);
      assert.equal(await hidden.js(shown('#welcome')), false, 'A secondary off-the-record context must skip setup');
    } finally {
      await send('Target.disposeBrowserContext', {browserContextId});
    }
    // A blank new tab alone has no restore entry. Give it one previous page so
    // Ctrl+Shift+T can put it back without showing a welcome on that restore.
    const {targetId} = await send('Target.createTarget', {url: 'chrome://wayfinch/', background: true});
    const page = await open(undefined, undefined, undefined, targetId);
    await page.wait('location.href === "chrome://wayfinch/" && document.readyState === "complete"');
    await page.call('Page.navigate', {url: newTab});
    await arrive(page, 'document.hidden && ' + homeReady);
    assert.ok((await page.call('Page.getNavigationHistory')).currentIndex > 0, 'Need a restorable tab');
    await roundTrip(page);
    assert.equal(await page.js(shown('#welcome')), false, 'A background tab must not claim the welcome');
    await send('Target.closeTarget', {targetId});
    // closeTarget acknowledges the request before the tab has necessarily
    // closed. Wait until it has left the window before asking for it back.
    for (let i = 0; i < 120; ++i) {
      if (!(await send('Target.getTargets')).targetInfos.some(t => t.targetId === targetId)) break;
      await delay(50);
    }
    assert.ok(!(await send('Target.getTargets')).targetInfos.some(t => t.targetId === targetId));
    await show(send, settings, settingsReady);
    for (const type of ['rawKeyDown', 'keyUp']) {
      await settings.call('Input.dispatchKeyEvent', {
        type, key: 'T', code: 'KeyT', modifiers: 10, windowsVirtualKeyCode: 84, nativeVirtualKeyCode: 84,
      });
    }
    const restored = await open(undefined, undefined, undefined, await restoredTab(send, targetId));
    await checkHidden(send, restored, 'A restored tab must skip first-use setup');
    const fresh = await open(newTab);
    await checkShown(send, fresh);
    check();
    await reload(fresh);
    await checkHidden(send, fresh, 'A reload must not repeat the welcome');
  }, 'settings');

  await launch('untouched', async (open, send) => {
    await checkHidden(send, await open(), 'An upstream first-run flag must not repeat setup on an existing profile');
  }, false, ['--force-first-run']);

  // A private-only first launch creates browser preferences, without writing
  // a separate setup marker. Quick setup is still available on the next run.
  await launch('private-first', async open => {
    const page = await open();
    await page.wait('!!document.querySelector("#about") && !!window.wayfinchNavigationError');
    assert.equal(await page.js('document.querySelector("#welcome, #setup-button")'), null);
  }, false, ['--incognito']);
  await launch('private-first', async (open, send) => {
    const page = await open();
    await checkHidden(send, page, 'Automatic setup is only for the first browser session');
    await reopen(send, page);
    await checkShown(send, page);
  });
  await checkSetupSearch(browser, path.join(data, 'search-choice'));
  console.log('First-use welcome, dismissal, search settings, narrow layout, windows and restart passed');
}

async function restoredTab(send, closedId) {
  for (let i = 0; i < 120; ++i) {
    const {targetInfos} = await send('Target.getTargets');
    const restored = targetInfos.find(t => t.type === 'page' && t.targetId !== closedId && t.url === newTab);
    if (restored) return restored.targetId;
    await delay(50);
  }
  assert.fail('Ctrl+Shift+T did not restore the background tab');
}

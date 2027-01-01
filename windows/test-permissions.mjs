// SPDX-License-Identifier: MPL-2.0
// Site permission default checks for test-browser.mjs. `data` is a disposable
// user data directory that must not exist yet. Chromium's own site settings
// handler verifies every value. Site exceptions here are synthetic, and no
// device, location or notification is ever requested.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';

const address = 'chrome://wayfinch-settings/';
const settled = 'location.host === "wayfinch-settings" && document.readyState === "complete" && ' +
    'document.documentElement.hasAttribute("data-ready")';
// Wayfinch control names and Chromium's names for the same content settings.
const types = {
  camera: 'media-stream-camera',
  microphone: 'media-stream-mic',
  location: 'location',
  notifications: 'notifications',
  localNetwork: 'local-network',
  loopback: 'loopback-network',
};
const keys = Object.keys(types);
const blockedSite = 'https://blocked.invalid:443';
const input = key => 'document.querySelector("#permissions #' + key + '")';
const all = value => Object.fromEntries(keys.map(key => [key, value]));
const opposite = value => value === 'ask' ? 'block' : 'ask';

export {openSettings as openPermissionSettings, choose as choosePermission};

async function openSettings(open) {
  const page = await open(address, undefined, true);
  await page.wait(settled);
  return page;
}

async function openUpstream(open) {
  const page = await open('chrome://settings/content', undefined, true);
  await page.wait('!!document.querySelector("settings-ui")?.shadowRoot && !!window.cr?.webUIResponse');
  return page;
}

// Importing a second copy of cr.js would fail or replace the page's own, so
// take only our reply and pass on the rest. Calls must not overlap.
const ask = (page, name, ...args) => page.js(`new Promise((done, fail) => {
  const id = 'wayfinch-test-' + crypto.randomUUID();
  const receive = cr.webUIResponse;
  cr.webUIResponse = (reply, success, value) => {
    if (reply !== id) return receive(reply, success, value);
    cr.webUIResponse = receive;
    if (success) done(value);
    else fail(new Error(${JSON.stringify(name)} + ' was rejected'));
  };
  chrome.send(${JSON.stringify(name)}, [id, ...${JSON.stringify(args)}]);
})`);
const tell = (page, name, ...args) =>
    page.js('chrome.send(' + JSON.stringify(name) + ', ' + JSON.stringify(args) + ')');

async function defaults(upstream) {
  const values = {};
  for (const key of keys) {
    const {setting, source} = await ask(upstream, 'getDefaultValueForContentType', types[key]);
    assert.equal(source, undefined, key + ' must come from the profile, not a policy or extension');
    values[key] = setting;
  }
  return values;
}

async function exceptions(upstream) {
  const lists = {};
  for (const key of keys) lists[key] = await ask(upstream, 'getExceptionList', types[key]);
  return lists;
}

async function addExceptions(upstream, site) {
  for (const key of keys) {
    for (const [origin, value] of [[site, 'allow'], [blockedSite, 'block']]) {
      await tell(upstream, 'setCategoryPermissionForPattern', origin, '', types[key], value, false);
    }
  }
  const lists = await exceptions(upstream);
  for (const key of keys) {
    for (const [origin, value] of [[site, 'allow'], [blockedSite, 'block']]) {
      assert.equal(lists[key].find(item => item.origin === origin)?.setting, value, key + ' for ' + origin);
    }
  }
  return lists;
}

async function show(send, page) {
  await send('Target.activateTarget', {targetId: page.targetId});
  await page.wait('!document.hidden');
}

// Wait for the page to follow without asking it to read again.
async function shows(page, expected) {
  for (const [key, value] of Object.entries(expected)) {
    await page.wait(`(control => saved.${key}?.value === '${value}' && !pending.length &&
        control.value === '${value}' && !control.matches(':disabled'))(${input(key)})`);
  }
}

// A closed select changes with a real arrow key and saves without an Apply step.
async function choose(send, page, key, value) {
  await show(send, page);
  await page.wait('!pending.length && !' + input(key) + '.matches(":disabled")');
  const step = await page.js(`(el => {
    el.focus();
    return [...el.options].findIndex(option => option.value === '${value}') - el.selectedIndex;
  })(${input(key)})`);
  assert.equal(Math.abs(step), 1, key + ' must start one step away from ' + value);
  const [name, code] = step > 0 ? ['ArrowDown', 40] : ['ArrowUp', 38];
  for (const type of ['rawKeyDown', 'keyUp']) {
    await page.call('Input.dispatchKeyEvent',
        {type, key: name, code: name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code});
  }
  await shows(page, {[key]: value});
  assert.equal(await page.js('document.querySelector("#message").textContent'), '', key);
}

// Send a raw message and return the host's error, if any. Reads started by the
// page itself never report an error, so only a refusal can end the wait early.
const raw = (page, args) => page.js(`new Promise(done => {
  const receive = window.wayfinchSettings;
  const finish = error => {
    clearTimeout(timer);
    window.wayfinchSettings = receive;
    done(error);
  };
  const timer = setTimeout(() => finish(null), 3000);
  window.wayfinchSettings = state => {
    receive(state);
    if (state.error) finish(state.error);
  };
  chrome.send('wayfinchSet', ${JSON.stringify(args)});
})`);

// The heading has no handler. The host uses up a gesture with each message.
async function activate(page) {
  await page.press('#browsing-title');
  assert.equal(await page.js('navigator.userActivation.isActive'), true, 'The click must activate the page');
}

async function checkGesture(page, upstream, before) {
  assert.equal(await page.js('navigator.userActivation.isActive'), false,
      'This check needs a page without a recent gesture');
  for (const key of keys) {
    assert.ok(await raw(page, [key, opposite(before[key])]), key + ' must require a user gesture');
  }
  assert.deepEqual(await defaults(upstream), before, 'Saving must require a user gesture');
}

async function checkRefusals(page, upstream) {
  const before = await defaults(upstream);
  for (const args of [
    ...keys.map(key => [key, 'allow']),
    ['camera', 'default'],
    ['camera', 'session_only'],
    ['camera', ''],
    ['camera', true],
    ['camera', ['ask']],
    ['camera', 'ask', 'https://extra.invalid'],
    ['media-stream-camera', 'ask'],
    ['profile.default_content_setting_values.media_stream_camera', 'ask'],
  ]) {
    await activate(page);
    assert.ok(await raw(page, args), 'Not refused: ' + JSON.stringify(args));
    assert.deepEqual(await defaults(upstream), before, JSON.stringify(args));
  }
  // The same kind of message with a supported value proves the gesture was usable.
  const value = opposite(before.camera);
  await activate(page);
  await tell(page, 'wayfinchSet', 'camera', value);
  await shows(page, {camera: value});
  assert.deepEqual(await defaults(upstream), {...before, camera: value});
}

async function checkNetworkHidden(page) {
  for (const key of ['localNetwork', 'loopback']) {
    await page.wait('!saved.' + key + ' && !' + input(key) + '.checkVisibility()');
    await activate(page);
    assert.ok(await raw(page, [key, 'block']), key + ' must be unavailable');
  }
}

// The development browser has an in-memory policy simulator. This only
// runs in a separate disposable instance and never writes machine policy.
async function checkManagedDefaults(open) {
  const page = await openSettings(open);
  await shows(page, all('ask'));
  const simulation = await open('chrome://policy/test', undefined, true);
  await simulation.wait('document.body.dataset.initialized === "true" && ' +
      '!!document.querySelector("#revert-applied-policies")');
  const proxy = '(await import("chrome://policy/test/policy_test_browser_proxy.js")).PolicyTestBrowserProxy';
  const policies = Object.entries({
    VideoCaptureAllowed: false,
    AudioCaptureAllowed: false,
    DefaultGeolocationSetting: 2,
    DefaultNotificationsSetting: 2,
    LocalNetworkAccessRestrictionsTemporaryOptOut: true,
  }).map(([name, value]) => ({
    namespace: 'chrome', name, value, source: 5, scope: 0, level: 1, // Mandatory platform user policy.
  }));
  try {
    await simulation.js(`(async () => {
      await ${proxy}.applyTestPolicies(JSON.stringify(${JSON.stringify(policies)}), "");
    })()`);
    for (const key of ['camera', 'microphone', 'location', 'notifications']) {
      await page.wait(`saved.${key}.value === "block" && !saved.${key}.editable && ${input(key)}.disabled`);
      await activate(page);
      assert.ok(await raw(page, [key, 'ask']), key + ' must stay locked');
    }
    await checkNetworkHidden(page);
  } finally {
    await simulation.js(`(async () => ${proxy}.revertTestPolicies())()`);
  }
  // A refused write must not appear later when the policy is lifted.
  await shows(page, all('ask'));
}

export async function checkPermissions(browser, data) {
  assert.ok(!fs.existsSync(data), 'Permission checks need a new profile');
  // Two loopback origins: one gets site exceptions, the other uses the defaults.
  const servers = [0, 1].map(() => http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><title>Permission fixture</title>');
  }));
  try {
    for (const server of servers) {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    }
    const [site, other] = servers.map(server => 'http://127.0.0.1:' + server.address().port);
    const final = {...all('block'), camera: 'ask'};
    let exact;

    await browser(async (open, send) => {
      const page = await open();
      await page.wait(settled);
      const upstream = await openUpstream(open);
      const first = await defaults(upstream);
      for (const key of keys) {
        assert.ok(['ask', 'block'].includes(first[key]), key + ' starts as ' + first[key]);
        assert.deepEqual(await page.js('saved.' + key), {value: first[key], editable: true}, key);
        assert.deepEqual(await page.js('[...' + input(key) +
            '.options].filter(option => !option.disabled && !option.hidden).map(option => option.value).sort()'),
            ['ask', 'block'], key + ' choices');
      }
      await shows(page, first);
      exact = await addExceptions(upstream, site);
      await show(send, page);
      // This must precede every real key press or click on the page.
      await checkGesture(page, upstream, first);

      // Change each default both ways. Nothing else may move with it.
      const expected = {...first};
      for (const key of keys) {
        for (const value of [opposite(first[key]), first[key]]) {
          await choose(send, page, key, value);
          expected[key] = value;
          assert.deepEqual(await defaults(upstream), expected, key + ' ' + value);
        }
      }
      for (const key of keys) {
        if (expected[key] !== 'block') await choose(send, page, key, 'block');
      }
      assert.deepEqual(await defaults(upstream), all('block'));
      await checkRefusals(page, upstream);
      assert.deepEqual(await exceptions(upstream), exact, 'Defaults must leave site exceptions alone');

      // Every window is visible, so each must follow without being focused.
      const second = await openSettings(open);
      await shows(second, final);
      assert.equal(await page.js('document.hidden'), false, 'The first window must stay visible');
      for (const value of ['ask', 'block']) {
        for (const key of keys) await tell(upstream, 'setDefaultValueForContentType', types[key], value);
        await shows(page, all(value));
        await shows(second, all(value));
      }
      await choose(send, second, 'camera', 'ask');
      await shows(page, final);
      assert.deepEqual(await defaults(upstream), final);
      assert.deepEqual(await exceptions(upstream), exact, 'Live updates must leave site exceptions alone');
    }, 'settings', data);

    await browser(async open => {
      const page = await openSettings(open);
      await shows(page, final);
      const upstream = await openUpstream(open);
      assert.deepEqual(await defaults(upstream), final, 'Permission defaults must survive a restart');
      assert.deepEqual(await exceptions(upstream), exact, 'Site exceptions must survive a restart');
      // Notifications need no hardware or Windows privacy setting to query.
      const query = 'navigator.permissions.query({name: "notifications"}).then(status => status.state)';
      const allowed = await open(site + '/', undefined, true);
      assert.equal(await allowed.js(query), 'granted', 'The site exception must win over the default');
      const ordinary = await open(other + '/', undefined, true);
      assert.equal(await ordinary.js(query), 'denied', 'Other sites must use the blocked default');
    }, false, data);

    // A browser that cannot enforce local network prompts should not offer
    // a working-looking choice. Its other default permissions still work.
    await browser(async (open, send) => {
      const page = await openSettings(open);
      await checkNetworkHidden(page);
      // Exercise the permission variant with separate approximate and
      // precise location settings, as well as the usual variant above.
      await choose(send, page, 'location', 'block');
      await choose(send, page, 'location', 'ask');
    }, false, data + '-alternate', [
      '--disable-features=LocalNetworkAccessChecks', '--enable-features=ApproximateGeolocationPermission',
    ]);
    await browser(async open => {
      await checkNetworkHidden(await openSettings(open));
    }, false, data + '-warn', [
      '--enable-features=LocalNetworkAccessChecks:LocalNetworkAccessChecksWarn/true',
    ]);
    await browser(checkManagedDefaults, false, data + '-managed');
  } finally {
    for (const server of servers) {
      server.close();
      server.closeAllConnections();
    }
  }
  console.log('Site permission defaults, refusals, exceptions, policy, live windows and restart passed');
}

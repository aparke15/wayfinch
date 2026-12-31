// SPDX-License-Identifier: MPL-2.0
'use strict';

const palettes = ['Saffron', 'Harbor', 'Bluejay', 'Fern', 'Bramble', 'Iris', 'Canyon', 'Graphite'];
const modes = ['system', 'light', 'dark'];
const permissions = ['camera', 'microphone', 'location', 'notifications', 'localNetwork', 'loopback'];
const reports = ['analytics', 'usage'];
// These leave the browser, so each needs the installation state that supports it.
const windowsActions = {maintenance: 'installed', defaultApps: 'registered'};
const setupErrors = {
  maintenance: 'Wayfinch Setup didn’t open. Try again, or open Installed apps in Windows Settings and choose Modify for Wayfinch Development.',
  defaultApps: 'Windows Settings didn’t open. Try again, or open it from the Start menu and go to Apps, then Default apps.',
};
const switches = ['windowColors', 'verticalTabs', 'tabSearch', 'wideAddress', 'fullUrls', 'home',
  'bookmarkButton', 'featuresButton', 'sidebarButton', 'askDownload', 'searchSuggestions'];
const readError = 'Could not read settings. Reload this page to try again.';
const find = selector => document.querySelector(selector);
const root = document.documentElement;
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
let look = {palette: 'Saffron', mode: 'system'};
let saved;  // The last complete state from the browser.
const pending = [];  // The profile worker returns snapshots in request order.
let readNext = false;
function asset(palette, name, dark) {
  const folder = palette.toLowerCase() + '/';
  return folder + name + (dark ? '-dark' : '') + '.svg';
}

for (const palette of palettes) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  const tile = document.createElement('span');
  const mark = document.createElement('img');
  const name = document.createElement('span');
  input.type = 'radio';
  input.name = 'palette';
  input.id = 'palette-' + palette.toLowerCase();
  input.value = palette;
  tile.className = 'tile';
  tile.dataset.palette = palette;
  mark.alt = '';
  name.textContent = palette;
  tile.append(mark);
  label.append(input, tile, name);
  find('#palettes .choices').append(label);
}

function renderLook() {
  const {palette, mode} = look;
  const dark = mode === 'dark' || (mode === 'system' && systemDark.matches);
  root.dataset.palette = palette;
  root.dataset.mode = mode;
  find('#lockup').src = asset(palette, 'lockup', dark);
  find('#about-mark').src = asset(palette, 'mark', dark);
  find('#icon').href = asset(palette, 'mark', systemDark.matches);
  for (const choice of palettes) {
    find('#palette-' + choice.toLowerCase() + ' + .tile img').src = asset(choice, 'mark', dark);
  }
  find('#palette-' + palette.toLowerCase()).checked = true;
  find('#mode-' + mode).checked = true;
}

function note(id, text) {
  const node = find('#' + id + '-note');
  node.textContent = text;
  node.hidden = !text;
}

function restriction(setting) {
  return !setting ? 'This setting is unavailable.'
      : setting.editable ? '' : 'This setting is managed and can’t be changed here.';
}

// A closed select changes with every arrow key. Stage each choice separately
// until the user confirms it, and discard stale proposals on provider changes.
function searchPicker(key, nameKey, id, windows) {
  const select = find('#' + key);
  const actions = find('#' + id + '-actions');
  let signature;
  let proposed;

  function update() {
    const engine = saved[key];
    const name = saved[nameKey];
    const choices = engine?.value && engine.options?.length ? engine.options :
        [{value: '', name: engine?.loading ? 'Loading…' : engine?.editable ? 'Choose a search engine' :
            name || (engine?.managed ? 'Disabled by policy' : 'Unavailable')}, ...(engine?.options ?? [])];
    // A background preference change must not disturb a focused select.
    const next = JSON.stringify(choices);
    if (signature !== next) {
      select.replaceChildren(...choices.map(({value, name}) => {
        const option = document.createElement('option');
        option.value = value;
        option.disabled = !value;
        option.textContent = name;
        return option;
      }));
      signature = next;
      proposed = undefined;
    }
    if (!engine?.editable || proposed?.previous !== engine.value) proposed = undefined;
    select.value = proposed?.value ?? engine?.value ?? '';
    const losingFocus = !proposed && (document.activeElement?.parentElement === actions ||
        (!engine?.editable && document.activeElement === select));
    select.disabled = !engine?.editable;
    actions.hidden = !proposed;
    find('#current-' + id).textContent = !proposed ? '' : 'Not saved yet. ' +
        (name && engine.value ? windows + ' still use ' + name + '.' : 'No search engine is selected.');
    const more = id === 'private-search' ? 'More private search settings' : 'More search settings';
    note(key, engine?.unavailable ? 'Private windows are unavailable in this profile.' :
        engine?.loading ? 'Loading search engines…' :
        engine?.managed ? restriction(engine) :
        select.disabled ? 'See “' + more + '” for available engines.' : '');
    if (losingFocus) (select.disabled ? find('#browsing-title') : select).focus();
  }

  select.addEventListener('change', () => {
    if (!saved?.[key]?.editable) return;
    const previous = saved[key].value;
    const value = select.value;
    proposed = value !== previous && saved[key].options.some(item => item.value === value)
        ? {previous, value} : undefined;
    update();
  });
  find('#cancel-' + id).addEventListener('click', () => {
    proposed = undefined;
    update();
    select.focus();
  });
  find('#apply-' + id).addEventListener('click', event => {
    if (!event.isTrusted || !proposed) return;
    const {value} = proposed;
    proposed = undefined;
    actions.hidden = true;
    change(key, value);
    select.focus();
  });
  return update;
}

const renderSearch = searchPicker('searchEngine', 'searchName', 'search', 'Regular windows');
const renderPrivateSearch = searchPicker('privateSearchEngine', 'privateSearchName', 'private-search', 'Private windows');

function render() {
  const {appearance, bookmarks, startup} = saved;
  look = {palette: appearance.palette, mode: appearance.mode};
  renderLook();
  find('#palettes').disabled = !!appearance.unreadable;
  find('#modes').disabled = !!appearance.unreadable;
  note('appearance', appearance.unreadable
      ? 'Could not read appearance settings. Your file was left intact.' : '');

  for (const key of switches) {
    const control = find('#' + key);
    control.checked = saved[key]?.value === true;
    control.disabled = !saved[key]?.editable;
    note(key, restriction(saved[key]));
  }
  // Some windows cannot use vertical tabs, so there is nothing to offer.
  find('#verticalTabs-row').hidden = saved.verticalTabs?.unavailable === true;

  find('#bookmarks-never').hidden = !bookmarks?.canHide;
  for (const key of ['bookmarks', 'sidebar']) {
    find('#' + key).value = saved[key]?.value ?? '';
    find('#' + key).disabled = !saved[key]?.editable;
    note(key, restriction(saved[key]));
  }

  find('#permissions').hidden = !permissions.some(key => saved[key]);
  for (const key of permissions) {
    const setting = saved[key];
    const select = find('#' + key);
    find('#' + key + '-row').hidden = !setting;
    select.disabled = !setting?.editable;
    if (!setting) continue;
    // A different provider may have set a value we never offer as a choice.
    const other = find('#' + key + '-other');
    other.hidden = setting.value === 'ask' || setting.value === 'block';
    other.value = other.hidden ? '' : setting.value;
    other.textContent = other.hidden ? '' : setting.value === 'allow' ? 'Allowed' : 'Custom';
    select.value = setting.value;
    note(key, restriction(setting));
  }

  const custom = startup?.value === 'custom';
  find('#startup-custom').hidden = !custom;
  find('#startup').value = startup?.value ?? '';
  find('#startup').disabled = custom || !startup?.editable;
  note('startup', restriction(startup) || (custom ? 'Change this in startup pages below.' : ''));
  find('#startup-link').textContent = custom ? 'Edit startup pages' : 'Choose specific startup pages';

  renderSearch();
  renderPrivateSearch();
  const privateEngine = saved.privateSearchEngine;
  find('#private-search-more').hidden = !!(privateEngine?.editable || privateEngine?.managed ||
      privateEngine?.loading || privateEngine?.unavailable);
  const {reporting} = saved;
  find('#collection').hidden = !reporting;
  find('#reporting').hidden = !reporting;
  find('#reporting').textContent = reporting
      ? 'All profiles · Brave product analytics ' + (reporting.analytics ? 'on' : 'off') +
          ' · Usage reporting ' + (reporting.usage ? 'on' : 'off') : '';
  for (const key of reports) {
    const action = find('#stop-' + key);
    const visible = reporting?.[key] && saved.canStopReporting?.[key];
    if (!visible && document.activeElement === action) find('#collection-title').focus();
    action.hidden = !visible;
  }
  find('#brave-version').textContent = saved.build?.brave || '—';
  find('#chromium-version').textContent = saved.build?.chromium || '—';
  // Only an installed copy has a release version, and its record can be missing.
  const release = saved.build?.installed === true && saved.build.version;
  find('#release-version').textContent = release ? 'Version ' + release : '';
  find('#release-version').hidden = !release;
  find('#credits').hidden = saved.build?.credits !== true;
  for (const [name, needs] of Object.entries(windowsActions)) {
    const visible = saved.build?.[needs] === true;
    if (!visible && document.activeElement === find('#' + name)) find('#about-title').focus();
    find('#' + name + '-row').hidden = !visible;
  }
  find('#feature-summary').textContent = appearance.recording
      ? 'Recall is recording pages for this session.'
      : appearance.blocking && appearance.recall ? 'Request blocking and Recall search are on.'
      : appearance.blocking ? 'Request blocking is on.'
      : appearance.recall ? 'Recall search is on. Recording is off.'
      : 'No optional features are on.';
  root.dataset.ready = '';
}

function say(text) {
  find('#message').textContent = text;
}

// Coalesce observer notifications while requests are outstanding. A user
// change has to reach the host during its own activation, even on a slow disk.
function advance() {
  if (!pending.length && readNext) {
    readNext = false;
    pending.push({});
    chrome.send('wayfinchSettings');
  }
  const busy = pending.some(item => item.key || !saved);
  find('#settings').setAttribute('aria-busy', String(!!busy));
}

function wasSaved(data, {key, value}) {
  if (reports.includes(key)) return data.reporting?.[key] === false;
  return key === 'palette' || key === 'mode'
      ? data.appearance[key] === value : data[key]?.value === value;
}

window.wayfinchSettings = data => {
  const answered = pending.shift();
  const superseded = answered?.key && pending.some(item => item.key === answered.key);
  const valid = palettes.includes(data?.appearance?.palette) && modes.includes(data.appearance.mode);
  if (valid) saved = data;

  if (data?.error && !superseded) {
    say(data.error);
  } else if (answered?.key) {
    // A newer choice for the same setting will report its own result.
    if (!superseded && !(valid && wasSaved(data, answered))) {
      say('Could not save that change. Showing the saved setting.');
    }
  } else if (!valid) {
    say(readError);
  } else if (find('#message').textContent === readError) {
    say('');
  }

  // Keep choices on screen until the last one settles.
  if (saved && !pending.length) render();
  advance();
};

function change(key, value) {
  say('');
  pending.push({key, value});
  chrome.send('wayfinchSet', [key, value]);
  advance();
}

for (const key of ['palette', 'mode']) {
  find('#' + key + 's').addEventListener('change', ({target}) => {
    look[key] = target.value;
    renderLook();
    change(key, look[key]);
  });
}
for (const key of switches) {
  const control = find('#' + key);
  control.addEventListener('change', () => change(key, control.checked));
}
for (const key of ['bookmarks', 'sidebar', 'startup', ...permissions]) {
  const control = find('#' + key);
  control.addEventListener('change', () => change(key, control.value));
}
for (const key of reports) {
  find('#stop-' + key).addEventListener('click', event => {
    if (event.isTrusted && saved?.reporting?.[key] && saved.canStopReporting?.[key] &&
        !pending.some(item => item.key === key)) change(key, false);
  });
}

for (const button of document.querySelectorAll('[data-open]')) {
  button.addEventListener('click', event => {
    const name = button.dataset.open;
    const needs = windowsActions[name];
    if (!event.isTrusted || (needs && saved?.build?.[needs] !== true)) return;
    // Clear the last failure so that the same one is announced again.
    if (needs) say('');
    chrome.send('wayfinchOpen', [name]);
  });
}

// Follow the top of the reading area, below the section links on small screens.
const links = [...document.querySelectorAll('nav a')];
function markSection(link) {
  for (const item of links) {
    if (item === link) item.setAttribute('aria-current', 'true');
    else item.removeAttribute('aria-current');
  }
}
function followScroll() {
  const room = root.scrollHeight - window.innerHeight;
  const line = room > 0 && window.scrollY >= room - 1 ? window.innerHeight :
      Math.min(154, window.innerHeight * .3);
  markSection(links.findLast(link => find(link.hash).getBoundingClientRect().top <= line) ?? links[0]);
}
document.addEventListener('scroll', followScroll, {passive: true});
for (const link of links) {
  // The jump's own scroll event runs first in the frame. The chosen link wins.
  link.addEventListener('click', () => requestAnimationFrame(() => markSection(link)));
}

function refresh() {
  readNext = true;
  advance();
}
function show() {
  say('');
  refresh();
}
window.wayfinchChanged = () => {
  if (!document.hidden) refresh();
};
// This answers no request, so saves in progress still settle in order.
window.wayfinchSetupFailed = name => {
  if (Object.hasOwn(setupErrors, name)) say(setupErrors[name]);
};
systemDark.addEventListener('change', renderLook);
window.addEventListener('pageshow', show);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) show();
});
renderLook();

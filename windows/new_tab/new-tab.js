// SPDX-License-Identifier: MPL-2.0
'use strict';

const palettes = ['Saffron', 'Harbor', 'Bluejay', 'Fern', 'Bramble', 'Iris', 'Canyon', 'Graphite'];
const modes = ['system', 'light', 'dark'];
const find = selector => document.querySelector(selector);
const root = document.documentElement;
const query = find('#query');
const panel = find('#appearance');
const message = find('#appearance-status');
const welcome = find('#welcome');
const setup = find('#setup-button');
const privateWindow = find('#private-window');
let setupChosen = false;
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
let current = {palette: 'Saffron', mode: 'system'};
// One entry per unanswered request: the user's change, or undefined for a read.
const requests = [];
const refused = new Set();
let awaiting = 0;
let changed = false;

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

function render() {
  const {palette, mode} = current;
  const dark = mode === 'dark' || (mode === 'system' && systemDark.matches);
  root.dataset.palette = palette;
  root.dataset.mode = mode;
  root.toggleAttribute('data-dark', dark);
  find('#lockup').src = asset(palette, 'lockup', dark);
  find('#icon').href = asset(palette, 'mark', systemDark.matches);
  for (const choice of palettes) {
    find('#palette-' + choice.toLowerCase() + ' + .tile img').src = asset(choice, 'mark', dark);
  }
  find('#palette-' + palette.toLowerCase()).checked = true;
  find('#mode-' + mode).checked = true;
  find('#look-name').textContent = palette + ' · ' + mode[0].toUpperCase() + mode.slice(1);
}

// The native profile offers the welcome to one visible document. Manual
// changes stay here, including while a profile refresh is in flight.
function showSetup(open) {
  if (!open) showEngines(false);
  setup.hidden = open;
  welcome.hidden = !open;
}
function openSetup() {
  setupChosen = true;
  showSetup(true);
  find('#welcome-title').focus();
}
setup.addEventListener('click', openSetup);
// The old welcome address can land on an existing new tab. Consume the
// explicit request once, so a reload or restore won't reopen setup.
function requestedSetup() {
  if (document.hidden || window.location.hash !== '#quick-setup') return;
  window.history.replaceState(null, '', window.location.pathname);
  openSetup();
}
window.addEventListener('hashchange', requestedSetup);
find('#dismiss-welcome').addEventListener('click', () => {
  if (saving !== undefined) return;
  setupChosen = true;
  showSetup(false);
  query.focus();
});
window.wayfinchProvider = name => {
  find('#provider-name').textContent = name || 'Review search settings';
};

// The host sends this list only after the user opens it. Choosing a radio
// stages a proposal, and only the confirm button sends it. The host checks the
// ID again, because the engine can disappear before the message arrives.
const engineButton = find('#welcome-search');
const enginePanel = find('#search-choice');
const engineChoices = find('#engines .choices');
const engineStatus = find('#engine-status');
const applyEngine = find('#apply-engine');
const cancelEngine = find('#cancel-engine');
const searchSettings = find('#search-settings');
let engines;
let engineList;
let proposed;
let saving;
let reading = false;
let readAgain = false;
// Whether the unanswered read was sent after the unanswered save.
let readAfterSave = false;
let reveal = false;
// Kept until the user acts, so a follow-up read does not erase the reason.
let engineNotice = '';

function readEngines() {
  if (reading) {
    readAgain = true;
    return;
  }
  reading = true;
  readAgain = false;
  readAfterSave = saving !== undefined;
  chrome.send('wayfinchSearchChoices');
}

function showEngines(open) {
  enginePanel.hidden = !open;
  engineButton.setAttribute('aria-expanded', String(open));
  proposed = undefined;
  engineNotice = '';
  reveal = open;
  if (!open) return;
  renderEngines();
  readEngines();
}

function closeEngines() {
  if (saving !== undefined) return;
  showEngines(false);
  engineButton.focus();
}

// From confirmation until the host replies, nothing here may close the panel or
// start another action, or the result would be lost. Use aria-disabled because
// disabling a focused control drops keyboard focus.
function setSaving(value) {
  saving = value;
  const radios = Array.from(engineChoices.children, label => label.children[0]);
  for (const control of [find('#dismiss-welcome'), engineButton, applyEngine, cancelEngine,
    searchSettings, ...radios]) {
    control.setAttribute('aria-disabled', String(value !== undefined));
  }
}

function renderEngines() {
  const editable = engines?.editable === true;
  const options = engines?.options ?? [];
  const focused = document.activeElement;
  const onRadio = focused?.name === 'engine';
  const next = JSON.stringify([engines?.value, options]);
  const rebuilt = engineList !== next;
  if (rebuilt) {
    engineChoices.replaceChildren(...options.map(({value, name}) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      const text = document.createElement('span');
      const title = document.createElement('bdi');
      input.type = 'radio';
      input.name = 'engine';
      input.value = value;
      title.textContent = name;
      text.append(title);
      if (value === engines.value) {
        const mark = document.createElement('span');
        mark.className = 'value';
        mark.textContent = ' Current';
        text.append(mark);
      }
      label.append(input, text);
      return label;
    }));
    engineList = next;
  }
  const picked = saving ?? proposed?.value ?? engines?.value;
  let checked;
  for (const label of engineChoices.children) {
    const [input] = label.children;
    input.disabled = !editable;
    input.checked = input.value === picked;
    if (input.checked) checked = input;
  }
  // Keep the button enabled while saving, so it does not drop focus.
  const ready = editable && (!!proposed || saving !== undefined);
  applyEngine.hidden = cancelEngine.hidden = !editable;
  applyEngine.disabled = !ready;
  const text = saving !== undefined ? 'Saving your choice…'
      : !engines || engines.loading ? 'Loading search engines…'
      : engines.managed ? 'This choice is managed and can’t be changed here.'
      : !editable ? 'No other search engine is available here. More search settings shows the full list.'
      : proposed ? 'Not saved yet. Regular windows still use ' + proposed.from + '.' : engineNotice;
  // Do not make screen readers repeat the same message.
  if (engineStatus.textContent !== text) engineStatus.textContent = text;
  // Replacing, disabling or hiding a control must not lose the user's place.
  if ((onRadio && (rebuilt || !editable)) || (focused === applyEngine && !ready) ||
      (focused === cancelEngine && !editable)) {
    (editable && checked || engineButton).focus();
  }
}

window.wayfinchSearchChoices = state => {
  const answer = typeof state?.chosen === 'boolean';
  // Replies come in order. A later read answered first means that the save got
  // no reply, so settle it from the current choice instead of waiting forever.
  const settled = saving !== undefined && (answer || readAfterSave);
  if (!answer) reading = readAfterSave = false;
  engines = state?.searchEngine ?? {};
  if (typeof state?.searchName === 'string') window.wayfinchProvider(state.searchName);
  if (settled) {
    const wanted = saving;
    setSaving(undefined);
    proposed = undefined;
    if (engines.value === wanted) {
      // The button now shows the saved name and is announced with it. Leave
      // focus alone if the user has moved on, such as to the search box.
      if (enginePanel.contains(document.activeElement)) closeEngines();
      else showEngines(false);
      return;
    }
    engineNotice = 'Could not change the search engine. Showing the saved choice.';
    renderEngines();
    return;
  }
  // While saving, keep the panel as it is. The save's own reply redraws it.
  if (enginePanel.hidden || saving !== undefined) return;
  // Discard a proposal if the current choice or the proposed engine changed.
  if (proposed && !(engines.editable && engines.value === proposed.previous &&
      engines.options.some(item => item.value === proposed.value && item.name === proposed.name))) {
    proposed = undefined;
    engineNotice = 'The search engine choices changed. Review them and choose again.';
  }
  renderEngines();
  if (reveal && !engines.loading) {
    reveal = false;
    enginePanel.scrollIntoView({block: 'nearest'});
  }
  if (readAgain && !document.hidden) readEngines();
};
window.wayfinchSearchChanged = () => {
  if (!enginePanel.hidden && !document.hidden) readEngines();
};

engineButton.addEventListener('click', () => {
  if (saving === undefined) showEngines(enginePanel.hidden);
});
engineChoices.addEventListener('change', ({target}) => {
  if (saving !== undefined) {
    renderEngines();  // Put the selection back on the engine being saved.
    return;
  }
  if (!engines?.editable) return;
  const name = value => engines.options.find(item => item.value === value)?.name;
  const {value} = target;
  engineNotice = '';
  proposed = value !== engines.value && name(value) !== undefined
      ? {value, name: name(value), previous: engines.value, from: name(engines.value)} : undefined;
  renderEngines();
});
applyEngine.addEventListener('click', event => {
  if (!event.isTrusted || !proposed || saving !== undefined) return;
  setSaving(proposed.value);
  renderEngines();
  chrome.send('wayfinchSetSearchEngine', [saving]);
});
cancelEngine.addEventListener('click', closeEngines);
enginePanel.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
  event.preventDefault();
  closeEngines();
});
searchSettings.addEventListener('click', event => {
  if (event.isTrusted && saving === undefined) chrome.send('wayfinchSearchSettings');
});

// The host offers this only while the window's own command can run, and checks
// again on click. The shortcut is the one assigned in this profile, if any.
function showPrivateWindow(state) {
  const shortcut = state?.privateShortcut || '';
  privateWindow.hidden = state?.privateWindow !== true;
  privateWindow.title = 'New private window' + (shortcut && ' (' + shortcut + ')');
  find('#private-shortcut').textContent = shortcut;
}
privateWindow.addEventListener('click', event => {
  if (event.isTrusted) chrome.send('wayfinchPrivateWindow');
});

// Any request sent after a change notification already reads the new state.
function request(name, args = [], change) {
  changed = false;
  awaiting = requests.push(change);
  chrome.send(name, args);
}

// Every request gets one reply, in order. Show a choice at once, then let only
// the newest reply settle it so quick changes do not jump backwards.
window.wayfinchHome = state => {
  showPrivateWindow(state);
  // A visibility refresh can already be queued when the first reply arrives.
  // It must not discard the one-time invitation or reopen a dismissed one.
  if (!setupChosen && state?.welcome === true) {
    setupChosen = true;
    showSetup(true);
  }
  if (!setupChosen) showSetup(false);
  // Check each change against its own reply. Another window may change the same
  // field before the last reply, and that is not a failed save.
  const change = requests.shift();
  awaiting = requests.length;
  if (change) {
    if (state?.[change.key] === change.value) refused.delete(change.key);
    else refused.add(change.key);
  }
  if (awaiting) return;
  if (changed && !document.hidden) request('wayfinchHome');
  if (!palettes.includes(state?.palette) || !modes.includes(state.mode)) return;
  const text = state.unreadable ? 'Could not read appearance settings. Your file was left intact.'
      : refused.size ? 'Could not save that choice. Showing the saved appearance.' : '';
  // A follow-up read must not make screen readers repeat the same message.
  if (message.textContent !== text) message.textContent = text;
  current = {palette: state.palette, mode: state.mode};
  window.wayfinchProvider(state.searchName);
  find('#feature-summary').textContent = state.recording
      ? 'Recall is recording pages for this session.'
      : state.blocking && state.recall ? 'Request blocking and Recall search are on.'
      : state.blocking ? 'Request blocking is on.'
      : state.recall ? 'Recall search is on. Recording is off.'
      : 'No optional features are on.';
  render();
  find('#palettes').disabled = !!state.unreadable;
  find('#modes').disabled = !!state.unreadable;
  root.toggleAttribute('data-ready', true);
};

// Forget a reported refusal, but keep any that belongs to unfinished changes.
function forget() {
  if (!requests.some(Boolean)) refused.clear();
}

// Send only the field the user changed. The other one may be out of date here.
panel.addEventListener('change', ({target: {name: key, value}}) => {
  current = {...current, [key]: value};
  forget();
  message.textContent = '';
  render();
  request('wayfinchAppearance', [key, value], {key, value});
});

panel.addEventListener('toggle', event => {
  if (event.newState === 'open') find('input[name="palette"]:checked')?.focus();
});

window.wayfinchNavigationError = () => {
  find('#navigation-status').textContent = 'Use a web address or search terms. Internal pages open from the address bar.';
  query.focus();
};
query.addEventListener('input', () => { find('#navigation-status').textContent = ''; });

find('#search').addEventListener('submit', event => {
  event.preventDefault();
  const input = query.value.trim();
  if (input) chrome.send('wayfinchNavigate', [input]);
  else query.focus();
});

find('#features').addEventListener('click', () => chrome.send('wayfinchFeatures'));
find('#settings').addEventListener('click', event => {
  if (event.isTrusted) chrome.send('wayfinchOpenSettings');
});

document.addEventListener('keydown', event => {
  if (event.key !== '/' || event.defaultPrevented || event.isComposing || event.repeat ||
      event.ctrlKey || event.altKey || event.metaKey || event.target === query) return;
  event.preventDefault();
  panel.hidePopover();
  query.focus();
  query.select();
});

// Another tab may have changed the profile's appearance.
function refresh() {
  requestedSetup();
  forget();
  request('wayfinchHome');
  if (!enginePanel.hidden) readEngines();
}
// While requests are unanswered, remember the notification and read once after.
window.wayfinchChanged = () => {
  if (document.hidden) return;
  if (awaiting) changed = true;
  else request('wayfinchHome');
};
systemDark.addEventListener('change', render);
window.addEventListener('pageshow', refresh);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
render();

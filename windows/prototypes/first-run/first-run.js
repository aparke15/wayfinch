// SPDX-License-Identifier: MPL-2.0
// Page logic for the first-run prototype. It uses the same message style as
// new_tab/new-tab.js. docs/first-run.md lists what the browser must answer.
'use strict';

const palettes = {Saffron: '06', Harbor: '01', Bluejay: '02', Fern: '03', Bramble: '04', Iris: '05', Canyon: '07', Graphite: '08'};
const find = selector => document.querySelector(selector);
const root = document.documentElement;
const query = find('#query');
const welcome = find('#welcome');
const setup = find('#setup-button');
const setupNote = find('#setup-note');
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
let look = {palette: 'Saffron', mode: 'system'};
let setupChosen = false;

// Do not make screen readers repeat an unchanged message.
function say(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

/* Radio lists shared by both search choices and the bookmark sources. */
function drawPicks(box, group, options, current) {
  const drawn = JSON.stringify([options, current]);
  if (box.dataset.drawn === drawn) return;
  box.dataset.drawn = drawn;
  box.replaceChildren(...options.map(({value, name, detail}) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    const text = document.createElement('span');
    const title = document.createElement('bdi');
    input.type = 'radio';
    input.name = group;
    input.value = value;
    title.textContent = name;
    text.append(title);
    const extra = value === current ? 'Current' : detail;
    if (extra) {
      const mark = document.createElement('span');
      mark.className = 'value';
      mark.textContent = ' ' + extra;
      text.append(mark);
    }
    label.append(input, text);
    return label;
  }));
}

/* Each step opens in place. Several can be open, so opening one never throws
   away an unsaved choice in another. */
function step(id, {opened = () => {}, closed = () => {}} = {}) {
  const row = find(`#${id}-row`);
  const panel = find(`#${id}-panel`);
  const show = open => {
    if (open === !panel.hidden) return;
    panel.hidden = !open;
    row.setAttribute('aria-expanded', String(open));
    (open ? opened : closed)();
    if (open) row.scrollIntoView({block: 'nearest'});
  };
  const leave = () => {
    show(false);
    row.focus();
  };
  row.addEventListener('click', () => show(panel.hidden));
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    leave();
  });
  return {row, panel, show, leave, get open() { return !panel.hidden; }};
}

/* Regular and private search have separate proposals, saves and messages. */
function searchStep({id, message, windows, listKey, nameKey}) {
  const value = find(`#${id}-value`);
  const reset = () => { proposed = undefined; notice = ''; };
  const it = step(id, {
    opened() {
      reset();
      askedAgain = !!saving;
      render();
      chrome.send('wayfinchSearchChoices');
    },
    closed: reset,
  });
  const part = selector => it.panel.querySelector(selector);
  const picks = part('.picks');
  const apply = part('.apply');
  const keep = part('.keep');
  let list;
  let name = '';
  let proposed;
  let saving;
  let askedAgain = false;
  let notice = '';

  function render() {
    const editable = list?.editable === true;
    const focused = document.activeElement;
    const lost = picks.contains(focused);
    drawPicks(picks, id, editable ? list.options : [], list?.value);
    const picked = saving?.value ?? proposed?.value ?? list?.value;
    for (const input of picks.querySelectorAll('input')) {
      input.checked = input.value === picked;
      input.setAttribute('aria-disabled', String(!!saving));
    }
    const ready = editable && !!(proposed || saving);
    part('fieldset').hidden = !!list && !list.loading && !editable;
    apply.hidden = keep.hidden = !editable;
    apply.disabled = !ready;
    apply.setAttribute('aria-disabled', String(!!saving));
    part('.more').hidden = !!list?.unavailable;
    say(part('.note'), saving ? 'Saving your choice…'
        : !list || list.loading ? 'Loading search engines…'
        : list.unavailable ? 'Private windows are unavailable in this profile.'
        : list.managed ? 'This choice is managed and can’t be changed here.' + (name && ` ${windows} use ${name}.`)
        : !editable ? 'No other search engine is available here. More search settings shows the full list.'
        : proposed ? `Not saved yet. ${windows} still use ${proposed.from}.` : notice);
    // Redrawing, hiding or disabling a control must not lose the user's place.
    if ((lost && !picks.contains(focused)) || (focused === apply && !ready) || (focused === keep && !editable)) {
      (picks.querySelector(':checked') ?? it.row).focus();
    }
  }

  picks.addEventListener('change', ({target}) => {
    if (!saving) {
      const label = wanted => list.options.find(item => item.value === wanted)?.name;
      notice = '';
      proposed = target.value === list.value ? undefined
          : {value: target.value, name: label(target.value), previous: list.value, from: label(list.value) ?? name};
    }
    render();
  });
  apply.addEventListener('click', event => {
    if (!event.isTrusted || !proposed || saving) return;
    saving = proposed;
    render();
    chrome.send(message, [saving.value]);
  });
  keep.addEventListener('click', it.leave);
  part('.more').addEventListener('click', event => {
    if (event.isTrusted) chrome.send('wayfinchSearchSettings');
  });

  return {
    show: it.show,
    get open() { return it.open; },
    // What Done leaves behind, so an unsaved choice is never dropped silently.
    unsaved: () => proposed && !saving ? `${windows} still use ${proposed.from}. Your search choice wasn’t saved.` : '',
    named(text, unavailable) {
      name = text ?? '';
      say(value, unavailable ? 'Unavailable' : name || 'Review search settings');
    },
    receive(state) {
      list = state[listKey] ?? {};
      this.named(state[nameKey], list.unavailable);
      // Replies come in order, so a read asked after the save and answered first
      // means the save got no reply. Settle it from the current choice.
      const reply = typeof state.chosen === 'boolean';
      if (saving && (reply ? state.kind === id : askedAgain)) {
        const wanted = saving;
        saving = proposed = undefined;
        askedAgain = false;
        if (list.value === wanted.value) {
          if (it.panel.contains(document.activeElement)) it.leave();
          else it.show(false);
          return;
        }
        notice = 'Could not change the search engine. Showing the saved choice.';
        if (welcome.hidden) say(setupNote, `Could not change the search engine. ${windows} still use ${name}.`);
      } else if (!saving && proposed && !(list.editable && list.value === proposed.previous &&
          list.options.some(item => item.value === proposed.value && item.name === proposed.name))) {
        proposed = undefined;
        notice = 'The search engine choices changed. Review them and choose again.';
      }
      if (it.open) render();
    },
  };
}

const regular = searchStep({
  id: 'regular', message: 'wayfinchSetSearchEngine', windows: 'Regular windows',
  listKey: 'searchEngine', nameKey: 'searchName',
});
const privately = searchStep({
  id: 'private', message: 'wayfinchSetPrivateSearchEngine', windows: 'Private windows',
  listKey: 'privateSearchEngine', nameKey: 'privateSearchName',
});
window.wayfinchSearchChoices = state => {
  regular.receive(state);
  privately.receive(state);
};
window.wayfinchSearchChanged = () => {
  if (regular.open || privately.open) chrome.send('wayfinchSearchChoices');
};

/* Bookmarks. The browser owns the import, so it outlives this page. */
let imports = {status: 'idle'};
let watching = false;
const bookmarks = step('bookmarks', {
  opened() { drawImport(); chrome.send('wayfinchImportSources'); },
});
const importPicks = bookmarks.panel.querySelector('.picks');
const importStart = find('#import-start');
const importCancel = find('#import-cancel');
const importLater = find('#import-later');
const openBookmarks = find('#open-bookmarks');

function importText({status, source, sources, count, folder}) {
  switch (status) {
    case 'managed': return 'Importing bookmarks is managed and can’t be used here.';
    case 'running': return `Importing bookmarks from ${source}. You can keep browsing or close this tab.`;
    case 'done': return `Added ${count.toLocaleString()} ${count === 1 ? 'bookmark' : 'bookmarks'} from ${source} ` +
        (folder ? `to the “${folder}” folder on your bookmarks bar.` : 'to your bookmarks bar.');
    case 'empty': return `No bookmarks found in ${source}. Nothing was added.`;
    case 'busy': return `${source} is open, so its bookmarks can’t be read. Close it and try again. Nothing was added.`;
    case 'failed': return `Could not read the bookmarks in ${source}. Nothing was added. ` +
        'Try again, or export them there and use a bookmarks file.';
    case 'cancelled': return 'Import canceled. Nothing was added.';
    case 'interrupted': return `Wayfinch closed before the import from ${source} finished. ` +
        'Check your bookmarks before you try again, because importing twice adds copies.';
    case 'ready': return sources?.length ? '' : 'No other browsers found. You can still use a bookmarks file.';
    default: return 'Looking for other browsers…';
  }
}
const importValues = {
  managed: 'Managed', running: 'Importing…', empty: 'Nothing to import', busy: 'Not imported', failed: 'Not imported',
  cancelled: 'Not imported', interrupted: 'Last import didn’t finish',
};

function drawImport() {
  const {status, sources, count} = imports;
  say(find('#bookmarks-value'), status === 'done' ? `${count.toLocaleString()} added`
      : importValues[status] ?? 'Import from another browser');
  if (!bookmarks.open) return;
  const focused = document.activeElement;
  const running = status === 'running';
  const choosable = !!sources && !running && status !== 'managed';
  bookmarks.panel.querySelector('fieldset').hidden = running || status === 'managed';
  const picked = importPicks.querySelector(':checked')?.value;
  drawPicks(importPicks, 'source', choosable
      ? [...sources, {value: 'file', name: 'Bookmarks file', detail: 'HTML, from Brave or any other browser'}] : []);
  const again = [...importPicks.querySelectorAll('input')].find(input => input.value === picked);
  if (again) again.checked = true;
  // Say this only when copies can really appear.
  const repeat = choosable && imports.hasBookmarks && status !== 'interrupted' ? 'Importing the same bookmarks again adds copies.' : '';
  say(bookmarks.panel.querySelector('.note'), [importText(imports), repeat].filter(Boolean).join(' '));
  importStart.hidden = !choosable;
  drawImportStart();
  importCancel.hidden = !running;
  importCancel.removeAttribute('aria-disabled');
  say(importLater, status === 'done' || running || status === 'managed' ? 'Close' : 'Not now');
  openBookmarks.hidden = !['done', 'interrupted'].includes(status);
  // A control that just disappeared cannot keep focus.
  if (bookmarks.panel.contains(focused) && !focused.checkVisibility() ||
      focused === importStart && importStart.disabled) importLater.focus();
}
function drawImportStart() {
  const picked = importPicks.querySelector(':checked')?.value;
  importStart.disabled = !picked;
  say(importStart, picked === 'file' ? 'Choose file…' : 'Import bookmarks');
}
importPicks.addEventListener('change', drawImportStart);
importStart.addEventListener('click', event => {
  const picked = importPicks.querySelector(':checked')?.value;
  if (event.isTrusted && picked) chrome.send('wayfinchImport', [picked]);
});
importCancel.addEventListener('click', event => {
  if (!event.isTrusted || importCancel.getAttribute('aria-disabled') === 'true') return;
  // Wait for the browser. The bookmarks may have arrived just before the click.
  importCancel.setAttribute('aria-disabled', 'true');
  chrome.send('wayfinchImportCancel');
});
importLater.addEventListener('click', bookmarks.leave);
openBookmarks.addEventListener('click', event => {
  if (event.isTrusted) chrome.send('wayfinchOpenBookmarks');
});
window.wayfinchImport = state => {
  imports = state;
  drawImport();
  // With setup closed, report an import that this page saw running.
  if (state.status === 'running') watching = true;
  else if (watching) {
    watching = false;
    if (welcome.hidden) say(setupNote, importText(state));
  }
};

/* Optional features are explained here and changed only on their own page. */
const features = step('features');
for (const id of ['#features', '#setup-features']) {
  find(id).addEventListener('click', event => {
    if (event.isTrusted) chrome.send('wayfinchFeatures');
  });
}

/* Setup itself. */
function showSetup(open) {
  if (!open) for (const item of [regular, privately, bookmarks, features]) item.show(false);
  setup.hidden = open;
  welcome.hidden = !open;
}
function openSetup() {
  setupChosen = true;
  say(setupNote, '');
  showSetup(true);
  find('#welcome-title').focus();
}
setup.addEventListener('click', openSetup);
// The app menu opens setup through this address, once.
function requestedSetup() {
  if (document.hidden || location.hash !== '#quick-setup') return;
  history.replaceState(null, '', location.pathname + location.search);
  openSetup();
}
window.addEventListener('hashchange', requestedSetup);
find('#dismiss-welcome').addEventListener('click', () => {
  const left = [regular.unsaved(), privately.unsaved()].filter(Boolean).join(' ');
  setupChosen = true;
  showSetup(false);
  say(setupNote, left || (imports.status === 'running' ? importText(imports) : ''));
  query.focus();
});

window.wayfinchHome = state => {
  // The browser alone decides whether a required choice is pending.
  find('#required-choice').hidden = !state.required;
  document.body.toggleAttribute('data-required', !!state.required);
  if (!setupChosen && state.welcome === true) {
    setupChosen = true;
    showSetup(true);
  }
  if (!setupChosen) showSetup(false);
  find('#private-window').hidden = state.privateWindow !== true;
  find('#private-shortcut').textContent = state.privateShortcut || '';
  regular.named(state.searchName);
  privately.named(state.privateSearchName, state.privateUnavailable);
  const interrupted = state.import.status === 'interrupted';
  say(find('#welcome-title'), interrupted ? 'Welcome back' : 'Welcome to Wayfinch');
  say(find('#welcome-text'), interrupted ? 'Your last bookmark import didn’t finish. Open Bookmarks to see what to do.'
      : 'You’re ready to browse. Everything here is optional. Find it later under Quick setup.');
  if (!bookmarks.open) window.wayfinchImport(state.import);
  const summary = state.recording ? 'Recall is recording pages for this session.'
      : state.blocking && state.recall ? 'Request blocking and Recall search are on.'
      : state.blocking ? 'Request blocking is on.'
      : state.recall ? 'Recall search is on. Recording is off.' : 'No optional features are on.';
  say(find('#feature-summary'), summary);
  say(find('#features-value'), state.recording ? 'Recall is recording'
      : [state.blocking && 'Request blocking', state.recall && 'Recall search'].filter(Boolean).join(', ') || 'All off');
  say(find('#blocking-state'), state.blocking ? 'On' : 'Off');
  say(find('#recall-state'), state.recording ? 'Recording this session' : state.recall ? 'Search on, recording off' : 'Off');
  look = {palette: state.palette, mode: state.mode};
  drawLook();
  find('#palettes').disabled = find('#modes').disabled = false;
  root.toggleAttribute('data-ready', true);
};
window.wayfinchChanged = () => chrome.send('wayfinchHome');

/* The rest of the new tab, as shipped. */
const asset = (palette, name, dark) => `../../../brand/${palettes[palette]}-${palette}/${name}${dark ? '-dark' : ''}.svg`;
for (const palette of Object.keys(palettes)) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  const tile = document.createElement('span');
  const mark = document.createElement('img');
  const name = document.createElement('span');
  Object.assign(input, {type: 'radio', name: 'palette', id: 'palette-' + palette.toLowerCase(), value: palette});
  tile.className = 'tile';
  tile.dataset.palette = palette;
  mark.alt = '';
  name.textContent = palette;
  tile.append(mark);
  label.append(input, tile, name);
  find('#palettes .choices').append(label);
}
function drawLook() {
  const {palette, mode} = look;
  const dark = mode === 'dark' || (mode === 'system' && systemDark.matches);
  root.dataset.palette = palette;
  root.dataset.mode = mode;
  root.toggleAttribute('data-dark', dark);
  find('#lockup').src = asset(palette, 'lockup', dark);
  find('#icon').href = asset(palette, 'mark', systemDark.matches);
  for (const tile of document.querySelectorAll('.tile')) tile.firstChild.src = asset(tile.dataset.palette, 'mark', dark);
  find('#palette-' + palette.toLowerCase()).checked = true;
  find('#mode-' + mode).checked = true;
  say(find('#look-value'), palette + ' · ' + mode[0].toUpperCase() + mode.slice(1));
}
const appearance = find('#appearance');
appearance.addEventListener('change', ({target: {name, value}}) => {
  look = {...look, [name]: value};
  drawLook();
  chrome.send('wayfinchAppearance', [name, value]);
});
appearance.addEventListener('toggle', event => {
  if (event.newState === 'open') find('input[name="palette"]:checked').focus();
});
systemDark.addEventListener('change', drawLook);

find('#search').addEventListener('submit', event => {
  event.preventDefault();
  if (query.value.trim()) chrome.send('wayfinchNavigate', [query.value.trim()]);
  else query.focus();
});
find('#settings').addEventListener('click', () => chrome.send('wayfinchOpenSettings'));
find('#private-window').addEventListener('click', () => chrome.send('wayfinchPrivateWindow'));
document.addEventListener('keydown', event => {
  if (event.key !== '/' || event.defaultPrevented || event.isComposing || event.repeat ||
      event.ctrlKey || event.altKey || event.metaKey || event.target === query) return;
  event.preventDefault();
  appearance.hidePopover();
  query.focus();
});

drawLook();
requestedSetup();
chrome.send('wayfinchHome');

// SPDX-License-Identifier: MPL-2.0
// Stand-in for the browser. It answers the page's messages from fixture data
// and never reads a real profile. sessionStorage plays the part of the profile,
// so a reload behaves like another tab. None of this file belongs in the product.
'use strict';

(() => {
  const engines = ['Brave', 'Google', 'DuckDuckGo', 'Qwant', 'Bing', 'Startpage', 'Ecosia']
      .map((name, index) => ({value: 'db:' + (index + 1), name}));
  const sources = [
    {value: 'src:1', name: 'Microsoft Edge Personal'},
    {value: 'src:2', name: 'Google Chrome Person 1'},
    {value: 'src:3', name: 'Mozilla Firefox'},
  ];
  const base = {
    palette: 'Saffron', mode: 'system', welcome: true, required: false,
    regular: 'db:1', private: 'db:1', searchManaged: false, privateAllowed: true, saves: 'work',
    sources, importManaged: false, outcome: 'done', bookmarks: 0,
    import: {status: 'idle'}, blocking: false, recall: false, recording: false,
  };
  const scenarios = {
    fresh: ['First visit', {}],
    returning: ['Coming back later', {welcome: false, palette: 'Harbor', regular: 'db:3', private: 'db:6', bookmarks: 142}],
    'no-browsers': ['No other browser found', {sources: []}],
    'import-running': ['Import still running in a new tab', {import: {status: 'running', source: sources[0].name}}],
    'import-empty': ['Nothing to import', {outcome: 'empty'}],
    'import-busy': ['Other browser is open', {outcome: 'busy'}],
    'import-failed': ['Import fails', {outcome: 'failed'}],
    'import-interrupted': ['Closed during an import', {import: {status: 'interrupted', source: sources[1].name}}],
    managed: ['Managed search and import', {searchManaged: true, importManaged: true, regular: 'db:4'}],
    'private-off': ['Private windows turned off', {privateAllowed: false}],
    'save-refused': ['Search choice is refused', {saves: 'refuse'}],
    'no-reply': ['Browser stops answering', {saves: 'silent'}],
    'features-on': ['Features already in use', {welcome: false, blocking: true, recall: true, recording: true}],
    required: ['Required choice pending', {required: true}],
  };

  const key = 'wayfinch-first-run-prototype';
  const wanted = new URLSearchParams(location.search).get('scenario');
  let name = Object.hasOwn(scenarios, wanted ?? '') ? wanted : 'fresh';
  let profile = JSON.parse(sessionStorage.getItem(key) ?? 'null');
  const fresh = () => ({...structuredClone(base), ...structuredClone(scenarios[name][1]), scenario: name});
  if (profile?.scenario !== name) profile = fresh();
  const save = () => sessionStorage.setItem(key, JSON.stringify(profile));
  save();

  let timer;
  const later = run => setTimeout(run, 120);
  const nameOf = value => engines.find(item => item.value === value)?.name ?? '';

  function home() {
    const state = {
      palette: profile.palette, mode: profile.mode,
      searchName: nameOf(profile.regular),
      // A managed default also controls private windows.
      privateSearchName: !profile.privateAllowed ? '' : nameOf(profile.searchManaged ? profile.regular : profile.private),
      privateUnavailable: !profile.privateAllowed,
      privateWindow: profile.privateAllowed, privateShortcut: 'Ctrl+Shift+N',
      blocking: profile.blocking, recall: profile.recall, recording: profile.recording,
      import: importState(), required: profile.required,
    };
    // Offered once, and never spent while a required choice is pending.
    if (profile.welcome && !profile.required && !document.hidden) {
      state.welcome = true;
      profile.welcome = false;
      save();
    }
    window.wayfinchHome(state);
  }

  function choices(extra = {}) {
    const managed = {managed: true, editable: false, value: '', options: []};
    window.wayfinchSearchChoices({
      ...extra,
      searchName: nameOf(profile.regular),
      searchEngine: profile.searchManaged ? managed : {editable: true, value: profile.regular, options: engines},
      privateSearchName: nameOf(profile.searchManaged ? profile.regular : profile.private),
      privateSearchEngine: !profile.privateAllowed ? {unavailable: true}
          : profile.searchManaged ? managed : {editable: true, value: profile.private, options: engines},
    });
  }

  function importState() {
    if (profile.importManaged) return {status: 'managed'};
    return {...profile.import, hasBookmarks: profile.bookmarks > 0};
  }
  function setImport(state) {
    profile.import = state;
    save();
    window.wayfinchImport(importState());
  }
  function finishImport(source) {
    if (profile.outcome !== 'done') return setImport({status: profile.outcome, source, sources: profile.sources});
    // The engine fills an empty bar directly. Otherwise it makes a folder on it.
    const folder = profile.bookmarks ? 'Imported' : '';
    profile.bookmarks += 142;
    setImport({status: 'done', source, count: 142, folder, sources: profile.sources});
  }

  function setEngine(kind, value) {
    if (profile.saves === 'silent') return;
    const allowed = profile.saves === 'work' && !profile.searchManaged && nameOf(value) &&
        (kind === 'regular' || profile.privateAllowed);
    if (allowed) profile[kind] = value;
    save();
    later(() => choices({kind, chosen: !!allowed}));
  }

  const handlers = {
    wayfinchHome: () => later(home),
    wayfinchAppearance: ([field, value]) => {
      profile[field] = value;
      save();
      later(home);
    },
    wayfinchSearchChoices: () => later(choices),
    wayfinchSetSearchEngine: ([value]) => setEngine('regular', value),
    wayfinchSetPrivateSearchEngine: ([value]) => setEngine('private', value),
    // Looking for browsers starts only here, after the person opens the step.
    wayfinchImportSources: () => {
      if (profile.importManaged || profile.import.status === 'running') return later(() => window.wayfinchImport(importState()));
      const status = profile.import.status === 'idle' ? 'ready' : profile.import.status;
      setTimeout(() => setImport({...profile.import, status, sources: profile.sources}), 500);
    },
    wayfinchImport: ([value]) => {
      const source = value === 'file' ? 'bookmarks.html' : profile.sources.find(item => item.value === value)?.name;
      if (!source || profile.importManaged || profile.import.status === 'running') {
        return later(() => window.wayfinchImport(importState()));
      }
      later(() => setImport({status: 'running', source}));
      timer = setTimeout(() => finishImport(source), 4000);
    },
    wayfinchImportCancel: () => {
      if (profile.import.status !== 'running') return;
      clearTimeout(timer);
      later(() => setImport({status: 'cancelled', sources: profile.sources}));
    },
  };

  window.chrome ??= {};
  chrome.send = (message, args = []) => {
    document.querySelector('#sent').textContent = 'Sent: ' + message + (args.length ? ' ' + JSON.stringify(args) : '');
    (window.prototypeHost.sent).push([message, ...args]);
    // Anything without a handler would leave the page. The bar shows its name.
    handlers[message]?.(args);
  };

  const go = scenario => {
    sessionStorage.removeItem(key);
    location.href = location.pathname + '?scenario=' + scenario;
  };
  const picker = document.querySelector('#scenario');
  picker.append(...Object.entries(scenarios).map(([value, [text]]) => new Option(text, value, false, value === name)));
  picker.addEventListener('change', () => go(picker.value));
  document.querySelector('#start-over').addEventListener('click', () => go(name));
  document.querySelector('#another-tab').addEventListener('click', () => location.reload());
  document.querySelector('#restart').addEventListener('click', () => {
    // An unfinished import earns one more offer of setup. Nothing else does.
    profile.welcome = profile.import.status === 'running';
    profile.import = profile.welcome ? {status: 'interrupted', source: profile.import.source} : {status: 'idle'};
    profile.recording = false;  // Approval never outlives a session.
    save();
    location.reload();
  });

  // A running import belongs to the profile, so another tab sees it finish.
  if (profile.import.status === 'running' && name !== 'import-running') {
    timer = setTimeout(() => finishImport(profile.import.source), 4000);
  }

  const slot = document.querySelector('#required-choice');
  const box = document.createElement('div');
  const title = document.createElement('h1');
  const text = document.createElement('p');
  const done = document.createElement('button');
  box.className = 'placeholder';
  title.textContent = 'Placeholder for a required choice';
  text.textContent = 'Assignment B3 decides the regions, contents, order, wording and whether browsing waits. ' +
      'This box covers the page only so the hand-off to setup can be tried.';
  done.type = 'button';
  done.id = 'finish-required';
  done.textContent = 'Pretend it is complete';
  done.addEventListener('click', () => {
    profile.required = false;
    save();
    window.wayfinchChanged();
  });
  box.append(title, text, done);
  slot.append(box);

  window.prototypeHost = {
    sent: [],
    scenarios: Object.keys(scenarios),
    // Another window saves a different engine.
    changeElsewhere(kind, value) {
      profile[kind] = value;
      save();
      window.wayfinchSearchChanged();
    },
  };
})();

// SPDX-License-Identifier: MPL-2.0
'use strict';

// A stand-in for the browser host, with made-up pages in memory. It follows
// profile.cc and page.cc where they already have a behavior. The feature card
// uses the facts, permissions and steps of ../features. Recall's additions are
// listed in docs/recall-controls.md. It proves nothing about the real host.
globalThis.createRecallHost = ({now = () => Date.now(), later = run => setTimeout(run, 60)} = {}) => {
  const DAY = 864e5;
  const DEFAULTS = '# Starting list, shortened for this prototype\nmail.example\nbank.example\nclinic.example';
  const fresh = [
    ['Balcony garden', 'https://garden.example/balcony', 'garden.example', 'The first saffron crocus opened this morning.', 1],
    ['Seed swap notes', 'https://club.garden.example/seeds', 'garden.example', 'Bring saffron and thyme seed to the swap.', 12],
    ['Slow bread', 'https://bread.example/slow?step=2', 'bread.example', 'Rest the dough overnight before shaping.', 40],
    ['Tide tables', 'https://harbor.example/tides', 'harbor.example', 'High water at the north pier.', 120],
  ];
  const visits = [
    ['Repotting herbs', 'https://garden.example/herbs', 'garden.example', 'Thyme and sage prefer gritty soil.'],
    ['Rye starter', 'https://bread.example/rye', 'bread.example', 'Feed the starter with warm water.'],
    ['Statement', 'https://bank.example/statement', 'bank.example', 'This page is on the sensitive list.'],
  ];
  const s = {
    facts: undefined, index: false, lists: null, damaged: false, pages: [],
    keepDays: 0, session: 0, failing: false, error: '', visit: 0,
  };
  let revision = 0;  // Changes with the state, but not with the session's page count.
  let epoch = 0;  // Changes when a list of results is no longer valid.
  let results = [];  // Pages at the positions the page last saw. Null once deleted.
  let receive = () => {};

  // A small subset of the real rules, enough to show each answer.
  const entries = text => text.split('\n').map((raw, i) => ({line: i + 1, text: raw.trim().toLowerCase()}))
      .filter(({text}) => text && !text.startsWith('#'));
  const badLine = text => entries(text).find(({text}) =>
      !/^[a-z0-9*-]+(\.[a-z0-9*-]+)*(\/[^?#\\]*)?$/.test(text))?.line;
  const listed = (url, ...lists) => lists.some(list => entries(list).some(({text}) => {
    const [, host, path] = /^https?:\/\/([^/]+)([^#?]*)/.exec(url);
    const cut = text.indexOf('/');
    const name = cut < 0 ? text : text.slice(0, cut);
    const body = name.split('*').map(part => part.replace(/\./g, '\\.')).join('.*');
    return new RegExp('^(?:[^.]+\\.)*' + body + '$').test(host) && (cut < 0 || path.startsWith(text.slice(cut)));
  }));
  const older = days => days ? s.pages.filter(page => page.at < now() - days * DAY) : [];
  const drop = gone => {
    s.pages = s.pages.filter(page => !gone.includes(page));
    const positions = results.flatMap((page, i) => gone.includes(page) ? [i] : []);
    for (const i of positions) results[i] = null;
    return positions;
  };
  const snapshot = (result = null, reply = false) => structuredClone({
    revision, network: 'online', setup: true, result: result && {id: 'recall', ...result}, reply,
    features: {recall: s.facts},
    recall: s.facts.running ? {
      epoch, saved: s.session, readable: !s.damaged, keepDays: s.keepDays, error: s.error,
      sensitive: s.damaged ? '' : s.lists?.[0] ?? DEFAULTS, excluded: s.damaged ? '' : s.lists?.[1] ?? '',
    } : null,
  });
  const publish = () => receive('snapshot', snapshot());
  const expire = () => { results = []; ++epoch; };
  const answer = (op, ok, more = {}) => {
    ++revision;
    later(() => receive('snapshot', snapshot({op, ok, ...more}, true)));
  };
  const reply = (name, make) => later(() => receive(name, make()));

  // An action on the feature card, by the rules in the feature manager design.
  function change(op) {
    const context = {network: 'online', setup: true};
    if (!FeatureStates.operations('recall', s.facts, context).includes(op)) {
      answer(op, false, {code: 'refused'});
      return;
    }
    const code = {enable: 'start', resume: 'start', retry: 'start', disable: 'save', remove: 'save', deleteData: 'delete'}[op];
    const {feature, result} = FeatureHost.step('recall', s.facts, op, s.failing ? code : undefined);
    s.facts = feature;
    if (result?.ok) {
      s.error = '';
      expire();
      if (feature.running) drop(older(s.keepDays));
      if (op === 'deleteData') Object.assign(s, {pages: [], index: false, lists: null, damaged: false, keepDays: 0});
    }
    ++revision;
    later(() => receive('snapshot', snapshot(result, true)));
  }

  const idle = () => s.facts.running && !s.facts.recording && !s.failing;

  // Recall's own messages, all from its panels.
  const messages = {
    check({token, lists}) {
      const bad = lists.map(badLine);
      const list = bad.findIndex(Boolean);
      reply('checked', () => ({
        token, invalid: list < 0 ? null : {list, line: bad[list]},
        matches: list < 0 ? s.pages.filter(page => listed(page.url, ...lists)).length : 0,
      }));
    },
    start({lists}) {
      s.error = '';
      const ready = s.facts.running && !s.facts.recording && !s.damaged;
      const ok = ready && !s.failing && !lists.some(badLine);
      if (ok) {
        Object.assign(s, {lists, index: true, session: 0});
        Object.assign(s.facts, {recording: true, data: 'present'});
        drop(s.pages.filter(page => listed(page.url, ...lists)));
        expire();
      } else if (ready) {
        s.error = 'Recording could not start. Check the site lists and the protected files in this profile.';
      }
      answer('start', ok);
    },
    stop() {
      // The real host drops the capture session before the worker replies.
      s.facts.recording = false;
      answer('stop', true);
    },
    search({query}) {
      const recent = query === 'after:1970-01-01';
      const hits = s.pages.filter(page => recent ||
          (page.title + ' ' + page.text).toLowerCase().includes(query.toLowerCase()))
          .sort((a, b) => b.at - a.at).slice(0, 20);
      results = [...hits];
      reply('results', () => !s.index ? 'missing' : JSON.stringify(hits.map(({title, url, site, text, at}) =>
          ({title, url, site, snippet: recent ? '' : text, lastSeen: at}))));
    },
    forget({position, scope}) {
      const page = results[position];
      if (!page || !idle()) {
        answer('forget', false);
        return;
      }
      const host = url => new URL(url).hostname;
      const gone = s.pages.filter(other => scope === 'site'
          ? host(other.url) === page.site || host(other.url).endsWith('.' + page.site)
          : other.url.split('#')[0] === page.url.split('#')[0]);
      answer('forget', true, {count: gone.length, removed: drop(gone)});
    },
    clear() {
      const ok = idle();
      if (ok) {
        drop([...s.pages]);
        expire();
      }
      answer('clear', ok);
    },
    age: ({days}) => reply('age', () => ({days, matches: older(days).length})),
    retain({days}) {
      const ok = idle();
      const gone = ok ? older(days) : [];
      if (ok) s.keepDays = days;
      answer('retain', ok, {count: gone.length, removed: drop(gone)});
    },
    open: () => {},
  };
  // Reading is harmless, and a stop must never be refused as out of date.
  const anytime = ['stop', 'check', 'search', 'age', 'open'];

  return {
    state: s,
    listen: callback => { receive = callback; },
    send(op, {revision: seen, ...more} = {}) {
      if (op === 'inspect') later(() => receive('snapshot', snapshot(null, true)));
      else if (!anytime.includes(op) && seen !== revision) {
        later(() => receive('snapshot', snapshot({op, ok: false, code: 'stale'}, true)));
      } else if (Object.hasOwn(messages, op)) messages[op](more);
      else change(op);
    },
    scene(name) {
      const [key, facts, more] = {
        absent: ['available/on-device', {}],
        removed: ['available/on-device', {data: 'present'}],
        off: ['off/ready'],
        on: ['active/on'],
        recording: ['active/on', {recording: true}],
        lists: ['active/on', {}, {damaged: true}],
        paused: ['paused/ready'],
        failed: ['failed/start'],
        settings: ['failed/settings'],
      }[name];
      s.facts = {...FeatureFixtures.make('recall', key).feature, ...facts};
      const kept = s.facts.data === 'present';
      Object.assign(s, {
        index: kept, lists: kept ? [DEFAULTS, ''] : null, damaged: false, keepDays: 0, session: 0, failing: false, error: '',
        pages: kept ? fresh.map(([title, url, site, text, days]) => ({title, url, site, text, at: now() - days * DAY})) : [],
        ...more,
      });
      expire();
      ++revision;
      publish();
    },
    // What the browser does without this page asking.
    visit() {
      const [title, url, site, text] = visits[s.visit++ % visits.length];
      if (!s.facts.recording || listed(url, ...s.lists)) return false;
      if (s.failing) {
        s.facts.recording = false;
        s.error = 'Recording stopped because Recall could not update the encrypted index.';
        ++revision;
      } else {
        s.pages = [...s.pages.filter(page => page.url !== url), {title, url, site, text, at: now()}];
        ++s.session;
      }
      publish();
      return true;
    },
    menuStop() {
      s.facts.recording = false;
      ++revision;
      publish();
    },
    restart() {
      s.facts.recording = false;
      Object.assign(s, {session: 0, error: ''});
      if (s.facts.running) drop(older(s.keepDays));
      expire();
      ++revision;
      publish();
    },
  };
};

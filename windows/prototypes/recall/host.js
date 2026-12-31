// SPDX-License-Identifier: MPL-2.0
'use strict';

// A stand-in for the browser host, with made-up pages in memory. It follows
// profile.cc and page.cc where they already have a behavior. Additions are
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
    module: 0, recording: false, index: false, key: false, lists: null, damaged: false,
    pages: [], keepDays: 0, session: 0, failing: false, error: '', visit: 0,
  };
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
  const present = () => s.index || s.key || !!s.lists || s.damaged;

  function status(request, extra = {}) {
    const on = s.module === 2;
    return {
      request,
      recall: {state: s.module, available: true, active: on},
      capture: on ? {
        recording: s.recording, saved: s.session, readable: !s.damaged,
        sensitive: s.damaged ? '' : s.lists?.[0] ?? DEFAULTS, excluded: s.damaged ? '' : s.lists?.[1] ?? '',
      } : undefined,
      data: {present: present(), keepDays: s.keepDays},
      captureError: s.error, ...extra,
    };
  }
  const reply = (name, make) => later(() => receive(name, make()));
  const answer = (request, extra) => reply('status', () => status(request, extra));
  const changed = expired => receive('changed', expired);

  const messages = {
    inspect: () => answer('inspect'),
    change(action) {
      const from = {install: [0], enable: [1], disable: [2], remove: [1, 2]}[action];
      if (action === 'disable' || action === 'remove') s.recording = false;
      const ok = !!from?.includes(s.module) && !s.failing;
      if (ok) {
        s.module = {install: 1, enable: 2, disable: 1, remove: 0}[action];
        s.error = '';
        results = [];
        if (action === 'enable') drop(older(s.keepDays));
      }
      answer(action, {changed: ok});
    },
    check(token, ...lists) {
      const bad = lists.map(badLine);
      const list = bad.findIndex(Boolean);
      reply('checked', () => ({
        token, invalid: list < 0 ? null : {list, line: bad[list]},
        matches: list < 0 ? s.pages.filter(page => listed(page.url, ...lists)).length : 0,
      }));
    },
    start(...lists) {
      s.error = '';
      if (s.module === 2 && !s.recording && !s.damaged) {
        if (s.failing || lists.some(badLine)) {
          s.error = 'Recording could not start. Check the site lists and the protected files in this profile.';
        } else {
          s.lists = lists;
          s.index = s.key = s.recording = true;
          s.session = 0;
          drop(s.pages.filter(page => listed(page.url, ...lists)));
          results = [];
        }
      }
      answer('start');
    },
    stop() {
      // The real host drops the capture session before the worker replies.
      s.recording = false;
      answer('stop');
    },
    search(query) {
      const recent = query === 'after:1970-01-01';
      const hits = s.pages.filter(page => recent ||
          (page.title + ' ' + page.text).toLowerCase().includes(query.toLowerCase()))
          .sort((a, b) => b.at - a.at).slice(0, 20);
      results = [...hits];
      reply('results', () => !s.index ? 'missing' : JSON.stringify(hits.map(({title, url, site, text, at}) =>
          ({title, url, site, snippet: recent ? '' : text, lastSeen: at}))));
    },
    forget(position, scope) {
      const page = results[position];
      if (!page || s.recording || s.failing) {
        answer('forget', {forgotten: false});
        return;
      }
      const host = url => new URL(url).hostname;
      const gone = s.pages.filter(other => scope === 'site'
          ? host(other.url) === page.site || host(other.url).endsWith('.' + page.site)
          : other.url.split('#')[0] === page.url.split('#')[0]);
      answer('forget', {forgotten: true, count: gone.length, removed: drop(gone)});
    },
    clear() {
      const ok = s.module === 2 && !s.recording && !s.failing;
      if (ok) drop([...s.pages]);
      answer('clear', {forgotten: ok});
    },
    age: days => reply('age', () => ({days, matches: older(days).length})),
    retain(days) {
      const ok = s.module === 2 && !s.recording && !s.failing;
      const gone = ok ? older(days) : [];
      if (ok) s.keepDays = days;
      answer('retain', {retained: ok, count: gone.length, removed: drop(gone)});
    },
    erase(remove) {
      s.recording = false;
      const ok = !s.failing;
      if (ok) {
        s.pages = results = [];
        s.index = s.key = s.damaged = false;
        s.lists = null;
        s.keepDays = 0;
      }
      if (remove) s.module = 0;
      answer(remove ? 'remove' : 'erase', {erased: ok, changed: true});
    },
    open: () => {},
  };

  return {
    state: s,
    listen: callback => { receive = callback; },
    send(name, ...args) {
      if (!Object.hasOwn(messages, name)) throw new Error('Unknown message ' + name);
      messages[name](...args);
    },
    scene(name) {
      Object.assign(s, {
        module: {absent: 0, off: 1}[name] ?? 2, recording: name === 'recording', damaged: name === 'unreadable',
        index: name !== 'absent', key: name !== 'absent', lists: name === 'absent' ? null : [DEFAULTS, ''],
        pages: name === 'absent' ? [] : fresh.map(([title, url, site, text, days]) =>
            ({title, url, site, text, at: now() - days * DAY})),
        keepDays: 0, session: 0, failing: false, error: '',
      });
      results = [];
      changed(true);
    },
    // What the browser does without this page asking.
    visit() {
      const [title, url, site, text] = visits[s.visit++ % visits.length];
      if (!s.recording || listed(url, ...s.lists)) return false;
      if (s.failing) {
        s.recording = false;
        s.error = 'Recording stopped because Recall could not update the encrypted index.';
      } else {
        s.pages = [...s.pages.filter(page => page.url !== url), {title, url, site, text, at: now()}];
        ++s.session;
      }
      changed(false);
      return true;
    },
    menuStop() {
      s.recording = false;
      changed(false);
    },
    restart() {
      s.recording = false;
      s.session = 0;
      s.error = '';
      if (s.module === 2) drop(older(s.keepDays));
      changed(true);
    },
  };
};

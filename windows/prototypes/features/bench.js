// SPDX-License-Identifier: MPL-2.0
// Prototype controls. The address holds every choice, so any view can be
// linked or captured, for example ?recall=paused/ready&palette=Iris&mode=dark
'use strict';

(() => {
const params = new URLSearchParams(location.search);
const palettes = {Saffron: '06', Harbor: '01', Bluejay: '02', Fern: '03', Bramble: '04', Iris: '05', Canyon: '07', Graphite: '08'};
const outcomes = {ok: 'Works', offline: 'Download: goes offline', interrupted: 'Download: interrupted',
  server: 'Download: no response', disk: 'Download: disk full', altered: 'Download: altered file',
  write: 'Download: can’t save', start: 'Turn on fails', save: 'Turn off or remove fails',
  delete: 'Delete fails', setup: 'Setup doesn’t open'};
const pick = (name, list, fallback) => list.includes(params.get(name)) ? params.get(name) : fallback;

function fill(name, options, value) {
  const select = find(`#bench [name=${name}]`);
  select.replaceChildren(...Object.entries(options).map(([key, label]) => new Option(label, key, false, key === value)));
  return select;
}

const keys = FeatureFixtures.keys;
const keyNames = Object.fromEntries(keys.map(key => [key, key.replace('/', ' · ')]));
const chosen = {blocking: pick('blocking', keys, 'off/ready'), recall: pick('recall', keys, 'available/download')};
fill('blocking', keyNames, chosen.blocking);
fill('recall', keyNames, chosen.recall);

const root = document.documentElement;
const palette = pick('palette', Object.keys(palettes), 'Saffron');
const mode = pick('mode', ['system', 'light', 'dark'], 'system');
fill('palette', Object.fromEntries(Object.keys(palettes).map(name => [name, name])), palette);
find('#bench [name=mode]').value = root.dataset.mode = mode;
root.dataset.palette = palette;
const art = `../../../brand/${palettes[palette]}-${palette}/`;
const dark = find('header source');
dark.media = mode === 'dark' ? 'all' : mode === 'light' ? 'not all' : '(prefers-color-scheme: dark)';
dark.srcset = art + 'lockup-dark.svg';
find('header img').src = art + 'lockup.svg';
find('#icon').href = art + 'mark.svg';

// About 40% longer with accents, like a translation. Brackets show cut text.
const accents = {a: 'á', e: 'é', i: 'ï', o: 'ö', u: 'ü', n: 'ñ', c: 'ç', s: 'š'};
function lengthen(text) {
  if (!text.trim()) return text;
  const words = text.trim().split(/\s+/);
  const extra = words.slice(0, Math.ceil(words.length * .4)).join(' ');
  return '[' + `${text.trim()} ${extra}`.replace(/[aeioucns]/g, letter => accents[letter]) + ']';
}
if (params.get('text') === 'long') {
  find('#bench [name=text]').value = 'long';
  say = lengthen;
  const walker = document.createTreeWalker(find('main'), NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  for (const node of texts) node.data = lengthen(node.data);
}

const next = pick('next', Object.keys(outcomes), 'ok');
fill('next', outcomes, next).addEventListener('change', event => host.setNext(event.target.value));

const events = find('#events [name=event]');
function listEvents() {
  const {network, setup} = snapshot;
  const choices = {};
  for (const id of ['blocking', 'recall']) {
    const key = FeatureStates.variantOf(snapshot.features[id], network);
    for (const row of FeatureHost.transitions) {
      if (row.by === 'host' && row.from === key && !row.facts && !['receive', 'check', 'finish'].includes(row.event)) {
        choices[`${id} ${row.event}`] = `${FeatureStates.features[id].name}: ${FeatureHost.eventNames[row.event]}`;
      }
    }
  }
  choices['quiet'] = 'Another window makes a change this page hasn’t seen';
  const key = JSON.stringify(choices);
  if (events.dataset.key === key) return;
  events.dataset.key = key;
  events.replaceChildren(...Object.entries(choices).map(([value, label]) => new Option(label, value)));
}
find('#events').addEventListener('submit', event => {
  event.preventDefault();
  if (events.value === 'quiet') return host.changeQuietly();
  host.happen(...events.value.split(' '));
});

const blocking = FeatureFixtures.make('blocking', chosen.blocking);
const recall = FeatureFixtures.make('recall', chosen.recall);
if (blocking.feature.data === 'present') rules.value = '||ads.example^$script';
if (params.has('recording')) recall.feature.recording = recall.feature.running;
if (params.has('bare')) find('#bench').hidden = true;
for (const id of (params.get('open') ?? '').split(',').filter(id => ['blocking', 'recall'].includes(id))) {
  find(`#${id} .storage`).open = true;
}
host = FeatureHost.createHost({
  blocking: blocking.feature, recall: recall.feature,
  network: [blocking, recall].some(({network}) => network === 'offline') ? 'offline' : 'online',
  setup: params.get('setup') !== 'none', next,
  delay: params.has('hold') ? 1e9 : Number(params.get('delay') ?? 300),
  notify: value => { update(value); listEvents(); },
});
host.inspect();
})();

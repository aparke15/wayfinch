// SPDX-License-Identifier: MPL-2.0
// Invented facts for each variant. Sizes and counts are examples, not builds.
'use strict';

(() => {
const base = {profile: 'absent', pause: null, file: 'none', supply: 'download', running: false,
  recording: false, job: null, failure: null, others: 0, data: 'none'};
const job = (phase, received = 0, mine = true, shared = false) => ({phase, received, mine, shared});
const kept = {data: 'present'};

const variants = {
  'available/download': {},
  'available/offline': {network: 'offline'},
  'available/included': {supply: 'included'},
  'available/on-device': {file: 'ready', others: 1},
  'available/joining': {job: job('receiving', .3, false, true), others: 0},
  'downloading/waiting': {job: job('waiting')},
  'downloading/receiving': {job: job('receiving', .42)},
  'downloading/checking': {job: job('checking', 1)},
  'off/ready': {profile: 'off', file: 'ready', ...kept},
  'off/needs-file': {profile: 'off', ...kept},
  'active/on': {profile: 'on', file: 'ready', running: true, others: 1, ...kept},
  'paused/waiting': {profile: 'off', pause: 'incompatible', supply: 'none', ...kept},
  'paused/needs-file': {profile: 'off', pause: 'incompatible', ...kept},
  'paused/ready': {profile: 'off', pause: 'incompatible', file: 'ready', ...kept},
  'paused/withdrawn': {profile: 'off', pause: 'withdrawn', file: 'ready', supply: 'withdrawn', ...kept},
  'unavailable/version': {supply: 'none'},
  'unavailable/withdrawn': {supply: 'withdrawn'},
  'failed/download': {failure: {during: 'download', code: 'interrupted'}},
  'failed/damaged': {profile: 'off', file: 'damaged', others: 2, ...kept},
  'failed/start': {profile: 'on', file: 'ready', failure: {during: 'start', code: 'start'}, ...kept},
  'failed/settings': {profile: 'unreadable', file: 'ready', others: null, ...kept},
};

function make(id, key) {
  if (!Object.hasOwn(variants, key)) throw new Error('Unknown fixture ' + key);
  const {network = 'online', ...facts} = structuredClone(variants[key]);
  const bytes = id === 'recall' ? 4_600_000 : 2_100_000;
  if (facts.job) facts.job.received = Math.round(facts.job.received * bytes);
  return {network, feature: {...structuredClone(base), bytes, ...facts}};
}

globalThis.FeatureFixtures = {keys: Object.keys(variants), make};
})();

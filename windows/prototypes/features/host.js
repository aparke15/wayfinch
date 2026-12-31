// SPDX-License-Identifier: MPL-2.0
// A stand-in for the native host. step() is the lifecycle the real host must
// follow. transitions lists every accepted change, and the tests run each one
// through step(), so the published table cannot drift from the prototype.
'use strict';

(() => {
const {variantOf, operations} = FeatureStates;

// Returns the new facts. A result is a reply to a person's action.
function step(id, current, event, arg, network = 'online') {
  const f = structuredClone(current);
  let result = null;
  const done = (op = event) => { result = {op, ok: true}; };
  const fail = code => { result = {op: event, ok: false, code}; };
  switch (event) {
    // Actions from the page.
    case 'install': case 'fetch': case 'repair':
      f.failure = null;
      if (event === 'install' && f.file === 'ready') {
        f.profile = 'off';
        done();
      } else if (f.supply === 'download' && network === 'offline') {
        f.failure = {during: 'download', code: 'offline'};
      } else {
        f.job = {phase: f.supply === 'included' ? 'checking' : f.job ? f.job.phase : 'waiting',
          received: f.job?.received ?? 0, mine: true, shared: !!f.job, op: event};
      }
      break;
    case 'cancel':
      f.job = f.job.shared ? {...f.job, mine: false} : null;
      done();
      break;
    case 'dismiss':
      f.failure = null;
      break;
    case 'enable': case 'resume': case 'retry':
      if (arg) {
        if (event === 'retry') f.failure = {during: 'start', code: arg};
        fail(arg);
        break;
      }
      Object.assign(f, {profile: 'on', pause: null, failure: null, running: true});
      if (id === 'blocking') f.data = 'present';
      done();
      break;
    case 'disable':
      f.recording = false;  // Consent ends even if the saved choice can't change.
      if (arg) { fail(arg); break; }
      Object.assign(f, {profile: 'off', pause: null, failure: null, running: false});
      done();
      break;
    case 'remove':
      f.recording = false;
      if (arg) { fail(arg); break; }
      Object.assign(f, {profile: 'absent', pause: null, failure: null, running: false});
      done();
      break;
    case 'deleteData':
      if (arg) { fail(arg); break; }
      f.data = 'none';
      done();
      break;
    case 'openSetup':
      if (arg) fail(arg);
      break;
    case 'inspect':
      break;

    // Changes the host sees by itself.
    case 'receive':
      f.job.phase = 'receiving';
      f.job.received = Math.min(f.bytes, arg ?? f.job.received);
      break;
    case 'check':
      f.job.phase = 'checking';
      f.job.received = f.bytes;
      break;
    case 'finish': {
      const op = f.job.op ?? (f.profile === 'absent' ? 'install' : 'fetch');
      const mine = f.job.mine;
      f.job = null;
      f.file = 'ready';
      if (mine) {
        if (op === 'install') f.profile = 'off';
        done(op);
      }
      break;
    }
    case 'downloadFails':
      if (f.job.mine) f.failure = {during: 'download', code: arg ?? 'interrupted'};
      f.job = null;
      break;
    case 'offline': case 'online':
      break;  // The caller changes the network fact.
    case 'otherProfileInstalls':
      f.job = {phase: 'receiving', received: 0, mine: false, shared: true};
      break;
    case 'startFails':
      Object.assign(f, {running: false, recording: false, failure: {during: 'start', code: 'start'}});
      break;
    case 'updateNoMatch': case 'updateNeedsFile':
      f.file = 'none';
      f.supply = event === 'updateNoMatch' ? 'none' : 'download';
      if (f.profile === 'on' || f.pause) {
        Object.assign(f, {profile: 'off', pause: 'incompatible', running: false, recording: false});
      }
      f.failure = null;
      break;
    case 'updateMatches':
      Object.assign(f, {file: f.profile === 'absent' ? f.file : 'ready', supply: 'download', failure: null});
      if (f.pause === 'withdrawn') f.pause = 'incompatible';
      // The restart after an update follows the saved choice, as always.
      if (f.profile === 'on') f.running = true;
      break;
    case 'withdraw':
      f.supply = 'withdrawn';
      if (f.job) f.job = null;
      if (f.profile === 'on') {
        Object.assign(f, {profile: 'off', pause: 'withdrawn', running: false, recording: false});
      } else if (f.pause) {
        f.pause = 'withdrawn';
      }
      f.failure = null;
      break;
    case 'fileRemoved':
      f.file = 'none';
      if (f.profile === 'on') {
        Object.assign(f, {profile: 'off', pause: 'missing', running: false, recording: false});
      }
      f.failure = null;
      break;
    case 'fileDamaged':
      Object.assign(f, {file: 'damaged', running: false, recording: false});
      break;
    case 'settingsUnreadable':
      f.profile = 'unreadable';
      break;
    case 'settingsReadable':
      f.profile = arg ?? 'off';
      break;
    default:
      throw new Error('Unknown event ' + event);
  }
  return {feature: f, result};
}

const person = (from, event, to, host, extra = {}) => ({by: 'person', from, event, to, host, ...extra});
const browser = (from, event, to, host, extra = {}) => ({by: 'host', from, event, to, host, ...extra});

const start = 'Start one download for the whole device. Save nothing in the profile yet.';
const joined = 'Add this profile to the existing download. Don’t start a second one.';
const failure = 'Delete the partial file. Report the failure code and keep it until a retry, a dismissal or a browser restart.';
const publish = 'Publish the checked file first. Then add the profile as off, and reply with the action’s result.';
const kept = 'Publish the checked file. Leave the profile’s choice unchanged, and reply with the action’s result.';
const launch = 'Check the file, start the service, save the choice, then report it as running.';
const stay = 'Leave the saved choice unchanged. Reply with the reason.';
const stop = 'End recording, save off, stop the service, then report it as stopped.';
const clearPause = 'Clear the saved pause. Leave the feature off.';
const drop = 'End recording, stop the service and clear this profile’s entry. Leave the file and data.';
const pause = 'Before starting any service, save the feature as off with a separate pause record. Stop recording.';
const withdraw = 'Accept only an authenticated withdrawal. Stop the service, then save off with a pause record.';
const matched = 'Recheck the exact file for this version. Never clear a pause without Resume.';

const transitions = [
  person('available/download', 'install', 'downloading/waiting', start),
  person('available/offline', 'install', 'failed/download', 'Fail quickly with code offline. Don’t queue a later download.'),
  person('available/included', 'install', 'downloading/checking', 'Copy and check the included file. Make no network request.'),
  person('available/on-device', 'install', 'off/ready', 'Recheck the shared file. Add this profile as off.'),
  person('available/joining', 'install', 'downloading/receiving', joined),
  browser('available/download', 'offline', 'available/offline', 'Report the network fact. Change nothing else.', {network: 'offline'}),
  browser('available/offline', 'online', 'available/download', 'Report the network fact. Don’t start a download.', {network: 'online'}),
  browser('available/download', 'otherProfileInstalls', 'available/joining', 'Report the shared download as not requested by this profile.'),
  browser('available/joining', 'finish', 'available/on-device', 'Report the shared file. Don’t add it to this profile.'),
  browser('available/joining', 'downloadFails', 'available/download', 'Show the failure only in profiles that asked for the file.'),
  browser('available/download', 'updateNoMatch', 'unavailable/version', 'Report that this version has no source for the feature.'),
  browser('available/download', 'withdraw', 'unavailable/withdrawn', 'Accept only an authenticated withdrawal.'),
  browser('available/on-device', 'withdraw', 'unavailable/withdrawn', 'Accept only an authenticated withdrawal. Stop offering the file.'),
  browser('available/on-device', 'fileRemoved', 'available/download', 'Report that the shared file is gone.'),
  browser('available/on-device', 'fileDamaged', 'failed/damaged', 'Report a file that fails its size or hash check as damaged.'),

  browser('downloading/waiting', 'receive', 'downloading/receiving', 'Report bytes written, at most four times a second.'),
  browser('downloading/receiving', 'check', 'downloading/checking', 'Check size, hash and compatibility before publishing.'),
  browser('downloading/checking', 'finish', 'off/ready', publish),
  person('downloading/waiting', 'cancel', 'available/download', 'Withdraw this profile’s request. Stop if nobody else needs the file.'),
  person('downloading/receiving', 'cancel', 'available/download', 'As above, then delete the partial file.'),
  person('downloading/receiving', 'cancel', 'available/joining', 'Keep downloading for the other profile.', {job: {shared: true}, note: 'another profile still needs it'}),
  browser('downloading/waiting', 'downloadFails', 'failed/download', failure),
  browser('downloading/receiving', 'downloadFails', 'failed/download', failure),
  browser('downloading/checking', 'downloadFails', 'failed/download', failure, {arg: 'altered'}),
  browser('downloading/receiving', 'finish', 'off/ready', kept, {facts: {profile: 'off'}, job: {op: 'fetch'}, note: 'feature was off'}),
  browser('downloading/checking', 'finish', 'paused/ready', kept, {facts: {profile: 'off', pause: 'incompatible'}, job: {op: 'fetch'}, note: 'feature was paused'}),

  person('off/ready', 'enable', 'active/on', launch),
  person('off/ready', 'enable', 'off/ready', stay, {arg: 'start', note: 'the service can’t start'}),
  person('off/ready', 'remove', 'available/on-device', drop),
  browser('off/ready', 'fileRemoved', 'off/needs-file', 'Report that the shared file is gone. Leave the profile’s choice.'),
  browser('off/ready', 'fileDamaged', 'failed/damaged', 'Report a file that fails its size or hash check as damaged.'),
  browser('off/ready', 'updateMatches', 'off/ready', 'Replace the file during the update. Keep the feature off.'),
  browser('off/ready', 'updateNeedsFile', 'off/needs-file', 'Remove the old file and report the new download. Keep the feature off.'),
  browser('off/ready', 'updateNoMatch', 'unavailable/version', 'Remove the old file. Keep the profile’s entry and data.'),
  browser('off/ready', 'withdraw', 'unavailable/withdrawn', 'Accept only an authenticated withdrawal. Refuse Turn on.'),
  person('off/needs-file', 'fetch', 'downloading/waiting', start),
  person('off/needs-file', 'remove', 'available/download', drop),

  person('active/on', 'disable', 'off/ready', stop),
  person('active/on', 'disable', 'active/on', 'End recording anyway. Reply with code save.', {arg: 'save', note: 'the choice can’t be saved'}),
  person('active/on', 'remove', 'available/on-device', drop),
  browser('active/on', 'updateMatches', 'active/on', 'Replace the file during the update and start the feature again. Never resume recording.'),
  browser('active/on', 'updateNoMatch', 'paused/waiting', pause),
  browser('active/on', 'updateNeedsFile', 'paused/needs-file', pause),
  browser('active/on', 'fileRemoved', 'paused/needs-file', pause),
  browser('active/on', 'fileDamaged', 'failed/damaged', 'On the next start, refuse the file and report that nothing is running.'),
  browser('active/on', 'withdraw', 'paused/withdrawn', withdraw),
  browser('active/on', 'startFails', 'failed/start', 'On the next start, keep the saved choice and report that nothing is running.'),
  browser('active/on', 'settingsUnreadable', 'failed/settings', 'Leave the file unchanged. Report whether the service is still running.'),

  browser('paused/waiting', 'updateMatches', 'paused/ready', matched),
  browser('paused/waiting', 'updateNeedsFile', 'paused/needs-file', matched),
  person('paused/waiting', 'disable', 'unavailable/version', clearPause),
  person('paused/waiting', 'remove', 'unavailable/version', drop),
  person('paused/needs-file', 'fetch', 'downloading/waiting', 'Start one download for the whole device. Keep the pause.'),
  person('paused/needs-file', 'disable', 'off/needs-file', clearPause),
  person('paused/needs-file', 'remove', 'available/download', drop),
  browser('paused/needs-file', 'updateNoMatch', 'paused/waiting', 'Report that this version has no source. Keep the pause.'),
  person('paused/ready', 'resume', 'active/on', 'Check the file, start the service, save on and clear the pause. Never resume recording.'),
  person('paused/ready', 'resume', 'paused/ready', 'Keep the pause. Reply with the reason.', {arg: 'start', note: 'the service can’t start'}),
  person('paused/ready', 'disable', 'off/ready', clearPause),
  person('paused/ready', 'remove', 'available/on-device', drop),
  browser('paused/ready', 'updateNoMatch', 'paused/waiting', 'Remove the old file. Keep the pause.'),
  browser('paused/ready', 'withdraw', 'paused/withdrawn', withdraw),
  browser('paused/withdrawn', 'updateMatches', 'paused/ready', matched),
  person('paused/withdrawn', 'disable', 'unavailable/withdrawn', clearPause),
  person('paused/withdrawn', 'remove', 'unavailable/withdrawn', drop),

  browser('unavailable/version', 'updateMatches', 'available/download', 'Report the new source. Don’t download or add anything.'),
  browser('unavailable/version', 'updateMatches', 'off/ready', 'Install the matching file with the update. Keep the feature off.', {facts: {profile: 'off'}, note: 'feature was off'}),
  person('unavailable/version', 'remove', 'unavailable/version', drop, {facts: {profile: 'off'}, note: 'feature was off'}),
  browser('unavailable/withdrawn', 'updateMatches', 'available/download', 'Report the new source. Don’t download or add anything.'),

  person('failed/download', 'install', 'downloading/waiting', 'Start again from the first byte unless C4 proves safe resumption.'),
  person('failed/download', 'dismiss', 'available/download', 'Forget the failure.'),
  person('failed/download', 'dismiss', 'off/needs-file', 'Forget the failure.', {facts: {profile: 'off'}, note: 'feature was off'}),
  person('failed/download', 'dismiss', 'paused/needs-file', 'Forget the failure. Keep the pause.', {facts: {profile: 'off', pause: 'incompatible'}, note: 'feature was paused'}),
  person('failed/download', 'fetch', 'downloading/waiting', start, {facts: {profile: 'off'}, note: 'feature was off'}),
  person('failed/download', 'fetch', 'downloading/waiting', 'Start one download for the whole device. Keep the pause.', {facts: {profile: 'off', pause: 'incompatible'}, note: 'feature was paused'}),
  person('failed/download', 'repair', 'downloading/waiting', 'Start the repair again.', {facts: {profile: 'off', file: 'damaged'}, note: 'after Repair'}),
  person('failed/download', 'remove', 'available/download', drop, {facts: {profile: 'off'}, note: 'feature was off'}),
  person('failed/damaged', 'repair', 'downloading/waiting', 'Fetch and check a new copy before replacing the damaged one.'),
  browser('downloading/checking', 'finish', 'off/ready', 'Replace the damaged file atomically. Leave every profile’s choice unchanged.', {facts: {profile: 'off', file: 'damaged'}, job: {op: 'repair'}, note: 'after Repair'}),
  browser('downloading/checking', 'finish', 'failed/start', 'Replace the damaged file atomically. Report that the feature still isn’t running.', {facts: {profile: 'on', file: 'damaged'}, job: {op: 'repair'}, note: 'after Repair, feature was left on'}),
  browser('downloading/checking', 'finish', 'available/on-device', 'Replace the damaged file atomically. Don’t add it to this profile.', {facts: {file: 'damaged'}, job: {op: 'repair'}, note: 'after Repair, not in this profile'}),
  browser('failed/damaged', 'updateMatches', 'off/ready', 'Replace the file during the update. Keep the feature off.'),
  person('failed/damaged', 'disable', 'failed/damaged', stop, {facts: {profile: 'on'}, note: 'feature was left on'}),
  person('failed/damaged', 'remove', 'failed/damaged', 'Clear this profile’s entry. The shared file stays damaged for other profiles.'),
  browser('failed/start', 'updateMatches', 'active/on', 'Replace the file during the update and start the feature, because it is saved as on.'),
  person('failed/start', 'retry', 'active/on', 'Start the service again without changing the saved choice.'),
  person('failed/start', 'retry', 'failed/start', 'Reply with the reason. Don’t retry by itself.', {arg: 'start', note: 'it fails again'}),
  person('failed/start', 'disable', 'off/ready', stop),
  person('failed/start', 'remove', 'available/on-device', drop),
  person('failed/settings', 'inspect', 'failed/settings', 'Read the file again. Never replace or reset it.'),
  browser('failed/settings', 'settingsReadable', 'off/ready', 'Report the facts from the file. Start nothing.'),
];

const eventNames = {
  install: 'Install or Add to profile', fetch: 'Download', repair: 'Repair', cancel: 'Cancel',
  dismiss: 'Dismiss', enable: 'Turn on', resume: 'Resume', retry: 'Try again', disable: 'Turn off',
  remove: 'Remove from profile', inspect: 'Try again', deleteData: 'Delete data',
  openSetup: 'Remove shared file', receive: 'First bytes arrive', check: 'Last byte arrives',
  finish: 'File is ready', downloadFails: 'Download fails', offline: 'Connection lost',
  online: 'Connection returns', otherProfileInstalls: 'Another profile installs it',
  startFails: 'Start fails after a restart', updateNoMatch: 'Browser update without a matching file',
  updateNeedsFile: 'Browser update that needs a new download', updateMatches: 'Browser update with a matching file',
  withdraw: 'Version is withdrawn', fileRemoved: 'Setup removes the shared file',
  fileDamaged: 'File check fails', settingsUnreadable: 'Settings file becomes unreadable',
  settingsReadable: 'Settings file can be read again',
};

// Run one listed transition from its fixture.
function run(id, row) {
  const {network, feature} = FeatureFixtures.make(id, row.from);
  Object.assign(feature, row.facts);
  if (row.job) Object.assign(feature.job, row.job);
  const reply = step(id, feature, row.event, row.arg, network);
  return {before: feature, ...reply, network: row.network ?? network,
    to: variantOf(reply.feature, row.network ?? network)};
}

// The simulated browser. send() mirrors chrome.send and notify() mirrors the
// host calling back into the page, always with a complete snapshot.
function createHost({blocking, recall, network, setup = true, next = 'ok', delay = 300, notify}) {
  const facts = {blocking, recall};
  let revision = 1;
  const timers = {};
  const context = () => ({network, setup});
  const publish = (result, reply = false) =>
    notify(structuredClone({revision, network, setup, features: facts, result, reply}));
  const commit = (id, change, reply) => {
    facts[id] = change.feature;
    revision++;
    publish(change.result && {id, ...change.result}, reply);
    schedule(id);
  };

  // Advance a transfer. Progress is not a change a person can act on, so it
  // keeps the same revision and never makes a pending click stale.
  function schedule(id) {
    clearTimeout(timers[id]);
    const job = facts[id].job;
    if (!job) return;
    timers[id] = setTimeout(() => {
      const f = facts[id];
      if (job.phase === 'checking') {
        commit(id, step(id, f, next === 'altered' ? 'downloadFails' : 'finish', next === 'altered' ? next : undefined));
      } else if (job.received >= f.bytes) {
        commit(id, step(id, f, 'check'));
      } else if (['interrupted', 'disk', 'server', 'offline', 'write'].includes(next) && job.received > f.bytes * .5) {
        commit(id, step(id, f, 'downloadFails', next));
      } else {
        facts[id] = step(id, f, 'receive', job.received + Math.ceil(f.bytes / 12)).feature;
        publish(null);
        schedule(id);
      }
    }, delay);
  }

  function send(op, {id, revision: seen, rules}) {
    setTimeout(() => {
      const f = facts[id];
      const refuse = code => publish({id, op, ok: false, code}, true);
      if (seen !== revision) return refuse('stale');
      if (!operations(id, f, context()).includes(op)) return refuse('refused');
      if (id === 'blocking' && op === 'enable') {
        if (!rules?.trim()) return refuse('rules-empty');
        if (new TextEncoder().encode(rules).length > 128 * 1024) return refuse('rules-long');
      }
      const arg = {enable: 'start', resume: 'start', retry: 'start', disable: 'save', remove: 'save',
        deleteData: 'delete', openSetup: 'setup'}[op] === next ? next : undefined;
      commit(id, step(id, f, op, arg, network), true);
    }, delay);
  }

  function happen(id, event) {
    if (event === 'offline' || event === 'online') network = event;
    commit(id, step(id, facts[id], event, undefined, network));
  }

  // Another window changes the profile without this page hearing about it.
  function changeQuietly() { revision++; }
  schedule('blocking');
  schedule('recall');
  return {send, happen, changeQuietly, inspect: () => publish(null), setNext: value => { next = value; }};
}

globalThis.FeatureHost = {step, transitions, eventNames, run, createHost};
})();

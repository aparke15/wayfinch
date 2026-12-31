// SPDX-License-Identifier: MPL-2.0
// What the feature manager shows for the facts the native host reports.
// No page or timer code here, so the page, the simulated host, the tests and
// the tables in docs/feature-manager.md all use the same rules and wording.
'use strict';

(() => {
const labels = {
  available: 'Available',
  downloading: 'Downloading',
  off: 'Installed, off',
  active: 'Active',
  paused: 'Paused',
  unavailable: 'Unavailable',
  failed: 'Failed',
};

const features = {
  blocking: {name: 'Request blocking', data: 'filter list'},
  recall: {name: 'Recall', data: 'Recall data'},
};

const megabytes = bytes =>
  (bytes / 1e6).toLocaleString('en', {minimumFractionDigits: 1, maximumFractionDigits: 1});

const downloadErrors = {
  offline: 'You’re offline. Connect to the internet, then try again.',
  interrupted: 'The connection dropped before the download finished. Nothing was installed.',
  server: 'The download server didn’t respond. Try again later.',
  disk: 'There isn’t enough free disk space. Free some space, then try again.',
  altered: 'The file didn’t match the one made for this version of Wayfinch, so it was discarded.',
  write: 'Wayfinch couldn’t save the file in its program folder. Try again, or check whether security software is blocking it.',
};

const paused = {
  incompatible: name => `Wayfinch was updated and there is no matching version of ${name} yet.`,
  missing: name => `${name} needs a file that is no longer on this device.`,
  withdrawn: name => `A problem was found in this version of ${name}, so Wayfinch stopped it.`,
};

// Exactly one variant applies. The order matters: an unreadable registry
// hides every other fact, and only a running service is ever shown as active.
function variantOf(f, network) {
  if (f.profile === 'unreadable') return 'failed/settings';
  if (f.job?.mine) return 'downloading/' + f.job.phase;
  if (f.running) return 'active/on';
  if (f.failure?.during === 'download') return 'failed/download';
  if (f.pause === 'withdrawn') return 'paused/withdrawn';
  if (f.supply === 'withdrawn') return 'unavailable/withdrawn';
  if (f.file === 'damaged') return 'failed/damaged';
  const obtainable = f.supply === 'included' || f.supply === 'download';
  if (f.pause) {
    return f.file === 'ready' ? 'paused/ready' : obtainable ? 'paused/needs-file' : 'paused/waiting';
  }
  if (f.profile === 'on') return 'failed/start';
  if (f.file === 'ready') return f.profile === 'off' ? 'off/ready' : 'available/on-device';
  if (!obtainable) return 'unavailable/version';
  if (f.profile === 'off') return 'off/needs-file';
  if (f.job) return 'available/joining';
  if (f.supply === 'included') return 'available/included';
  return network === 'offline' ? 'available/offline' : 'available/download';
}

function describe(id, f, {network = 'online', setup = true} = {}) {
  const {name, data} = features[id];
  const key = variantOf(f, network);
  const [state, variant] = key.split('/');
  const size = megabytes(f.bytes) + ' MB';
  const kept = f.data === 'present' ? ` Your ${data} is still in this profile.` : '';
  const prefix = f.pause ? 'Paused' : f.profile === 'off' ? 'Off' : f.profile === 'on' ? 'Not running' : 'Not installed';
  const after = f.job?.op === 'repair' && f.profile === 'absent' ? 'It replaces the damaged file for every profile.'
    : f.pause ? 'It stays paused until you resume it.'
    : f.profile === 'absent' ? 'It will be added to this profile and stay off.'
    : f.profile === 'off' ? 'It stays off when this finishes.' : 'You can start it again when this finishes.';
  const actions = [];
  const add = (op, label, style = '') => actions.push({op, label, style});
  const turnOff = () => { if (f.pause || f.profile === 'on') add('disable', 'Turn off', 'secondary'); };
  let status;
  let detail = '';
  let progress;

  switch (key) {
    case 'available/download':
      status = `Not installed · ${size} download`;
      add('install', 'Install');
      break;
    case 'available/offline':
      status = `Not installed · ${size} download`;
      detail = 'This device looks offline. Installing needs an internet connection.';
      add('install', 'Install');
      break;
    case 'available/included':
      status = `Not installed · ${size}, included with this copy`;
      detail = 'You can install it without a connection.';
      add('install', 'Install');
      break;
    case 'available/on-device':
      status = 'Not in this profile · Already on this device';
      detail = 'Adding it needs no download.';
      add('install', 'Add to profile');
      break;
    case 'available/joining':
      status = 'Not in this profile · Downloading for another profile';
      add('install', 'Add to profile');
      break;
    case 'downloading/waiting':
      status = 'Waiting to download';
      detail = after;
      progress = {};
      break;
    case 'downloading/receiving':
      status = 'Downloading';
      detail = after;
      progress = {value: f.job.received, max: f.bytes,
        text: `${megabytes(f.job.received)} of ${size}`};
      break;
    case 'downloading/checking':
      status = 'Checking the file';
      detail = after;
      progress = {};
      break;
    case 'off/ready':
      status = 'Installed · Off';
      add('enable', 'Turn on');
      break;
    case 'off/needs-file':
      status = 'Off · File missing from this device';
      detail = `${name} is in this profile, but needs a ${size} ${f.supply === 'included' ? 'file from this copy of Wayfinch' : 'download'} before you can turn it on.`;
      add('fetch', f.supply === 'included' ? 'Install file' : 'Download');
      break;
    case 'active/on':
      status = id !== 'recall' ? 'On' : f.recording ? 'On · Recording pages' : 'On · Not recording';
      add('disable', 'Turn off', 'secondary');
      break;
    case 'paused/waiting':
      status = 'Paused · Not ready for this version of Wayfinch';
      detail = `${paused[f.pause](name)} A later Wayfinch update may bring it back.${kept}`;
      turnOff();
      break;
    case 'paused/needs-file':
      status = 'Paused · File needed';
      detail = `${paused[f.pause === 'incompatible' ? 'missing' : f.pause](name)} ${f.supply === 'included' ? 'It’s included with this copy.' : `It’s a ${size} download.`}${kept}`;
      if (f.pause === 'incompatible') {
        detail = `Wayfinch was updated and needs a matching file for ${name}. ${f.supply === 'included' ? 'It’s included with this copy.' : `It’s a ${size} download.`}${kept}`;
      }
      add('fetch', f.supply === 'included' ? 'Install file' : 'Download');
      turnOff();
      break;
    case 'paused/ready':
      status = 'Paused · Ready to resume';
      detail = `${name} is ready for this version of Wayfinch. It won’t start until you resume it.${kept}`;
      add('resume', 'Resume');
      turnOff();
      break;
    case 'paused/withdrawn':
      status = 'Paused · Stopped for safety';
      detail = `${paused.withdrawn(name)} A later Wayfinch update may bring it back.${kept}`;
      turnOff();
      break;
    case 'unavailable/version':
      status = (f.profile === 'off' ? 'Off · ' : '') + 'Not available in this version of Wayfinch';
      detail = `Browsing works without it.${kept}`;
      break;
    case 'unavailable/withdrawn':
      status = (f.profile === 'off' ? 'Off · ' : '') + 'Withdrawn for safety';
      detail = `A problem was found in this version of ${name}. Browsing works without it.${kept}`;
      break;
    case 'failed/download':
      status = `${prefix} · Download failed`;
      detail = downloadErrors[f.failure.code] ?? downloadErrors.server;
      add(f.file === 'damaged' ? 'repair' : f.profile === 'absent' ? 'install' : 'fetch', 'Try again');
      add('dismiss', 'Dismiss', 'secondary');
      break;
    case 'failed/damaged': {
      const repairable = f.supply === 'included' || f.supply === 'download';
      status = `${prefix} · Shared file damaged`;
      detail = 'The file on this device doesn’t match this version of Wayfinch, so it won’t be used. ' +
        (repairable ? 'Repair replaces it for every profile.' : 'This version of Wayfinch has no replacement.') + kept;
      if (repairable) add('repair', 'Repair');
      turnOff();
      break;
    }
    case 'failed/start':
      status = 'Couldn’t start';
      detail = id === 'blocking'
        ? 'Your filters aren’t being applied. Brave Shields still works. To check your filters, turn this off first.'
        : 'Search and recording are stopped. Your saved pages weren’t changed.';
      add('retry', 'Try again');
      turnOff();
      break;
    case 'failed/settings':
      status = 'Couldn’t read this profile’s feature settings';
      detail = `The saved file was left as it is. ${f.running ? `${name} is still running until you close Wayfinch.` : `${name} isn’t running.`}`;
      add('inspect', 'Try again');
      break;
  }

  return {key, state, variant, label: labels[state], status, detail, actions, progress,
    cancel: state === 'downloading' && variant !== 'checking',
    editor: id === 'blocking' && key === 'off/ready',
    storage: storage(id, f, key, setup)};
}

// The three separate things a person can remove. Each row says what is there
// now. A row offers its action only when the host can carry it out.
function storage(id, f, key, setup) {
  const {name, data} = features[id];
  const unreadable = f.profile === 'unreadable';
  const busy = !!f.job?.mine;
  const others = f.others === null ? 'Other profiles may use it.'
    : f.others === 0 ? 'No other profile uses it.'
    : f.others === 1 ? '1 other profile uses it.' : `${f.others} other profiles use it.`;
  const rows = [
    {id: 'profile', title: 'This profile',
      text: unreadable ? 'Can’t be checked right now.'
        : f.profile === 'absent' ? `${name} isn’t in this profile.`
        : `${name} is in this profile.` + (busy ? ' Cancel the download before removing it.' : '')},
    {id: 'file', title: 'Shared file',
      text: f.file === 'none' ? 'Not on this device.'
        : `${megabytes(f.bytes)} MB on this device. ${others}` + (setup ? '' : ' This copy can’t remove it here.')},
    {id: 'data', title: 'Your data',
      text: f.data === 'none' ? `No ${data} in this profile.`
        : f.data === 'unknown' ? `Wayfinch couldn’t check for ${data} in this profile.`
        : id === 'recall' ? 'Saved pages, their key and your site lists, only in this profile.'
        : 'Your filter list, only in this profile.'},
  ];
  if (!unreadable && f.profile !== 'absent' && !busy) {
    rows[0].action = {op: 'remove', label: 'Remove from profile'};
  }
  if (f.file !== 'none' && setup && !f.job) {
    rows[1].action = {op: 'openSetup', label: 'Remove shared file…'};
  }
  if (f.data !== 'none') {
    if (f.running) rows[2].text += ' Turn this feature off before deleting it.';
    else if (!unreadable) rows[2].action = {op: 'deleteData', label: `Delete ${data}…`};
  }
  return rows;
}

// Every operation the host may accept from this state.
function operations(id, f, context) {
  const view = describe(id, f, context);
  return [...view.actions.map(action => action.op), ...(view.cancel ? ['cancel'] : []),
    ...view.storage.flatMap(row => row.action ? [row.action.op] : [])];
}

// The reply to one action or finished download. f is the state after it.
function resultText(id, f, {op, ok, code}) {
  const {name, data} = features[id];
  if (ok) {
    switch (op) {
      case 'install': return `${name} is installed and off.`;
      case 'fetch': case 'repair':
        return `The file for ${name} is ready. ` +
          (f.pause ? 'It stays paused until you resume it.'
            : f.profile === 'off' ? 'It’s still off.' : f.profile === 'on' ? 'Try again to start it.' : 'It isn’t in this profile.');
      case 'cancel': return 'Download cancelled. Nothing was installed.';
      case 'enable': case 'resume': case 'retry':
        return id === 'blocking' ? 'Request blocking is on. Reload open pages to apply your filters.'
          : 'Recall is on. It isn’t recording.';
      case 'disable': return `${name} is off.` + (f.data === 'present' ? ` Your ${data} is still in this profile.` : '');
      case 'remove': {
        const left = [f.data === 'present' && `your ${data}`, f.file === 'ready' && 'the shared file'].filter(Boolean);
        return `${name} was removed from this profile.` +
          (left.length ? ` Still on this device: ${left.join(' and ')}.` : '');
      }
      case 'deleteData': return `Your ${data} was deleted from this profile.`;
      default: return '';
    }
  }
  switch (code) {
    case 'stale': return `${name} changed in another window, so nothing was done. Check it here, then try again.`;
    case 'rules-empty': return 'Add at least one filter before turning this on.';
    case 'rules-long': return 'The filter list is over 128 KiB. Shorten it to continue.';
    case 'start': return `${name} didn’t turn on.` + (id === 'blocking' ? ' Check your filters, then try again.' : ' Try again.');
    case 'save': return `Couldn’t save this change. ${name} is ${f.running ? 'still on' : f.profile === 'absent' ? 'not in this profile' : 'still in this profile'}.`;
    case 'delete': return `Couldn’t delete all of your ${data}. Some of it may still be in this profile.`;
    case 'setup': return 'Wayfinch Setup didn’t open. Nothing was removed.';
    default: return 'That action could not be completed. Try again from this page.';
  }
}

function confirmation(id, f, op) {
  const {name, data} = features[id];
  if (op === 'deleteData') {
    return {
      title: `Delete your ${data}?`,
      lines: id === 'recall' ? [
        'This deletes every page Recall saved in this profile, the key that unlocks them and your site lists. You can’t undo it.',
        `${name} itself, other profiles and your browsing history don’t change. This isn’t a secure erase, so traces may remain on the disk.`,
      ] : [
        'This deletes every filter you entered in this profile. You can’t undo it.',
        `${name} itself, Brave Shields and other profiles don’t change.`,
      ],
      confirm: `Delete ${data}`,
    };
  }
  const uses = [f.profile !== 'absent' && 'this profile',
    f.others === null ? 'possibly other profiles' : f.others === 1 ? '1 other profile'
      : f.others > 1 && `${f.others} other profiles`].filter(Boolean);
  return {
    title: `Remove the shared file for ${name}?`,
    lines: [
      `Every profile uses the same file. Removing it stops ${name} in all of them.` +
        (uses.length ? ` In use by ${uses.join(' and ')}.` : ' No profile uses it now.'),
      'You’ll do this in Wayfinch Setup, under Shared feature files, after closing Wayfinch. Nobody’s data is deleted.',
    ],
    confirm: 'Open Setup',
  };
}

globalThis.FeatureStates = {labels, features, downloadErrors, variantOf, describe, operations,
  resultText, confirmation};
})();

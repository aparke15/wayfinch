// SPDX-License-Identifier: MPL-2.0
'use strict';

const find = selector => document.querySelector(selector);
const rules = find('#rules');
const query = find('#query');
const results = find('#results');
const message = find('#error');
const actions = {install: 0, enable: 1, disable: 2, remove: 3};
let busy = true;
let searching = false;
let refreshAfterSearch = false;
let revision = '';
let returnFocus;

const palettes = ['Saffron', 'Harbor', 'Bluejay', 'Fern', 'Bramble', 'Iris', 'Canyon', 'Graphite'];
const limit = 128 * 1024;
const byteLength = text => new TextEncoder().encode(text).length;
const consent = find('#consent');
const agree = find('#agree');
const captureError = find('#capture-error');
const lists = [find('#sensitive'), find('#excluded')];
let savedLists = ['', ''];
let listsDirty = false;
let captureRequest;
let interrupted;

const forgetDialog = find('#forget-dialog');
const searchError = find('#search-error');
let recording;  // Undefined until the browser reports it.
let forgetTarget;  // What the open dialog asks about.
let recallRequest;  // The open, forget or clear request awaiting a reply.

function pending(value) {
  busy = value;
  if (value) recallRequest = undefined;
  find('#features').setAttribute('aria-busy', String(value));
  // Disabling a control drops its focus. Give it back once the reply arrives.
  if (value && document.activeElement !== document.body) interrupted = document.activeElement;
  for (const control of document.querySelectorAll('#features :is(button, input, textarea)')) {
    control.disabled = value;
  }
  if (value) return;
  blockingTools.validate();
  validateForget();
  if (document.activeElement === document.body) interrupted?.focus({preventScroll: true});
  interrupted = undefined;
}

// Saved pages can only be deleted while recording is known to be stopped.
function validateForget() {
  for (const button of document.querySelectorAll('#clear-history, #results .forget')) {
    button.disabled = busy || recording !== false;
  }
  find('#forget-hint').textContent = recording === false ? '' : recording
      ? 'To forget a page or clear Recall history, stop recording first.'
      : 'Saved pages can’t be deleted because the recording state is unknown.';
}

function action(section, name, label, style = '') {
  const version = revision;
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.className = name + ' ' + style;
  button.setAttribute('aria-label', label + ' ' + section.querySelector('h2').textContent);
  button.addEventListener('click', () => {
    if (busy || !button.isConnected) return;
    returnFocus = section;
    const text = section.id === 'blocking' && name === 'enable' ? rules.value : '';
    pending(true);
    chrome.send('wayfinchChange', [section.id, actions[name], text, version]);
  });
  section.querySelector('.actions').append(button);
}

function render(id, {state, available, canInstall, canImport, active, bytes, pause, damaged}, coreUnavailable) {
  const section = find('#' + id);
  const status = section.querySelector('.status');
  section.querySelector('.actions').replaceChildren();
  status.classList.toggle('on', active);
  if (state < 0) {
    status.textContent = coreUnavailable ? 'Unavailable' :
        'Could not read feature settings. The saved file was left intact.';
    return;
  }
  if (damaged && !active) {
    status.textContent = 'Could not verify the shared file. Check that it’s accessible and belongs to this build.';
    if (state === 2 || pause) action(section, 'disable', 'Turn off', 'secondary');
    if (state > 0) action(section, 'remove', 'Remove');
    return;
  }
  if (state === 0) {
    const size = (bytes / 1e6).toLocaleString(undefined, {maximumFractionDigits: 1}) + ' MB';
    status.textContent = available ? 'Installed on this device' :
        canInstall ? 'Available offline · ' + size :
        canImport ? 'Add from a file · ' + size : 'Package unavailable in this build';
    if (available || canInstall) action(section, 'install', available ? 'Add to profile' : 'Install');
    else if (canImport) packageImport.offer(section, bytes, revision);
    return;
  }
  if (state === 2) {
    status.textContent = active ? 'On' : 'Could not start. Check the package and saved settings.';
    action(section, 'disable', 'Turn off', 'secondary');
  } else {
    status.textContent = pause
        ? available ? 'Paused · File restored. Resume when you’re ready.'
            : !bytes ? 'Paused · This build does not support this feature.'
            : 'Paused · Restore the missing file to resume.'
        : available ? 'Off' : 'Off · Package unavailable';
    if (available) action(section, 'enable', pause ? 'Resume' : 'Turn on');
    else if (canInstall || canImport) packageImport.offer(section, bytes, revision, true, canInstall);
    if (pause) action(section, 'disable', 'Turn off', 'secondary');
  }
  action(section, 'remove', 'Remove');
}

const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
function updateIcon() {
  const folder = document.documentElement.dataset.palette.toLowerCase();
  find('#icon').href = folder + (systemDark.matches ? '/mark-dark.svg' : '/mark.svg');
}
systemDark.addEventListener('change', updateIcon);

function applyAppearance({palette, mode} = {}) {
  if (!palettes.includes(palette)) palette = 'Saffron';
  const root = document.documentElement;
  root.dataset.palette = palette;
  root.dataset.mode = mode;
  const folder = palette.toLowerCase();
  const dark = find('header source');
  dark.media = mode === 'dark' ? 'all' : mode === 'light' ? 'not all' : '(prefers-color-scheme: dark)';
  dark.srcset = folder + '/lockup-dark.svg';
  find('header img').src = folder + '/lockup.svg';
  updateIcon();
}

function showCaptureError(text) {
  captureError.textContent = text;
  captureError.hidden = !text;
}

function validateList(list) {
  const tooLong = byteLength(list.value) > limit;
  list.setAttribute('aria-invalid', String(tooLong));
  const text = tooLong ? 'This list is over 128 KiB. Shorten it to continue.' : '';
  const size = find('#' + list.id + '-size');
  if (size.textContent !== text) size.textContent = text;
  return !tooLong;
}

function resetReview() {
  listsDirty = false;
  agree.checked = false;
  agree.removeAttribute('aria-invalid');
  find('#agree-error').textContent = '';
  lists.forEach((list, i) => {
    list.value = savedLists[i];
    validateList(list);
  });
}

function showReview(open) {
  resetReview();
  consent.hidden = !open;
  find('#review').hidden = open;
}

function renderCapture(active, capture, error) {
  const request = captureRequest;
  captureRequest = undefined;
  find('#capture').hidden = !active || !capture;
  if (!active || !capture) {
    savedLists = ['', ''];
    showReview(false);
    showCaptureError('');
    return;
  }
  const {recording, readable} = capture;
  const next = [capture.sensitive || '', capture.excluded || ''];
  const changed = next.some((text, i) => text !== savedLists[i]);
  savedLists = next;
  find('#recall .status').textContent = recording ? 'On · Recording pages' : 'On · Not recording';
  find('#capture-status').textContent = recording
      ? 'Recording eligible pages for this session. Stop recording to review or change your exclusions.'
      : 'Off. Turning on Recall only lets you search. Review what gets saved before recording.';
  if (recording || !readable) {
    showReview(false);
  } else if (changed) {
    // Consent covers only the lists that were on screen. Keep unsaved edits.
    if (listsDirty) agree.checked = false;
    else resetReview();
  }
  find('#review').hidden = recording || !readable || !consent.hidden;
  find('#stop').hidden = !recording;
  if (!error && !recording && !readable) {
    error = 'Your saved exclusions could not be read, so recording can’t start. The saved file was left intact.';
  } else if (!error && request === 'start' && !recording) {
    error = 'Recording did not start. Check both lists and try again.';
  } else if (!error && request === 'stop' && recording) {
    error = 'Recording is still on. Try again, or turn Recall off.';
  }
  showCaptureError(error || '');
  if (!request) return;
  // Controls are still disabled here, so move focus after they are restored.
  return error ? captureError : find(recording ? '#stop' : '#review');
}

function showSearchError(text) {
  searchError.textContent = text;
  searchError.hidden = !text;
}

function closeForget() {
  forgetTarget = undefined;
  if (forgetDialog.open) forgetDialog.close();
}

function clearResults() {
  closeForget();
  results.replaceChildren();
  find('#search-status').textContent = '';
  showSearchError('');
}

function clearSearch() {
  query.value = '';
  clearResults();
}

// Returns the control to focus once the page is interactive again.
function finishRecall(request, forgotten) {
  if (forgotten === true) {
    clearResults();
    if (request === 'clear') query.value = '';
    find('#search-status').textContent = request === 'clear'
        ? 'Recall history cleared.' : 'Page removed from Recall.';
    return query;
  }
  showSearchError(request === 'open' ? 'This page could not be opened. Search again, then retry.' :
      recording ? 'Nothing was deleted because recording is on. Stop recording, then try again.' :
      request === 'clear' ? 'Recall history could not be cleared. Saved pages may still be there.' :
      'This page could not be forgotten. It may still be saved in Recall.');
  return searchError;
}

window.wayfinchStatus = data => {
  const {blocking, recall} = data;
  revision = data.revision;
  const request = recallRequest;
  recallRequest = undefined;
  closeForget();
  if (!recording && data.capture?.recording) clearResults();
  recording = recall.active ? data.capture?.recording : undefined;
  applyAppearance(data.appearance);
  const error = data.coreUnavailable ?
      'Wayfinch could not load its core files. Restore this build’s original files to use your saved features.' :
      data.captureError || '';
  const inPanel = recall.active && data.capture;
  message.hidden = error ? Boolean(inPanel) : data.changed !== false;
  message.textContent = error || (data.stale
      ? 'These settings changed in another window. Review the current choices and try again.'
      : 'Change failed. Check the package, profile and any network filters.');
  const importFailure = packageImport.update(data);
  if (importFailure) {
    message.textContent = importFailure;
    message.hidden = false;
  }
  const sections = [...document.querySelectorAll('#features section')];
  const count = sections.filter(section => data[section.id].active).length;
  find('#summary').textContent = count + ' of ' + sections.length + ' on';
  for (const section of sections) render(section.id, data[section.id], data.coreUnavailable);
  const ruleFocus = blockingTools.render(data);
  find('#search').hidden = !recall.active;
  if (!recall.active) clearSearch();
  const captureFocus = renderCapture(recall.active, data.capture, error);
  const recallFocus = request && recall.active ? finishRecall(request, data.forgotten) : undefined;
  pending(false);
  (captureFocus || recallFocus)?.focus();
  if (returnFocus) {
    const control = returnFocus.id === 'blocking' && !find('#editor').hidden
        ? rules : returnFocus.querySelector('button');
    control?.focus();
    returnFocus = undefined;
  }
  ruleFocus?.();
  if (importFailure) message.focus();
};

window.wayfinchRefused = () => {
  const text = 'That action could not be completed. Try again from this page.';
  const request = captureRequest;
  const recallFailed = recallRequest;
  captureRequest = returnFocus = recallRequest = undefined;
  searching = refreshAfterSearch = false;
  blockingTools.refused();
  packageImport.reset();
  pending(false);
  if (request) {
    showCaptureError(text);
    captureError.focus();
    return;
  }
  if (recallFailed) {
    finishRecall(recallFailed, false).focus();
    return;
  }
  message.textContent = text;
  message.hidden = false;
};

function requestCapture(request, name, args = []) {
  captureRequest = request;
  message.hidden = true;
  showCaptureError('');
  pending(true);
  chrome.send(name, args);
}

for (const list of lists) {
  list.addEventListener('input', () => {
    listsDirty = true;
    agree.checked = false;
    validateList(list);
  });
}

agree.addEventListener('change', () => {
  agree.removeAttribute('aria-invalid');
  find('#agree-error').textContent = '';
});

find('#review').addEventListener('click', () => {
  if (busy) return;
  showCaptureError('');
  showReview(true);
  find('#consent-name').focus();
});

find('#cancel').addEventListener('click', () => {
  if (busy) return;
  showCaptureError('');
  showReview(false);
  find('#review').focus();
});

// Recording starts only from this reviewed form, with the agreement checked.
consent.addEventListener('submit', event => {
  event.preventDefault();
  if (busy || consent.hidden) return;
  const invalid = lists.filter(list => !validateList(list));
  if (invalid.length) {
    invalid[0].focus();
    return;
  }
  if (!agree.checked) {
    agree.setAttribute('aria-invalid', 'true');
    find('#agree-error').textContent = 'Confirm that you’ve reviewed both lists.';
    agree.focus();
    return;
  }
  requestCapture('start', 'wayfinchStartRecording', lists.map(list => list.value));
});

find('#stop').addEventListener('click', () => {
  if (!busy) requestCapture('stop', 'wayfinchStopRecording');
});

find('#new-tab').addEventListener('click', () => chrome.send('wayfinchNewTab'));
find('#settings').addEventListener('click', event => {
  if (event.isTrusted) chrome.send('wayfinchOpenSettings');
});

find('#search form').addEventListener('submit', event => {
  event.preventDefault();
  if (busy || !query.value.trim()) return;
  message.hidden = true;
  showSearchError('');
  pending(true);
  searching = true;
  chrome.send('wayfinchSearch', [query.value.trim()]);
});

// The browser keeps the addresses it returned. This page only sends back the
// position of a result, never an address.
function openResult(index) {
  if (busy) return;
  message.hidden = true;
  showSearchError('');
  // Success navigates away without a reply, so leave the page usable.
  recallRequest = 'open';
  chrome.send('wayfinchRecallOpen', [index]);
}

function askForget(target) {
  if (busy || recording !== false) return;
  forgetTarget = target;
  const clear = target.request === 'clear';
  find('#forget-title').textContent = clear ? 'Clear Recall history?' : 'Forget this page?';
  find('#forget-address').textContent = target.url || '';
  find('#forget-address').hidden = clear;
  find('#forget-detail').textContent = clear
      ? 'This removes every saved page from Recall in this profile, not just these results. You can’t undo it.'
      : 'This removes the saved page from Recall, including any copies whose address differs only after #. You can’t undo it.';
  find('#forget-confirm').textContent = clear ? 'Clear history' : 'Forget page';
  forgetDialog.showModal();
}

find('#clear-history').addEventListener('click', () => askForget({request: 'clear'}));
find('#forget-cancel').addEventListener('click', closeForget);
forgetDialog.addEventListener('close', () => {
  // This event is queued, so the dialog may already be open again.
  if (!forgetDialog.open) forgetTarget = undefined;
});

find('#forget-confirm').addEventListener('click', () => {
  if (busy || recording !== false || !forgetTarget) return;
  const {request, index} = forgetTarget;
  closeForget();
  message.hidden = true;
  find('#search-status').textContent = '';
  showSearchError('');
  pending(true);
  recallRequest = request;
  if (request === 'clear') chrome.send('wayfinchRecallClear');
  else chrome.send('wayfinchRecallForget', [index]);
});

window.wayfinchResults = payload => {
  searching = false;
  pending(false);
  clearResults();
  if (refreshAfterSearch) {
    refreshAfterSearch = false;
    if (!document.hidden) refresh();
  }
  if (document.hidden) return;
  const status = find('#search-status');
  if (payload === 'expired') {
    status.textContent = 'These results are out of date. Search again for the latest saved pages.';
    return;
  }
  if (payload === 'missing') {
    status.textContent = 'No index in this profile yet. Only recorded pages can be searched.';
    return;
  }
  if (!payload.startsWith('[')) {
    status.textContent = 'The index could not be opened or searched. No files were replaced.';
    return;
  }
  const hits = JSON.parse(payload);
  status.textContent = hits.length ? '' : 'No matching pages.';
  for (const [index, hit] of hits.entries()) {
    const url = hit.url.replace(/[\u0001\u0002]/g, '');
    const item = document.createElement('li');
    for (const [tag, text] of [['strong', hit.title || 'Untitled page'], ['small', url], ['p', hit.snippet]]) {
      const line = document.createElement(tag);
      line.dir = tag === 'small' ? 'ltr' : 'auto';
      if (tag === 'small') line.id = 'address-' + index;
      line.textContent = text.replace(/[\u0001\u0002]/g, '');
      item.append(line);
    }
    const buttons = document.createElement('div');
    buttons.className = 'buttons';
    for (const [name, label, run] of [
      ['open', 'Open', () => openResult(index)],
      ['forget', 'Forget…', () => askForget({request: 'forget', index, url})],
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = name + ' secondary';
      button.textContent = label;
      // The address is a safer description than the title, which the site picks.
      button.setAttribute('aria-describedby', 'address-' + index);
      if (name === 'forget') button.setAttribute('aria-haspopup', 'dialog');
      button.addEventListener('click', run);
      buttons.append(button);
    }
    item.append(buttons);
    results.append(item);
  }
  validateForget();
};

// A tab can regain focus after another settings tab changed this profile.
// Finish reading before accepting a click, so a late refresh cannot replace
// controls or acknowledge a newer change.
function refresh() {
  pending(true);
  chrome.send('wayfinchInspect');
}
// Another visible window may have revoked access or deleted a page. Drop
// snippets immediately. All requests except search already return fresh state.
window.wayfinchChanged = expired => {
  if (expired) clearResults();
  if (document.hidden) return;
  if (searching) refreshAfterSearch = true;
  else if (!busy) refresh();
};
window.addEventListener('pageshow', refresh);
window.addEventListener('pagehide', clearSearch);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearSearch();
  else if (!busy) refresh();
});

// SPDX-License-Identifier: MPL-2.0
'use strict';

// The page asks, the host decides. connect() supplies the send function and
// receive() takes each answer, so the same code can sit on chrome.send.
globalThis.recallPage = (() => {
  const $ = id => document.getElementById(id);
  const limit = 128 * 1024;
  const RECENT = 'after:1970-01-01';  // The core lists every page for a date alone.
  const lists = [$('sensitive'), $('excluded')];
  const errors = [$('sensitive-error'), $('excluded-error')];
  const dialog = $('confirm');
  const waiting = new Set();  // Requests without an answer yet.
  let send;
  let state;
  let saved = ['', ''];
  let edited = false;
  let checked = false;  // Whether the host has judged the lists now on screen.
  let token = 0;
  let timer;
  let question;  // What the open dialog will do.
  let hostError = false;  // Whether the error shown came from recording itself.
  let interrupted;

  const pages = count => count === 1 ? '1 saved page' : count + ' saved pages';
  const recording = () => !!state?.capture?.recording;

  // Stop is never disabled. It must work while a search or a change is running.
  function lock() {
    const busy = waiting.size > 0;
    const focused = document.activeElement;
    if (busy && $('recall').contains(focused)) interrupted = focused;
    for (const control of $('recall').querySelectorAll('button, input, textarea, select')) {
      if (control !== $('stop')) control.disabled = busy;
    }
    if (busy) return;
    for (const control of [$('clear'), $('keep'), $('keep-save'), ...$('results').querySelectorAll('.forget')]) {
      control.disabled = recording();
    }
    if (document.activeElement === document.body) interrupted?.focus({preventScroll: true});
    interrupted = undefined;
  }

  function ask(name, ...args) {
    if (waiting.size) return;
    say('');
    complain('');
    waiting.add(name);
    lock();
    send(name, ...args);
  }

  function say(text) { $('notice').textContent = text; }
  function complain(text) {
    $('problem').textContent = text;
    $('problem').hidden = !text;
    hostError = false;
  }

  function clearResults() {
    if (question?.name === 'forget' && dialog.open) dialog.close();
    $('results').replaceChildren();
    $('search-status').textContent = '';
  }

  // Recording review.
  function judge(message, list = 0) {
    checked = false;
    errors.forEach((error, i) => {
      error.textContent = message && i === list ? message : '';
      lists[i].setAttribute('aria-invalid', String(!!message && i === list));
    });
  }

  function check() {
    clearTimeout(timer);
    ++token;
    judge('');
    const long = lists.findIndex(list => new TextEncoder().encode(list.value).length > limit);
    if (long >= 0) {
      judge('This list is over 128 KiB. Shorten it to continue.', long);
      $('impact').textContent = '';
      return;
    }
    $('impact').textContent = 'Checking the lists…';
    timer = setTimeout(() => send('check', token, ...lists.map(list => list.value)), 250);
  }

  function resetReview() {
    edited = false;
    $('agree').checked = false;
    $('agree').removeAttribute('aria-invalid');
    $('agree-error').textContent = '';
    lists.forEach((list, i) => { list.value = saved[i]; });
  }

  function showReview(open) {
    resetReview();
    $('consent').hidden = !open;
    $('review').hidden = open;
    if (open) check();
    else clearTimeout(timer);
  }

  function onChecked(result) {
    if (result.token !== token || $('consent').hidden) return;
    if (result.invalid) {
      const {list, line} = result.invalid;
      judge(`Line ${line} isn’t a valid host, path or pattern. Fix or remove it to continue.`, list);
      $('impact').textContent = '';
      return;
    }
    checked = true;
    $('impact').textContent = result.matches
        ? `Starting will delete ${pages(result.matches)} on these lists. You can’t undo it.`
        : 'No saved pages match these lists, so starting deletes nothing.';
  }

  // Everything the host reported, and nothing assumed from the last click.
  function render() {
    const {recall, capture, data} = state;
    const on = recall.active;
    $('status').classList.toggle('on', on);
    $('status').textContent = recall.state === 0 ? (data.present
        ? 'Not in this profile. Recall data from earlier is still here.' : 'Not in this profile')
      : recall.state === 1 ? (data.present ? 'Off. Saved Recall data is still here.' : 'Off')
      : !on ? 'Could not start. Check the package and saved settings.'
      : recording() ? 'On · Recording pages' : 'On · Not recording';
    $('install').hidden = recall.state !== 0;
    $('enable').hidden = recall.state !== 1;
    $('disable').hidden = recall.state !== 2;
    $('remove').hidden = recall.state === 0;

    $('live').hidden = !recording();
    if (recording()) {
      const count = capture.saved || 0;
      $('live-count').textContent = count ? `· ${count} saved this session` : '· Nothing saved yet';
    }
    $('search').hidden = !on;
    if (!on) {
      $('query').value = '';
      clearResults();
    }

    $('capture').hidden = !on || recording();
    const next = [capture?.sensitive || '', capture?.excluded || ''];
    const moved = next.some((text, i) => text !== saved[i]);
    saved = next;
    if (!on || recording() || !capture.readable) showReview(false);
    else if (moved && !$('consent').hidden) {
      // Another window changed the lists. Approval covers only what is shown.
      $('agree').checked = false;
      if (!edited) {
        resetReview();
        check();
      }
    }
    if (on && !recording()) {
      $('review').hidden = !capture.readable || !$('consent').hidden;
      $('capture-status').textContent = capture.readable
          ? 'Off. Review what gets saved before you start a session.'
          : 'Your saved site lists could not be read, so recording can’t start. The file was left as it is and search still works. Deleting Recall data resets the lists, but also deletes every saved page.';
    }

    $('saved').hidden = !data.present;
    $('saved-status').textContent = on
        ? 'Encrypted in this profile. Windows protects the key and site lists for your account.'
        : 'This profile still has an encrypted Recall file, its key or your site lists. To search or pick pages to forget, turn Recall on. You can also delete it all here.';
    for (const id of ['retention', 'keep-hint', 'clear']) $(id).hidden = !on;
    $('stop-first').hidden = !recording();
    $('keep').value = String(data.keepDays || 0);
    $('kept').textContent = 'In the encrypted file on this device, even after you stop recording or turn off or remove Recall. ' +
        (data.keepDays ? `Pages are deleted ${data.keepDays} days after they were last saved, while Recall is on.`
                       : 'Pages stay until you delete them.');
  }

  function removeResults(positions) {
    const items = positions.map(i => $('results').querySelector(`[data-position="${i}"]`)).filter(Boolean);
    const next = items.at(-1)?.nextElementSibling || items[0]?.previousElementSibling;
    items.forEach(item => item.remove());
    return next?.isConnected ? next.querySelector('.forget') : null;
  }

  // Returns what to focus once the controls work again.
  function finish(name, result) {
    const before = 'Nothing was changed. Try again.';
    const failed = text => {
      complain(result.captureError || text);
      return $('problem');
    };
    const done = (text, focus = $('notice')) => {
      say(text);
      return focus;
    };
    const kept = state.data.present;
    switch (name) {
      case 'install':
        return result.changed ? done('Recall is added and still off.', $('enable')) : failed('Recall could not be added. ' + before);
      case 'enable':
        return result.changed ? done('Search is on. Recording is off until you review and start it.', $('disable'))
            : failed('Recall could not be turned on. ' + before);
      case 'disable':
        if (!result.changed) return failed('Recall could not be turned off. Recording has stopped, but search may still be on.');
        return done(kept ? 'Recall is off. Saved pages, their key and your site lists are still on this PC.' : 'Recall is off.', $('enable'));
      case 'remove':
        if (state.recall.state !== 0) return failed('Recall could not be removed. Recording has stopped and saved data is still here.');
        if (result.erased === false) return failed('Recall was removed, but some of its data could not be deleted. Choose Delete Recall data to try again.');
        return done(result.erased ? 'Recall was removed and its data deleted from this profile.' : kept
            ? 'Recall was removed. Saved pages, their key and your site lists are still on this PC.' : 'Recall was removed.', $('install'));
      case 'start':
        return recording() ? done('Recording started for this session.', $('stop'))
            : failed('Recording did not start. Check both lists and try again.');
      case 'stop': {
        if (recording()) return failed('Recording is still on. Try again, or turn Recall off.');
        const count = result.capture?.saved || 0;
        return done(count ? `Recording stopped. ${pages(count)} from this session. Choose Recent pages to review.`
                          : 'Recording stopped. Nothing was saved in this session.', state.recall.active ? $('recent') : $('notice'));
      }
      case 'forget': {
        if (!result.forgotten) {
          return failed(recording() ? 'Nothing was deleted because recording is on. Stop recording, then try again.'
              : 'This could not be forgotten. It may still be saved in Recall.');
        }
        const focus = result.removed ? removeResults(result.removed) : clearResults();
        return done(`${pages(result.count || 1)} removed from Recall.`, focus || $('notice'));
      }
      case 'clear':
        if (!result.forgotten) return failed('Recall history could not be cleared. Saved pages may still be there.');
        clearResults();
        return done('Recall history cleared. The key and your site lists are still here.');
      case 'retain':
        if (!result.retained) return failed('This setting could not be changed. ' + before);
        removeResults(result.removed || []);
        return done((state.data.keepDays ? `Pages are now kept for ${state.data.keepDays} days.` : 'Pages are now kept until you delete them.') +
            (result.count ? ` ${pages(result.count)} deleted.` : ''));
      case 'erase':
        if (!result.erased) return failed('Some Recall data could not be deleted. Close other Wayfinch windows and try again.');
        clearResults();
        return done('Recall data was deleted from this profile. Backups may still hold copies.');
    }
  }

  function onStatus(result) {
    const wasRecording = recording();
    const onStop = document.activeElement === $('stop');
    state = result;
    waiting.delete(result.request);
    if (question && result.request === 'inspect' && dialog.open) dialog.close();
    if (!wasRecording && recording()) clearResults();
    render();
    let focus = finish(result.request, result);
    if (result.request === 'inspect') {
      if (result.captureError || hostError) {
        complain(result.captureError || '');
        hostError = !!result.captureError;
      } else if (wasRecording && !recording()) {
        focus = finish('stop', result);  // Stopped from the menu or another window.
      }
      if (!onStop) focus = undefined;  // Don't move someone who was elsewhere.
      else if (!focus && !recording()) focus = hostError ? $('problem') : $('notice');
    }
    lock();
    focus?.focus();
  }

  function onResults(payload) {
    waiting.delete('search');
    clearResults();
    lock();
    const status = $('search-status');
    if (payload === 'missing') status.textContent = 'Nothing has been recorded in this profile yet.';
    else if (payload === 'expired') status.textContent = 'These results are out of date. Search again.';
    else if (!payload.startsWith('[')) status.textContent = 'The saved pages could not be opened. No files were replaced.';
    if (status.textContent) return;
    const hits = JSON.parse(payload);
    status.textContent = hits.length === 20 ? 'Showing the first 20 pages.' : hits.length === 1 ? '1 page' : hits.length + ' pages';
    hits.forEach((hit, i) => {
      const plain = text => (text || '').replace(/[\u0001\u0002]/g, '');
      const item = document.createElement('li');
      item.dataset.position = i;
      const line = (tag, text, dir = 'auto') => {
        const element = document.createElement(tag);
        element.dir = dir;
        element.textContent = text;
        item.append(element);
        return element;
      };
      line('strong', plain(hit.title) || 'Untitled page');
      line('small', plain(hit.url), 'ltr').id = 'address-' + i;
      line('p', 'Last saved ' + new Date(hit.lastSeen).toLocaleDateString(undefined, {dateStyle: 'medium'}));
      if (hit.snippet) line('p', plain(hit.snippet));
      const buttons = document.createElement('div');
      buttons.className = 'buttons';
      for (const [name, label, run] of [
        ['open', 'Open', () => send('open', i)],
        ['forget', 'Forget…', () => confirm({name: 'forget', position: i, url: plain(hit.url), site: hit.site})],
      ]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = name + ' secondary';
        button.textContent = label;
        // The address is a safer description than the title, which the site picks.
        button.setAttribute('aria-describedby', 'address-' + i);
        if (name === 'forget') button.setAttribute('aria-haspopup', 'dialog');
        button.addEventListener('click', run);
        buttons.append(button);
      }
      item.append(buttons);
      $('results').append(item);
    });
    lock();
  }

  const traces = 'This isn’t a secure erase. Words from deleted pages can stay in the encrypted file until you clear history or delete Recall data.';
  const texts = {
    forget: () => ['Forget from Recall?', 'Your browsing history doesn’t change. You can’t undo this.', 'Forget', traces],
    clear: () => ['Clear Recall history?', 'This deletes every saved page in this profile, not just these results. Your key, site lists and browsing history stay. You can’t undo it.', 'Clear history', 'This isn’t a secure erase. Traces may remain on the drive or in backups.'],
    erase: () => ['Delete all Recall data?', 'This stops recording, then deletes every saved page, the key and both site lists from this profile. Your browsing history stays. You can’t undo it.', 'Delete Recall data', 'Copies in backups aren’t affected.'],
    remove: () => ['Remove Recall from this profile?', 'This stops recording and search. Saved Recall data stays on this PC unless you also delete it here.', 'Remove', ''],
    retain: ({days, matches}) => [`Keep pages for ${days} days?`,
      (matches ? `This deletes ${pages(matches)} now. You can’t undo it.` : 'No saved pages are that old yet.') +
      ' After that, Recall deletes pages as they reach this age while it’s on.', 'Change', matches ? traces : ''],
  };

  function confirm(next) {
    if (waiting.size || (recording() && ['forget', 'clear', 'retain'].includes(next.name))) return;
    question = next;
    const [title, detail, label, note] = texts[next.name](next);
    $('confirm-title').textContent = title;
    $('confirm-detail').textContent = detail;
    $('confirm-yes').textContent = label;
    $('confirm-traces').textContent = note;
    $('confirm-address').textContent = next.url || '';
    $('confirm-address').hidden = $('scope').hidden = next.name !== 'forget';
    $('scope-site').textContent = `Every saved page on ${next.site} and its subdomains`;
    dialog.querySelector('[value="page"]').checked = true;
    $('also').hidden = next.name !== 'remove' || !state.data.present;
    $('also-erase').checked = false;
    dialog.showModal();
    $('confirm-cancel').focus();  // The safe answer, whatever comes first in the dialog.
  }

  $('confirm-yes').addEventListener('click', () => {
    const {name, position, days} = question;
    const scope = dialog.querySelector('[name="scope"]:checked').value;
    const erase = $('also-erase').checked;
    dialog.close();
    if (name === 'forget') ask('forget', position, scope);
    else if (name === 'retain') ask('retain', days);
    else if (name === 'erase') ask('erase', false);
    else if (name === 'remove') ask('remove', erase);
    else ask('clear');
  });

  // Enter in a radio button or checkbox must not count as an answer.
  dialog.querySelector('form').addEventListener('submit', event => event.preventDefault());
  $('confirm-cancel').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { if (question?.name === 'retain') $('keep').value = String(state.data.keepDays || 0); });

  $('install').addEventListener('click', () => ask('install'));
  $('enable').addEventListener('click', () => ask('enable'));
  $('disable').addEventListener('click', () => ask('disable'));
  $('remove').addEventListener('click', () => confirm({name: 'remove'}));
  $('clear').addEventListener('click', () => confirm({name: 'clear'}));
  $('erase').addEventListener('click', () => confirm({name: 'erase'}));
  $('stop').addEventListener('click', () => {
    if (waiting.has('stop')) return;
    waiting.add('stop');
    lock();
    send('stop');
  });
  $('search').querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    if ($('query').value.trim()) ask('search', $('query').value.trim());
  });
  $('recent').addEventListener('click', () => ask('search', RECENT));
  $('retention').addEventListener('submit', event => {
    event.preventDefault();
    const days = Number($('keep').value);
    if (days) ask('age', days);
    else ask('retain', 0);
  });
  $('review').addEventListener('click', () => {
    complain('');
    showReview(true);
    $('consent-name').focus();
  });
  $('cancel').addEventListener('click', () => {
    showReview(false);
    $('review').focus();
  });
  for (const list of lists) {
    list.addEventListener('input', () => {
      edited = true;
      $('agree').checked = false;
      check();
    });
  }
  $('agree').addEventListener('change', () => {
    $('agree').removeAttribute('aria-invalid');
    $('agree-error').textContent = '';
  });
  $('consent').addEventListener('submit', event => {
    event.preventDefault();
    const bad = lists.find(list => list.getAttribute('aria-invalid') === 'true');
    if (bad) {
      bad.focus();
      return;
    }
    const problem = !checked ? 'Still checking the lists. Try again in a moment.'
        : !$('agree').checked ? 'Confirm that you’ve reviewed both lists.' : '';
    $('agree-error').textContent = problem;
    $('agree').setAttribute('aria-invalid', String(!!problem));
    if (problem) $('agree').focus();
    else ask('start', ...lists.map(list => list.value));
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearResults();
    else if (!waiting.size) send('inspect');
  });

  return {
    connect(callback) {
      send = (name, ...args) => {
        // One message, so a half-finished pair can't leave data behind.
        if (name === 'remove' && args[0]) callback('erase', true);
        else if (['install', 'enable', 'disable', 'remove'].includes(name)) callback('change', name);
        else callback(name, ...args);
      };
    },
    receive(name, value) {
      if (name === 'status') onStatus(value);
      else if (name === 'results') onResults(value);
      else if (name === 'checked') onChecked(value);
      else if (name === 'age') {
        waiting.delete('age');
        lock();
        // The person can press Stop, or another window can start, meanwhile.
        confirm({name: 'retain', ...value});
      } else if (name === 'changed') {
        if (value) clearResults();
        // Never closes over a running request. Its own answer is newer.
        if (!waiting.size) send('inspect');
      }
    },
  };
})();

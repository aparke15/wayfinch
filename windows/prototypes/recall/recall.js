// SPDX-License-Identifier: MPL-2.0
'use strict';

// The page asks, the host decides. connect() supplies the send function and
// receive() takes each answer, so the same code can sit on chrome.send.
// FeatureStates decides what the card says and offers. This file only adds
// Recall's panels to it.
globalThis.recallPage = (() => {
  const $ = id => document.getElementById(id);
  const limit = 128 * 1024;
  const RECENT = 'after:1970-01-01';  // The core lists every page for a date alone.
  const lists = [$('sensitive'), $('excluded')];
  const errors = [$('sensitive-error'), $('excluded-error')];
  const dialog = $('confirm');
  const waiting = new Set();  // Requests without an answer yet.
  let send;
  let state;  // The host's last snapshot.
  let saved = ['', ''];
  let edited = false;
  let checked = false;  // Whether the host has judged the lists now on screen.
  let token = 0;
  let timer;
  let question;  // What the open dialog will do.
  let hostError = false;  // Whether the error shown came from recording itself.
  let interrupted;

  const pages = count => count === 1 ? '1 saved page' : count + ' saved pages';
  const facts = () => state.features.recall;
  const recording = () => !!state && facts().recording;
  const fromCard = ['install', 'enable', 'disable', 'remove', 'resume', 'retry', 'deleteData', 'inspect'];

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

  function ask(op, more) {
    if (waiting.size) return;
    say('');
    complain('');
    waiting.add(op);
    lock();
    send(op, {revision: state.revision, ...more});
  }

  // Unchanged text isn't written again, so nothing is announced twice.
  function put(id, text) { if ($(id).textContent !== text) $(id).textContent = text; }
  function say(text) { put('notice', text); }
  function complain(text) {
    put('problem', text);
    hostError = false;
  }

  function clearResults() {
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
    timer = setTimeout(() => send('check', {token, lists: lists.map(list => list.value)}), 250);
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

  function cardButton({op, label, style = 'secondary'}) {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'op-' + op;
    button.className = style;
    button.textContent = label;
    button.setAttribute('aria-label', label.replace('…', '') + ' Recall');
    if (op === 'deleteData') {
      button.setAttribute('aria-label', 'Delete Recall data');
      button.setAttribute('aria-haspopup', 'dialog');
    }
    button.addEventListener('click', () => op === 'deleteData' ? confirm({name: op}) : ask(op));
    return button;
  }

  // Rebuild only what changed, so a page being saved never moves focus.
  function replace(container, content, build) {
    const key = JSON.stringify(content);
    if (container.dataset.key === key) return;
    container.dataset.key = key;
    container.replaceChildren(...content.map(build));
  }

  function renderCard() {
    const view = FeatureStates.describe('recall', facts(), state);
    $('status').dataset.state = view.state;
    put('status', view.status);
    put('detail', view.detail);
    replace($('actions'), view.actions, cardButton);
    // Removing the shared file is the feature manager's part of this list.
    replace($('storage'), view.storage.filter(row => row.id !== 'file'), row => {
      const item = document.createElement('li');
      const title = document.createElement('strong');
      const text = document.createElement('span');
      title.textContent = row.title;
      text.textContent = row.text;
      item.append(title, text);
      if (row.action) item.append(cardButton(row.action));
      return item;
    });
  }

  // Everything the host reported, and nothing assumed from the last click.
  function render() {
    renderCard();
    const panel = state.recall;
    const on = !!panel;
    $('live').hidden = !recording();
    if (recording()) {
      put('live-count', panel.saved ? `· ${panel.saved} saved this session` : '· Nothing saved yet');
    }
    for (const id of ['search', 'saved']) $(id).hidden = !on;
    if (!on) {
      $('query').value = '';
      clearResults();
    }

    $('capture').hidden = !on || recording();
    const next = [panel?.sensitive || '', panel?.excluded || ''];
    const moved = next.some((text, i) => text !== saved[i]);
    saved = next;
    if (!on || recording() || !panel.readable) showReview(false);
    else if (moved && !$('consent').hidden) {
      // Another window changed the lists. Approval covers only what is shown.
      $('agree').checked = false;
      if (!edited) {
        resetReview();
        check();
      }
    }
    if (!on) return;
    $('review').hidden = !panel.readable || !$('consent').hidden;
    put('capture-status', panel.readable
        ? 'Off. Review what gets saved before you start a session.'
        : 'Your saved site lists could not be read, so recording can’t start. The file was left as it is and search still works. To reset the lists, turn Recall off and choose Delete Recall data. That also deletes every saved page.');
    $('stop-first').hidden = !recording();
    if (!dialog.open) $('keep').value = String(panel.keepDays);
    put('kept', 'In the encrypted file on this device, even after you stop recording or turn off or remove Recall. ' +
        (panel.keepDays ? `Pages are deleted ${panel.keepDays} days after they were last saved, while Recall is on.`
                        : 'Pages stay until you delete them.'));
  }

  function removeResults(positions) {
    const items = positions.map(i => $('results').querySelector(`[data-position="${i}"]`)).filter(Boolean);
    const next = items.at(-1)?.nextElementSibling || items[0]?.previousElementSibling;
    items.forEach(item => item.remove());
    return next?.isConnected ? next.querySelector('.forget') : null;
  }

  function stopped() {
    const count = state.recall?.saved || 0;
    say(count ? `Recording stopped. ${pages(count)} from this session. Choose Recent pages to review.`
              : 'Recording stopped. Nothing was saved in this session.');
    return state.recall ? $('recent') : $('recall-name');
  }

  // Shows the outcome. Returns what to focus once the controls work again.
  function finish({op, ok, code, count = 0, removed = []}) {
    const failed = text => {
      complain(state.recall?.error || text);
      return $('problem');
    };
    if (fromCard.includes(op) || code === 'stale') {
      const text = FeatureStates.resultText('recall', facts(), {op, ok, code});
      if (ok) say(text);
      else complain(text);
      return;  // Focus moves only if the pressed button is gone.
    }
    switch (op) {
      case 'start':
        if (!ok) return failed('Recording did not start. Check both lists and try again.');
        say('Recording started for this session.');
        return $('stop');
      case 'stop':
        return recording() ? failed('Recording is still on. Try again, or turn Recall off.') : stopped();
      case 'forget': {
        if (!ok) {
          return failed(recording() ? 'Nothing was deleted because recording is on. Stop recording, then try again.'
              : 'This could not be forgotten. It may still be saved in Recall.');
        }
        const next = removeResults(removed);
        say(`${pages(count)} removed from Recall.`);
        return next || $('notice');
      }
      case 'clear':
        if (!ok) return failed('Recall history could not be cleared. Saved pages may still be there.');
        say('Recall history cleared. The key and your site lists are still here.');
        return $('notice');
      case 'retain': {
        if (!ok) return failed('This setting could not be changed. Nothing was deleted.');
        const days = state.recall.keepDays;
        removeResults(removed);
        say((days ? `Pages are now kept for ${days} days.` : 'Pages are now kept until you delete them.') +
            (count ? ` ${pages(count)} deleted.` : ''));
        return $('notice');
      }
    }
  }

  function onSnapshot(next) {
    const before = state;
    const wasRecording = recording();
    const focused = document.activeElement;
    const inStorage = !!focused.closest('.storage') || interrupted?.closest('.storage');
    const inside = $('recall').contains(focused) || !!interrupted;
    state = next;
    const {result, reply} = next;
    if (reply) waiting.delete(result?.op ?? 'inspect');
    // An open question described the old state. Never carry its answer over.
    const outdated = dialog.open && question.revision !== next.revision;
    if (outdated) dialog.close();
    if (before?.recall?.epoch !== next.recall?.epoch) clearResults();
    render();

    let focus;
    if (result) focus = finish(result);
    else {
      const error = next.recall?.error || '';
      if (error || hostError) {
        complain(error);
        hostError = !!error;
      } else if (wasRecording && !recording()) stopped();
      if (outdated) finish({ok: false, code: 'stale'});
    }
    lock();
    if (focus) focus.focus();
    else if (inside && (document.activeElement === document.body || !document.activeElement.checkVisibility())) {
      (inStorage && $('storage-summary') || $('actions').querySelector('button') || $('recall-name')).focus();
    }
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
        ['open', 'Open', () => send('open', {position: i})],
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
    clear: () => ['Clear Recall history?', 'This deletes every saved page in this profile, not just these results. Your key, site lists and browsing history stay. You can’t undo it.', 'Clear history', 'This isn’t a secure erase. Traces may remain on the disk or in backups.'],
    deleteData: () => {
      const {title, lines, confirm: label} = FeatureStates.confirmation('recall', facts(), 'deleteData');
      return [title, lines[0], label, lines[1]];
    },
    retain: ({days, matches}) => [`Keep pages for ${days} days?`,
      (matches ? `This deletes ${pages(matches)} now. You can’t undo it.` : 'No saved pages are that old yet.') +
      ' After that, Recall deletes pages as they reach this age while it’s on.', 'Change', matches ? traces : ''],
  };

  function confirm(next) {
    if (waiting.size || (recording() && ['forget', 'clear', 'retain'].includes(next.name))) return;
    question = {...next, revision: state.revision};
    const [title, detail, label, note] = texts[next.name](next);
    $('confirm-title').textContent = title;
    $('confirm-detail').textContent = detail;
    $('confirm-yes').textContent = label;
    $('confirm-traces').textContent = note;
    $('confirm-address').textContent = next.url || '';
    $('confirm-address').hidden = $('scope').hidden = next.name !== 'forget';
    $('scope-site').textContent = `Every saved page on ${next.site} and its subdomains`;
    dialog.querySelector('[value="page"]').checked = true;
    dialog.showModal();
    $('confirm-cancel').focus();  // The safe answer, whatever comes first in the dialog.
  }

  $('confirm-yes').addEventListener('click', () => {
    const {name, position, days} = question;
    const scope = dialog.querySelector('[name="scope"]:checked').value;
    dialog.close();
    if (name === 'forget') ask('forget', {position, scope});
    else if (name === 'retain') ask('retain', {days});
    else ask(name);
  });

  // Enter in a radio button or checkbox must not count as an answer.
  dialog.querySelector('form').addEventListener('submit', event => event.preventDefault());
  $('confirm-cancel').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { if (question?.name === 'retain') $('keep').value = String(state.recall?.keepDays || 0); });

  $('clear').addEventListener('click', () => confirm({name: 'clear'}));
  $('stop').addEventListener('click', () => {
    if (waiting.has('stop')) return;
    waiting.add('stop');
    lock();
    send('stop');
  });
  $('search').querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    if ($('query').value.trim()) ask('search', {query: $('query').value.trim()});
  });
  $('recent').addEventListener('click', () => ask('search', {query: RECENT}));
  $('retention').addEventListener('submit', event => {
    event.preventDefault();
    const days = Number($('keep').value);
    if (days) ask('age', {days});
    else ask('retain', {days: 0});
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
    else ask('start', {lists: lists.map(list => list.value)});
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearResults();
    else if (!waiting.size) send('inspect');
  });

  return {
    connect(callback) { send = callback; },
    receive(name, value) {
      if (name === 'snapshot') onSnapshot(value);
      else if (name === 'results') onResults(value);
      else if (name === 'checked') onChecked(value);
      else if (name === 'age') {
        waiting.delete('age');
        lock();
        // The person can press Stop, or another window can start, meanwhile.
        confirm({name: 'retain', ...value});
      }
    },
  };
})();

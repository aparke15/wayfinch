// SPDX-License-Identifier: MPL-2.0
// Renders host snapshots and sends one action at a time. Everything shown
// comes from FeatureStates. The page never assumes that an action worked.
'use strict';

const find = selector => document.querySelector(selector);
const rules = find('#rules');
const dialog = find('#confirm');
let host;
let snapshot;
let waiting;  // Whether an action awaits its reply.
let asking;  // What the open dialog will do.
let say = text => text;  // The prototype can lengthen every string.

const context = () => ({network: snapshot.network, setup: snapshot.setup});
const sectionOf = id => document.getElementById(id);

function setText(node, text) {
  text = text && say(text);
  // Writing the same text again could make a screen reader repeat it.
  if (node.textContent !== text) node.textContent = text;
}

function button({op, label, style = ''}, id) {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = style;
  node.dataset.op = op;
  node.textContent = say(label);
  node.setAttribute('aria-label', say(label.replace('…', '')) + ' ' + find(`#${id}-name`).textContent);
  if (label.endsWith('…')) node.setAttribute('aria-haspopup', 'dialog');
  node.addEventListener('click', event => {
    // The next action can replace this one in the same place.
    if (event.detail < 2) act(op, id);
  });
  return node;
}

// Rebuild buttons only when they change, so progress never moves focus.
function replaceButtons(container, key, build) {
  if (container.dataset.key === key) return;
  container.dataset.key = key;
  container.replaceChildren(...build());
}

function showNotice(id, text, error) {
  const [good, bad] = sectionOf(id).querySelectorAll('.notice');
  setText(good, error ? '' : text);
  setText(bad, error ? text : '');
}

function renderCard(id) {
  const section = sectionOf(id);
  const facts = snapshot.features[id];
  const view = FeatureStates.describe(id, facts, context());
  const status = section.querySelector('.status');
  status.dataset.state = view.state;
  section.dataset.variant = view.key;
  setText(status, view.status);
  setText(section.querySelector('.detail'), view.detail);

  const transfer = section.querySelector('.transfer');
  const progress = transfer.querySelector('progress');
  transfer.hidden = !view.progress;
  if (view.progress?.max) {
    progress.max = view.progress.max;
    progress.value = view.progress.value;
  } else {
    progress.removeAttribute('value');
  }
  setText(transfer.querySelector('.amount'), view.progress?.text ?? '');
  transfer.querySelector('.cancel').hidden = !view.cancel;

  replaceButtons(section.querySelector('.actions'), JSON.stringify(view.actions),
      () => view.actions.map(action => button(action, id)));
  replaceButtons(section.querySelector('.storage ul'), JSON.stringify(view.storage),
      () => view.storage.map(row => {
        const item = document.createElement('li');
        const title = document.createElement('strong');
        const text = document.createElement('span');
        title.textContent = say(row.title);
        text.textContent = say(row.text);
        item.append(title, text);
        if (row.action) {
          text.id = `${id}-${row.id}-text`;
          const control = button({...row.action, style: 'secondary'}, id);
          control.setAttribute('aria-describedby', text.id);
          item.append(control);
        }
        return item;
      }));
  // With nothing to remove or explain, the section would only add noise.
  section.querySelector('.storage').hidden = facts.profile === 'absent' && facts.file === 'none' && facts.data === 'none';
  if (id === 'blocking') find('#editor').hidden = !view.editor;
  else find('#recall-panels').hidden = view.state !== 'active';
  return view;
}

// Mark the buttons unavailable without disabling them, which would drop focus.
function setBusy(id) {
  for (const section of document.querySelectorAll('#features section')) {
    for (const control of section.querySelectorAll('button')) {
      if (section.id === id) control.setAttribute('aria-disabled', 'true');
      else control.removeAttribute('aria-disabled');
    }
  }
}

function act(op, id) {
  if (waiting) return;
  if (op === 'deleteData' || op === 'openSetup') return ask(op, id);
  send(op, id);
}

function send(op, id) {
  showNotice(id, '');
  waiting = true;
  setBusy(id);
  host.send(op, {id, revision: snapshot.revision,
    ...(id === 'blocking' && op === 'enable' ? {rules: rules.value} : {})});
}

function ask(op, id) {
  const {title, lines, confirm} = FeatureStates.confirmation(id, snapshot.features[id], op);
  asking = {op, id, revision: snapshot.revision};
  setText(find('#confirm-title'), title);
  find('#confirm-text').replaceChildren(...lines.map(line => {
    const p = document.createElement('p');
    p.textContent = say(line);
    return p;
  }));
  setText(find('#confirm-go'), confirm);
  dialog.showModal();
}

find('#confirm-cancel').addEventListener('click', () => dialog.close());
find('#confirm-go').addEventListener('click', () => {
  const {op, id} = asking;
  dialog.close();
  send(op, id);
});

const usable = node => node.isConnected && node !== document.body && node.checkVisibility();

function update(next) {
  const {result, reply} = next;
  const focused = document.activeElement;
  const home = focused.closest('#features section')?.id;
  const inStorage = !!focused.closest('.storage');
  snapshot = next;
  // An open question described the old state. Never carry its answer over.
  const outdated = dialog.open && asking.revision !== next.revision ? asking : undefined;
  if (outdated) dialog.close();
  const views = ['blocking', 'recall'].map(id => {
    const before = sectionOf(id).dataset.variant;
    const view = renderCard(id);
    if (before !== view.key && result?.id !== id) showNotice(id, '');
    return view;
  });
  const on = views.filter(view => view.state === 'active').length;
  const attention = views.filter(view => ['paused', 'failed'].includes(view.state)).length;
  setText(find('#summary'), `${on} of ${views.length} on` +
      (attention ? ` · ${attention} need${attention === 1 ? 's' : ''} attention` : ''));
  find('#features').setAttribute('aria-busy', 'false');

  const answer = result ?? (outdated && {id: outdated.id, ok: false, code: 'stale'});
  if (answer) {
    showNotice(answer.id, FeatureStates.resultText(answer.id, next.features[answer.id], answer), !answer.ok);
  }
  if (waiting && reply) {
    waiting = undefined;
    setBusy();
    if (answer?.code?.startsWith('rules')) return rules.focus();
  }
  // The pressed button may be gone. A new download focuses the feature's
  // name, so pressing Enter again can't cancel it.
  if (home && !usable(document.activeElement)) {
    const summary = inStorage && find(`#${home} .storage summary`);
    (summary && usable(summary) && summary || reply && find(`#${home} .actions button`) || find(`#${home}-name`)).focus();
  }
}

for (const id of ['blocking', 'recall']) {
  sectionOf(id).querySelector('.cancel').addEventListener('click', () => act('cancel', id));
}

// SPDX-License-Identifier: MPL-2.0
'use strict';

// The optional package parses the rules. This page only presents its report
// and asks the browser for sites after an explicit click.
const blockingTools = (() => {
  const issueText = {
    'open-ended-host': 'This can match longer host names. End the host with ^ to limit it.',
    'matches-anywhere': 'This can match text anywhere in the address. Use ||host.example^ to match a host.',
    'unknown-option': 'Check the options after $. Use lowercase names such as script, with no spaces.',
    'conflicting-options': 'An option is repeated or contradicted. Keep only the one you want.',
    'option-needs-regex': 'Use match-case only with a regular expression.',
    'unsupported-domain': 'Use plain host names for domains. Separate them with |.',
    'needs-replacement': 'These rules can block requests but cannot supply a replacement.',
    'changes-address': 'Removing parts of an address isn’t supported.',
    'changes-response': 'Changing response headers isn’t supported.',
    'cosmetic': 'Only network rules work here. Remove rules that hide or change page content.',
    'unsupported-request': 'This rule affects no supported request. Try a type such as script or image.',
    'invalid-regex': 'Check the regular expression between the slashes.',
    'whitespace': 'Remove spaces from the pattern. For a hosts file entry, use ||host.example^ instead.',
    'too-short': 'Add a more specific pattern, such as ||host.example^.',
    'matches-everything': 'This would match every request. Add a host or a specific pattern.',
  };
  const types = {
    script: 'a script', image: 'an image', stylesheet: 'a style sheet', sub_frame: 'an embedded page',
    media: 'audio or video', object: 'an embedded object', font: 'a font', ping: 'a ping or beacon',
    xmlhttprequest: 'a data request', other: 'a request',
  };
  const summary = find('#review-summary');
  const issues = find('#rule-issues');
  const editor = find('#editor');
  const choices = find('#site-choices');
  const sites = find('#open-sites');
  const siteStatus = find('#site-status');
  let saved = '';
  let exceptions = [];
  let editing = false;
  let dirty = false;
  let conflict = false;
  let request;
  let lastLine;
  let state;

  function jump(line) {
    rules.focus();
    if (!line) return;
    const lines = rules.value.split('\n');
    const offset = lines.slice(0, line - 1).reduce((length, text) => length + text.length + 1, 0);
    rules.setSelectionRange(offset, offset + (lines[line - 1]?.length ?? 0));
    rules.scrollTop = (line - 1) * parseFloat(getComputedStyle(rules).lineHeight);
  }

  function resetReport() {
    summary.textContent = '';
    summary.classList.remove('invalid');
    issues.replaceChildren();
    rules.removeAttribute('aria-invalid');
  }

  function showReport(report) {
    resetReport();
    const count = report.accepted;
    const good = count + (count === 1 ? ' rule ready.' : ' rules ready.');
    const remaining = report.errors + report.hints - report.issues.length;
    summary.textContent = (report.errors ? 'Fix ' + report.errors +
        (report.errors === 1 ? ' rule' : ' rules') + ' before saving. ' + good :
        count ? good : 'Enter at least one network rule.') +
        (remaining ? ' Showing the first ' + report.issues.length + ' suggestions and errors.' : '');
    if (report.errors || !count) {
      rules.setAttribute('aria-invalid', 'true');
      summary.classList.add('invalid');
    }
    for (const {line, code, hint} of report.issues) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'plain';
      button.textContent = 'Line ' + line;
      button.addEventListener('click', () => jump(line));
      const description = document.createElement('span');
      description.id = 'rule-issue-' + line;
      description.textContent = (hint ? 'Suggestion — ' : '') + (issueText[code] ?? 'Check this rule.');
      button.setAttribute('aria-describedby', description.id);
      item.append(button, description);
      issues.append(item);
    }
  }

  function validate() {
    const tooLong = byteLength(rules.value) > limit;
    const invalid = busy || editor.hidden || tooLong || !rules.value.trim() || conflict;
    const enable = find('#blocking .enable');
    if (enable) enable.disabled = invalid || rules.getAttribute('aria-invalid') === 'true';
    find('#check-rules').disabled = invalid;
    find('#save-rules').disabled = invalid || !dirty || rules.getAttribute('aria-invalid') === 'true';
    find('#cancel-rules').hidden = !editing && !dirty;
    if (tooLong || conflict) {
      rules.setAttribute('aria-invalid', 'true');
      summary.textContent = conflict
          ? 'Your saved rules changed elsewhere. Copy any edits you need, then choose Cancel to load the saved list.'
          : 'This list is over 128 KiB. Shorten it to continue.';
      summary.classList.add('invalid');
    }
  }

  rules.addEventListener('input', () => {
    dirty = true;
    resetReport();
    validate();
  });

  function updateEditor() {
    const installed = state.blocking.state > 0;
    const on = state.blocking.state === 2;
    editor.hidden = !installed || !state.blocking.available || state.rulesUnreadable || (on && !editing);
    find('#blocking-active').hidden = !installed || !state.blocking.active || editing;
    find('#save-rules').hidden = !on;
    find('#rules-hint').textContent = on
        ? 'Your saved rules still apply until you save changes. Reload the page to retry a request.'
        : 'Enter one rule per line, up to 128 KiB. Reload open pages after turning this on.';
  }

  find('#edit-rules').addEventListener('click', () => {
    editing = true;
    updateEditor();
    validate();
    jump(lastLine);
  });
  find('#refresh-block').addEventListener('click', refresh);
  find('#cancel-rules').addEventListener('click', () => {
    if (conflict && state.stale) message.hidden = true;
    editing = dirty = conflict = false;
    rules.value = saved;
    resetReport();
    updateEditor();
    validate();
    (editor.hidden ? find('#edit-rules') : rules).focus();
  });
  for (const id of ['check', 'save']) {
    find('#' + id + '-rules').addEventListener('click', () => {
      if (busy || conflict) return;
      request = id;
      pending(true);
      chrome.send('wayfinchReviewRules', [rules.value, revision, id === 'save']);
    });
  }

  function closeSites() {
    choices.replaceChildren();
    choices.hidden = true;
    sites.setAttribute('aria-expanded', 'false');
    sites.textContent = 'Choose an open site';
  }

  function siteRow(origin, key) {
    const allow = key !== undefined;
    const row = document.createElement('li');
    const name = document.createElement('bdi');
    name.dir = 'ltr';
    name.textContent = origin;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = allow ? 'Turn off rules' : 'Remove exception';
    button.setAttribute('aria-label', button.textContent + ' for ' + origin);
    const version = revision;
    button.addEventListener('click', () => {
      if (busy || !button.isConnected) return;
      request = allow ? 'except' : 'revoke';
      pending(true);
      chrome.send('wayfinchException', [allow, key ?? origin, version]);
    });
    row.append(name, button);
    return row;
  }

  sites.addEventListener('click', () => {
    if (busy) return;
    siteStatus.textContent = '';
    if (!choices.hidden) return closeSites();
    request = 'sites';
    pending(true);
    chrome.send('wayfinchOpenSites');
  });
  window.wayfinchSites = list => {
    if (request !== 'sites') return;
    request = undefined;
    pending(false);
    if (document.hidden) return;
    const eligible = list.filter(site => !exceptions.includes(site.origin));
    if (!eligible.length) {
      siteStatus.textContent = 'No other sites are open in regular tabs in this profile.';
      return;
    }
    choices.replaceChildren(...eligible.map(({origin, key}) => siteRow(origin, key)));
    choices.hidden = false;
    sites.setAttribute('aria-expanded', 'true');
    sites.textContent = 'Close site list';
    choices.querySelector('button').focus();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) closeSites();
  });

  function render(data) {
    const operation = request;
    request = undefined;
    closeSites();
    state = {blocking: data.blocking, rulesUnreadable: data.rulesUnreadable, stale: data.stale};
    const installed = data.blocking.state > 0;
    const on = data.blocking.state === 2;
    const text = data.rules ?? '';
    const savedChanges = data.changed && (operation === 'save' || returnFocus?.id === 'blocking');
    if (savedChanges || !installed) {
      editing = dirty = conflict = false;
    }
    if (!dirty) {
      rules.value = text;
      resetReport();
    } else if (saved !== text) {
      conflict = true;
    }
    if (dirty) editing = on;
    saved = text;
    find('#blocking-tools').hidden = !installed;
    const storage = find('#rule-storage');
    const problems = [];
    if (data.rulesUnreadable) problems.push('Your saved rules could not be read. The file was left intact.');
    if (data.exceptionsUnreadable) problems.push('Site exceptions could not be read. Rules apply without exceptions. The file was left intact.');
    if (data.exceptionFailed) problems.push('The change was saved but could not be applied. Restart the browser.');
    if (data.savedReview?.errors || data.savedReview?.accepted === 0) {
      problems.push(data.blocking.active ? 'Some saved rules were skipped. Review them below.' :
          'None of the saved rules could be used. Correct the list to resume blocking.');
      if (!dirty && !operation) {
        editing = on;
        showReport(data.savedReview);
      }
    }
    storage.hidden = !problems.length;
    storage.textContent = problems.join(' ');
    lastLine = data.lastBlock?.line;
    const match = lastLine && saved.split('\n')[lastLine - 1]?.trim();
    find('#last-block').textContent = match ? 'Line ' + lastLine + ' blocked ' +
        (types[data.lastBlock.kind] ?? 'a request') + '.' : 'No requests blocked since these rules started.';
    find('#matched-rule').hidden = !match;
    find('#matched-rule').textContent = match || '';
    updateEditor();
    exceptions = data.exceptions ?? [];
    find('#site-tools').hidden = !installed || !!data.exceptionsUnreadable ||
        (!data.blocking.active && !exceptions.length);
    find('#exceptions').replaceChildren(...exceptions.map(origin => siteRow(origin)));
    sites.hidden = !data.blocking.active;
    siteStatus.textContent = '';
    if (data.changed && (operation === 'except' || operation === 'revoke')) {
      siteStatus.textContent = (operation === 'except' ? 'Exception added.' : 'Exception removed.') +
          (data.blocking.active ? ' Reload the site to see the change.' : '');
      return () => (sites.hidden ? find('#blocking .actions button') : sites)?.focus();
    }
    if (data.review?.issues && !editor.hidden) {
      showReport(data.review);
      if (data.review.errors || !data.review.accepted) {
        message.hidden = true; // The editor explains each refusal inline.
        return () => jump(data.review.issues.find(issue => !issue.hint)?.line);
      }
    }
    if (operation === 'save' && data.changed) return () => find('#edit-rules').focus();
  }

  function refused() {
    request = undefined;
    closeSites();
  }
  return {render, validate, refused};
})();

// SPDX-License-Identifier: MPL-2.0
'use strict';

// Only the portable test host advertises file imports. Never send a local
// path or an expected hash. The host verifies the bytes against its own pin.
const packageImport = (() => {
  const dialog = find('#import');
  const file = find('#import-file');
  const status = find('#import-status');
  const confirm = find('#import-confirm');
  let selection;
  let reader;

  function clearFile() {
    reader?.abort();
    reader = undefined;
    confirm.disabled = true;
    status.textContent = '';
  }

  function reset() {
    clearFile();
    selection = undefined;
    file.value = '';
    if (dialog.open) dialog.close();
  }

  function send(section, version, data) {
    returnFocus = section;
    message.hidden = true;
    pending(true);
    section.querySelector('.status').textContent = 'Checking package…';
    chrome.send('wayfinchImport', [section.id, data, version]);
  }

  function offer(section, bytes, version, restore = false, included = false) {
    const name = section.querySelector('h2').textContent;
    const button = document.createElement('button');
    button.className = included ? 'restore' : 'import';
    button.type = 'button';
    button.textContent = included ? 'Restore file' : 'Choose file…';
    button.setAttribute('aria-label', button.textContent + ' for ' + name);
    button.addEventListener('click', () => {
      if (busy || !button.isConnected) return;
      if (included) return send(section, version, '');
      reset();
      selection = {bytes, version, section};
      find('#import-title').textContent = (restore ? 'Restore ' : 'Install ') + name;
      find('#import-detail').textContent = 'Choose the ' + section.id + '.dll file from this build. ' +
          'Wayfinch will check it and keep a shared copy on this device. The feature stays off in this profile.';
      confirm.textContent = restore ? 'Restore file' : 'Install';
      dialog.showModal();
    });
    section.querySelector('.actions').append(button);
  }

  file.addEventListener('change', () => {
    clearFile();
    const chosen = file.files[0];
    if (!chosen || !selection) return;
    if (chosen.size !== selection.bytes) {
      status.textContent = 'This file has the wrong size. Choose the package for this build.';
      return;
    }
    const active = reader = new FileReader();
    status.textContent = 'Reading file…';
    active.onprogress = event => {
      if (active === reader && event.lengthComputable) {
        status.textContent = 'Reading file… ' + Math.floor(100 * event.loaded / event.total) + '%';
      }
    };
    active.onerror = () => {
      if (active === reader) {
        status.textContent = 'The file could not be read. Check that it’s available and try again.';
        file.value = '';
      }
    };
    active.onload = () => {
      if (active !== reader) return;
      status.textContent = chosen.size.toLocaleString() + ' bytes ready to check.';
      confirm.disabled = false;
    };
    active.readAsDataURL(chosen);
  });
  confirm.addEventListener('click', () => {
    if (busy || !dialog.open || !selection || !reader?.result) return;
    const {section, version} = selection;
    const data = reader.result.slice(reader.result.indexOf(',') + 1);
    reset();
    send(section, version, data);
  });
  find('#import-cancel').addEventListener('click', reset);
  dialog.addEventListener('cancel', reset);
  window.addEventListener('pagehide', reset);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) reset();
  });

  function update(data) {
    if (selection && data.revision !== selection.version) {
      reset();
      return 'Feature choices changed in another window. Choose the file again to continue.';
    }
    return {
      mismatch: 'This file doesn’t match the package for this build. Choose another file.',
      storage: 'Wayfinch could not save the package. Check free space and access to the browser folder, then retry.',
      profile: 'The file is available on this device. Try adding it to this profile again.',
    }[data.importError];
  }
  return {offer, update, reset};
})();

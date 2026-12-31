// SPDX-License-Identifier: MPL-2.0
'use strict';

const find = selector => document.querySelector(selector);
const query = find('#query');
const message = find('#navigation-status');

window.wayfinchNavigationError = () => {
  message.textContent = 'Use a web address or search terms. Internal pages open from the address bar.';
  query.focus();
};
query.addEventListener('input', () => { message.textContent = ''; });

// Nothing leaves the page until the user submits the form.
find('#search').addEventListener('submit', event => {
  event.preventDefault();
  if (!event.isTrusted) return;
  const input = query.value.trim();
  if (input) chrome.send('wayfinchPrivateNavigate', [input]);
  else query.focus();
});

document.addEventListener('keydown', event => {
  if (event.key !== '/' || event.defaultPrevented || event.isComposing || event.repeat ||
      event.ctrlKey || event.altKey || event.metaKey || event.target === query) return;
  event.preventDefault();
  query.focus();
  query.select();
});

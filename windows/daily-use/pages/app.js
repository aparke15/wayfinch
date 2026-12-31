// SPDX-License-Identifier: MPL-2.0
// Each page writes what happened into #result. A person reads the same line
// that the automated case checks.
const find = selector => document.querySelector(selector);
const say = text => { find('#result').textContent = text; };
const on = (selector, action) => find(selector).addEventListener('click', async event => {
  say('Working…');
  try {
    const text = await action(event);
    if (text !== undefined) say(text);
  } catch (error) {
    say(error.name + ': ' + error.message);
  }
});
const other = name => location.protocol + '//' + name + '.localhost:' + location.port;

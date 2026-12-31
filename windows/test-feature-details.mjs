// SPDX-License-Identifier: MPL-2.0
// Check the feature descriptions on an open Features page. This changes no
// feature. Pass the page returned by settings() in test-browser.mjs.
import assert from 'node:assert/strict';

const features = {
  blocking: ['Sees', 'Stores', 'To stop', 'If removed'],
  recall: ['Search sees', 'Recording sees', 'Stores', 'To stop', 'If removed'],
};
const steps = ['Install', 'Turn on', 'Turn off', 'Remove'];
// Chromium allows no accessible name on these roles.
const unnamed = ['caption', 'code', 'definition', 'emphasis', 'generic', 'mark',
  'paragraph', 'strong', 'subscript', 'superscript', 'term', 'time'];
const el = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';

async function key(page, name, code, text) {
  for (const type of [text ? 'keyDown' : 'rawKeyDown', 'keyUp']) {
    await page.call('Input.dispatchKeyEvent', {
      type, key: name, code: name === ' ' ? 'Space' : name,
      windowsVirtualKeyCode: code, nativeVirtualKeyCode: code,
      ...(text && type === 'keyDown' ? {text} : {}),
    });
  }
}

async function resize(page, width) {
  await page.call('Emulation.setDeviceMetricsOverride',
      {width, height: 920, deviceScaleFactor: 1, mobile: false});
  await page.wait('innerWidth === ' + width);
}

// Each label must share a list item with its text, and nothing else.
async function checkList(ui, selector, labels) {
  const rows = JSON.parse(await ui.js(`JSON.stringify([...${el(selector)}.children].map(item => [
    item.localName, [...item.children].map(e => e.localName).join(),
    ...[...item.children].map(e => e.textContent), item.textContent.replace(/\\s+/g, ' ').trim()]))`));
  assert.deepEqual(rows.map(row => row[2]), labels, selector);
  for (const [item, parts, label, text, all] of rows) {
    assert.deepEqual([item, parts], ['li', 'strong,span'], label);
    assert.ok(text.length > 20, label + ' needs its explanation');
    assert.equal(all, label + ' ' + text);
  }
  return rows.map(([, , label, text]) => [label, text]);
}

// Read the lists as assistive technology does. Building this tree aborts the
// page in checked builds if an element has a name its role doesn't allow, as
// <dt> always does, and the next command then fails.
async function checkTree(ui, expected) {
  const {nodes} = await ui.call('Accessibility.getFullAXTree');
  const byId = new Map(nodes.map(node => [node.nodeId, node]));
  const role = node => node.role?.value;
  const under = node => (node.childIds ?? []).map(id => byId.get(id)).filter(Boolean)
      .flatMap(child => child.ignored ? under(child) : [child]);
  const texts = node => role(node) === 'StaticText' ? [node.name.value] : under(node).flatMap(texts);
  const shown = nodes.filter(node => !node.ignored);
  const lists = shown.filter(node => role(node) === 'list').map(list => under(list).map(item => {
    assert.equal(role(item), 'listitem');
    return texts(item).map(text => text.trim()).filter(Boolean);
  })).filter(items => items.length);  // Recall's results are empty until a search.
  assert.deepEqual(lists, expected);
  assert.deepEqual(shown.filter(node => ['term', 'definition'].includes(role(node)) ||
      unnamed.includes(role(node)) && node.name?.value).map(node => [role(node), node.name?.value]), []);
  return shown.filter(node => role(node)?.startsWith('DisclosureTriangle')).map(node =>
    [node.name.value, node.properties.find(({name}) => name === 'expanded')?.value.value]);
}

export async function checkFeatureDetails(ui) {
  await ui.call('Page.bringToFront');
  await ui.wait('!document.hidden && !busy');
  const controls = () => ui.js(`JSON.stringify([...document.querySelectorAll('#features section')]
      .map(s => [s.id, s.querySelector('.status').textContent,
        [...s.querySelectorAll('.actions button')].map(b => b.textContent)]))`);
  const before = await controls();
  const intro = await ui.js(el('.intro') + '.textContent');
  assert.match(intro, /nothing installed/);
  assert.match(intro, /Brave Shields/);
  assert.equal(await ui.js('document.querySelectorAll("dl, dt, dd").length'), 0);
  const lists = [await checkList(ui, '.steps', steps)];
  const summaries = await ui.js('[...document.querySelectorAll(".facts summary")].map(e => e.textContent)');
  assert.equal(summaries.length, 2);
  // Closed details are announced as closed, and their text isn't read.
  assert.deepEqual(await checkTree(ui, lists), summaries.map(name => [name, false]));
  assert.match(await ui.js(el('#blocking .copy > p') + '.textContent'), /Shields is separate/);
  assert.match(await ui.js(el('#recall .copy > p') + '.textContent'), /never starts recording/);

  for (const [id, terms] of Object.entries(features)) {
    const facts = '#' + id + ' .facts';
    assert.equal(await ui.js(el(facts) + '.open'), false, id + ' details must start closed');
    // The explanation comes before the choice in keyboard and reading order.
    assert.ok(await ui.js(`!!(${el(facts)}.compareDocumentPosition(${el('#' + id + ' .actions')}) & 4)`));
    await ui.js(el(facts + ' summary') + '.focus()');
    await key(ui, 'Enter', 13, '\r');
    await ui.wait(el(facts) + '.open');
    await key(ui, ' ', 32, ' ');
    await ui.wait('!' + el(facts) + '.open');
    await key(ui, 'Enter', 13, '\r');
    await ui.wait(el(facts) + '.open');
    lists.push(await checkList(ui, facts + ' ul', terms));
  }
  assert.deepEqual(await checkTree(ui, lists), summaries.map(name => [name, true]));
  // A status refresh must keep both the reading position and keyboard focus.
  await ui.js('refresh()');
  await ui.wait('!busy');
  assert.ok(await ui.js('[...document.querySelectorAll(".facts")].every(e => e.open)'));
  assert.ok(await ui.js('document.activeElement === ' + el('#recall .facts summary')));

  try {
    await ui.call('Emulation.setEmulatedMedia', {features: [{name: 'forced-colors', value: 'active'}]});
    for (const width of [1140, 701, 700, 591, 590, 421, 420, 320]) {
      await resize(ui, width);
      assert.deepEqual(await ui.js(`[...document.querySelectorAll('.steps *, .facts, .facts *')].filter(e => {
        const {left, right, width} = e.getBoundingClientRect();
        return !width || left < 0 || right > document.documentElement.clientWidth + .5;
      }).map(e => e.textContent)`), [], 'Details must fit at ' + width);
      // Text sits beside its label, or below it in narrow feature details.
      assert.deepEqual(await ui.js(`[...document.querySelectorAll('.steps li, .facts li')].filter(item => {
        const [label, text] = [...item.children].map(e => e.getBoundingClientRect());
        return innerWidth <= 420 && item.closest('.facts') ? text.top < label.bottom || text.left !== label.left :
            text.left < label.right || text.top !== label.top;
      }).map(e => e.textContent)`), [], 'Labels must stay with their text at ' + width);
      assert.ok(await ui.js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), 'Overflow at ' + width);
    }
  } finally {
    await ui.call('Emulation.setEmulatedMedia', {features: []});
    await resize(ui, 1140);
  }
  await ui.js('document.querySelectorAll(".facts").forEach(e => { e.open = false; })');
  // The reply follows any queued change, so callers can check files next.
  await ui.js('refresh()');
  await ui.wait('!busy');
  assert.equal(await controls(), before, 'Reading details must not change a feature');
  console.log('Feature details, keyboard access, refresh and narrow layouts passed');
}

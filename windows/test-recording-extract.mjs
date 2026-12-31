// SPDX-License-Identifier: MPL-2.0
// Runs the checked-in extract.js on real pages in an isolated world, as the
// host does. This needs no foreground time, so it works on an idle desktop.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const file = new URL('./recall/extract.js', import.meta.url);
const shadow = (mode, html) => `<div id=host></div><script>
  document.querySelector('#host').attachShadow({mode: '${mode}'}).innerHTML = ${JSON.stringify(html)}
</script>`;

// `secret` must never be returned. `shown` proves that the page was read.
const secret = 'zzsecret';
const shown = 'zzshown';
const read = {
  'contenteditable and its children': `<div contenteditable>${secret}<p>${secret}</p></div>`,
  'plaintext-only editing': `<div contenteditable=plaintext-only>${secret}</div>`,
  'editing turned on by script': `<div id=e>${secret}</div><script>e.contentEditable = 'true'</script>`,
  'EditContext without any attribute': `<canvas></canvas><div id=e>${secret}<p>${secret}</p></div>
    <script>e.editContext = new EditContext()</script>`,
  'inherited user-modify': `<div style="-webkit-user-modify:read-write">${secret}</div>`,
  'ARIA text boxes': `<div role=textbox>${secret}</div><div role="Searchbox">${secret}</div>`,
  'Monaco': `<div class="monaco-editor vs"><div class=view-line>${secret}</div></div>`,
  'CodeMirror': `<div class="CodeMirror cm-s-x"><pre>${secret}</pre></div><div class=cm-editor>${secret}</div>`,
  'Ace': `<div class="ace_editor">${secret}</div>`,
  'terminals drawn by xterm.js': `<div class="terminal xterm"><div class=xterm-rows>${secret}</div>
    <div class=xterm-accessibility>${secret}</div></div>`,
  'form values and form text': `<form>${secret}<input value=${secret}></form><textarea>${secret}</textarea>
    <input value=${secret}><select><option>${secret}</select><output>${secret}</output>`,
  'editor in an open shadow root': shadow('open', `<div contenteditable>${secret}</div>`),
  'editor in a closed shadow root': shadow('closed', `<div contenteditable>${secret}</div>`),
  'text slotted into an editor': `<div id=host><span>${secret}</span></div><script>
    host.attachShadow({mode: 'open'}).innerHTML = '<div contenteditable><slot></slot></div>'</script>`,
  'masked, hidden and inert text': `<p style="-webkit-text-security:disc">${secret}</p><p hidden>${secret}</p>
    <p inert>${secret}</p><p style="opacity:0">${secret}</p><p aria-hidden=true>${secret}</p>`,
  'text of same-origin and sandboxed frames': `<iframe srcdoc="${secret}"></iframe>
    <iframe sandbox srcdoc="${secret}"></iframe>`,
  'unslotted child of a closed host': `<div id=host><span>${secret}</span></div><script>
    host.attachShadow({mode: 'closed'}).innerHTML = '<p>closed</p>'</script>`,
};
const passwords = {
  'visible': '<input type=password>',
  'hidden and disabled': '<input type=password hidden disabled>',
  'in a closed details element': '<details><input type=PASSWORD></details>',
  'revealed, with a purpose': '<input type=text autocomplete="section-a current-password">',
  'new password purpose': '<input autocomplete=new-password>',
  'masked with CSS': '<input id=m><style>#m {-webkit-text-security: disc}</style>',
  'masked textarea': '<textarea style="-webkit-text-security:circle"></textarea>',
  'open shadow root': shadow('open', '<input type=password>'),
  'nested open shadow roots': `<div id=a></div><script>
    const s = a.attachShadow({mode: 'open'}); s.innerHTML = '<b></b><div></div>';
    s.lastChild.attachShadow({mode: 'open'}).innerHTML = '<input type=password>'</script>`,
  'unslotted light child': `<div id=host><input type=password></div><script>
    host.attachShadow({mode: 'open'})</script>`,
  'clobbered form': '<form><input name=firstChild><input name=nodeType><input type=password></form>',
  'page script replaces DOM methods': `<input type=password><script>
    Element.prototype.getAttribute = () => null; Document.prototype.createTreeWalker = () => null</script>`,
};

// Each change removes one protection. The named case must then fail, which
// shows that the pages above can detect a broken extractor.
const mutations = [
  ['contenteditable and its children', [/const editable = attribute.*\n/, 'const editable = null;\n'],
    [/\(style\.webkitUserModify \|\| 'read-only'\) !== 'read-only'/, 'false']],
  ['EditContext without any attribute', [/\(style\.webkitUserModify \|\| 'read-only'\) !== 'read-only'/, 'false']],
  ['ARIA text boxes', [/EDIT_ROLE\.test\([^\n]*\) \|\|/, '']],
  ['Monaco', ['monaco-editor|', '']],
  ['terminals drawn by xterm.js', ['|xterm', '']],
  ['form values and form text', ["'form', ", '']],
  ['masked, hidden and inert text', ['|| masked(style) ||', '||']],
  ['revealed, with a purpose', ["purpose.includes('current-password')", 'false']],
  ['masked with CSS', ['masked(getComputedStyle(element))', 'false']],
  ['nested open shadow roots', ['if (shadow) roots.push(shadow);', '']],
  // The engine's own style masks password controls, so either check finds them.
  ['hidden and disabled', ["lower(element, 'type') === 'password'", 'false'],
    ['masked(getComputedStyle(element))', 'false']],
];

export async function checkExtractor({open}, site, routes) {
  const source = fs.readFileSync(file, 'utf8');
  const page = await open(site + '/blank');
  let count = 0;
  async function extract(html, code = source) {
    const route = '/extract/' + ++count;
    routes.set(route, `<p>${shown}</p>${html}`);
    await page.call('Page.navigate', {url: site + route});
    await page.wait(`location.pathname === ${JSON.stringify(route)} && document.readyState === "complete"`);
    const {frameTree} = await page.call('Page.getFrameTree');
    const {executionContextId} = await page.call('Page.createIsolatedWorld', {frameId: frameTree.frame.id});
    const {result, exceptionDetails} = await page.call('Runtime.evaluate',
        {expression: code, contextId: executionContextId, returnByValue: true});
    assert.ok(!exceptionDetails, exceptionDetails?.text);
    return {result: result.value, url: site + route};
  }
  async function check(name, code) {
    if (name in read) {
      const {result, url} = await extract(read[name], code);
      assert.equal(result?.url, url, name);
      assert.equal(result.password, false, name);
      assert.match(result.text, new RegExp(shown), name);
      assert.ok(!(result.title + result.text).includes(secret), name + ' was read');
    } else {
      const {result, url} = await extract(passwords[name], code);
      assert.deepEqual(result, {url, password: true, title: '', text: '', scroll: 0}, name);
    }
  }
  const failures = [];
  for (const name of [...Object.keys(read), ...Object.keys(passwords)]) {
    try {
      await check(name);
    } catch (error) {
      failures.push(name + ': ' + error.message.split('\n')[0]);
    }
  }
  // Known limits. A change here means that the README needs an update.
  const closed = await extract(shadow('closed', '<input type=password>'));
  assert.equal(closed.result.password, false, 'Closed shadow roots are now visible to the extractor');
  const custom = await extract(`<div class=homemade-editor>${secret}</div>`);
  assert.ok(custom.result.text.includes(secret), 'Unmarked script editors are now recognized');

  const editable = await extract(`${secret}<script>document.designMode = 'on'</script>`);
  assert.equal(editable.result, null, 'A page in design mode must not be read');

  const missed = [];
  for (const [name, ...edits] of mutations) {
    const code = edits.reduce((text, [from, to]) => {
      const changed = text.replace(from, to);
      assert.ok(changed !== text, 'The mutation for "' + name + '" no longer applies');
      return changed;
    }, source);
    if (await check(name, code).then(() => true, () => false)) missed.push(name);
  }
  await page.close();
  assert.deepEqual(failures, []);
  assert.deepEqual(missed, [], 'These cases passed with their protection removed');
  const total = Object.keys(read).length + Object.keys(passwords).length;
  console.log(`Extractor: ${total} pages passed, ${mutations.length} broken extractors were caught`);
}

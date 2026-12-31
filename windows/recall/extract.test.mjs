// SPDX-License-Identifier: MPL-2.0
// Logic checks against a small stand-in DOM. Computed styles are supplied by
// each case, so real style, slotting and editing behavior needs the browser.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('./extract.js', import.meta.url), 'utf8')
const HTML = 'http://www.w3.org/1999/xhtml'
const LIMIT = 200 * 1024

class Node {
  #type; #parent = null; #children = []
  constructor(type) { this.#type = type }
  get nodeType() { return this.#type }
  get firstChild() { return this.#children[0] ?? null }
  get nextSibling() {
    if (!this.#parent) return null
    // Sibling order is indexed so that wide trees stay fast.
    return this.#parent.#children[this.index + 1] ?? null
  }
  static add(parent, child) {
    child.#parent = parent
    child.index = parent.#children.push(child) - 1
  }
  static children(node) { return node.#children }
}
class CharacterData extends Node {
  #data
  constructor(data) { super(3); this.#data = data }
  get length() { return this.#data.length }
  substringData(at, size) { reads++; return this.#data.substr(at, size) }
}
class Element extends Node {
  #tag; #attributes
  constructor(tag, { style = {}, shadow = null, ...attributes }) {
    super(1)
    this.#tag = tag
    this.#attributes = attributes
    styles.set(this, style)
    shadows.set(this, shadow)
  }
  get localName() { return this.#tag }
  get namespaceURI() { return HTML }
  get shadowRoot() { return shadows.get(this) }
  getAttribute(name) { return this.#attributes[name] ?? null }
  hasAttribute(name) { return name in this.#attributes }
  get value() { throw new Error('form value read') }
}
class HTMLSlotElement extends Element {
  assigned = []
  assignedNodes() { return this.assigned }
}
class Document extends Node {
  pageTitle = 'Title'
  constructor() { super(9) }
  get documentElement() { return this.firstChild }
  get designMode() { return this.editable ? 'on' : 'off' }
  get title() { reads++; return this.pageTitle }
  createTreeWalker(root) {
    const pending = [...Node.children(root)].reverse()
    return {
      nextNode() {
        while (pending.length) {
          const node = pending.pop()
          const children = Node.children(node)
          for (let i = children.length - 1; i >= 0; i--) pending.push(children[i])
          if (node instanceof Element) return node
        }
        return null
      }
    }
  }
}

let reads = 0
const styles = new WeakMap()
const shadows = new WeakMap()
const fill = (parent, children) => {
  for (const c of children) Node.add(parent, typeof c === 'string' ? new CharacterData(c) : c)
  return parent
}
const h = (tag, attributes = {}, ...children) =>
  fill(new (tag === 'slot' ? HTMLSlotElement : Element)(tag, attributes), children)
const shadow = (...children) => fill(new Node(11), children)
const inline = new Set(['span', 'b', 'a', 'label'])

function run(children, { passwordOnly = false, title, editable = false, globals = {} } = {}) {
  reads = 0
  const document = new Document()
  document.editable = editable
  if (title !== undefined) document.pageTitle = title
  fill(document, [h('html', {}, h('body', {}, ...children))])
  const code = passwordOnly ? source.replace(/\(false\)\s*$/, '(true)') : source
  const result = vm.runInNewContext(code, {
    Node, CharacterData, Element, HTMLSlotElement, Document, TextEncoder, document,
    performance: { now: () => 0 }, scrollY: 12.4,
    location: { href: 'https://example.test/a#b' },
    getComputedStyle: (element) => ({
      display: element.localName === 'slot' ? 'contents' : inline.has(element.localName) ? 'inline' : 'block',
      visibility: 'visible', opacity: '1', contentVisibility: 'visible',
      whiteSpace: 'normal', webkitTextSecurity: 'none', webkitUserModify: 'read-only',
      ...styles.get(element)
    }),
    ...globals
  })
  return result && { ...result }
}
const text = (...children) => run(children).text

test('embeds as one small ASCII expression', () => {
  assert.ok(Buffer.byteLength(source) < 14 * 1024)
  assert.match(source, /^[\t\r\n\x20-\x7e]*$/)
  assert.equal(source.split('(false)').length, 2)
  assert.match(source, /\}\)\(false\)\s*$/)
  assert.ok(!source.includes(')"'))
})

test('returns the expected shape and spacing', () => {
  assert.deepEqual(run([
    h('p', {}, ' One  ', h('b', {}, 'two'), 'three\n four '), h('p', {}, 'five', h('br'), 'six')
  ], { title: ' My \n page ' }), {
    url: 'https://example.test/a#b', password: false, title: 'My page',
    text: 'One twothree four\nfive\nsix', scroll: 12
  })
  assert.equal(text(h('pre', { style: { whiteSpace: 'pre' } }, 'a  b\n  c')), 'a b\nc')
})

test('finds passwords before reading any text', () => {
  const cases = [
    h('input', { type: 'PassWord' }),
    h('input', { type: 'password', style: { display: 'none' } }),
    h('input', { type: 'text', autocomplete: 'section-a Current-Password' }),
    h('input', { type: 'text', style: { webkitTextSecurity: 'disc' } }),
    h('x-login', { shadow: shadow(h('x-in', { shadow: shadow(h('input', { type: 'password' })) })) }),
    h('x-host', { shadow: shadow() }, h('input', { type: 'password' }))
  ]
  for (const control of cases) {
    assert.deepEqual(run([h('p', {}, 'secret'), control]), {
      url: 'https://example.test/a#b', password: true, title: '', text: '', scroll: 0
    })
    assert.equal(reads, 0)
  }
})

test('the password-only call reads no text', () => {
  const result = run([h('p', {}, 'secret')], { passwordOnly: true })
  assert.deepEqual(result, {
    url: 'https://example.test/a#b', password: false, title: '', text: '', scroll: 0
  })
  assert.equal(reads, 0)
  assert.equal(run([h('input', { type: 'password' })], { passwordOnly: true }).password, true)
})

test('skips controls, editors, embeds and hidden content', () => {
  assert.equal(run([h('p', {}, 'unsaved draft')], { editable: true }), null)
  assert.equal(reads, 0)
  for (const tag of ['form', 'fieldset', 'input', 'textarea', 'select', 'option', 'button', 'output', 'script',
    'style', 'template', 'noscript', 'iframe', 'object', 'svg']) {
    assert.equal(text(h(tag, {}, 'secret'), 'ok'), 'ok', tag)
  }
  for (const attributes of [{ inert: '' }, { hidden: '' }, { 'aria-hidden': 'true' },
    { contenteditable: '' }, { contenteditable: 'plaintext-only' },
    { role: 'textbox' }, { class: 'x monaco-editor' }, { class: 'CodeMirror cm-s' }, { class: 'terminal xterm' }]) {
    assert.equal(text(h('div', attributes, h('p', {}, 'secret')), 'ok'), 'ok')
  }
  for (const style of [{ display: 'none' }, { display: '' }, { opacity: '0' }, { contentVisibility: 'hidden' },
    { webkitUserModify: 'read-write' }, { webkitTextSecurity: 'disc' }, { interactivity: 'inert' }]) {
    assert.equal(text(h('div', { style }, h('p', {}, 'secret')), 'ok'), 'ok')
  }
  assert.equal(text(h('div', { style: { visibility: 'hidden' } }, 'secret', h('p', {}, 'shown'))), 'shown')
  assert.equal(text(h('details', {}, 'secret', h('summary', {}, 'More'), h('p', {}, 'secret'))), 'More')
  assert.equal(text(h('details', { open: '' }, h('summary', {}, 'More'), h('p', {}, 'body'))), 'More\nbody')
})

test('follows slots and leaves out unslotted children', () => {
  const slot = h('slot', {}, 'fallback')
  const shown = h('span', {}, 'light')
  slot.assigned = [shown]
  assert.equal(text(h('x-card', { shadow: shadow(h('b', {}, 'Shadow '), slot, h('slot', {}, ' default')) },
    shown, h('span', {}, 'secret'))), 'Shadow light default')
})

test('ignores clobbered properties', () => {
  const form = h('form', {}, 'inside')
  for (const name of ['nodeType', 'firstChild', 'nextSibling', 'localName', 'shadowRoot',
    'getAttribute', 'hasAttribute', 'namespaceURI']) {
    Object.defineProperty(form, name, { value: h('input', { name }) })
  }
  // Form contents are private even if a field shadows a DOM property.
  assert.equal(text(form, h('p', {}, 'after')), 'after')
})

test('caps UTF-8 bytes on a character boundary', () => {
  const long = text('a' + '\u{1f33c}'.repeat(LIMIT))
  assert.ok(Buffer.byteLength(long) <= LIMIT && Buffer.byteLength(long) > LIMIT - 4)
  assert.ok(long.isWellFormed())
  assert.equal(Buffer.byteLength(text(h('p', {}, 'word '.repeat(LIMIT)))), LIMIT)
  assert.equal(text(' '.repeat(3 * 1024 * 1024), 'late'), '')
  assert.ok(text('a\ud800b').isWellFormed())
})

test('fails closed when the password scan cannot finish', () => {
  let now = 0
  const globals = { performance: { now: () => (now += 1000) } }
  const many = Array.from({ length: 300 }, () => h('p', {}, 'x'))
  assert.equal(run(many, { globals }), null)
  assert.equal(run(many, { globals, passwordOnly: true }), null)
  assert.equal(run([h('p')], { globals: { getComputedStyle() { throw new Error('gone') } } }), null)
  assert.equal(run([h('p')], { globals: { location: { href: 'file:///a' } } }), null)
})

test('handles very deep trees', () => {
  let node = h('span', {}, 'deep')
  for (let i = 0; i < 20000; i++) node = h('span', {}, node)
  assert.equal(text(node), 'deep')
})

// SPDX-License-Identifier: MPL-2.0
// Recall page text collector. See README.md for the host contract and limits.
// Runs synchronously in an isolated world of a document the host has approved.
// It writes nothing to the page, keeps no state and never reads form values.
// The argument is passwordOnly: the host changes the final call for rechecks.
((passwordOnly) => {
  'use strict';
  try {
    const TEXT_BYTES = 200 * 1024;
    const TITLE_UNITS = 1024;
    const RAW_UNITS = 2 * 1024 * 1024;
    const SLICE_UNITS = 32 * 1024;
    const SCAN_ELEMENTS = 300000;
    const SCAN_MS = 100;
    const WALK_NODES = 100000;
    const WALK_MS = 150;

    // Forms and documents expose named children as properties. Always go
    // through the prototype so that <input name="firstChild"> cannot interfere.
    const getter = (type, name) => {
      const get = Object.getOwnPropertyDescriptor(type.prototype, name).get;
      return (node) => Reflect.apply(get, node, []);
    };
    const method = (type, name) => {
      const call = type.prototype[name];
      return (node, ...args) => Reflect.apply(call, node, args);
    };
    const nodeType = getter(Node, 'nodeType');
    const firstChild = getter(Node, 'firstChild');
    const nextSibling = getter(Node, 'nextSibling');
    const localName = getter(Element, 'localName');
    const namespace = getter(Element, 'namespaceURI');
    const shadowRoot = getter(Element, 'shadowRoot');
    const attribute = method(Element, 'getAttribute');
    const hasAttribute = method(Element, 'hasAttribute');
    const dataLength = getter(CharacterData, 'length');
    const substring = method(CharacterData, 'substringData');
    const assignedNodes = method(HTMLSlotElement, 'assignedNodes');
    const createTreeWalker = method(Document, 'createTreeWalker');
    const documentElement = getter(Document, 'documentElement');
    const documentTitle = getter(Document, 'title');
    const designMode = getter(Document, 'designMode');

    const HTML = 'http://www.w3.org/1999/xhtml';
    const tagOf = (element) => localName(element).toLowerCase();
    const lower = (element, name) =>
      (attribute(element, name) || '').trim().toLowerCase();
    const masked = (style) => (style.webkitTextSecurity || 'none') !== 'none';
    const clock = () => performance.now();

    // A revealed password is a text input, so also honor its autocomplete
    // purpose and any CSS masking. Hidden and disabled controls count.
    const isPassword = (element) => {
      const tag = tagOf(element);
      if (tag !== 'input' && tag !== 'textarea') return false;
      if (tag === 'input' && lower(element, 'type') === 'password') return true;
      const purpose = lower(element, 'autocomplete').split(/\s+/);
      return purpose.includes('current-password') ||
          purpose.includes('new-password') ||
          masked(getComputedStyle(element));
    };

    // Covers the document and every open shadow tree, including nodes that are
    // not slotted. Throws when it cannot finish: unknown never means safe.
    const hasPassword = () => {
      const end = clock() + SCAN_MS;
      const roots = [document];
      let count = 0;
      while (roots.length) {
        const walker = createTreeWalker(document, roots.pop(), 1);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (++count > SCAN_ELEMENTS || (count % 256 === 0 && clock() > end)) {
            throw new Error('scan limit');
          }
          if (isPassword(node)) return true;
          const shadow = shadowRoot(node);
          if (shadow) roots.push(shadow);
        }
      }
      return false;
    };

    const url = location.href;
    if (!passwordOnly && !/^https?:/i.test(url)) return null;
    const password = hasPassword();
    if (password || passwordOnly) {
      return {url, password, title: '', text: '', scroll: 0};
    }

    if (designMode(document).toLowerCase() !== 'off') return null;
    const root = documentElement(document);
    if (!root || tagOf(root) !== 'html' || namespace(root) !== HTML) return null;

    const SKIP = new Set([
      'form', 'fieldset', 'input', 'textarea', 'select', 'option', 'optgroup', 'datalist',
      'button', 'output', 'meter', 'progress',
      'head', 'title', 'script', 'style', 'template', 'noscript',
      'iframe', 'frame', 'frameset', 'noframes', 'fencedframe',
      'object', 'embed', 'audio', 'video', 'canvas', 'svg',
    ]);
    const EDIT_ROLE = /(?:^|\s)(?:textbox|searchbox|combobox|spinbutton)(?:\s|$)/;
    // Script editors and terminals that draw a copy of typed text into plain elements.
    const EDITOR =
        /(?:^|\s)(?:monaco-editor|codemirror|cm-editor|ace_editor|xterm)(?:\s|$)/;

    const skipped = (element, tag) => {
      if (SKIP.has(tag) || hasAttribute(element, 'inert') ||
          hasAttribute(element, 'hidden') || lower(element, 'aria-hidden') === 'true') return true;
      const editable = attribute(element, 'contenteditable');
      return (editable !== null && editable.trim().toLowerCase() !== 'false') ||
          EDIT_ROLE.test(lower(element, 'role')) ||
          EDITOR.test(lower(element, 'class'));
    };

    // An empty display means that the element is outside the rendered tree,
    // such as an unslotted child of a closed shadow host.
    const unseen = (style) => !style.display || style.display === 'none' ||
        style.contentVisibility === 'hidden' || Number(style.opacity) === 0 ||
        style.interactivity === 'inert' || masked(style) ||
        (style.webkitUserModify || 'read-only') !== 'read-only';

    const encoder = new TextEncoder();
    const scratch = new Uint8Array(TEXT_BYTES);
    const output = [];
    let bytes = 0;
    let raw = 0;
    let visited = 0;
    let full = false;
    let gap = 0; // Pending separator: 0 none, 1 space, 2 line break.
    const separate = (kind) => { gap = Math.max(gap, kind); };

    const append = (value) => {
      const part = output.length && gap ? (gap === 2 ? '\n' : ' ') + value : value;
      gap = 0;
      // encodeInto stops on a code point boundary when the space runs out.
      const {read, written} = encoder.encodeInto(part, scratch.subarray(bytes));
      output.push(part.slice(0, read));
      bytes += written;
      if (read < part.length || bytes >= TEXT_BYTES) full = true;
    };

    const readText = (node, lines) => {
      const length = dataLength(node);
      for (let at = 0; at < length && !full;) {
        const size = Math.min(SLICE_UNITS, length - at, RAW_UNITS - raw);
        if (size <= 0) {
          full = true;
          return;
        }
        let slice = substring(node, at, size);
        // Leave a split surrogate pair for the next slice.
        if (size > 1 && at + size < length && /[\ud800-\udbff]$/.test(slice)) {
          slice = slice.slice(0, -1);
        }
        at += slice.length;
        raw += slice.length;
        for (const word of slice.split(/(\s+)/)) {
          if (!word) continue;
          if (/^\s/.test(word)) separate(lines && word.includes('\n') ? 2 : 1);
          else append(word);
          if (full) return;
        }
      }
    };

    // Walk the flat tree with an explicit stack. Each frame holds a sibling
    // cursor or a list, and the text style inherited from its flat tree parent.
    const end = clock() + WALK_MS;
    const stack = [{next: root, list: null, at: 0, after: 0, show: false, lines: false}];
    while (stack.length && !full) {
      const frame = stack[stack.length - 1];
      const node = frame.list ? frame.list[frame.at++] : frame.next;
      if (!node) {
        separate(frame.after);
        stack.pop();
        continue;
      }
      if (++visited > WALK_NODES || (visited % 64 === 0 && clock() > end)) break;
      if (!frame.list) frame.next = node === root ? null : nextSibling(node);

      const type = nodeType(node);
      if (type === 3 || type === 4) {
        if (frame.show) readText(node, frame.lines);
        continue;
      }
      if (type !== 1) continue;
      const tag = tagOf(node);
      if (tag === 'br' || tag === 'hr') {
        separate(2);
        continue;
      }
      if (skipped(node, tag)) {
        separate(1);
        continue;
      }
      const style = getComputedStyle(node);
      if (unseen(style)) continue;

      const display = style.display;
      const after = display === 'table-cell' ? 1 :
          /^(?:inline|contents|ruby)/.test(display) ? 0 : 2;
      separate(after);

      const shadow = shadowRoot(node);
      let next = null;
      let list = null;
      if (shadow) {
        next = firstChild(shadow);
      } else if (tag === 'details' && !hasAttribute(node, 'open')) {
        // Only the summary of a closed disclosure is on screen.
        let child = firstChild(node);
        while (child && !(nodeType(child) === 1 && tagOf(child) === 'summary')) {
          if (++visited > WALK_NODES) break;
          child = nextSibling(child);
        }
        list = child ? [child] : [];
      } else {
        if (tag === 'slot' && namespace(node) === HTML) {
          const assigned = assignedNodes(node);
          if (assigned.length) list = assigned;
        }
        if (!list) next = firstChild(node);
      }
      // visibility can be turned back on by a descendant, so only text obeys it.
      stack.push({
        next, list, at: 0, after,
        show: style.visibility === 'visible',
        lines: /^(?:pre|break-spaces)/.test(style.whiteSpace || ''),
      });
    }

    const title = documentTitle(document).slice(0, TITLE_UNITS)
        .replace(/\s+/g, ' ').trim().toWellFormed();
    const scroll = Math.max(0, Math.round(scrollY) || 0);
    return {url, password: false, title, text: output.join('').toWellFormed(), scroll};
  } catch {
    return null;
  }
})(false)

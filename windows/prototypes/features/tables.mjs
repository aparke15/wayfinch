// SPDX-License-Identifier: MPL-2.0
// Writes the generated tables into docs/feature-manager.md.
// Run node windows/prototypes/features/tables.mjs --write after a change.
import {readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

// The page uses ordinary scripts, as the browser's built-in pages do.
export function load() {
  const context = vm.createContext({structuredClone, setTimeout, clearTimeout, TextEncoder});
  for (const file of ['states.js', 'fixtures.js', 'host.js']) {
    vm.runInContext(readFileSync(new URL(file, import.meta.url), 'utf8'), context, {filename: file});
  }
  return context;
}

const doc = fileURLToPath(new URL('../../../docs/feature-manager.md', import.meta.url));
const cell = text => text.replaceAll('|', '\\|') || '—';
const table = (head, rows) => [head, head.map(() => '---'), ...rows]
    .map(row => `| ${row.map(cell).join(' | ')} |`).join('\n');

export function tables() {
  const {FeatureStates: S, FeatureFixtures: F, FeatureHost: H} = load();
  const states = F.keys.map(key => {
    const {feature, network} = F.make('recall', key);
    const view = S.describe('recall', feature, {network});
    const actions = [...view.actions.map(action => action.label), ...(view.cancel ? ['Cancel'] : [])];
    return [`${view.label} · \`${view.variant}\``, view.status, view.detail, actions.join(', ')];
  });
  const messages = H.transitions.map((row, i) => {
    const {feature, result, network} = H.run('recall', row);
    const text = result ? S.resultText('recall', feature, result) : '';
    const shown = S.describe('recall', feature, {network}).status;
    return [String(i + 1), `\`${row.from}\``,
      H.eventNames[row.event] + (row.note ? ` (${row.note})` : ''), `\`${row.to}\``,
      text || (row.from === row.to ? 'No message' : shown), row.host];
  });
  const downloads = Object.entries(S.downloadErrors).map(([code, text]) => [`\`${code}\``, text]);
  return {
    states: table(['State and variant', 'Status line', 'Detail', 'Actions'], states),
    transitions: table(['#', 'From', 'What happens', 'To', 'Message', 'Native host must'], messages),
    downloads: table(['Code', 'Message'], downloads),
  };
}

export function render(text) {
  for (const [name, body] of Object.entries(tables())) {
    const marks = [`<!-- ${name}:start -->`, `<!-- ${name}:end -->`];
    const [from, to] = marks.map(mark => text.indexOf(mark));
    if (from < 0 || to < from) throw new Error('Missing table marks for ' + name);
    text = `${text.slice(0, from + marks[0].length)}\n${body}\n${text.slice(to)}`;
  }
  return text;
}

export const readDoc = () => readFileSync(doc, 'utf8').replaceAll('\r\n', '\n');
if (process.argv[2] === '--write') writeFileSync(doc, render(readDoc()));

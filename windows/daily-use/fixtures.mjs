// SPDX-License-Identifier: MPL-2.0
// Every account, name and file in the daily-use pack is made up here. The two
// clips in media/ are an FFmpeg test pattern and tone, generated for this pack.
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const accounts = [
  {email: 'mara.fennel@garden.example', password: 'watering-can-14', name: 'Mara Fennel'},
  {email: 'theo.quince@garden.example', password: 'potting-shed-27', name: 'Theo Quince'},
];

export const bookmarks = [
  {title: 'Seed calendar', url: 'http://garden.localhost/calendar'},
  {title: 'Tools & sheds', folder: 'Garden', url: 'http://garden.localhost/tools?size=small&sort=name'},
  {title: 'Café Zürich 日本', folder: 'Garden', url: 'http://garden.localhost/caf%C3%A9'},
  {title: 'Rainfall log', folder: 'Garden/Weather', url: 'http://garden.localhost/rain'},
];

const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const unescape = text => text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'").replaceAll('&amp;', '&');

// The bookmark file format that browsers exchange.
export function bookmarkFile() {
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><A HREF="${escape(bookmarks[0].url)}">${escape(bookmarks[0].title)}</A>
    <DT><H3>Garden</H3>
    <DL><p>
        <DT><A HREF="${escape(bookmarks[1].url)}">${escape(bookmarks[1].title)}</A>
        <DT><A HREF="${escape(bookmarks[2].url)}">${escape(bookmarks[2].title)}</A>
        <DT><H3>Weather</H3>
        <DL><p>
            <DT><A HREF="${escape(bookmarks[3].url)}">${escape(bookmarks[3].title)}</A>
        </DL><p>
    </DL><p>
</DL><p>
`;
}

// Read an exported file. Browsers put imported bookmarks below a folder of
// their own, so callers compare the end of each folder path.
export function readBookmarkFile(text) {
  const folders = [];
  const found = [];
  let name;
  for (const [, heading, url, title, tag] of
      text.matchAll(/<H3[^>]*>([^<]*)<\/H3>|<A HREF="([^"]*)"[^>]*>([^<]*)<\/A>|(<\/?DL>)/gi)) {
    if (heading !== undefined) name = unescape(heading);
    else if (url !== undefined) {
      found.push({title: unescape(title), url: unescape(url), folder: folders.filter(Boolean).join('/')});
    } else if (/^<DL/i.test(tag)) {
      folders.push(name);
      name = undefined;
    } else folders.pop();
  }
  return found;
}

export function missingBookmarks(found) {
  return bookmarks.filter(({title, url, folder = ''}) => !found.some(item =>
      item.title === title && item.url === url &&
      (!folder || ('/' + item.folder).endsWith('/' + folder))));
}

export function passwordFile() {
  return 'name,url,username,password,note\n' + accounts.map(({email, password}) =>
      `garden.example,https://garden.example/,${email},${password},Synthetic test account\n`).join('');
}

// Three A4 pages with selectable text, a link and a text field.
export function pdf(title = 'Garden notes') {
  const pages = ['Spring planting', 'Summer watering', 'Autumn harvest'];
  const objects = [];
  const add = body => objects.push(body);
  const page = index => 5 + index * 2;
  add('<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /DR << /Font << /F1 3 0 R >> >> ' +
      '/DA (/F1 14 Tf 0 g) >> >>');
  add(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => page(i) + ' 0 R').join(' ')}] >>`);
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  add(`<< /Type /Annot /Subtype /Widget /FT /Tx /T (gardener) /V () /Rect [72 640 372 670] /F 4 /P ${page(0)} 0 R ` +
      '/MK << /BC [0.2 0.4 0.3] >> /DA (/F1 14 Tf 0 g) >>');
  pages.forEach((heading, i) => {
    const text = `BT /F1 24 Tf 72 760 Td (${heading}) Tj /F1 12 Tf 0 -36 Td ` +
        `(Fictional page ${i + 1} of ${pages.length} for the daily-use pack) Tj ET`;
    add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> ' +
        `/Contents ${page(i) + 1} 0 R${i ? '' : ' /Annots [4 0 R]'} >>`);
    add(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  });
  add(`<< /Title (${title}) >>`);
  let file = '%PDF-1.7\n';
  const offsets = objects.map((body, i) => {
    const offset = file.length;
    file += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const start = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
      offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
      `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\n` +
      `startxref\n${start}\n%%EOF\n`;
  return Buffer.from(file, 'latin1');
}

// Repeatable bytes that do not compress away or match another offset.
export function pattern(size) {
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + (i >> 8) * 17 + (i >> 16)) & 255;
  return bytes;
}

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export const clip = extension => fs.readFileSync(new URL('./media/clip.' + extension, import.meta.url));

// Files for manual imports and uploads. `folder` is disposable.
export function writeFiles(folder) {
  fs.mkdirSync(path.join(folder, 'photos', 'spring'), {recursive: true});
  const files = {
    'bookmarks.html': bookmarkFile(),
    'passwords.csv': passwordFile(),
    'planting plan.txt': 'Beans by the fence. Lettuce in the shade.\n',
    'données ☀ 日本.txt': 'A file name outside the Latin alphabet.\n',
    'empty.txt': '',
    'garden-notes.pdf': pdf(),
    'large.bin': pattern(8 * 1024 * 1024),
    'photos/one.txt': 'First file in a folder.\n',
    'photos/spring/two.txt': 'Second file in a nested folder.\n',
  };
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(folder, name), content);
  return Object.fromEntries(Object.keys(files).map(name => [name, path.join(folder, name)]));
}

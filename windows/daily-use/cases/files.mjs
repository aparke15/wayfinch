// SPDX-License-Identifier: MPL-2.0
// Downloads, uploads, PDFs and printing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pattern, pdf, sha256, writeFiles} from '../fixtures.mjs';

const large = pattern(4 * 1024 * 1024);
const row = async (context, name, check) => {
  let rows;
  await context.until(async () => {
    rows = await context.downloadRows();
    return rows.some(item => item.name === name && check(item));
  }, () => 'Unexpected state for ' + name + ': ' + JSON.stringify(rows));
  return rows.find(item => item.name === name);
};

// The downloads page numbers its states as in Chromium's downloads.mojom.
const state = {inProgress: 0, cancelled: 1, complete: 2, paused: 3, dangerous: 4, interrupted: 5};

// Choose an item from the menu of one row on the downloads page.
const menu = (context, name, id) => context.downloadsPage().js(`(() => {
  const row = [...document.querySelector('downloads-manager').shadowRoot.querySelectorAll('downloads-item')]
      .find(item => item.data.fileName === ${JSON.stringify(name)});
  const items = [...row.shadowRoot.querySelectorAll('#more-actions-menu button')].filter(item => !item.hidden);
  const item = items.find(item => item.id === ${JSON.stringify(id)});
  if (!item) throw new Error('The menu has only ' + items.map(item => item.id).join(', '));
  item.click();
})()`, true);

const target = page => page.call('Runtime.evaluate', {expression: 'document.querySelector("input[data-target]")'});
async function choose(page, selector, files) {
  await page.js(`document.querySelectorAll('[data-target]').forEach(item => delete item.dataset.target);
      find(${JSON.stringify(selector)}).dataset.target = ''; undefined`);
  const {result: {objectId}} = await target(page);
  await page.call('DOM.setFileInputFiles', {files, objectId});
}

export const fileCases = [
  {
    id: 'DOWN-1', title: 'Files save with the right bytes and safe names, and appear in the list',
    async run({launch, site, downloads}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/downloads.html');
        await page.press('#notes');
        assert.equal(String(await context.saved('notes.txt')), 'Notes from a fictional garden.\n');
        await page.press('#notes');
        await context.saved('notes (1).txt');
        await page.press('#unicode');
        await context.saved('données ☀ 日本.txt');
        await page.press('#large');
        assert.equal(sha256(await context.saved('large.bin', large.length)), sha256(large));
        await page.press('#blob');
        assert.equal(String(await context.saved('page-made.txt')), 'Made in the page.\n');
        await page.press('#unsafe');
        const added = await context.until(async () => (await context.files()).find(name => /CON/.test(name)),
            'The renamed file was not saved');
        assert.ok(!/[\\/:?]/.test(added), 'Unsafe name: ' + added);
        assert.ok(!fs.readdirSync(path.dirname(downloads)).some(name => /CON/.test(name)), 'The name left the folder');
        await row(context, 'large.bin', item => item.state === state.complete);
        assert.equal(await page.js('location.pathname'), '/downloads.html', 'A download must not replace the page');
      });
    },
  },
  {
    id: 'DOWN-2', title: 'Missing, forbidden, unreachable and dropped downloads fail with a reason and leave no file',
    async run({launch, site, note}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/downloads.html');
        for (const id of ['missing', 'forbidden', 'cut']) {
          await page.press('#' + id);
          const name = id + (id === 'cut' ? '.bin' : '.txt');
          const failed = await row(context, name, item => item.state === state.interrupted);
          assert.ok(failed.text, name + ' failed without a reason');
          note(name + ': ' + failed.text);
        }
        assert.deepEqual(await context.files(), [], 'A failed download must not look finished');
        assert.equal(await page.js('location.pathname'), '/downloads.html');
      });
    },
  },
  {
    id: 'DOWN-3', title: 'A dropped download resumes where it stopped',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/downloads.html');
        await page.press('#resume');
        // The browser may retry without being asked.
        const stopped = await row(context, 'resume.bin', item =>
            [state.interrupted, state.complete].includes(item.state));
        if (stopped.state === state.interrupted) await menu(context, 'resume.bin', 'pause-or-resume');
        assert.equal(sha256(await context.saved('resume.bin', large.length)), sha256(large));
        assert.ok(site.requests.some(request => request.path === '/file/resume.bin' && request.range),
            'The browser started again instead of resuming');
      });
    },
  },
  {
    id: 'DOWN-4', title: 'A download can be paused, resumed and canceled',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/downloads.html');
        await page.press('#slow');
        await row(context, 'slow.bin', item => item.state === state.inProgress);
        await menu(context, 'slow.bin', 'pause-or-resume');
        await row(context, 'slow.bin', item => item.state === state.paused);
        await menu(context, 'slow.bin', 'pause-or-resume');
        await row(context, 'slow.bin', item => item.state === state.inProgress);
        await menu(context, 'slow.bin', 'cancel');
        await row(context, 'slow.bin', item => item.state === state.cancelled);
        await context.until(() => !context.partial().length, 'Canceling left a partial file');
        assert.deepEqual(await context.files(), []);
      });
    },
  },
  {
    id: 'DOWN-5', title: 'Blocking automatic downloads stops several files from one click, and allowing them works',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/downloads.html');
        // Refuse further automatic files, as a person can when asked.
        await context.permit('multiple-automatic-downloads', 'block');
        await page.press('#several');
        await context.result(page, /Sent three/);
        await context.saved('first.txt');
        assert.ok(!(await context.files()).includes('third.txt'), 'Block must stop further automatic downloads');
        await context.permit('multiple-automatic-downloads', 'allow');
        await page.press('#several');
        await context.saved('third.txt');
      });
    },
  },
  {
    id: 'DOWN-6', title: 'The list is kept after a restart, except for private downloads, whose files stay',
    async run({launch, site, mode}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/downloads.html');
        await page.press('#notes');
        await context.saved('notes.txt');
        await row(context, 'notes.txt', item => item.state === state.complete);
      });
      await launch(async context => {
        assert.deepEqual(await context.files(), ['notes.txt']);
        // Rows load after the page does.
        const find = async () => (await context.downloadRows()).some(item => item.name === 'notes.txt');
        if (mode === 'private') {
          for (let i = 0; i < 20; i++) assert.equal(await find(), false, 'A private download was remembered');
        } else {
          await context.until(find, 'The list was lost');
        }
      });
    },
  },
  {
    id: 'DOWN-7', title: 'A script file is questioned before it is kept',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/downloads.html');
        await page.press('#script');
        let script;
        await context.until(async () => {
          script = (await context.downloadRows()).find(item => /does-nothing|Unconfirmed/.test(item.name));
          return script && script.state !== state.inProgress;
        }, 'The script download did not settle');
        assert.equal(script.state, state.dangerous, 'The browser kept a .bat file from a new site without asking. ' +
            'State ' + script.state + ', danger type ' + script.danger);
        assert.ok(!(await context.files()).includes('does-nothing.bat'));
      });
    },
  },
  {
    id: 'UP-1', title: 'One, several, large, empty and nested files arrive unchanged',
    async run({launch, site, scratch}) {
      const files = writeFiles(scratch);
      const expected = name => ({size: fs.statSync(files[name]).size, sha256: sha256(fs.readFileSync(files[name]))});
      await launch(async context => {
        const page = await context.page(site.garden + '/uploads.html');
        const names = ['planting plan.txt', 'données ☀ 日本.txt', 'empty.txt', 'large.bin'];
        await choose(page, '#one', [files[names[1]]]);
        await context.result(page, /bytes/);
        assert.deepEqual(await page.js('uploaded'), [{name: names[1], ...expected(names[1])}]);
        await choose(page, '#many', names.map(name => files[name]));
        await page.wait('uploaded.length === 4');
        assert.deepEqual(await page.js('uploaded'), names.map(name => ({name, ...expected(name)})));
        await choose(page, '#folder', [path.join(scratch, 'photos')]);
        await page.wait('uploaded.length === 2');
        assert.deepEqual((await page.js('uploaded')).map(file => file.name).sort(),
            ['photos/one.txt', 'photos/spring/two.txt']);
      });
    },
  },
  {
    id: 'UP-2', title: 'A dropped file uploads',
    async run({launch, site, scratch}) {
      const files = writeFiles(scratch);
      await launch(async context => {
        const page = await context.page(site.garden + '/uploads.html');
        await page.show();
        const point = await page.js(`(() => { const box = find('#drop').getBoundingClientRect();
            return {x: box.x + box.width / 2, y: box.y + box.height / 2}; })()`);
        const data = {items: [], files: [files['planting plan.txt']], dragOperationsMask: 1};
        for (const type of ['dragEnter', 'dragOver', 'drop']) await page.call('Input.dispatchDragEvent', {type, ...point, data});
        const {size} = fs.statSync(files['planting plan.txt']);
        assert.ok((await context.result(page, /bytes/)).startsWith('planting plan.txt · ' + size + ' bytes'));
      });
    },
  },
  {
    id: 'UP-3', title: 'Refused and dropped uploads and a canceled file choice are reported to the page',
    async run({launch, site, scratch}) {
      const files = writeFiles(scratch);
      await launch(async context => {
        const page = await context.page(site.garden + '/uploads.html');
        await choose(page, '#refuse', [files['planting plan.txt']]);
        assert.equal(await context.result(page, /Refused/), 'Refused: Too large');
        await choose(page, '#cut', [files['large.bin']]);
        assert.match(await context.result(page, /failed/), /Failed to fetch/);
        // Headless mode answers every native file dialog with Cancel.
        await page.press('#one');
        await context.result(page, /No file chosen/);
        await choose(page, '#one', [files['planting plan.txt']]);
        await context.result(page, /bytes/);
      });
    },
  },
  {
    id: 'PDF-1', title: 'A PDF opens in the browser with all pages and can open at a given page',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/documents.html');
        for (const [link, number] of [['#view', 1], ['#page2', 2]]) {
          await page.press(link);
          await page.arrive('document.contentType === "application/pdf"');
          const viewer = await pdfViewer(context);
          await viewer.wait('document.querySelector("pdf-viewer")?.shadowRoot?.querySelector("viewer-toolbar")?.docLength === 3');
          await viewer.wait('document.querySelector("pdf-viewer").shadowRoot.querySelector("viewer-toolbar").pageNo === ' + number);
          await page.go(site.garden + '/documents.html');
        }
      });
    },
  },
  {
    id: 'PDF-2', title: 'A PDF sent as an attachment downloads, and a damaged one shows an error',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/documents.html');
        await page.press('#attachment');
        assert.equal(sha256(await context.saved('garden-notes.pdf')), sha256(pdf()));
        assert.equal(await page.js('location.pathname'), '/documents.html');
        await page.press('#broken');
        await page.arrive('document.contentType === "application/pdf"');
        const viewer = await pdfViewer(context);
        await viewer.wait('!!document.querySelector("pdf-viewer").shadowRoot.querySelector("viewer-error-dialog")');
      });
    },
  },
  {
    id: 'PRINT-1', title: 'A page prints to PDF with its print styles and page breaks',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/documents.html');
        const {data} = await page.call('Page.printToPDF', {preferCSSPageSize: true});
        const file = Buffer.from(data, 'base64');
        assert.equal(file.subarray(0, 5).toString(), '%PDF-');
        assert.equal(Number(/\/Count (\d+)/.exec(file.toString('latin1'))?.[1]), 2, 'Expected two sheets');
        await page.call('Emulation.setEmulatedMedia', {media: 'print'});
        assert.deepEqual(await page.js('["#print", ".paper"].map(item => find(item).checkVisibility())'), [false, true]);
      });
    },
  },
];

// The PDF viewer is an extension page in a frame with its own process.
async function pdfViewer(context) {
  const isViewer = target => target.type === 'iframe' && target.url.startsWith('chrome-extension://');
  let all = [];
  const found = await context.until(async () => {
    all = (await context.send('Target.getTargets', {filter: [{}]})).targetInfos;
    return all.find(isViewer);
  }, () => 'No PDF viewer. Open: ' + all.map(target => target.type + ' ' + target.url).join(', '));
  const {sessionId} = await context.send('Target.attachToTarget', {targetId: found.targetId, flatten: true});
  const js = async expression => {
    const reply = await context.send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true},
        sessionId);
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception.description);
    return reply.result.value;
  };
  return {js, wait: expression => context.until(() => js(expression).catch(() => false),
      async () => expression + ' failed: ' + await js('document.querySelector("pdf-viewer")?.shadowRoot?.innerHTML.slice(0, 1500)'))};
}

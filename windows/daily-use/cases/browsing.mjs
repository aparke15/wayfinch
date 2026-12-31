// SPDX-License-Identifier: MPL-2.0
// Bookmarks, tabs, keyboard shortcuts and pop-ups.
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {bookmarks, missingBookmarks} from '../fixtures.mjs';

const tree = `(async () => {
  const found = [];
  const walk = (node, folders) => {
    if (node.url) found.push({title: node.title, url: node.url, folder: folders.join('/')});
    for (const child of node.children ?? []) walk(child, node.url || !node.title ? folders : [...folders, node.title]);
  };
  walk((await chrome.bookmarks.getTree())[0], []);
  return found;
})()`;

async function urls(context) {
  return (await context.tabs()).map(tab => tab.url);
}

const visible = page => page.js('!document.hidden').catch(() => false);

export const browsingCases = [
  {
    id: 'BOOK-1', title: 'Ctrl+D saves the current page and it is still there after a restart',
    async run({launch, site}) {
      const url = site.garden + '/tabs.html';
      await launch(async context => {
        const page = await context.page(url);
        await context.keys(page, 'Ctrl+D');
        const manager = await context.open('chrome://bookmarks/');
        await context.until(async () => (await manager.js(tree)).some(item => item.url === url),
            'The page was not bookmarked');
      });
      await launch(async context => {
        const manager = await context.open('chrome://bookmarks/');
        assert.deepEqual((await manager.js(tree)).map(item => [item.title, item.url]), [['Tabs first', url]]);
      });
    },
  },
  {
    id: 'BOOK-2', title: 'Folders, renaming, moving and deleting survive a restart', modes: ['regular'],
    async run({launch}) {
      await launch(async context => {
        const manager = await context.open('chrome://bookmarks/');
        await manager.js(`(async () => {
          const wanted = ${JSON.stringify(bookmarks)};
          const bar = (await chrome.bookmarks.getTree())[0].children[0].id;
          const ids = {'': bar};
          for (const {title, url, folder = ''} of wanted) {
            const names = folder.split('/').filter(Boolean);
            for (let i = 0; i < names.length; i++) {
              const path = names.slice(0, i + 1).join('/');
              ids[path] ??= (await chrome.bookmarks.create({parentId: ids[names.slice(0, i).join('/')], title: names[i]})).id;
            }
            // Start in the wrong place with the wrong title, then correct both.
            const saved = await chrome.bookmarks.create({parentId: bar, title: 'Draft', url});
            await chrome.bookmarks.update(saved.id, {title});
            await chrome.bookmarks.move(saved.id, {parentId: ids[folder]});
          }
          const extra = await chrome.bookmarks.create({parentId: bar, title: 'Delete me', url: 'http://garden.localhost/x'});
          await chrome.bookmarks.remove(extra.id);
        })()`);
      });
      await launch(async context => {
        const manager = await context.open('chrome://bookmarks/');
        const found = await manager.js(tree);
        assert.deepEqual(missingBookmarks(found), []);
        assert.equal(found.length, bookmarks.length);
      });
    },
  },
  {
    id: 'TAB-1', title: 'Links open in the same, a new and a background tab',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/tabs.html');
        const front = await context.opened(() => page.press('#new'));
        await front.wait('!document.hidden && document.title === "Tabs new"');
        const back = await context.opened(() => page.press('#new', {ctrl: true}));
        assert.equal(await visible(back), false, 'Ctrl+click must leave the new tab in the background');
        const middle = await context.opened(() => page.press('#new', {button: 'middle'}));
        assert.equal(await visible(middle), false, 'Middle click must leave the new tab in the background');
        await page.press('#same');
        await page.arrive('document.title === "Tabs second"');
        await context.keys(page, 'Alt+ArrowLeft');
        await page.arrive('document.title === "Tabs first"');
        await context.keys(page, 'Alt+ArrowRight');
        await page.arrive('document.title === "Tabs second"');
      });
    },
  },
  {
    id: 'TAB-2', title: 'Tabs open, close and switch with the keyboard, and page scripts cannot hold them',
    async run({launch, site}) {
      await launch(async context => {
        const one = await context.page(site.garden + '/tabs.html?one');
        const two = await context.page(site.garden + '/tabs.html?two');
        const three = await context.page(site.garden + '/tabs.html?three');
        for (const [from, shortcut, to] of [[three, 'Ctrl+Shift+Tab', two], [two, 'Ctrl+Tab', three],
          [three, 'Ctrl+2', one], [one, 'Ctrl+9', three], [three, 'Ctrl+1', context.start]]) {
          await context.keys(from, shortcut);
          await to.wait('!document.hidden').catch(() => assert.fail(shortcut + ' did not switch tabs'));
        }
        await three.show();
        await context.keys(three, 'Ctrl+W');
        await context.until(async () => !(await urls(context)).some(url => url.endsWith('?three')), 'Ctrl+W kept the tab');
      });
    },
  },
  {
    id: 'TAB-3', title: 'Ctrl+Shift+T reopens a closed tab with its history',
    modes: ['regular'],
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/tabs.html?before');
        await page.go(site.garden + '/tabs.html?after');
        await context.keys(page, 'Ctrl+W');
        await context.until(async () => (await urls(context)).length === 1, 'Ctrl+W kept the tab');
        const again = await context.opened(() => context.keys(context.start, 'Ctrl+Shift+T'));
        await again.arrive('document.title === "Tabs after"');
        await context.keys(again, 'Alt+ArrowLeft');
        await again.arrive('document.title === "Tabs before"');
      });
    },
  },
  {
    id: 'TAB-4', title: 'A page with unsaved text asks before it closes',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/tabs.html');
        await page.call('Page.enable');
        await page.press('#guard');
        const asked = () => context.events.filter(event => event.method === 'Page.javascriptDialogOpening' &&
            event.sessionId === page.sessionId);
        for (const accept of [false, true]) {
          const before = asked().length;
          await context.keys(page, 'Ctrl+W');
          await context.until(() => asked().length > before, 'Closing did not ask first');
          assert.equal(asked().at(-1).params.type, 'beforeunload');
          await page.call('Page.handleJavaScriptDialog', {accept});
          if (!accept) assert.equal(await page.js('find("#guard").checked'), true, 'Staying must keep the page');
        }
        await context.until(async () => (await urls(context)).length === 1, 'Leaving did not close the tab');
      });
    },
  },
  {
    id: 'TAB-5', title: 'A lost connection and a missing page show an error, and reload recovers',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/tabs.html');
        const reply = await page.call('Page.navigate', {url: site.garden + '/closed-by-server'});
        assert.equal(reply.errorText, 'net::ERR_EMPTY_RESPONSE');
        await page.arrive('/ERR_EMPTY_RESPONSE/.test(document.body?.innerText)');
        await page.go(site.garden + '/tabs.html');
        await page.go(site.garden + '/nowhere');
        assert.match(await context.result(page, /404/), /404/);
        await page.call('Page.navigate', {url: site.garden + '/redirect'});
        await page.arrive('document.title === "Tabs redirected"');
      });
    },
  },
  {
    id: 'KEY-1', title: 'Shortcuts open downloads, history, bookmarks, clear data and page source',
    async run({launch, site, mode}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/tabs.html');
        const missing = [];
        for (const [shortcut, address] of [['Ctrl+J', 'chrome://downloads'], ['Ctrl+H', 'chrome://history'],
          ['Ctrl+Shift+O', 'chrome://bookmarks'], ['Ctrl+Shift+Delete', 'chrome://settings/clearBrowserData'],
          ['Ctrl+U', 'view-source:' + site.garden]]) {
          // A private window answers these two with a native message instead.
          if (mode === 'private' && ['Ctrl+H', 'Ctrl+Shift+Delete'].includes(shortcut)) continue;
          await page.show();
          await context.keys(page, shortcut);
          // Some of these open in a regular window even from a private one.
          const found = await context.until(async () => (await context.targets()).find(target =>
              target.type === 'page' && target.url.startsWith(address)), '', 100).catch(() => null);
          if (!found) missing.push(shortcut);
          else await context.send('Target.closeTarget', {targetId: found.targetId});
        }
        assert.deepEqual(missing, [], 'Shortcuts that opened nothing in a ' + mode + ' window');
      });
    },
  },
  {
    id: 'KEY-2', title: 'Reload, zoom and full screen shortcuts work',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/tabs.html');
        for (const shortcut of ['F5', 'Ctrl+R', 'Ctrl+Shift+R']) {
          await page.js('window.old = true');
          await context.keys(page, shortcut);
          await page.arrive('!window.old && document.readyState === "complete"');
        }
        const normal = await page.js('devicePixelRatio');
        await context.keys(page, 'Ctrl++');
        await page.wait('devicePixelRatio > ' + normal);
        await context.keys(page, 'Ctrl+-');
        await context.keys(page, 'Ctrl+-');
        await page.wait('devicePixelRatio < ' + normal);
        await context.keys(page, 'Ctrl+0');
        await page.wait('devicePixelRatio === ' + normal);
        const state = async () => (await page.call('Browser.getWindowForTarget')).bounds.windowState;
        const before = await state();
        await context.keys(page, 'F11');
        await context.until(async () => await state() === 'fullscreen', 'F11 did not enter full screen');
        await context.keys(page, 'F11');
        await context.until(async () => await state() === before, 'F11 did not leave full screen');
      });
    },
  },
  {
    id: 'KEY-3', title: 'A page can use Ctrl+S, but never receives Ctrl+T, Ctrl+N or Ctrl+W',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/tabs.html');
        await context.keys(page, 'Ctrl+S');
        await page.wait('received.includes("s")');
        await context.opened(() => context.keys(page, 'Ctrl+T'));
        const count = (await context.targets()).length;
        await page.show();
        await context.keys(page, 'Ctrl+N');
        await context.until(async () => (await context.targets()).length > count, 'Ctrl+N opened no window');
        assert.deepEqual(await page.js('received'), ['s']);
        await page.show();
        await context.keys(page, 'Ctrl+W');
        await context.until(async () => !(await urls(context)).includes(site.garden + '/tabs.html'),
            'The page held on to Ctrl+W');
      });
    },
  },
  {
    id: 'POP-1', title: 'A click opens a pop-up, and a page cannot open one by itself',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/popups.html');
        assert.equal(await page.js('attempt()'), 'Pop-up blocked');
        const child = await context.opened(() => page.press('#open'));
        await child.arrive('document.title === "Pop-up window"');
        assert.equal(await context.result(page, /Pop-up/), 'Pop-up opened');
        assert.equal(await child.js('opener.location.pathname'), '/popups.html');
        assert.notEqual((await child.call('Browser.getWindowForTarget')).windowId,
            (await page.call('Browser.getWindowForTarget')).windowId, 'A sized pop-up needs its own window');
        await page.js('child.close()');
        await context.until(async () => !(await urls(context)).some(url => url.endsWith('?child')), 'The pop-up stayed open');
        const plain = await context.opened(() => page.press('#plain'));
        assert.equal(await plain.js('opener'), null, 'A plain new tab must not control its opener');
      });
    },
  },
  {
    id: 'POP-2', title: 'Allowing pop-ups for one site leaves other sites blocked',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/popups.html');
        await context.permit('popups', 'allow');
        const child = await context.opened(async () => assert.equal(await page.js('attempt()'), 'Pop-up opened'),
            target => target.url.endsWith('?child'));
        await child.js('close()').catch(() => {});
        const market = await context.page(site.market + '/popups.html');
        assert.equal(await market.js('attempt()'), 'Pop-up blocked');
        await context.permit('popups', 'block');
        await page.show();
        await delay(200); // The rule reaches an open page asynchronously.
        await page.press('#open');
        const answer = await context.result(page, /Pop-up/);
        assert.equal(answer, 'Pop-up opened', 'A click still works when a site is set to block automatic pop-ups');
      });
    },
  },
];

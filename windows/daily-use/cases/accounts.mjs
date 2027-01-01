// SPDX-License-Identifier: MPL-2.0
// Cookies, site data and sign-in with the synthetic accounts.
import assert from 'node:assert/strict';
import {accounts} from '../fixtures.mjs';

const [mara, theo] = accounts;

async function press(context, page, selector, pattern) {
  await page.js('say("Waiting")');
  await page.press(selector);
  return context.result(page, pattern);
}

async function fill(page, {email, password}) {
  await page.arrive('!!document.querySelector("#email")');
  await page.js(`document.querySelector('#email').value = ${JSON.stringify(email)};
      document.querySelector('#password').value = ${JSON.stringify(password)}`);
  // The next page can have the same address, so mark this one.
  await page.js('window.submitted = true');
  await page.press('#submit');
  await page.arrive('!window.submitted && document.readyState === "complete"');
}

const account = page => page.arrive('!!window.signedIn').then(() => page.js('signedIn'));

// A fast restart can take less than the one-second lifetime of "brief".
// Wait for its actual expiry without overlooking unexpected session cookies.
async function waitForExpiry(context, page) {
  await context.until(async () => !await page.js('document.cookie.split("; ").some(c => c.startsWith("brief="))'),
      'The one-second cookie did not expire');
}

export const accountCases = [
  {
    id: 'COOKIE-1', title: 'Cookies follow their rules within one site and when arriving from another',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/cookies.html');
        assert.match(await press(context, page, '#set', /Saved/), /\bbrief\b/);
        await waitForExpiry(context, page);
        assert.equal(await press(context, page, '#read', /Sent/), 'Sent to the server: hidden, kept, none, strict, visit');
        assert.ok(!(await page.js('document.cookie')).includes('hidden'), 'Scripts must not read an HttpOnly cookie');
        const market = await context.page(site.market + '/popups.html');
        await market.press('#cross');
        await market.arrive('location.pathname === "/cookies/read"');
        const arrived = Object.keys(JSON.parse(await market.js('document.body.innerText'))).sort();
        assert.deepEqual(arrived, ['hidden', 'kept', 'none', 'visit'], 'A strict cookie must not follow a link from elsewhere');
        assert.equal(await press(context, page, '#clear', /Left/), 'Left: none');
      });
    },
  },
  {
    id: 'COOKIE-2', title: 'Saved cookies and site data survive a restart, except in a private window',
    async run({launch, site, mode}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/cookies.html');
        assert.match(await press(context, page, '#set', /Saved/), /\bkept\b.*\bvisit\b/);
        await press(context, page, '#store', /Saved|Error/);
        assert.equal(await press(context, page, '#stored', /Database/), 'Local storage: saved\nDatabase: saved');
        if (mode === 'private') {
          const regular = await context.open(site.garden + '/cookies.html');
          assert.equal(await press(context, regular, '#read', /Sent/), 'Sent to the server: none');
          assert.equal(await press(context, regular, '#stored', /Database/), 'Local storage: empty\nDatabase: empty');
        }
      });
      await launch(async context => {
        const page = await context.page(site.garden + '/cookies.html');
        const regular = mode === 'regular';
        if (regular) await waitForExpiry(context, page);
        assert.equal(await press(context, page, '#read', /Sent/), 'Sent to the server: ' + (regular ? 'kept' : 'none'));
        assert.equal(await press(context, page, '#stored', /Database/), regular
            ? 'Local storage: saved\nDatabase: saved' : 'Local storage: empty\nDatabase: empty');
      });
    },
  },
  {
    id: 'COOKIE-3', title: 'Another site inside a page cannot see the cookies it set as its own site',
    async run({launch, site, note}) {
      await launch(async context => {
        const market = await context.page(site.market + '/cookies.html');
        await press(context, market, '#set', /Saved/);
        const page = await context.page(site.garden + '/cookies.html');
        note(await press(context, page, '#embed', /Other site/));
        assert.equal(await page.js('embedded.first'), false, 'The embedded site recognized the visitor');
      });
    },
  },
  {
    id: 'COOKIE-4', title: 'Blocking cookies for a site stops them, and allowing them again restores them',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/cookies.html');
        await context.permit('cookies', 'block');
        await context.until(async () => await press(context, page, '#set', /Saved/) === 'Saved: none',
            'Cookies were saved despite the block', 20);
        await context.permit('cookies', 'allow');
        await context.until(async () => /visit/.test(await press(context, page, '#set', /Saved/)),
            'Cookies stayed blocked', 20);
      });
    },
  },
  {
    id: 'SIGN-1', title: 'Password sign-in, a wrong password, switching accounts and signing out',
    async run({launch, site, mode}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/signin.html');
        await fill(page, {...mara, password: 'wrong'});
        assert.match(await context.result(page, /Wrong/), /Wrong email or password/);
        for (const person of [mara, theo]) {
          await page.go(site.garden + '/signin.html');
          await fill(page, person);
          assert.equal(await account(page), person.email);
        }
        if (mode === 'private') {
          const regular = await context.open(site.garden + '/signin.html');
          assert.equal(await account(regular), null, 'A regular window shares the private sign-in');
        }
        await page.press('#signout');
        await page.arrive('document.readyState === "complete" && location.pathname === "/signin.html" && find("#account").textContent === "signed out"');
      });
    },
  },
  {
    id: 'SIGN-2', title: 'Sign-in through another site by redirect, with cancel and account switching',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/signin.html');
        await page.press('#provider');
        await page.arrive('location.hostname === "accounts.localhost" && document.readyState === "complete"');
        await page.press('#cancel');
        await page.arrive('location.search === "?cancelled" && document.readyState === "complete"');
        assert.equal(await account(page), null);
        for (const person of [mara, theo]) {
          await page.press('#provider');
          await page.arrive('location.hostname === "accounts.localhost" && document.readyState === "complete"');
          if (person === theo) {
            await page.press('#other');
            await page.arrive('location.search.startsWith("?switch") && document.readyState === "complete"');
          }
          await fill(page, person);
          await page.arrive(`document.querySelector('#account')?.textContent === ${JSON.stringify(person.email)}`);
          await page.press('#approve');
          await page.arrive('location.pathname === "/signin.html" && document.readyState === "complete"');
          assert.equal(await account(page), person.email);
        }
      });
    },
  },
  {
    id: 'SIGN-3', title: 'Sign-in through a pop-up returns to the page that opened it',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/signin.html');
        const cancelled = await context.opened(() => page.press('#popup'), target => target.url.includes('/authorize'));
        await cancelled.press('#cancel');
        await context.result(page, /cancelled/);
        const popup = await context.opened(() => page.press('#popup'), target => target.url.includes('/authorize'));
        await fill(popup, mara);
        await popup.arrive('!!document.querySelector("#approve")');
        await popup.press('#approve');
        await context.result(page, /Signed in through the pop-up/);
        assert.equal(await page.js('find("#account").textContent'), mara.email);
        await page.go(site.garden + '/signin.html');
        assert.equal(await account(page), mara.email);
      });
    },
  },
  {
    id: 'SIGN-4', title: 'A page can create and use a passkey, and cancel a request',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/passkeys.html');
        // A software stand-in. Real devices and Windows prompts are manual.
        await page.call('WebAuthn.enable');
        const {authenticatorId} = await page.call('WebAuthn.addVirtualAuthenticator', {options: {
          protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
          isUserVerified: true, automaticPresenceSimulation: true,
        }});
        assert.match(await press(context, page, '#create', /Created|Error/), /^Created \S+ for mara/);
        assert.equal(await press(context, page, '#use', /Signed in|Error/), 'Signed in as ' + mara.email);
        // Nobody touches the device now, so the page has time to cancel.
        await page.call('WebAuthn.setAutomaticPresenceSimulation', {authenticatorId, enabled: false});
        assert.match(await press(context, page, '#cancel', /Signed in|Error/), /^AbortError/);
      });
    },
  },
];

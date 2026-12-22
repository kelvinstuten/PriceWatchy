// Reading a product: invisibly first, the window only when needed — and remembered per product.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPage } from '../background/pages.js';
import { saveRead } from '../core/products.js';
import { createStore } from '../core/store.js';
import { addProduct } from '../core/products.js';
import { memoryKv } from './memory-kv.js';

const found = (price) => ({ price, currency: 'EUR', title: 'Kettle', isProduct: true, blocked: false, originalPrice: null, availability: 'In stock' });

/** Stand-ins for the browser: a download that returns `html`, and the hidden reader answering with `reads`. */
function fakeBrowser({ ok = true, reads }) {
  const calls = { downloads: 0 };
  globalThis.fetch = async (url) => { calls.downloads++; return new Response('<html></html>', { status: ok ? 200 : 403, headers: { 'content-type': 'text/html' } }); };
  globalThis.chrome = { runtime: { getContexts: async () => [{}], sendMessage: async () => ({ ok: true, data: reads }) }, offscreen: { closeDocument: async () => { calls.readerClosed = true; } } };
  return calls;
}

test('a price in the page source: read without a tab, no window', async () => {
  const calls = fakeBrowser({ reads: found(19) });
  let tabs = 0;
  const r = await readPage({ url: 'https://shop.nl/p' }, async () => { tabs++; return found(19); });
  assert.equal(r.price, 19);
  assert.equal(r.needsTab, false);
  assert.equal(tabs, 0);
  assert.equal(calls.downloads, 1);
});

test('no price without a tab (or blocked): the window takes over and that is remembered', async () => {
  fakeBrowser({ reads: found(null) });
  let tabs = 0;
  let r = await readPage({ url: 'https://shop.nl/p' }, async () => { tabs++; return found(25); });
  assert.deepEqual([r.price, r.needsTab, tabs], [25, true, 1]);

  fakeBrowser({ ok: false, reads: found(99) }); // the shop refuses the download
  r = await readPage({ url: 'https://shop.nl/p' }, async () => { tabs++; return found(26); });
  assert.deepEqual([r.price, r.needsTab, tabs], [26, true, 2]);
});

test('a product that needs a window goes straight there, but tries without one again once a day', async () => {
  const hoursAgo = (h) => new Date(Date.now() - h * 3600_000).toISOString();
  // Tried an hour ago: straight to the window
  let calls = fakeBrowser({ reads: found(10) });
  let r = await readPage({ url: 'https://shop.nl/p', needsTab: true, triedWithoutTabAt: hoursAgo(1) }, async () => found(30));
  assert.deepEqual([r.price, r.needsTab, calls.downloads, r.triedWithoutTabAt], [30, true, 0, undefined]);

  // Tried over a day ago, and now it works without a window: back to invisible
  calls = fakeBrowser({ reads: found(10) });
  r = await readPage({ url: 'https://shop.nl/p', needsTab: true, triedWithoutTabAt: hoursAgo(25) }, async () => found(30));
  assert.deepEqual([r.price, r.needsTab, calls.downloads], [10, false, 1]);

  // Over a day ago and still no price without a window: stays on the window, next try in a day
  calls = fakeBrowser({ reads: found(null) });
  r = await readPage({ url: 'https://shop.nl/p', needsTab: true, triedWithoutTabAt: hoursAgo(25) }, async () => found(30));
  assert.deepEqual([r.price, r.needsTab, calls.downloads], [30, true, 1]);
  assert.ok(Date.now() - Date.parse(r.triedWithoutTabAt) < 5000);
});

test('the product remembers which way works; a visit in your own tab changes nothing', async () => {
  const store = createStore(memoryKv());
  const p = await addProduct(store, { url: 'https://shop.nl/p', read: async () => ({ ...found(20), needsTab: true }) });
  assert.equal(p.needsTab, true);
  await saveRead(store, p.id, found(19)); // e.g. you visited the page yourself: no needsTab in the read
  assert.equal((await store.read()).products[0].needsTab, true);
  await saveRead(store, p.id, { ...found(18), needsTab: false }); // a later check found it without a tab
  assert.equal((await store.read()).products[0].needsTab, false);
  await saveRead(store, p.id, { ...found(null), needsTab: true }); // no price at all: the flag is left alone
  assert.equal((await store.read()).products[0].needsTab, false);
});

test('opening a page in the check window fails: the error is reported once, never left uncaught', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { loadInTab } = await import('../background/pages.js');
  const listeners = [];
  globalThis.chrome = {
    tabs: {
      update: async () => { throw new Error('No tab with id: 7'); }, // e.g. the window was closed
      onUpdated: { addListener: (f) => listeners.push(f), removeListener: () => {} },
      onRemoved: { addListener: () => {}, removeListener: () => {} },
    },
  };
  const uncaught = [];
  const onUnhandled = (e) => uncaught.push(e);
  process.on('unhandledRejection', onUnhandled);
  await assert.rejects(loadInTab(7, 'https://shop.nl/p'), /No tab with id/);
  t.mock.timers.tick(31_000); // the "took too long" timer fires
  await new Promise((r) => setImmediate(r));
  process.off('unhandledRejection', onUnhandled);
  assert.deepEqual(uncaught, []);
});

test('inline event handlers are removed before reading; product data stays intact', async () => {
  const { withoutHandlers } = await import('../background/pages.js');
  const html = `<html><body onload="init()"><div class="p" onclick="buy('x')" data-x="1">Kettle</div>
    <img src="a.png" onerror=this.remove() alt="k"><a href="/p" ONMOUSEOVER='hi()'>more</a>
    <span itemprop="price" content="19.99">€ 19,99</span>
    <script type="application/ld+json">{"@type":"Product","name":"Kettle","offers":{"price":"19.99","isOnline":true}}</script></body></html>`;
  const out = withoutHandlers(html);
  assert.equal(/\son[a-z]+\s*=/i.test(out), false);
  assert.match(out, /<div class="p" data-x="1">Kettle<\/div>/);
  assert.match(out, /<img src="a.png" alt="k">/);
  assert.match(out, /<span itemprop="price" content="19.99">€ 19,99<\/span>/);
  assert.match(out, /"offers":\{"price":"19.99","isOnline":true\}/); // JSON-LD untouched
});

test('a page that is gone: confirmed in a window once, then no window any more', async () => {
  const store = createStore(memoryKv());
  const { id } = await addProduct(store, { url: 'https://shop.nl/p', read: async () => found(20) });
  let tabs = 0;
  const viaTab = async () => { tabs++; return { ...found(null), gone: true }; };
  fakeBrowser({ reads: found(null) });
  globalThis.fetch = async () => new Response('', { status: 404, headers: { 'content-type': 'text/html' } });
  for (let i = 0; i < 3; i++) {
    const p = (await store.read()).products[0];
    await saveRead(store, id, await readPage(p, viaTab));
  }
  assert.equal(tabs, 1);
  const p = (await store.read()).products[0];
  assert.match(p.error, /no longer exists/);
  assert.equal(p.price, 20);
  // A shop that only refuses downloads: the window still finds the price
  const r = await readPage({ url: 'https://shop.nl/p' }, async () => found(30));
  assert.deepEqual([r.price, r.needsTab], [30, true]);
});

test('rounds do not stack up; a lost connection stops one without marking products', async () => {
  const { createChecks } = await import('../background/checks.js');
  const calls = fakeBrowser({ reads: found(19) });
  const alarms = new Set();
  globalThis.chrome.alarms = { create: async (name) => { alarms.add(name); }, clear: async (name) => { alarms.delete(name); } };
  globalThis.chrome.storage = { session: { set: async () => {}, get: async () => ({}) } };
  let online = true, downloads = 0;
  globalThis.fetch = async () => { downloads++; return new Response('<html></html>', { headers: { 'content-type': 'text/html' } }); };
  const store = createStore(memoryKv());
  await addProduct(store, { url: 'https://shop.nl/p', read: async () => found(20) });
  const checks = createChecks(store, () => online);
  const first = checks.checkAll();
  assert.equal(checks.checkAll(), null);
  assert.equal(await first, true);
  assert.deepEqual([calls.readerClosed, alarms.size], [true, 0]);
  assert.equal(downloads, 1);
  assert.equal(await checks.checkDue(), true); // just checked: nothing due
  assert.equal(downloads, 1);

  const { lastCheckAt } = await store.read();
  globalThis.fetch = async () => { online = false; throw new TypeError('Failed to fetch'); };
  globalThis.chrome.windows = { create: async () => { throw new Error('no connection'); } };
  assert.equal(await checks.checkAll(), false);
  assert.equal(alarms.size, 1); // tries again soon
  const db = await store.read();
  assert.deepEqual([db.products[0].error, db.products[0].price, db.lastCheckAt], [null, 19, lastCheckAt]);
});

test('a huge page of unclosed tags is still handled quickly', async () => {
  const { withoutHandlers } = await import('../background/pages.js');
  const start = performance.now();
  withoutHandlers('<a'.repeat(1_000_000)); // took minutes before 1.2.1
  assert.ok(performance.now() - start < 2000);
});

test('a hidden window left open by a stopped worker is closed by the next one', async () => {
  const { closeLeftWindows, openHiddenWindow } = await import('../background/pages.js');
  const session = memoryKv({ checking: true }), closed = [];
  globalThis.chrome = {
    storage: { session }, tabs: { ungroup: async () => {}, remove: async (id) => { closed.push(`tab ${id}`); } },
    windows: { create: async () => ({ id: 5, tabs: [{ id: 50 }] }), remove: async (id) => { closed.push(`window ${id}`); } },
  };
  await openHiddenWindow(); // and then the worker stops, without close()
  await closeLeftWindows();
  assert.deepEqual(closed, ['tab 50', 'window 5']);
  assert.deepEqual(Object.keys(await session.get(null)), ['checking']);
});

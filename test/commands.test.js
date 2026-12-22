// The commands the popup and app pages send, run against an in-memory store with fake tabs.
// Run: node --test test/*.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCommands } from '../background/commands.js';
import { saveError, savePick, saveRead } from '../core/products.js';
import { GONE_ERROR, dueProducts, isNews, cleanUrl } from '../core/model.js';
import { createStore } from '../core/store.js';
import { memoryKv } from './memory-kv.js';

const page = (price, extra = {}) => ({
  finalUrl: null, title: 'Kettle', description: 'A kettle', brand: 'Brew', sku: 'K1', price, currency: 'EUR',
  originalPrice: null, availability: 'In stock', image: null, source: 'json-ld', isProduct: true, blocked: false, ...extra,
});

function setup(pages = {}) {
  const store = createStore(memoryKv());
  const calls = { checked: [], picker: [] };
  const online = { now: true };
  const run = createCommands({
    store,
    checks: { check: async (ids) => { calls.checked.push(...ids); }, checkAll: async () => { calls.checked.push('all'); }, isChecking: async () => false, isOnline: () => online.now },
    openApp: async () => {},
    settingsChanged: async () => {},
    tabs: {
      urlOf: async (tabId) => pages[`tab${tabId}`]?.url,
      read: async (url) => { if (!(url in pages)) throw new Error("Couldn't read the page"); return pages[url]; },
      readTab: async (tabId) => pages[`tab${tabId}`].read,
      startPickerIn: async (tabId, id) => { calls.picker.push(id); },
      pickInNewTab: (url, id) => { calls.picker.push(id); },
    },
  });
  return { store, run, calls, online };
}

test('state: one local user, nothing yet', async () => {
  const { run } = setup();
  const s = await run({ cmd: 'state' });
  assert.deepEqual(s.products, []);
  assert.equal(s.settings.interval, 180);
  assert.equal(s.checking, false);
  await assert.rejects(run({ cmd: 'nope' }), /Unknown command/);
});

test('add: clean URL, product fields, first history row, duplicates and lists', async () => {
  const url = 'https://shop.nl/p/kettle?utm_source=x#top';
  const { run, store } = setup({ 'https://shop.nl/p/kettle': page(20, { originalPrice: 25 }) });
  await assert.rejects(run({ cmd: 'add', url: 'ftp://x' }), /valid http/);

  const p = await run({ cmd: 'add', url });
  assert.equal(p.id, 1);
  assert.equal(p.url, 'https://shop.nl/p/kettle');
  assert.equal(p.shop, 'shop.nl');
  assert.equal(p.price, 20);
  assert.equal(p.originalPrice, 25);
  assert.equal(p.startPrice, 20);
  assert.equal(p.notify, true);
  assert.deepEqual(p.listIds, []);
  assert.equal((await run({ cmd: 'history', productId: 1 })).length, 1);

  await assert.rejects(run({ cmd: 'add', url }), /already tracking/);
  const list = await run({ cmd: 'createList', name: '  Kitchen  ' });
  assert.equal(list.name, 'Kitchen');
  assert.equal((await run({ cmd: 'add', url, listId: list.id })).addedToList, true);
  assert.deepEqual((await store.read()).products[0].listIds, [list.id]);
});

test('add: a category page is refused; a product without price opens the picker', async () => {
  const { run, calls } = setup({
    'https://shop.nl/category': page(null, { isProduct: false }),
    'https://shop.nl/p/js': page(null),
    'https://shop.nl/p/wall': page(null, { isProduct: false, blocked: true }),
  });
  await assert.rejects(run({ cmd: 'add', url: 'https://shop.nl/category' }), /No product with a price/);
  await assert.rejects(run({ cmd: 'add', url: 'https://shop.nl/p/wall' }), /check page/);
  await assert.rejects(run({ cmd: 'add', url: 'https://shop.nl/unknown' }), /Couldn't read/);
  const p = await run({ cmd: 'add', url: 'https://shop.nl/p/js' });
  assert.equal(p.price, null);
  assert.match(p.error, /Pick price/);
  assert.deepEqual(calls.picker, [p.id]);
});

test('trackTab: reads the open tab; already tracked; no price starts the picker there', async () => {
  const { run, calls } = setup({
    tab1: { url: 'https://shop.nl/p/1#x', read: page(9) },
    tab2: { url: 'https://shop.nl/p/2', read: page(null, { isProduct: false }) },
    tab3: { url: 'chrome://settings', read: null },
  });
  const one = await run({ cmd: 'trackTab', tabId: 1 });
  assert.equal(one.product.price, 9);
  assert.equal((await run({ cmd: 'trackTab', tabId: 1 })).existed, true);
  const two = await run({ cmd: 'trackTab', tabId: 2 });
  assert.equal(two.picking, true);
  assert.deepEqual(calls.picker, [two.product.id]);
  await assert.rejects(run({ cmd: 'trackTab', tabId: 3 }), /Open a product page/);
});

test('bell, check, delete', async () => {
  const { run, store, calls } = setup({ 'https://shop.nl/p/1': page(20) });
  const { id } = await run({ cmd: 'add', url: 'https://shop.nl/p/1' });
  await assert.rejects(run({ cmd: 'setNotify', productId: id, targetPrice: -1 }), /above 0/);
  await assert.rejects(run({ cmd: 'setNotify', productId: id, notify: 'yes' }), /Every drop/);
  await assert.rejects(run({ cmd: 'setNotify', productId: 'x', notify: true }), /Unknown/);
  await run({ cmd: 'setNotify', productId: id, notify: false, targetPrice: 15.555 });
  let p = (await store.read()).products[0];
  assert.equal(p.targetPrice, 15.56);
  assert.equal(p.notify, false);

  await run({ cmd: 'check', productId: id });
  await run({ cmd: 'checkAll' });
  assert.deepEqual(calls.checked, [id, 'all']);

  await saveRead(store, id, page(18));
  assert.equal((await run({ cmd: 'history', productId: id })).length, 2);
  p = (await store.read()).products[0];
  assert.equal(p.previousPrice, 20);

  await run({ cmd: 'delete', productId: id });
  assert.equal((await store.read()).products.length, 0);
  assert.deepEqual(await store.history(id), []);
  await assert.rejects(run({ cmd: 'delete', productId: id }), /no longer in your list/);
});

test('lists: create, rename, in and out, delete keeps the products', async () => {
  const { run, store } = setup({ 'https://shop.nl/p/1': page(5) });
  const { id } = await run({ cmd: 'add', url: 'https://shop.nl/p/1' });
  await assert.rejects(run({ cmd: 'createList', name: '' }), /name/);
  await assert.rejects(run({ cmd: 'createList', name: 'x'.repeat(61) }), /name/);
  const a = await run({ cmd: 'createList', name: 'Alpha' });
  await run({ cmd: 'renameList', listId: a.id, name: 'Beta' });
  await run({ cmd: 'setInList', listId: a.id, productId: id, inList: true });
  await run({ cmd: 'setInList', listId: a.id, productId: id, inList: true }); // twice: still once
  let db = await store.read();
  assert.equal(db.lists[0].name, 'Beta');
  assert.deepEqual(db.products[0].listIds, [a.id]);
  await assert.rejects(run({ cmd: 'setInList', listId: 99, productId: id, inList: true }), /no longer exists/);
  await run({ cmd: 'deleteList', listId: a.id });
  db = await store.read();
  assert.equal(db.lists.length, 0);
  assert.deepEqual(db.products[0].listIds, []);
});

test('settings and the number on the icon', async () => {
  const { run, store } = setup({ 'https://shop.nl/p/1': page(20) });
  await assert.rejects(run({ cmd: 'settings', interval: 7 }), /intervals/);
  await assert.rejects(run({ cmd: 'settings', sync: 'yes' }), /on or off/);
  assert.equal((await run({ cmd: 'settings', interval: 60, sync: true })).interval, 60);

  const { id } = await run({ cmd: 'add', url: 'https://shop.nl/p/1' });
  await saveRead(store, id, page(15)); // a drop counts
  assert.deepEqual((await run({ cmd: 'state' })).unseen, [id]);
  await run({ cmd: 'seen' });
  assert.deepEqual((await run({ cmd: 'state' })).unseen, []);
});

test('checks: history only on changes, errors keep the price, the bell decides what counts', async () => {
  const { run, store } = setup({ 'https://shop.nl/p/1': page(20) });
  const { id } = await run({ cmd: 'add', url: 'https://shop.nl/p/1' });
  const product = async () => (await store.read()).products[0];

  let before = await product();
  await saveRead(store, id, page(20));
  assert.equal((await store.history(id)).length, 1);
  assert.equal(isNews(before, await product()), false);

  before = await product();
  await saveRead(store, id, page(15));
  assert.equal(isNews(before, await product()), true);

  await run({ cmd: 'setNotify', productId: id, targetPrice: 10 });
  before = await product();
  await saveRead(store, id, page(12));
  assert.equal(isNews(before, await product()), false); // above the target
  before = await product();
  await saveRead(store, id, page(9));
  assert.equal(isNews(before, await product()), true);

  await saveRead(store, id, page(null));
  assert.equal((await product()).price, 9);
  assert.match((await product()).error, /No price found/);
  await saveError(store, id, 'The page took too long to load.');
  assert.equal((await product()).error, 'The page took too long to load.');
  await saveRead(store, id, page(null, { blocked: true }));
  assert.match((await product()).error, /check page/);

  await run({ cmd: 'setNotify', productId: id, notify: true, targetPrice: null });
  await saveRead(store, id, page(9, { availability: 'Out of stock' }));
  before = await product();
  await saveRead(store, id, page(9));
  assert.equal(isNews(before, await product()), true); // back in stock
});

test('backup: round trip replaces everything; bad files are refused', async () => {
  const one = setup({ 'https://shop.nl/p/1': page(5), 'https://shop.nl/p/2': page(7) });
  await one.run({ cmd: 'add', url: 'https://shop.nl/p/1' });
  await one.run({ cmd: 'add', url: 'https://shop.nl/p/2' });
  await one.run({ cmd: 'createList', name: 'Gifts' });
  const backup = await one.run({ cmd: 'exportBackup' });
  assert.ok((await one.run({ cmd: 'state' })).settings.lastBackupAt);

  const two = setup({ 'https://shop.nl/p/9': page(1) });
  await two.run({ cmd: 'add', url: 'https://shop.nl/p/9' });
  await assert.rejects(two.run({ cmd: 'importBackup', backup: { format: 'nope' } }), /isn't a PriceWatchy backup/);
  assert.equal(await two.run({ cmd: 'importBackup', backup: structuredClone(backup) }), 2);
  const db = await two.store.read();
  assert.deepEqual(db.products.map((p) => p.url).sort(), ['https://shop.nl/p/1', 'https://shop.nl/p/2']);
  assert.equal(db.lists[0].name, 'Gifts');
  assert.deepEqual(await two.store.history(1), await one.store.history(1));
  assert.equal((await two.run({ cmd: 'add', url: 'https://shop.nl/p/9' })).id, 3); // ids continue
});

test('cleanUrl and dueProducts', () => {
  assert.equal(cleanUrl('https://a.nl/p?b=1&gclid=2#x'), 'https://a.nl/p?b=1');
  assert.equal(cleanUrl('javascript:alert(1)'), null);
  const now = Date.parse('2026-12-01T12:00:00Z');
  const at = (min) => new Date(now - min * 60_000).toISOString();
  const due = dueProducts([{ id: 1, checkedAt: at(30) }, { id: 2, checkedAt: at(300) }, { id: 3, checkedAt: null }], 180, now);
  assert.deepEqual(due.map((p) => p.id), [3, 2]);
});

test('review fixes: target gates back in stock; restore applies settings; check during a round is queued', async () => {
  // "Back in stock" follows the target price too
  const base = { notify: true, targetPrice: 40, price: 50, availability: 'Out of stock' };
  assert.equal(isNews(base, { ...base, availability: 'In stock' }), false);
  assert.equal(isNews({ ...base, price: 39 }, { ...base, price: 39, availability: 'In stock' }), true);

  // Restoring a backup applies its check interval
  const settingsSeen = [];
  const store = createStore(memoryKv());
  let checking = false;
  const run = createCommands({
    store, openApp: async () => {}, settingsChanged: async (s) => { settingsSeen.push(s.interval); },
    checks: { check: async () => {}, checkAll: async () => {}, isChecking: async () => checking, isOnline: () => true },
    tabs: {},
  });
  const one = setup({ 'https://shop.nl/p/1': page(5) });
  await one.run({ cmd: 'add', url: 'https://shop.nl/p/1' });
  await one.run({ cmd: 'settings', interval: 60 });
  await run({ cmd: 'importBackup', backup: await one.run({ cmd: 'exportBackup' }) });
  assert.deepEqual(settingsSeen, [60]);

  // "Check now" while a round runs: answered right away
  assert.deepEqual(await run({ cmd: 'check', productId: 1 }), { queued: false });
  checking = true;
  assert.deepEqual(await run({ cmd: 'check', productId: 1 }), { queued: true });
});

test('closing the yellow messages: welcome for good, the backup reminder for now', async () => {
  const { run } = setup();
  await assert.rejects(run({ cmd: 'closeMessage', which: 'other' }), /Unknown message/);
  let s = (await run({ cmd: 'state' })).settings;
  assert.equal(s.welcomeClosed, false);
  assert.equal(s.backupReminderClosedAt, null);
  await run({ cmd: 'closeMessage', which: 'welcome' });
  await run({ cmd: 'closeMessage', which: 'backup' });
  s = (await run({ cmd: 'state' })).settings;
  assert.equal(s.welcomeClosed, true);
  assert.ok(Date.now() - Date.parse(s.backupReminderClosedAt) < 5000);
});

test('restore an older backup after adding and deleting products: exactly the backup comes back', async () => {
  const pages = { 'https://shop.nl/p/1': page(10), 'https://shop.nl/p/2': page(20), 'https://shop.nl/p/3': page(30), 'https://shop.nl/p/4': page(40) };
  const { run, store } = setup(pages);
  const one = await run({ cmd: 'add', url: 'https://shop.nl/p/1' });
  const two = await run({ cmd: 'add', url: 'https://shop.nl/p/2' });
  const list = await run({ cmd: 'createList', name: 'Kitchen' });
  await run({ cmd: 'setInList', listId: list.id, productId: one.id, inList: true });
  await saveRead(store, two.id, page(18)); // some history
  await run({ cmd: 'closeMessage', which: 'welcome' });
  const backup = await run({ cmd: 'exportBackup' });

  // Afterwards: delete one, add two new ones, change a target, rename the list
  await run({ cmd: 'delete', productId: two.id });
  const three = await run({ cmd: 'add', url: 'https://shop.nl/p/3' });
  await run({ cmd: 'add', url: 'https://shop.nl/p/4' });
  await run({ cmd: 'setNotify', productId: one.id, targetPrice: 5 });
  await run({ cmd: 'renameList', listId: list.id, name: 'Changed' });

  assert.equal(await run({ cmd: 'importBackup', backup: structuredClone(backup) }), 2);
  const s = await run({ cmd: 'state' });
  assert.deepEqual(s.products.map((p) => p.url).sort(), ['https://shop.nl/p/1', 'https://shop.nl/p/2']);
  assert.equal(s.products.find((p) => p.id === one.id).targetPrice, null);
  assert.deepEqual(s.lists.map((l) => l.name), ['Kitchen']);
  assert.deepEqual((await run({ cmd: 'history', productId: two.id })).map((r) => r.price), [20, 18]); // the deleted one's history is back
  assert.deepEqual(await run({ cmd: 'history', productId: three.id }), []); // the added one's history is gone
  assert.equal(s.settings.lastBackupAt, backup.exportedAt); // no "make a backup" reminder right after restoring
  assert.equal(s.settings.welcomeClosed, true); // this browser's own choices stay
  const added = await run({ cmd: 'add', url: 'https://shop.nl/p/3' }); // new ids don't collide with restored ones
  assert.ok(added.id > Math.max(...s.products.map((p) => p.id)));
});

test('try without a window again: every product gets a new chance and a check starts', async () => {
  const { run, store, calls } = setup({ 'https://shop.nl/p/1': { ...page(10), needsTab: true }, 'https://shop.nl/p/2': page(20) });
  await run({ cmd: 'add', url: 'https://shop.nl/p/1' });
  await run({ cmd: 'add', url: 'https://shop.nl/p/2' });
  assert.deepEqual((await store.read()).products.map((p) => p.needsTab).sort(), [false, true]);
  assert.equal(await run({ cmd: 'retryWithoutTab' }), 1);
  assert.deepEqual((await store.read()).products.map((p) => p.needsTab), [false, false]);
  assert.deepEqual(calls.checked, ['all']);
});

test('offline: a check says so and starts nothing', async () => {
  const { run, calls, online } = setup({ 'https://shop.nl/p/1': page(20) });
  const { id } = await run({ cmd: 'add', url: 'https://shop.nl/p/1' });
  online.now = false;
  for (const msg of [{ cmd: 'check', productId: id }, { cmd: 'checkAll' }, { cmd: 'retryWithoutTab' }]) await assert.rejects(run(msg), /offline/);
  assert.deepEqual(calls.checked, []);
});

test('pick price: opens the picker for any product; tracking a page again repairs a lost price', async () => {
  const pages = { tab1: { url: 'https://shop.nl/p/1', read: page(9) } };
  const { run, store, calls } = setup(pages);
  const { product: { id } } = await run({ cmd: 'trackTab', tabId: 1 });
  await run({ cmd: 'pickPrice', productId: id });
  assert.deepEqual(calls.picker, [id]);
  await assert.rejects(run({ cmd: 'pickPrice', productId: 99 }), /no longer in your list/);

  pages.tab1.read = page(null);
  await saveRead(store, id, page(null));
  assert.equal((await run({ cmd: 'trackTab', tabId: 1 })).picking, true);
  pages.tab1.read = page(null, { blocked: true }); // a check page: nothing to click there
  assert.equal((await run({ cmd: 'trackTab', tabId: 1 })).picking, false);
});

test('picking a price: a repair keeps the history, a correction starts it again; neither counts on the icon', async () => {
  const { run, store } = setup({ 'https://shop.nl/p/1': page(20) });
  const { id } = await run({ cmd: 'add', url: 'https://shop.nl/p/1' });
  await savePick(store, id, '#price', page(15), false);
  let db = await store.read();
  assert.deepEqual([db.products[0].price, db.products[0].startPrice, db.products[0].selector, db.unseen.length], [15, 20, '#price', 0]);
  assert.equal((await store.history(id)).length, 2);

  await savePick(store, id, '#other', page(80), true);
  db = await store.read();
  assert.deepEqual([db.products[0].price, db.products[0].startPrice, db.products[0].lowestPrice, db.products[0].previousPrice], [80, 80, 80, null]);
  assert.deepEqual((await store.history(id)).map((r) => r.price), [80]);
});

test('trackTab: a page the shop swapped without loading it is read afresh', async () => {
  const { run } = setup({ tab1: { url: 'https://shop.nl/p/b', read: page(null, { stale: true, title: null }) }, 'https://shop.nl/p/b': page(200, { title: 'B' }) });
  const { product } = await run({ cmd: 'trackTab', tabId: 1 });
  assert.deepEqual([product.title, product.price], ['B', 200]);
});

test('another currency is not a price drop; picking continues in it', async () => {
  const { run, store } = setup({ 'https://shop.nl/p/1': page(50) });
  const { id } = await run({ cmd: 'add', url: 'https://shop.nl/p/1' });
  await saveRead(store, id, page(45, { currency: 'USD' }));
  let db = await store.read();
  assert.deepEqual([db.products[0].price, db.products[0].currency, db.unseen.length], [50, 'EUR', 0]);
  assert.match(db.products[0].error, /USD instead of EUR/);
  await savePick(store, id, '#p', page(45, { currency: 'USD' }), true);
  db = await store.read();
  assert.deepEqual([db.products[0].price, db.products[0].currency, db.products[0].error], [45, 'USD', null]);
});

test('sold out without a price is not a problem; a 0 saved by an older version heals', async () => {
  const { run, store } = setup({ 'https://shop.nl/p/1': page(50) });
  const { id } = await run({ cmd: 'add', url: 'https://shop.nl/p/1' });
  await saveRead(store, id, page(null, { availability: 'Out of stock' }));
  let p = (await store.read()).products[0];
  assert.deepEqual([p.price, p.error, p.availability], [50, null, 'Out of stock']);
  await store.update(({ db }) => { Object.assign(db.products[0], { price: 0, lowestPrice: 0 }); });
  await saveRead(store, id, page(50));
  p = (await store.read()).products[0];
  assert.deepEqual([p.price, p.lowestPrice, p.startPrice, p.previousPrice], [50, 50, 50, null]);
});

test('schedule: long lists keep the chosen interval; a page that is gone is tried once a day', () => {
  const MIN = 60_000;
  const start = Date.parse('2026-12-01T12:00:00Z');
  const products = Array.from({ length: 200 }, (_, id) => ({ id, checkedAt: null, times: [] }));
  for (let alarm = 0; alarm < 7 * 24 * 60; alarm += 180) {
    let t = start + alarm * MIN;
    for (const p of dueProducts(products, 180, t)) { t += 3500; p.checkedAt = new Date(t).toISOString(); p.times.push(t); }
  }
  assert.ok(products.every((p) => p.times.length === 56)); // 7 days, 8 times a day
  const now = Date.now(), gone = (hours) => [{ checkedAt: new Date(now - hours * 60 * MIN).toISOString(), error: GONE_ERROR }];
  assert.equal(dueProducts(gone(12), 180, now).length, 0);
  assert.equal(dueProducts(gone(24), 180, now).length, 1);
});

test('one product, two addresses: a link that sends you on never adds it twice', async () => {
  const landed = (url) => page(9, { finalUrl: url });
  const { run, store } = setup({
    'https://shop.nl/short': landed('https://shop.nl/p/1?utm_source=x'), 'https://shop.nl/old': landed('https://shop.nl/p/1'),
    tab1: { url: 'https://shop.nl/p/1', read: page(9) },
  });
  const { id } = await run({ cmd: 'add', url: 'https://shop.nl/short' });
  assert.equal((await run({ cmd: 'trackTab', tabId: 1 })).existed, true);
  await assert.rejects(run({ cmd: 'add', url: 'https://shop.nl/old' }), /already tracking/);
  assert.equal((await store.read()).products.length, 1);
  await saveRead(store, id, page(null, { finalUrl: 'https://shop.nl/' })); // the product is gone, the shop shows its home page
  assert.equal((await store.read()).products[0].finalUrl, 'https://shop.nl/p/1?utm_source=x');
});

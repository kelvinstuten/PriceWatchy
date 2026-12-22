// Storage: data and backups from extension 0.3 are converted; sync storage written by 0.3 stays in step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importBackup } from '../core/products.js';
import { createStore } from '../core/store.js';
import { memoryKv } from './memory-kv.js';
import { buildSyncItems } from '../core/sync.js';

// What extension 0.3 stored (the website's database field names)
const OLD_PRODUCT = {
  id: 1, url: 'https://shop.nl/p/1', final_url: null, shop: 'shop.nl', title: 'Kettle', image: null, description: null, brand: 'Brew', sku: null,
  currency: 'EUR', price: 18, original_price: 25, availability: 'In stock', initial_price: 20, lowest_price: 18, highest_price: 20, prev_price: 20,
  last_change_at: '2026-11-30T10:00:00.000Z', last_checked_at: '2026-11-30T10:00:00.000Z', last_error: null, source: 'json-ld',
  created_at: '2026-11-29T10:00:00.000Z', target_price: 15, notify_enabled: 1, list_ids: [1], selector: '#price',
};
const OLD_DB = {
  version: 1, nextId: 2, nextListId: 2, products: [OLD_PRODUCT], lists: [{ id: 1, name: 'Kitchen', created_at: '2026-11-29T10:00:00.000Z', uid: 'abc' }],
  unseen: [1], settings: { interval: 360, ntfyUrl: null, lastBackupAt: null, sync: true, syncError: null, lastSyncAt: null }, lastPollAt: '2026-11-30T10:00:00.000Z',
  syncSeen: null,
};
const OLD_HISTORY = [{ at: '2026-11-29T10:00:00.000Z', price: 20, original_price: null, availability: 'In stock' }, { at: '2026-11-30T10:00:00.000Z', price: 18, original_price: 25, availability: 'In stock' }];

function expectConverted(db, history, unseen = [1], settings = { interval: 360, sync: true, syncError: null, lastSyncAt: null, lastBackupAt: null, welcomeClosed: false, backupReminderClosedAt: null }) {
  const p = db.products[0];
  assert.equal(db.version, 2);
  assert.deepEqual(
    { price: p.price, originalPrice: p.originalPrice, startPrice: p.startPrice, previousPrice: p.previousPrice, targetPrice: p.targetPrice, notify: p.notify, listIds: p.listIds, selector: p.selector, addedAt: p.addedAt, checkedAt: p.checkedAt },
    { price: 18, originalPrice: 25, startPrice: 20, previousPrice: 20, targetPrice: 15, notify: true, listIds: [1], selector: '#price', addedAt: OLD_PRODUCT.created_at, checkedAt: OLD_PRODUCT.last_checked_at },
  );
  assert.equal('highest_price' in p || 'source' in p || 'notify_enabled' in p, false);
  assert.deepEqual(db.lists, [{ id: 1, name: 'Kitchen', uid: 'abc' }]);
  assert.deepEqual(db.settings, settings);
  assert.deepEqual(db.unseen, unseen);
  assert.equal(db.lastCheckAt, OLD_DB.lastPollAt);
  assert.equal(db.syncSeen, null);
  assert.deepEqual(history[1], { at: OLD_HISTORY[1].at, price: 18, originalPrice: 25, availability: 'In stock' });
}

test('data stored by extension 0.3 is converted once, on first use', async () => {
  const kv = memoryKv({ db: OLD_DB, 'h:1': OLD_HISTORY });
  const store = createStore(kv);
  expectConverted(await store.read(), await store.history(1));
  assert.equal((await kv.get('db')).db.version, 2); // written back
  expectConverted(await createStore(kv).read(), await createStore(kv).history(1)); // and stays converted
});

test('a backup file from extension 0.3 can be restored', async () => {
  const store = createStore(memoryKv());
  const count = await importBackup(store, { format: 'pricewatchy-backup', version: 1, exportedAt: '2026-11-30T12:00:00.000Z', db: OLD_DB, histories: { 1: OLD_HISTORY } });
  assert.equal(count, 1);
  // From a backup: the interval comes along; this browser keeps its own sync setting; "last backup" is the file's date;
  // the icon count starts at zero
  expectConverted(await store.read(), await store.history(1), [], { interval: 360, sync: false, syncError: null, lastSyncAt: null, lastBackupAt: '2026-11-30T12:00:00.000Z', welcomeClosed: false, backupReminderClosedAt: null });
});

test('sync items are the same as 0.3 wrote, so browsers already syncing stay in step', async () => {
  const store = createStore(memoryKv({ db: OLD_DB, 'h:1': OLD_HISTORY }));
  const items = buildSyncItems(await store.read());
  // What 0.3 pushed for this product (its buildSyncItems)
  assert.deepEqual(items['p:' + Object.keys(items).find((k) => k.startsWith('p:')).slice(2)], {
    u: 'https://shop.nl/p/1', t: 'Kettle', i: null, c: 'EUR', tp: 15, n: 1, l: ['abc'], s: '#price', a: OLD_PRODUCT.created_at,
  });
  assert.deepEqual(items.meta, { v: 1, lists: [{ u: 'abc', n: 'Kitchen' }] });
});

test('a crafted or broken backup is refused; id counters never fall behind', async () => {
  const good = { format: 'pricewatchy-backup', version: 2, exportedAt: 'x', histories: {}, db: { nextId: 1, nextListId: 1, lists: [{ id: 3, name: 'A' }], products: [{ id: 7, url: 'https://shop.nl/p', listIds: [3], price: 5, targetPrice: null, addedAt: '2026-12-01T10:00:00.000Z' }] } };
  const store = createStore(memoryKv());
  for (const bad of [
    { ...good, db: { ...good.db, lists: [{ id: '"><img src=x onerror=alert(1)>', name: 'A' }] } },
    { ...good, db: { ...good.db, products: [{ ...good.db.products[0], targetPrice: 'cheap' }] } },
    { ...good, db: { ...good.db, products: [good.db.products[0], good.db.products[0]] } },
    { ...good, db: { ...good.db, products: [{ ...good.db.products[0], url: 'javascript:alert(1)' }] } },
    { ...good, db: { ...good.db, lists: { length: '<b>text</b>' } } },
    { ...good, db: { ...good.db, products: [{ ...good.db.products[0], title: { a: 1 } }] } },
    { ...good, db: { ...good.db, products: [{ ...good.db.products[0], addedAt: 'yesterday' }] } },
    { ...good, histories: { 7: [null] } },
    { ...good, histories: { 7: [{ at: '2026-12-01T10:00:00.000Z', price: 'cheap' }] } },
  ]) await assert.rejects(importBackup(store, bad), /isn't a PriceWatchy backup/);
  await importBackup(store, good);
  const db = await store.read();
  assert.equal(db.nextId, 8);
  assert.equal(db.nextListId, 4);
});

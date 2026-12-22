// Two browsers syncing through one shared sync storage, with the same steps as background/sync.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addProduct, createList, deleteProduct, renameList, setInList, setNotify } from '../core/products.js';
import { createStore } from '../core/store.js';
import { memoryKv } from './memory-kv.js';
import { buildSyncItems, diffSync, ensureUids, isNewerSync, markSynced, mergeSync, syncKey } from '../core/sync.js';

const page = { title: 'Kettle', price: 20, currency: 'EUR', originalPrice: null, availability: 'In stock', image: null, isProduct: true, blocked: false };
const browser = () => createStore(memoryKv());
const add = (store, url) => addProduct(store, { url, read: async () => page });
const urls = async (store) => (await store.read()).products.map((p) => p.url).sort();

/** background/sync.js syncNow(), with a plain object as sync storage. push: false simulates a failed push. */
async function syncNow(store, cloud, { push = true } = {}) {
  const merged = await store.update(({ db, dropHistory }) => {
    const res = mergeSync(db, cloud);
    for (const id of res.removed) dropHistory(id);
    ensureUids(db);
    return res;
  });
  if (!push) return merged;
  const pushed = buildSyncItems(await store.read());
  const { set, remove } = diffSync(cloud, pushed);
  Object.assign(cloud, set);
  for (const k of remove) delete cloud[k];
  await store.update(({ db }) => { markSynced(db, pushed); });
  return merged;
}

test('syncKey is stable and differs per URL', () => {
  assert.equal(syncKey('https://a.nl/p/1'), syncKey('https://a.nl/p/1'));
  assert.notEqual(syncKey('https://a.nl/p/1'), syncKey('https://a.nl/p/2'));
});

test('products, lists and bell settings travel; prices stay per browser; deletes and renames travel', async () => {
  const cloud = {};
  const a = browser(), b = browser();
  const p1 = await add(a, 'https://shop.nl/p/1');
  await add(a, 'https://shop.nl/p/2');
  const list = await createList(a, 'Kitchen');
  await setInList(a, list.id, p1.id, true);
  await setNotify(a, p1.id, { targetPrice: 15, notify: false });
  await syncNow(a, cloud);

  await add(b, 'https://shop.nl/p/9');
  assert.equal((await syncNow(b, cloud)).added.length, 2);
  assert.deepEqual(await urls(b), ['https://shop.nl/p/1', 'https://shop.nl/p/2', 'https://shop.nl/p/9']);
  const onB = (await b.read()).products.find((p) => p.url === 'https://shop.nl/p/1');
  assert.equal(onB.targetPrice, 15);
  assert.equal(onB.notify, false);
  assert.equal(onB.price, null); // b checks the price itself
  const bList = (await b.read()).lists[0];
  assert.equal(bList.name, 'Kitchen');
  assert.deepEqual(onB.listIds, [bList.id]);

  await syncNow(a, cloud);
  assert.equal((await a.read()).products.length, 3);

  await deleteProduct(b, onB.id);
  await syncNow(b, cloud);
  await renameList(a, list.id, 'Keuken');
  await syncNow(a, cloud);
  assert.deepEqual(await urls(a), ['https://shop.nl/p/2', 'https://shop.nl/p/9']);
  assert.deepEqual(await a.history(p1.id), []);
  await syncNow(b, cloud);
  assert.equal((await b.read()).lists[0].name, 'Keuken');

  assert.equal(diffSync(cloud, buildSyncItems(await a.read())).empty, true);
  assert.equal(diffSync(cloud, buildSyncItems(await b.read())).empty, true);
});

test('a local edit is not undone by older data in sync; a remote edit comes through', async () => {
  const cloud = {};
  const a = browser(), b = browser();
  const p = await add(a, 'https://shop.nl/p/1');
  await syncNow(a, cloud);
  await syncNow(b, cloud);
  const bId = (await b.read()).products[0].id;
  await setNotify(a, p.id, { targetPrice: 9 }); // not pushed yet
  await setNotify(b, bId, { notify: false });
  await syncNow(b, cloud);
  await syncNow(a, cloud);
  const onA = (await a.read()).products[0];
  assert.equal(onA.targetPrice, 9);
  assert.equal(onA.notify, false);
  await syncNow(b, cloud);
  assert.equal((await b.read()).products[0].targetPrice, 9);
});

test('a price check alone changes nothing in sync', async () => {
  const cloud = {};
  const a = browser();
  await add(a, 'https://shop.nl/p/1');
  await syncNow(a, cloud);
  await a.update(({ db }) => { db.products[0].price = 12; db.products[0].checkedAt = new Date().toISOString(); });
  assert.equal(diffSync(cloud, buildSyncItems(await a.read())).empty, true);
});

test('a failed push (sync limit) never makes a later sync delete products', async () => {
  const cloud = {};
  const a = browser();
  await add(a, 'https://shop.nl/p/1');
  await syncNow(a, cloud);
  await add(a, 'https://shop.nl/p/2');
  await syncNow(a, cloud, { push: false });
  await syncNow(a, cloud);
  assert.deepEqual(await urls(a), ['https://shop.nl/p/1', 'https://shop.nl/p/2']);
  assert.equal(Object.keys(cloud).filter((k) => k.startsWith('p:')).length, 2);
});

test('bad or foreign data in sync storage is ignored', () => {
  const db = { nextId: 1, nextListId: 1, products: [], lists: [] };
  assert.equal(mergeSync(db, { meta: { v: 99 } }).changed, false);
  const r = mergeSync(db, { meta: { v: 1, lists: [null, { u: 1 }] }, 'p:x': { u: 'javascript:alert(1)' }, 'p:y': null });
  assert.equal(db.products.length + db.lists.length, 0);
  assert.equal(r.changed, false);
});

test('with sync on, restoring an older backup wins: added products leave sync, deleted ones come back', async () => {
  const cloud = {};
  const a = browser(), b = browser();
  await add(a, 'https://shop.nl/p/1');
  const two = await add(a, 'https://shop.nl/p/2');
  await syncNow(a, cloud);
  const backup = await a.exportAll();

  await deleteProduct(a, two.id);
  await add(a, 'https://shop.nl/p/3');
  await syncNow(a, cloud);
  await syncNow(b, cloud);
  assert.deepEqual(await urls(b), ['https://shop.nl/p/1', 'https://shop.nl/p/3']);

  await a.importAll(structuredClone(backup)); // restore the old version, keeping a's own sync bookkeeping
  await syncNow(a, cloud);
  assert.deepEqual(await urls(a), ['https://shop.nl/p/1', 'https://shop.nl/p/2']); // not undone by sync
  await syncNow(b, cloud);
  assert.deepEqual(await urls(b), ['https://shop.nl/p/1', 'https://shop.nl/p/2']); // the other browser follows
});

test('sync data from a newer version is recognised, so it is left alone', () => {
  assert.equal(isNewerSync({ meta: { v: 2, lists: [] } }), true);
  assert.equal(isNewerSync({ meta: { v: 1, lists: [] } }), false);
  assert.equal(isNewerSync({}), false);
});

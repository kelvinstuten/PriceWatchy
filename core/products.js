// Every change to the user's data. Called by the background worker (the only writer) and by the tests.
import { GONE_ERROR, INTERVALS, MAX_PRODUCTS, applyRead, cleanUrl, firstHistory, isNews, isPageOf, listName, newProduct } from './model.js';
import { isBackup } from './store.js';

/** An error with a message meant for the user. */
export class UserError extends Error {}
const fail = (message) => { throw new UserError(message); };

const findProduct = (db, id) => db.products.find((p) => p.id === id) ?? fail('This product is no longer in your list.');
const findList = (db, id) => db.lists.find((l) => l.id === id) ?? fail('This list no longer exists.');

/**
 * Adds a product. read(url) reads the page (content/extract.js). allowWithoutPrice: the user is on the page and can
 * point at the price. With listId, an already tracked product is added to that list instead.
 * Returns the product, plus addedToList: true in that last case.
 */
export async function addProduct(store, { url, listId = null, read, allowWithoutPrice = false }) {
  const target = cleanUrl(url) ?? fail('Please enter a valid http(s) URL.');
  const db = await store.read();
  if (listId !== null) findList(db, listId);
  const alreadyTracked = async (existing) => {
    if (listId === null) fail('You are already tracking this product.');
    await setInList(store, listId, existing.id, true);
    return { ...existing, addedToList: true };
  };
  const existing = db.products.find((p) => isPageOf(p, target));
  if (existing) return alreadyTracked(existing);
  if (db.products.length >= MAX_PRODUCTS) fail(`You can track up to ${MAX_PRODUCTS} products.`);

  const r = await read(target);
  if (r.blocked) fail(`${new URL(target).hostname.replace(/^www\./, '')} showed a check page instead of the product. Open it once yourself, then try again.`);
  if (r.price === null && !r.isProduct && !allowWithoutPrice) fail('No product with a price found on this page. Is it a product page (not a category or search page)?');
  const final = cleanUrl(r.finalUrl); // a short or old link may lead to a product you already track
  const same = final && (await store.read()).products.find((p) => isPageOf(p, final));
  if (same) return alreadyTracked(same);

  return store.update(({ db, setHistory }) => {
    if (db.products.some((p) => p.url === target)) fail('You are already tracking this product.');
    const p = newProduct(db.nextId++, target, r, Date.now());
    if (listId !== null && db.lists.some((l) => l.id === listId)) p.listIds.push(listId); // the list may be gone by now
    db.products.unshift(p);
    setHistory(p.id, firstHistory(p));
    return p;
  });
}

/** Stores a page read from a check. A change that counts (see isNews) is added to the number on the toolbar icon. */
export function saveRead(store, id, r, now = Date.now()) {
  if (r.blocked) return saveError(store, id, 'The shop showed a check page instead of the product. Open it once yourself; the next check usually works.', now);
  if (r.gone && r.price === null) return saveError(store, id, GONE_ERROR, now);
  return store.update(async ({ db, history, setHistory }) => {
    const i = db.products.findIndex((p) => p.id === id);
    if (i === -1) return; // deleted while it was being checked
    const rows = await history(id);
    const { product, row, changed } = applyRead(db.products[i], rows.at(-1), r, now);
    if (changed && isNews(db.products[i], product) && !db.unseen.includes(id)) db.unseen.push(id);
    db.products[i] = product;
    if (row) setHistory(id, [...rows, row].slice(-1000));
  });
}

/**
 * Stores the price spot the user clicked, with the page read from there. startOver: the earlier prices came from the
 * wrong spot (or are in another currency), so the history begins again. The user is looking at it: no number on the icon.
 */
export function savePick(store, id, selector, r, startOver, now = Date.now()) {
  return store.update(async ({ db, history, setHistory }) => {
    const i = db.products.findIndex((p) => p.id === id);
    if (i === -1) return;
    const blank = startOver ? { price: null, startPrice: null, lowestPrice: null, previousPrice: null, changedAt: null } : {};
    const rows = startOver ? [] : await history(id);
    const { product, row } = applyRead({ ...db.products[i], ...blank, selector }, rows.at(-1), r, now);
    db.products[i] = product;
    db.unseen = db.unseen.filter((x) => x !== id);
    if (row) setHistory(id, [...rows, row].slice(-1000));
  });
}

export function saveError(store, id, message, now = Date.now()) {
  return store.update(({ db }) => {
    const p = db.products.find((x) => x.id === id);
    if (p) Object.assign(p, { checkedAt: new Date(now).toISOString(), error: message });
  });
}

/** The bell and target price of a product. targetPrice: a number above 0, or null for none. */
export function setNotify(store, id, { notify, targetPrice }) {
  if (notify !== undefined && typeof notify !== 'boolean') fail('Pick Every drop, Target or Off.');
  if (targetPrice !== undefined && targetPrice !== null && !(Number.isFinite(targetPrice) && targetPrice > 0)) fail('Enter a target price above 0, e.g. 44.99');
  return store.update(({ db }) => {
    const p = findProduct(db, id);
    if (notify !== undefined) p.notify = notify;
    if (targetPrice !== undefined) p.targetPrice = targetPrice === null ? null : Math.round(targetPrice * 100) / 100;
  });
}

export function deleteProduct(store, id) {
  return store.update(({ db, dropHistory }) => {
    findProduct(db, id);
    db.products = db.products.filter((p) => p.id !== id);
    db.unseen = db.unseen.filter((x) => x !== id);
    dropHistory(id);
  });
}

export function createList(store, name) {
  const clean = listName(name) ?? fail('Give the list a name (max 60 characters).');
  return store.update(({ db }) => {
    const list = { id: db.nextListId++, name: clean };
    db.lists.push(list);
    return list;
  });
}

export function renameList(store, id, name) {
  const clean = listName(name) ?? fail('Give the list a name (max 60 characters).');
  return store.update(({ db }) => { findList(db, id).name = clean; });
}

/** Deletes a list; its products stay tracked. */
export function deleteList(store, id) {
  return store.update(({ db }) => {
    findList(db, id);
    db.lists = db.lists.filter((l) => l.id !== id);
    for (const p of db.products) p.listIds = p.listIds.filter((x) => x !== id);
  });
}

export function setInList(store, listId, productId, inList) {
  return store.update(({ db }) => {
    findList(db, listId);
    const p = findProduct(db, productId);
    p.listIds = p.listIds.filter((x) => x !== listId);
    if (inList) p.listIds.push(listId);
  });
}

/** Lets every product try a check without a window again (see readPage). Returns how many needed one. */
export function retryWithoutTab(store) {
  return store.update(({ db }) => {
    const reset = db.products.filter((p) => p.needsTab);
    for (const p of reset) Object.assign(p, { needsTab: false, triedWithoutTabAt: null });
    return reset.length;
  });
}

/** The number on the toolbar icon is cleared once the popup or the app is open. */
export async function markSeen(store) {
  if ((await store.read()).unseen.length) await store.update(({ db }) => { db.unseen = []; });
}

export function setSettings(store, { interval, sync }) {
  if (interval !== undefined && !INTERVALS.includes(interval)) fail('Pick one of the listed intervals.');
  if (sync !== undefined && typeof sync !== 'boolean') fail('Sync must be on or off.');
  return store.update(({ db }) => {
    if (interval !== undefined) db.settings.interval = interval;
    if (sync !== undefined) Object.assign(db.settings, { sync, syncError: null });
    return db.settings;
  });
}

/** The yellow messages: 'welcome' (new device) closes for good, 'backup' (reminder) comes back after 30 days. */
export function closeMessage(store, which) {
  if (which !== 'welcome' && which !== 'backup') fail('Unknown message.');
  return store.update(({ db }) => {
    if (which === 'welcome') db.settings.welcomeClosed = true;
    else db.settings.backupReminderClosedAt = new Date().toISOString();
  });
}

export async function exportBackup(store) {
  const backup = await store.exportAll();
  await store.update(({ db }) => { db.settings.lastBackupAt = backup.exportedAt; });
  return backup;
}

/** Replaces everything with a backup file's contents. Returns the number of products. */
export async function importBackup(store, backup) {
  if (!isBackup(backup)) fail("That file isn't a PriceWatchy backup.");
  await store.importAll(backup);
  return backup.db.products.length;
}

// Storage on top of a key-value area with the chrome.storage API (get / set / remove).
// "db" holds products, lists and settings; each product's price history is its own key ("h:<id>"),
// so a price check rewrites one small history instead of everything.
// Only the background worker writes; the pages read (and get chrome.storage.onChanged when something changes).
import { INTERVALS } from './model.js';

const VERSION = 2;
const DEFAULT_SETTINGS = { interval: 180, sync: false, syncError: null, lastSyncAt: null, lastBackupAt: null, welcomeClosed: false, backupReminderClosedAt: null };
const emptyDb = () => ({ version: VERSION, nextId: 1, nextListId: 1, products: [], lists: [], unseen: [], settings: { ...DEFAULT_SETTINGS }, lastCheckAt: null, syncSeen: null });
const historyKey = (id) => `h:${id}`;

export function createStore(kv) {
  let queue = Promise.resolve();
  let upgraded = null;

  /** Data saved by extension 0.3 (version 1) is converted once, before anything else reads it. */
  function upgrade() {
    upgraded ??= (async () => {
      const { db } = await kv.get('db');
      if (!db || db.version !== 1) return;
      const keys = db.products.map((p) => historyKey(p.id));
      const old = await kv.get(keys);
      const histories = Object.fromEntries(db.products.map((p) => [p.id, old[historyKey(p.id)] ?? []]));
      const next = fromVersion1({ db, histories });
      await kv.set({ db: next.db, ...Object.fromEntries(Object.entries(next.histories).map(([id, rows]) => [historyKey(id), rows])) });
    })();
    return upgraded;
  }

  async function read() {
    await upgrade();
    const { db } = await kv.get('db');
    return db ? { ...emptyDb(), ...db, settings: { ...DEFAULT_SETTINGS, ...db.settings } } : emptyDb();
  }

  async function history(id) {
    await upgrade();
    return (await kv.get(historyKey(id)))[historyKey(id)] ?? [];
  }

  /**
   * Serialized read-modify-write. fn(tx) changes tx.db and may call tx.setHistory / tx.dropHistory;
   * everything is written together afterwards. Returns what fn returns; if fn throws, nothing is written.
   */
  function update(fn) {
    const run = queue.then(async () => {
      const db = await read();
      const writes = {}, removes = new Set(); // the last call for a key wins
      const tx = {
        db,
        history: (id) => (historyKey(id) in writes ? writes[historyKey(id)] : removes.has(historyKey(id)) ? [] : history(id)),
        setHistory: (id, rows) => { writes[historyKey(id)] = rows; removes.delete(historyKey(id)); },
        dropHistory: (id) => { removes.add(historyKey(id)); delete writes[historyKey(id)]; },
      };
      const result = await fn(tx);
      await kv.set({ db, ...writes });
      if (removes.size) await kv.remove([...removes]);
      return result;
    });
    queue = run.catch(() => {}); // a failed update must not block the next one
    return run;
  }

  async function exportAll() {
    const db = await read();
    const histories = {};
    for (const p of db.products) histories[p.id] = await history(p.id);
    return { format: 'pricewatchy-backup', version: VERSION, exportedAt: new Date().toISOString(), db, histories };
  }

  /**
   * Replaces the products, lists and price history with a backup's (checked with isBackup first). This browser keeps
   * its own settings (sync, closed messages, sync bookkeeping); only the check interval comes from the backup.
   * "Last backup" becomes the file's date: you have that backup, so no reminder right after restoring it.
   */
  function importAll(backup) {
    const { db: next, histories } = backup.version === 1 ? fromVersion1(backup) : backup;
    return update(({ db, setHistory, dropHistory }) => {
      for (const p of db.products) dropHistory(p.id);
      const { settings: own, syncSeen } = db;
      const interval = INTERVALS.includes(next.settings?.interval) ? next.settings.interval : own.interval;
      const lastBackupAt = Number.isNaN(Date.parse(backup.exportedAt)) ? new Date().toISOString() : backup.exportedAt;
      Object.assign(db, emptyDb(), {
        products: next.products, lists: next.lists, lastCheckAt: next.lastCheckAt ?? null,
        settings: { ...DEFAULT_SETTINGS, ...own, interval, lastBackupAt },
        syncSeen, // this browser's sync bookkeeping: so sync treats the restore as changes made here
      });
      // New ids always come after the ones in the backup
      db.nextId = Math.max(Number(next.nextId) || 1, ...db.products.map((p) => p.id + 1));
      db.nextListId = Math.max(Number(next.nextListId) || 1, ...db.lists.map((l) => l.id + 1));
      for (const p of db.products) setHistory(p.id, Array.isArray(histories[p.id]) ? histories[p.id] : []);
    });
  }

  return { read, history, update, exportAll, importAll };
}

/** Is this a backup file this extension can restore? Checks every field the pages rely on. */
export function isBackup(b) {
  if (b?.format !== 'pricewatchy-backup' || ![1, VERSION].includes(b.version) || !b.db || b.histories === null || typeof b.histories !== 'object') return false;
  const { products, lists } = b.db;
  const orNull = (ok) => (v) => v === null || v === undefined || ok(v);
  const priceOrNull = orNull(Number.isFinite), textOrNull = orNull((v) => typeof v === 'string');
  const isDate = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v)), dateOrNull = orNull(isDate);
  const isRow = (r) => !!r && isDate(r.at) && [r.price, r.originalPrice ?? r.original_price].every(priceOrNull) && textOrNull(r.availability);
  const uniqueIds = (items) => Array.isArray(items) && items.every((x) => Number.isInteger(x?.id)) && new Set(items.map((x) => x.id)).size === items.length;
  return uniqueIds(products) && uniqueIds(lists)
    && lists.every((l) => typeof l.name === 'string')
    && products.every((p) => typeof p.url === 'string' && /^https?:\/\//.test(p.url) && Array.isArray(p.listIds ?? p.list_ids)
      && (p.listIds ?? p.list_ids).every(Number.isInteger)
      && [p.price, p.targetPrice ?? p.target_price, p.startPrice ?? p.initial_price, p.lowestPrice ?? p.lowest_price, p.previousPrice ?? p.prev_price, p.originalPrice ?? p.original_price].every(priceOrNull)
      && [p.shop, p.title, p.image, p.description, p.brand, p.sku, p.currency, p.availability, p.selector, p.finalUrl ?? p.final_url, p.error ?? p.last_error].every(textOrNull)
      && isDate(p.addedAt ?? p.created_at) && [p.checkedAt ?? p.last_checked_at, p.changedAt ?? p.last_change_at].every(dateOrNull)
      && orNull((rows) => Array.isArray(rows) && rows.every(isRow))(b.histories?.[p.id]));
}

/** Extension 0.3 stored products with the website's database field names; this converts them (data and backups). */
function fromVersion1({ db, histories }) {
  const products = db.products.map((p) => ({
    id: p.id, url: p.url, finalUrl: p.final_url ?? null, shop: p.shop, title: p.title ?? null, image: p.image ?? null,
    description: p.description ?? null, brand: p.brand ?? null, sku: p.sku ?? null, currency: p.currency ?? null,
    price: p.price ?? null, originalPrice: p.original_price ?? null, availability: p.availability ?? null,
    startPrice: p.initial_price ?? null, lowestPrice: p.lowest_price ?? null, previousPrice: p.prev_price ?? null,
    addedAt: p.created_at, checkedAt: p.last_checked_at ?? null, changedAt: p.last_change_at ?? null, error: p.last_error ?? null,
    targetPrice: p.target_price ?? null, notify: !!p.notify_enabled, listIds: p.list_ids ?? [], selector: p.selector ?? null, needsTab: false, triedWithoutTabAt: null,
  }));
  const rows = (list) => (Array.isArray(list) ? list : []).map((r) => ({ at: r.at, price: r.price, originalPrice: r.original_price ?? null, availability: r.availability ?? null }));
  const { interval, sync, syncError, lastSyncAt, lastBackupAt } = { ...DEFAULT_SETTINGS, ...db.settings };
  return {
    db: {
      version: VERSION, nextId: db.nextId ?? 1, nextListId: db.nextListId ?? 1, products,
      lists: (db.lists ?? []).map((l) => ({ id: l.id, name: l.name, ...(l.uid ? { uid: l.uid } : {}) })),
      unseen: db.unseen ?? [], settings: { interval, sync, syncError, lastSyncAt, lastBackupAt }, lastCheckAt: db.lastPollAt ?? null, syncSeen: db.syncSeen ?? null,
    },
    histories: Object.fromEntries(products.map((p) => [p.id, rows(histories?.[p.id])])),
  };
}

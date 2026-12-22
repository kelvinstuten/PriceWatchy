// Rules for the optional sync between browsers, through the browser's own extension sync (chrome.storage.sync:
// the same browser signed in to the same account, e.g. Chrome ↔ Chrome). No server involved.
//
// Synced: which products you track, lists, target prices, bell settings and picked price spots.
// Not synced: prices and history. Each browser checks prices itself; that keeps sync small (the browser allows
// about 100 KB) and avoids its write limits.
//
// Pure functions. background/sync.js reads and writes chrome.storage.sync with them.
import { cleanUrl, newProduct } from './model.js';

const SYNC_VERSION = 1;

/** Written by a newer PriceWatchy in another browser: this one can't read it, so it must not overwrite it either. */
export const isNewerSync = (items) => items.meta?.v > SYNC_VERSION;

/** Short stable key per product URL (FNV-1a hash), so each product is its own sync item. */
export function syncKey(url) {
  let h = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) { h ^= url.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `p:${h.toString(36)}${url.length.toString(36)}`;
}

/** Lists need an id that is the same in every browser. */
export function ensureUids(db) {
  for (const l of db.lists) l.uid ??= crypto.randomUUID().slice(0, 12);
}

/** This browser's data as sync items: { meta, 'p:…': product }. Short keys keep it small. */
export function buildSyncItems(db) {
  const uidOf = new Map(db.lists.map((l) => [l.id, l.uid]));
  const items = { meta: { v: SYNC_VERSION, lists: db.lists.map((l) => ({ u: l.uid, n: l.name })) } };
  for (const p of db.products) {
    items[syncKey(p.url)] = {
      u: p.url, t: p.title ? p.title.slice(0, 160) : null, i: p.image && p.image.length <= 300 ? p.image : null, c: p.currency,
      tp: p.targetPrice, n: p.notify ? 1 : 0, l: p.listIds.map((id) => uidOf.get(id)).filter(Boolean), s: p.selector, a: p.addedAt,
    };
  }
  return items;
}

/** The writes that make `current` (sync storage now) equal `wanted`. */
export function diffSync(current, wanted) {
  const set = {}, remove = [];
  for (const [k, v] of Object.entries(wanted)) if (JSON.stringify(current[k]) !== JSON.stringify(v)) set[k] = v;
  for (const k of Object.keys(current)) if (k.startsWith('p:') && !(k in wanted)) remove.push(k);
  return { set, remove, empty: !Object.keys(set).length && !remove.length };
}

/**
 * Remembers what this browser pushed (call after a successful push, with the pushed items). The next merge compares
 * three versions — sync now, this snapshot, local — and only takes over what changed in sync since the snapshot.
 * So edits made here that weren't pushed yet are kept, and deletes on either side are told apart.
 * Returns false if nothing changed (then there's nothing to save).
 */
export function markSynced(db, pushed) {
  const seen = {
    items: Object.fromEntries(Object.entries(pushed).filter(([k]) => k.startsWith('p:')).map(([k, v]) => [k, JSON.stringify(v)])),
    lists: Object.fromEntries(pushed.meta.lists.map((l) => [l.u, l.n])),
  };
  if (JSON.stringify(seen) === JSON.stringify(db.syncSeen)) return false;
  db.syncSeen = seen;
  return true;
}

/** Brings other browsers' changes into the local db. Returns { changed, added: [ids], removed: [ids] }. */
export function mergeSync(db, items, now = Date.now()) {
  const res = { changed: false, added: [], removed: [] };
  if (items.meta?.v !== SYNC_VERSION) return res;
  const seenItems = db.syncSeen?.items ?? {}, seenLists = db.syncSeen?.lists ?? {};

  // Lists
  const remoteLists = Array.isArray(items.meta.lists) ? items.meta.lists.filter((l) => typeof l?.u === 'string' && typeof l.n === 'string') : [];
  const remoteUids = new Set(remoteLists.map((l) => l.u));
  for (const rl of remoteLists) {
    const name = rl.n.slice(0, 60);
    const local = db.lists.find((l) => l.uid === rl.u);
    if (!local) {
      if (rl.u in seenLists) continue; // deleted here: the push removes it from sync
      db.lists.push({ id: db.nextListId++, uid: rl.u, name });
      res.changed = true;
    } else if (local.name !== name && seenLists[rl.u] !== rl.n) { // renamed elsewhere
      local.name = name;
      res.changed = true;
    }
  }
  const goneLists = db.lists.filter((l) => l.uid in seenLists && !remoteUids.has(l.uid)).map((l) => l.id);
  if (goneLists.length) {
    db.lists = db.lists.filter((l) => !goneLists.includes(l.id));
    for (const p of db.products) p.listIds = p.listIds.filter((id) => !goneLists.includes(id));
    res.changed = true;
  }
  const idOfUid = new Map(db.lists.map((l) => [l.uid, l.id]));

  // Products
  const entries = Object.entries(items).filter(([k, e]) => k.startsWith('p:') && e && cleanUrl(e.u) === e.u && syncKey(e.u) === k);
  const remoteKeys = new Set(entries.map(([k]) => k));
  const FIELDS = { tp: 'targetPrice', n: 'notify', s: 'selector', l: 'listIds' };
  for (const [k, e] of entries) {
    const values = {
      targetPrice: typeof e.tp === 'number' && e.tp > 0 ? e.tp : null,
      notify: !!e.n,
      selector: typeof e.s === 'string' && e.s.length < 1000 ? e.s : null,
      listIds: (Array.isArray(e.l) ? e.l : []).map((u) => idOfUid.get(u)).filter((id) => id !== undefined),
    };
    const local = db.products.find((p) => p.url === e.u);
    if (!local) {
      if (k in seenItems) continue; // deleted here: the push removes it from sync
      const p = newProduct(db.nextId++, e.u, { title: e.t ?? null, image: e.i ?? null, currency: e.c ?? null, price: null }, now);
      Object.assign(p, values, { checkedAt: null, error: null, addedAt: typeof e.a === 'string' ? e.a : p.addedAt });
      db.products.push(p);
      res.added.push(p.id);
      res.changed = true;
    } else if (seenItems[k] !== JSON.stringify(e)) {
      // Per field: take the value from sync only if it changed there since this browser last pushed
      let seen = null;
      try { seen = seenItems[k] ? JSON.parse(seenItems[k]) : null; } catch { /* treat as never seen */ }
      for (const [short, field] of Object.entries(FIELDS)) {
        if (seen && JSON.stringify(seen[short] ?? null) === JSON.stringify(e[short] ?? null)) continue; // unchanged elsewhere: keep ours
        if (JSON.stringify(local[field]) !== JSON.stringify(values[field])) { local[field] = values[field]; res.changed = true; }
      }
    }
  }
  const gone = db.products.filter((p) => syncKey(p.url) in seenItems && !remoteKeys.has(syncKey(p.url)));
  if (gone.length) {
    res.removed = gone.map((p) => p.id);
    db.products = db.products.filter((p) => !res.removed.includes(p.id));
    res.changed = true;
  }
  return res;
}

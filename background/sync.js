// Runs the optional sync between browsers (rules: core/sync.js) against chrome.storage.sync.
import { buildSyncItems, diffSync, ensureUids, isNewerSync, markSynced, mergeSync } from '../core/sync.js';
import { errText } from './pages.js';

/** onNewProducts(ids): products that came from another browser, so their prices can be checked here. */
export function createSync(store, onNewProducts) {
  let timer = null;
  let queue = Promise.resolve();

  /** Pull what other browsers changed, then push this browser's state. Only writes what differs. */
  function syncNow() {
    queue = queue.then(async () => {
      if (!(await store.read()).settings.sync) return;
      try {
        // Pull (the store is only written when something changed: our own push echoes back as a sync event)
        const remote = await chrome.storage.sync.get(null);
        if (isNewerSync(remote)) return await setStatus('Another browser has a newer PriceWatchy. Update it here to sync again.');
        const current = await store.read();
        const needsWrite = mergeSync(structuredClone(current), remote).changed || current.lists.some((l) => !l.uid);
        const merged = !needsWrite ? { added: [] } : await store.update(({ db, dropHistory }) => {
          const res = mergeSync(db, remote);
          for (const id of res.removed) dropHistory(id);
          ensureUids(db);
          return res;
        });
        const pushed = buildSyncItems(await store.read());
        const { set, remove, empty } = diffSync(await chrome.storage.sync.get(null), pushed);
        if (!empty) {
          if (Object.keys(set).length) await chrome.storage.sync.set(set);
          if (remove.length) await chrome.storage.sync.remove(remove);
        }
        // Only after a successful push: remember what was pushed, so the next merge can tell edits and deletes apart
        if (markSynced(structuredClone(await store.read()), pushed)) await store.update(({ db }) => { markSynced(db, pushed); });
        await setStatus(null);
        if (merged.added.length) onNewProducts(merged.added);
      } catch (e) {
        // Usually the browser's sync limits (about 100 KB, writes per minute)
        await setStatus(/QUOTA/i.test(errText(e)) ? 'Too many products for browser sync. Use a backup file to move them.' : errText(e));
      }
    }).catch(() => {});
    return queue;
  }

  /** Saves the outcome. "Last synced" at most once a minute, so saving it doesn't keep triggering new syncs. */
  async function setStatus(error) {
    const { settings } = await store.read();
    const stale = Date.now() - Date.parse(settings.lastSyncAt ?? 0) > 60_000;
    if (settings.syncError === error && (error !== null || !stale)) return;
    await store.update(({ db }) => { db.settings.syncError = error; if (!error) db.settings.lastSyncAt = new Date().toISOString(); });
  }

  function schedule(delay) {
    clearTimeout(timer);
    timer = setTimeout(syncNow, delay);
  }

  /** On every local change: sync only if something that is synced changed, not after every price check. */
  function onLocalChange(before, after) {
    if (!after?.settings?.sync) return;
    const synced = (db) => JSON.stringify(db && [db.lists, db.products.map((p) => [p.url, p.title, p.targetPrice, p.notify, p.selector, p.listIds])]);
    if (!before?.settings?.sync || synced(before) !== synced(after)) schedule(2000);
  }

  return { syncNow, schedule, onLocalChange };
}

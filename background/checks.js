// Price checks (one product, all, or the scheduled ones that are due) and the number on the toolbar icon.
import { dueProducts } from '../core/model.js';
import { saveError, saveRead } from '../core/products.js';
import { closeReader, errText, loadInTab, openHiddenWindow, readPage, readTab, sleep } from './pages.js';

/** Runs every 5 minutes while a round is unfinished: the connection dropped, or Chrome stopped the worker. */
export const RETRY_ALARM = 'pricewatchy-retry';

export function createChecks(store, isOnline = () => navigator.onLine) {
  let queue = Promise.resolve();
  let round = null; // the round over many products that is running or waiting

  /**
   * Checks products one by one, invisibly where possible (see readPage). Products that need a real page share one
   * minimized window, opened only when the first of them comes up and closed afterwards. One batch at a time.
   * Stops when the connection drops: that says nothing about the products. Resolves to false then.
   */
  function check(ids) {
    if (!ids.length) return Promise.resolve(true);
    const run = queue.then(async () => {
      await chrome.storage.session.set({ checking: true }); // the pages show "checking now…"
      let win = null, finished = false;
      try {
        for (const id of ids) {
          if (!isOnline()) return false;
          const p = (await store.read()).products.find((x) => x.id === id);
          if (!p) continue;
          try {
            await saveRead(store, id, await readPage(p, async () => {
              win ??= await openHiddenWindow();
              await loadInTab(win.tabId, p.url);
              return readTab(win.tabId, p.selector);
            }));
          } catch (e) {
            if (!isOnline()) return false;
            await saveError(store, id, errText(e));
            if (/No (window|tab)|tab was closed/i.test(errText(e))) { await win?.close(); win = null; } // closed by the user: open a new one
          }
          if (ids.length > 1) await sleep(1500 + Math.random() * 2000); // be gentle on shops
        }
        finished = true;
        return true;
      } finally {
        await win?.close();
        await closeReader();
        if (finished) await store.update(({ db }) => { db.lastCheckAt = new Date().toISOString(); });
        await chrome.storage.session.set({ checking: false });
      }
    });
    queue = run.catch(() => {});
    return run;
  }

  /** Checks the products pick(db) returns, unless a round is running already. Returns that round's promise, or null. */
  function startRound(pick) {
    if (round) return null;
    round = (async () => {
      await chrome.alarms.create(RETRY_ALARM, { periodInMinutes: 5 });
      const finished = await check(pick(await store.read()).map((p) => p.id));
      if (finished) await chrome.alarms.clear(RETRY_ALARM);
      return finished;
    })().finally(() => { round = null; });
    return round;
  }

  return {
    check,
    isOnline,
    checkAll: () => startRound((db) => db.products),
    checkDue: () => startRound((db) => dueProducts(db.products, db.settings.interval, Date.now())),
    isChecking: async () => (await chrome.storage.session.get('checking')).checking === true,
  };
}

/** The number on the toolbar icon: products that changed since you last looked (like unread mail). */
export async function showCount(db) {
  const ids = new Set(db.products.map((p) => p.id));
  const n = db.unseen.filter((id) => ids.has(id)).length;
  await chrome.action.setBadgeText({ text: n ? (n > 99 ? '99+' : String(n)) : '' });
  await chrome.action.setTitle({ title: n ? `PriceWatchy: ${n} new price change${n === 1 ? '' : 's'}` : 'PriceWatchy' });
}

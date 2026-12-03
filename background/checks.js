// Price checks (one product, all, or the scheduled ones that are due) and the number on the toolbar icon.
import { saveError, saveRead } from '../core/products.js';
import { errText, loadInTab, ownTabs, readPage, readTab, sleep } from './pages.js';

export function createChecks(store) {
  let queue = Promise.resolve();

  /**
   * Checks products one by one, invisibly where possible (see readPage). Products that need a real page share one
   * minimized window, opened only when the first of them comes up and closed afterwards. One batch at a time.
   */
  function check(ids) {
    const run = queue.then(async () => {
      await chrome.storage.session.set({ checking: true }); // the pages show "checking now…"
      let win = null;
      try {
        for (const id of ids) {
          const p = (await store.read()).products.find((x) => x.id === id);
          if (!p) continue;
          try {
            await saveRead(store, id, await readPage(p, async () => {
              if (!win) {
                win = await chrome.windows.create({ url: 'about:blank', state: 'minimized', focused: false });
                ownTabs.add(win.tabs[0].id);
              }
              await loadInTab(win.tabs[0].id, p.url);
              return readTab(win.tabs[0].id, p.selector);
            }));
          } catch (e) {
            await saveError(store, id, errText(e));
            if (/No (window|tab)|tab was closed/i.test(errText(e))) win = null; // closed by the user: open a new one
          }
          if (ids.length > 1) await sleep(1500 + Math.random() * 2000); // be gentle on shops
        }
      } finally {
        if (win) {
          ownTabs.delete(win.tabs[0].id);
          chrome.windows.remove(win.id).catch(() => {});
        }
        await store.update(({ db }) => { db.lastCheckAt = new Date().toISOString(); });
        await chrome.storage.session.set({ checking: false });
      }
    });
    queue = run.catch(() => {});
    return run;
  }

  return {
    check,
    checkAll: async () => check((await store.read()).products.map((p) => p.id)),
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

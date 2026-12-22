// Service worker: connects the parts to Chrome.
//   commands.js — what the popup and app pages can ask for
//   checks.js   — price checks and the number on the toolbar icon
//   pages.js    — opening and reading shop tabs, the price picker
//   sync.js     — optional sync between browsers
import { cleanUrl, money, otherCurrency } from '../core/model.js';
import { savePick, saveRead } from '../core/products.js';
import { createStore } from '../core/store.js';
import { createChecks, showCount } from './checks.js';
import { createCommands, errorMessage } from './commands.js';
import { ownTabs, pickInNewTab, readInHiddenWindow, readPage, readTab, startPickerIn, toast } from './pages.js';
import { createSync } from './sync.js';

const ALARM = 'pricewatchy-check';
const RETRY_ALARM = 'pricewatchy-retry'; // the connection was down: try again soon, not a whole interval later
const APP_URL = chrome.runtime.getURL('ui/app.html');

const store = createStore(chrome.storage.local);
const checks = createChecks(store);
const sync = createSync(store, (ids) => checks.check(ids));
const run = createCommands({
  store,
  checks,
  openApp,
  settingsChanged: (settings) => { scheduleChecks(); if (settings.sync) sync.syncNow(); },
  tabs: {
    urlOf: async (tabId) => (await chrome.tabs.get(tabId)).url,
    read: (url) => readPage({ url }, () => readInHiddenWindow(url)),
    readTab: (tabId) => readTab(tabId, null, 2),
    startPickerIn,
    pickInNewTab,
  },
});

// A fresh worker is never in the middle of a check (the previous one may have stopped mid-way)
chrome.storage.session.set({ checking: false });
chrome.action.setBadgeBackgroundColor({ color: '#FF6B4A' });
chrome.action.setBadgeTextColor({ color: '#ffffff' });

/** Sets the alarm to the chosen interval (only when it changed, so a pending check isn't pushed back). */
async function scheduleChecks() {
  const { settings } = await store.read();
  const alarm = await chrome.alarms.get(ALARM);
  if (alarm?.periodInMinutes !== settings.interval) {
    await chrome.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: settings.interval });
  }
}

async function openApp() {
  const [existing] = await chrome.tabs.query({ url: `${APP_URL}*` });
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: APP_URL });
  }
}

// ---------- Chrome events ----------

chrome.runtime.onInstalled.addListener(({ reason }) => {
  scheduleChecks();
  store.read().then(showCount);
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'track', title: 'Track this page with PriceWatchy', contexts: ['page', 'image'], documentUrlPatterns: ['https://*/*', 'http://*/*'] });
  });
  if (reason === 'install') openApp();
});

chrome.runtime.onStartup.addListener(() => {
  scheduleChecks();
  store.read().then(showCount);
  sync.schedule(5000);
});

chrome.alarms.onAlarm.addListener(async ({ name }) => {
  if (name !== ALARM && name !== RETRY_ALARM) return;
  if ((await checks.checkDue()) === false) await chrome.alarms.create(RETRY_ALARM, { delayInMinutes: 5 });
});

// Right-click "Track this page": the answer appears as a short message on the page itself
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== 'track' || !tab?.id) return;
  try {
    const { product: p, existed, picking } = await run({ cmd: 'trackTab', tabId: tab.id });
    if (picking) return; // the "click the price" bar is on the page
    if (existed) toast(tab.id, "PriceWatchy: you're already tracking this page");
    else toast(tab.id, `PriceWatchy: tracking at ${money(p.price, p.currency)}`);
  } catch (e) {
    toast(tab.id, `PriceWatchy couldn't track this page: ${errorMessage(e)}`, true);
  }
});

// Visiting a tracked product yourself is a free price check. Never had a price, or the picked one is gone? Then let the
// user pick it (not when it's sold out: then there may be no price to click).
chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (info.status !== 'complete' || ownTabs.has(tabId) || tab.incognito) return;
  const url = cleanUrl(tab.url ?? '');
  const p = url && (await store.read()).products.find((x) => x.url === url || x.finalUrl === tab.url);
  if (!p) return;
  try {
    const r = await readTab(tabId, p.selector, 3);
    if (r.stale) return; // may still hold the previous product's data
    await saveRead(store, p.id, r);
    const pickable = r.price === null && !r.blocked && !r.gone && r.availability !== 'Out of stock';
    if (pickable && (p.price === null || p.selector)) await startPickerIn(tabId, p.id);
  } catch { /* the user navigated away */ }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync') return sync.schedule(1000); // another browser changed something
  if (area === 'local' && changes.db?.newValue) {
    showCount(changes.db.newValue);
    sync.onLocalChange(changes.db.oldValue, changes.db.newValue);
  }
});

// ---------- Messages ----------

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !msg) return false;
  // The popup and app pages may send any command
  if (sender.url?.startsWith(chrome.runtime.getURL(''))) {
    run(msg).then((data) => reply({ ok: true, data }), (e) => reply({ ok: false, error: errorMessage(e) }));
    return true; // the reply comes later
  }
  // The price picker in a shop tab: the user clicked the price
  if (msg.type === 'picked' && sender.tab?.id && Number.isInteger(msg.productId) && typeof msg.selector === 'string' && msg.selector.length < 1000) {
    onPicked(msg.productId, msg.selector, sender.tab.id).catch(() => {});
  }
  return false;
});

async function onPicked(productId, selector, tabId) {
  const p = (await store.read()).products.find((x) => x.id === productId);
  if (!p) return;
  const r = await readTab(tabId, selector, 2).catch(() => null);
  if (!r || r.price === null) {
    toast(tabId, "PriceWatchy couldn't read a price there. Open the product again to pick it once more.", true);
    return;
  }
  // Would the old way read a different price from this same page? Then the earlier prices were wrong: start over
  const old = p.price === null ? null : await readTab(tabId, p.selector, 1).catch(() => null);
  const startOver = p.price !== null && (otherCurrency(p, r) || (!!old && old.price !== null && old.price !== r.price));
  await savePick(store, productId, selector, r, startOver);
  toast(tabId, `PriceWatchy: tracking at ${money(r.price, r.currency ?? p.currency)}${startOver ? '. Its price history starts again.' : ''}`);
}

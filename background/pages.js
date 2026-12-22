// Opening shop pages in real browser tabs and running the content scripts in them.
// Because the user's own browser loads the page, shops see a normal visitor and prices made by JavaScript are there.
import { extractProduct } from '../content/extract.js';
import { startPicker } from '../content/picker.js';
import { GONE_ERROR } from '../core/model.js';

const PAGE_TIMEOUT = 30_000;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const errText = (e) => (e instanceof Error ? e.message : String(e));

/** Tabs the extension opened itself (checks, adding): visiting a tracked page there is not a "visit". */
export const ownTabs = new Set();

/** Reads the product in a loaded tab. Retries a few times: prices often appear just after "load". */
export async function readTab(tabId, selector = null, tries = 4) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    try {
      const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: extractProduct, args: [selector, ownTabs.has(tabId)] });
      last = res?.result ?? null;
      if (last && (last.price !== null || last.blocked || last.stale)) return last;
    } catch (e) {
      if (/error page/i.test(errText(e))) throw new Error("Couldn't reach the shop. Are you online, and is the link right?");
      if (i === tries - 1) throw new Error(`Couldn't read the page (${errText(e)})`);
    }
    await sleep(1500);
  }
  return last ?? Promise.reject(new Error("Couldn't read the page"));
}

/**
 * Resolves when the tab has finished loading; rejects after 30 seconds or when the tab is closed.
 * alreadyLoaded: a tab just opened with its URL may finish before we start listening, so also check its state now.
 */
function waitForLoad(tabId, { alreadyLoaded = false } = {}) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { done(); reject(new Error('The page took too long to load.')); }, PAGE_TIMEOUT);
    const onUpdated = (id, info) => { if (id === tabId && info.status === 'complete') { done(); resolve(); } };
    const onRemoved = (id) => { if (id === tabId) { done(); reject(new Error("Couldn't open the page: the tab was closed.")); } };
    const done = () => { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(onUpdated); chrome.tabs.onRemoved.removeListener(onRemoved); };
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    if (alreadyLoaded) chrome.tabs.get(tabId).then((t) => { if (t.status === 'complete') { done(); resolve(); } }, () => {});
  });
}

/** Opens a URL in an existing tab and waits until it has loaded. */
export async function loadInTab(tabId, url) {
  const loaded = waitForLoad(tabId); // listen before navigating, so a fast page isn't missed
  try {
    await chrome.tabs.update(tabId, { url, muted: true });
  } catch (e) {
    loaded.catch(() => {}); // nobody waits for it any more: don't let its timeout become an uncaught error
    throw e;
  }
  await loaded;
}

// ---------- Without a tab: download the page, read it in the hidden reader page ----------

const READER = 'background/reader.html';

let reading = 0;

/** Closes the hidden reader page after a round, so it doesn't use memory in between. */
export async function closeReader() {
  if (!reading) await chrome.offscreen.closeDocument().catch(() => {}); // it wasn't open
}

async function openReader() {
  if ((await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length) return;
  await chrome.offscreen.createDocument({ url: READER, reasons: ['DOM_PARSER'], justification: 'Read product prices from shop pages without opening a tab' })
    .catch((e) => { if (!/single offscreen/i.test(errText(e))) throw e; }); // another check opened it at the same moment
}

/**
 * Removes inline event handlers (onclick="…", onload=…) from a page's HTML. The reader never runs them, but some
 * browsers (Brave) still report each one as a blocked script on the extension's Errors page while parsing.
 * A tag never runs past the next "<": otherwise a page full of unclosed tags would take minutes.
 */
export function withoutHandlers(html) {
  return html.replace(/<[a-z][^<>]*>/gi, (tag) => tag.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, ''));
}

/**
 * Reads a product page without a tab or window: downloaded with the browser's own connection and cookies, then read
 * as plain HTML. Works when the price is in the page source (most shops); returns null when the page can't be read
 * this way (blocked, not HTML), or { gone: true } when the shop says it doesn't exist.
 */
export async function readWithoutTab(url, selector = null) {
  const res = await fetch(url, { credentials: 'include', headers: { Accept: 'text/html,application/xhtml+xml' }, signal: AbortSignal.timeout(20_000) });
  if (res.status === 404 || res.status === 410) return { gone: true, price: null };
  if (!res.ok || !/html/i.test(res.headers.get('content-type') ?? '')) return null;
  const html = withoutHandlers((await res.text()).slice(0, 5_000_000));
  reading++;
  try {
    await openReader();
    const answer = await chrome.runtime.sendMessage({ target: 'reader', html, url: res.url, selector });
    return answer?.ok ? answer.data : null;
  } finally { reading--; }
}

const RETRY_WITHOUT_TAB = 24 * 3600_000;

/**
 * Reads a product invisibly when possible; otherwise viaTab() reads it in a real page. The result's needsTab says which
 * way found the price, so the next check goes straight there. A product that needs a tab still tries without one once a
 * day (triedWithoutTabAt): a shop that hiccuped once doesn't keep it on the window for good. A page that is gone is
 * confirmed in a real page once (some shops answer "not found" to downloads), then no longer opened.
 */
export async function readPage({ url, selector = null, needsTab = false, triedWithoutTabAt = null, error = null }, viaTab) {
  const triedRecently = needsTab && Date.now() - Date.parse(triedWithoutTabAt ?? 0) < RETRY_WITHOUT_TAB;
  const tried = triedRecently ? {} : { triedWithoutTabAt: new Date().toISOString() };
  if (!triedRecently) {
    const r = await readWithoutTab(url, selector).catch(() => null);
    if (r && r.price !== null) return { ...r, ...tried, needsTab: false };
    if (r?.gone && error === GONE_ERROR) return r;
  }
  const r = await viaTab();
  return { ...r, ...tried, ...(r.price !== null ? { needsTab: true } : {}) };
}

// ---------- In a tab ----------

/**
 * A minimized window for reading pages out of sight. Another extension may put its tab in a tab group, or even move
 * it to the user's window, so closing first ungroups the tab (the group is deleted instead of kept as a saved group)
 * and closes the tab itself, wherever it is now, before the window.
 */
export async function openHiddenWindow(url = 'about:blank') {
  const win = await chrome.windows.create({ url, state: 'minimized', focused: false });
  const tabId = win.tabs[0].id;
  ownTabs.add(tabId);
  await chrome.storage.session.set({ [`${WINDOW_KEY}${win.id}`]: tabId });
  return { tabId, close: () => closeHiddenWindow(win.id, tabId) };
}

const WINDOW_KEY = 'window:'; // open hidden windows, remembered outside this worker

async function closeHiddenWindow(windowId, tabId) {
  ownTabs.delete(tabId);
  await chrome.tabs.ungroup(tabId).catch(() => {});
  await chrome.tabs.remove(tabId).catch(() => {});
  await chrome.windows.remove(windowId).catch(() => {}); // already gone once its last tab closed
  await chrome.storage.session.remove(`${WINDOW_KEY}${windowId}`);
}

/** Chrome can stop the worker in the middle of a check. The next one closes the window that was left open. */
export async function closeLeftWindows() {
  for (const [key, tabId] of Object.entries(await chrome.storage.session.get(null))) {
    if (key.startsWith(WINDOW_KEY)) await closeHiddenWindow(Number(key.slice(WINDOW_KEY.length)), tabId);
  }
}

/** Opens a URL in a hidden window, reads it and closes the window (adding a pasted link in the app). */
export async function readInHiddenWindow(url) {
  const win = await openHiddenWindow(url);
  try {
    await waitForLoad(win.tabId, { alreadyLoaded: true });
    return await readTab(win.tabId);
  } finally {
    await win.close();
  }
}

/** Shows the "click the price" bar in a tab. */
export function startPickerIn(tabId, productId) {
  return chrome.scripting.executeScript({ target: { tabId }, func: startPicker, args: [productId] });
}

/** Opens the product in a new tab and starts the picker there. */
export async function pickInNewTab(url, productId) {
  const tab = await chrome.tabs.create({ url, active: true });
  ownTabs.add(tab.id);
  try {
    await waitForLoad(tab.id, { alreadyLoaded: true });
    await sleep(800);
    await startPickerIn(tab.id, productId);
  } catch { /* the tab was closed or the page can't be scripted */ } finally {
    setTimeout(() => ownTabs.delete(tab.id), 5000);
  }
}

/** A short message on the shop page itself (after picking a price or right-click tracking). Runs in the page. */
function pageToast(text, isError) {
  document.getElementById('pricewatchy-toast')?.remove();
  const host = Object.assign(document.createElement('div'), { id: 'pricewatchy-toast' });
  host.style.cssText = 'position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:2147483647';
  const box = document.createElement('div');
  box.style.cssText = `background:#1b1b19;color:#fff;font:600 14px/1.35 system-ui,sans-serif;padding:10px 14px;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.3);border-left:4px solid ${isError ? '#ff7a6a' : '#FF6B4A'};max-width:420px`;
  box.textContent = text;
  host.attachShadow({ mode: 'closed' }).append(box); // the shop's CSS can't touch it
  document.documentElement.append(host);
  setTimeout(() => host.remove(), 4000);
}

export function toast(tabId, text, isError = false) {
  return chrome.scripting.executeScript({ target: { tabId }, func: pageToast, args: [text, isError] }).catch(() => {});
}

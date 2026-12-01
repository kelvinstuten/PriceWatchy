// Opening shop pages in real browser tabs and running the content scripts in them.
// Because the user's own browser loads the page, shops see a normal visitor and prices made by JavaScript are there.
import { extractProduct } from '../content/extract.js';
import { startPicker } from '../content/picker.js';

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
      const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: extractProduct, args: [selector] });
      last = res?.result ?? null;
      if (last && (last.price !== null || last.blocked)) return last;
    } catch (e) {
      if (i === tries - 1) throw new Error(`Couldn't read the page (${errText(e)})`);
    }
    await sleep(1500);
  }
  return last ?? Promise.reject(new Error("Couldn't read the page"));
}

export function waitForLoad(tabId) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { done(); reject(new Error('The page took too long to load.')); }, PAGE_TIMEOUT);
    const onUpdated = (id, info) => { if (id === tabId && info.status === 'complete') { done(); resolve(); } };
    const onRemoved = (id) => { if (id === tabId) { done(); reject(new Error("Couldn't open the page: the tab was closed.")); } };
    const done = () => { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(onUpdated); chrome.tabs.onRemoved.removeListener(onRemoved); };
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
  });
}

/** Opens a URL in a background tab, reads it and closes the tab (adding a pasted link in the app). */
export async function readInNewTab(url) {
  const tab = await chrome.tabs.create({ url, active: false });
  ownTabs.add(tab.id);
  try {
    await waitForLoad(tab.id);
    return await readTab(tab.id);
  } finally {
    ownTabs.delete(tab.id);
    chrome.tabs.remove(tab.id).catch(() => {});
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
    await waitForLoad(tab.id);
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

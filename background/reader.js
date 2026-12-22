// A hidden extension page (chrome.offscreen) that reads a product from a shop page the background downloaded without
// opening a tab. The service worker can't parse HTML; this page can. DOMParser runs no scripts and loads nothing.
import { extractProduct } from '../content/extract.js';

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.target !== 'reader' || sender.id !== chrome.runtime.id) return false;
  try {
    const doc = new DOMParser().parseFromString(msg.html, 'text/html');
    reply({ ok: true, data: extractProduct(msg.selector, true, doc, msg.url) });
  } catch (e) {
    reply({ ok: false, error: String(e) });
  }
  return false;
});

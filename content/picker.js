// "Pick the price" overlay. Runs INSIDE the shop's page via chrome.scripting.executeScript,
// so it must be fully self-contained. The user hovers and clicks the price; we send a stable
// CSS selector for that element back to the extension. Esc cancels.

export function startPicker(productId) {
  if (window.__pricewatchyPicker) window.__pricewatchyPicker.stop();

  const parsePrice = (v) => {
    let s = String(v || '').replace(/[^\d.,]/g, '');
    if (!/\d/.test(s)) return null;
    const c = s.lastIndexOf(','), d = s.lastIndexOf('.');
    if (c > -1 && d > -1) s = c > d ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else if (c > -1) s = s.length - c - 1 === 3 && s.split(',').length === 2 ? s.replace(',', '') : s.replace(/,(?=.*,)/g, '').replace(',', '.');
    else if ((s.match(/\./g) || []).length > 1) s = s.replace(/\./g, '');
    const n = Number.parseFloat(s);
    return Number.isFinite(n) ? n : null;
  };

  // Shortest selector that still matches exactly this element. Skips generated-looking ids/classes.
  const stable = (t) => t && t.length < 40 && !/\d{3,}|[a-f0-9]{6,}|^css-|^sc-|__[a-z0-9]{5}$/i.test(t);
  const esc = (t) => CSS.escape(t);
  const cssPath = (el) => {
    const unique = (sel) => { try { return document.querySelectorAll(sel).length === 1; } catch { return false; } };
    for (const a of ['data-testid', 'data-test', 'data-qa', 'itemprop', 'data-price-type']) {
      const v = el.getAttribute(a);
      if (v && unique(`[${a}="${esc(v)}"]`)) return `[${a}="${esc(v)}"]`;
    }
    // Nearest ancestor with a stable id: a path anchored there survives layout changes elsewhere on the page.
    let anchor = el.parentElement;
    while (anchor && anchor !== document.body && !(anchor.id && stable(anchor.id))) anchor = anchor.parentElement;
    if (anchor === document.body) anchor = null;
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && node !== document.documentElement && node !== anchor; node = node.parentElement) {
      if (node.id && stable(node.id)) { parts.unshift(`#${esc(node.id)}`); if (unique(parts.join(' > '))) return parts.join(' > '); }
      let part = node.localName;
      const classes = [...node.classList].filter(stable).slice(0, 2);
      if (classes.length) part += classes.map((c) => `.${esc(c)}`).join('');
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter((s) => s.localName === node.localName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      const path = parts.join(' > ');
      if (anchor && unique(`#${esc(anchor.id)} ${path}`)) return `#${esc(anchor.id)} ${path}`;
      if (!anchor && unique(path)) return path;
    }
    return anchor ? `#${esc(anchor.id)} > ${parts.join(' > ')}` : parts.join(' > ');
  };

  // Overlay lives in a shadow root so the shop's CSS can't touch it.
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    .box{position:fixed;border:2px solid #FF6B4A;background:rgba(255,107,74,.12);border-radius:4px;transition:all .05s;pointer-events:none}
    .bar{position:fixed;left:50%;top:16px;transform:translateX(-50%);background:#1b1b19;color:#fff;font:600 14px/1.3 system-ui,sans-serif;
      padding:10px 14px;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.3);pointer-events:auto;display:flex;gap:10px;align-items:center}
    .bar b{color:#FF6B4A}.bar button{font:inherit;background:#333;color:#fff;border:0;border-radius:7px;padding:4px 10px;cursor:pointer}
  </style><div class="box" hidden></div><div class="bar"><span>Click the <b>price</b> of this product</span><span class="val"></span><button>Cancel</button></div>`;
  document.documentElement.appendChild(host);
  const box = root.querySelector('.box'), val = root.querySelector('.val');

  let current = null;
  const firstPrice = (t) => {
    const text = String(t).slice(0, 500);
    const number = "(\\d{1,3}(?:[.,'’\\s]\\d{3})*(?:[.,]\\d{1,2}|,-)?(?!\\d)|\\d+(?:[.,]\\d{1,2})?)";
    const sign = '(?:[€£$¥₹]|eur|gbp|usd|chf|sek|nok|dkk|pln|czk|kr|zł|kč)';
    // "2 for € 5,00", "128GB € 569": the number next to a currency sign is the price; without a sign, the first number
    const m = [`${sign}\\s*${number}`, `${number}\\s*${sign}`].map((r) => text.match(new RegExp(r, 'i'))).filter(Boolean).sort((a, b) => a.index - b.index)[0] || text.match(new RegExp(number));
    if (!m) return null;
    const raw = m[1].replace(/['’\s]/g, '');
    return parsePrice(/^\d{1,3}(\.\d{3})+$/.test(raw) ? raw.replace(/\./g, '') : raw);
  };
  // Only small elements count, so clicking a whole product card doesn't pick some random number.
  const priceIn = (el) => { const t = (el.getAttribute('content') || el.textContent || '').trim(); return t.length > 60 ? null : firstPrice(t); };
  // Only the user's own mouse and keys count: the page itself can also send events (isTrusted is false then)
  const onMove = (e) => {
    if (!e.isTrusted) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === host) return;
    current = el;
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { left: `${r.left - 2}px`, top: `${r.top - 2}px`, width: `${r.width + 4}px`, height: `${r.height + 4}px` });
    box.hidden = false;
    const p = priceIn(el);
    val.textContent = p === null ? '' : `→ ${p}`;
  };
  const ours = (e) => e.composedPath().includes(host); // our own bar (Cancel button)
  const swallow = (e) => { if (ours(e)) return; e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
  const onClick = (e) => {
    if (ours(e) || !e.isTrusted) return;
    swallow(e);
    if (!current) return;
    // Prefer the smallest element around the click that holds a price.
    let el = current;
    while (el && priceIn(el) === null && el.parentElement && el.parentElement !== document.body) el = el.parentElement;
    if (!el || priceIn(el) === null) { val.textContent = '→ no price here, try again'; return; }
    // Shops often split "129" and ",00" into separate spans: widen to the element holding the whole price.
    while (el.parentElement && el.parentElement !== document.body) {
      const here = priceIn(el), up = priceIn(el.parentElement);
      if (up === null || Math.floor(up) !== Math.floor(here)) break; // a different number: stop
      const extraText = el.parentElement.textContent.trim().length - el.textContent.trim().length;
      if (up === here && extraText > 3) break; // only more text, no extra cents: stop
      el = el.parentElement;
    }
    const selector = cssPath(el);
    stop();
    chrome.runtime.sendMessage({ type: 'picked', productId, selector });
  };
  const onKey = (e) => { if (e.isTrusted && e.key === 'Escape') { swallow(e); stop(); } };
  const stop = () => {
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('mousedown', swallow, true);
    document.removeEventListener('keydown', onKey, true);
    host.remove();
    delete window.__pricewatchyPicker;
  };
  root.querySelector('button').addEventListener('click', (e) => { e.stopPropagation(); stop(); });
  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('mousedown', swallow, true);
  document.addEventListener('keydown', onKey, true);
  window.__pricewatchyPicker = { stop };
  return true;
}

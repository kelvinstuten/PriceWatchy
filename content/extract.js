// Reads product data from a page. Two ways it runs:
// - inside a shop tab (chrome.scripting.executeScript), on the page as the browser shows it: doc and pageUrl are that page's;
// - in background/reader.html, on a page downloaded without a tab: doc is the parsed HTML, pageUrl its address.
// It must stay fully self-contained (no imports, nothing from outside this function) for the first way.
// Order: schema.org JSON-LD → meta tags → microdata → a price element the user picked.

export function extractProduct(pickedSelector, doc = document, pageUrl = location.href) {
  const page = new URL(pageUrl);
  const out = {
    finalUrl: pageUrl, title: null, description: null, brand: null, sku: null, price: null, currency: null, originalPrice: null,
    availability: null, image: null, source: null, isProduct: false, blocked: false,
  };

  // ---------- helpers ----------
  const parsePrice = (v) => {
    if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : null;
    if (typeof v !== 'string') return null;
    let s = v.replace(/[^\d.,]/g, '');
    if (!/\d/.test(s)) return null;
    const lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
    if (lastComma > -1 && lastDot > -1) s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else if (lastComma > -1) {
      const decimals = s.length - lastComma - 1;
      s = decimals === 3 && s.split(',').length === 2 && !/,-/.test(v) ? s.replace(',', '') : s.replace(/,(?=.*,)/g, '').replace(',', '.');
    } else if ((s.match(/\./g) || []).length > 1) s = s.replace(/\./g, '');
    const n = Number.parseFloat(s);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
  };
  const str = (v) => (typeof v === 'number' ? String(v) : typeof v === 'string' && v.trim() ? v.trim() : null);
  const toArray = (v) => (v ? (Array.isArray(v) ? v : [v]) : []);
  const hasType = (node, type) => toArray(node && node['@type']).some((t) => typeof t === 'string' && t.replace(/^https?:\/\/schema\.org\//, '') === type);
  const availability = (v) => {
    if (typeof v !== 'string' || !v.trim()) return null;
    const s = v.replace(/^https?:\/\/schema\.org\//i, '').replace(/[\s_-]/g, '').toLowerCase();
    if (s.includes('instock') || s === 'available') return 'In stock';
    if (s.includes('outofstock') || s.includes('soldout')) return 'Out of stock';
    if (s.includes('preorder') || s.includes('presale')) return 'Pre-order';
    if (s.includes('backorder')) return 'Backorder';
    if (s.includes('limited')) return 'Limited stock';
    if (s.includes('discontinued')) return 'Discontinued';
    return null;
  };
  // A picked element can hold extra text (Amazon repeats the price in a hidden span): use the first price only.
  const firstPrice = (t) => { const m = String(t).match(/\d{1,3}(?:[.,\s\u00a0\u202f]\d{3})*(?:[.,]\d{1,2}|,-)?(?!\d)|\d+(?:[.,]\d{1,2})?/); if (!m) return null; const raw = m[0].replace(/[\s\u00a0\u202f]/g, ''); return parsePrice(/^\d{1,3}(\.\d{3})+$/.test(raw) ? raw.replace(/\./g, '') : raw); };
  const currencyFromText = (t) => (/€|eur/i.test(t) ? 'EUR' : /£|gbp/i.test(t) ? 'GBP' : /\$|usd/i.test(t) ? 'USD' : null);
  const isStrike = (s) => /strikethrough|listprice|msrp|srp/i.test(String((s && s.priceType) || ''));
  const imageUrl = (img) => (!img ? null : typeof img === 'string' ? img : Array.isArray(img) ? imageUrl(img[0]) : str(img.url || img.contentUrl));
  const sameUrl = (a) => { try { return new URL(a, pageUrl).href === pageUrl; } catch { return false; } };
  const samePath = (a) => { try { const u = new URL(a, pageUrl); return u.hostname === page.hostname && u.pathname.replace(/\/$/, '') === page.pathname.replace(/\/$/, ''); } catch { return false; } };

  // ---------- bot walls (a real browser rarely sees them, but they happen) ----------
  const head = `${doc.title} ${(doc.body && doc.body.innerText || '').slice(0, 400)}`;
  if (/access denied|just a moment|attention required|are you a robot|ben je een robot|verify you are human|captcha|client challenge/i.test(head) && !doc.querySelector('script[type="application/ld+json"]')) {
    out.blocked = true;
  }

  // ---------- 1. JSON-LD ----------
  const offerPrice = (o) => {
    const direct = parsePrice(o.price !== undefined ? o.price : o.lowPrice);
    if (direct !== null) return direct;
    for (const s of toArray(o.priceSpecification).filter((x) => !isStrike(x))) {
      const p = parsePrice(s && (s.price !== undefined ? s.price : s.minPrice));
      if (p !== null) return p;
    }
    return null;
  };
  const offersInfo = (offers) => {
    const res = { price: null, currency: null, originalPrice: null, availability: null };
    let list = toArray(offers).flatMap((o) => (o && Array.isArray(o.offers) ? [o, ...o.offers] : [o])).filter((o) => o && typeof o === 'object');
    const offer = list.find((o) => o.url && sameUrl(o.url) && offerPrice(o) !== null) || list.find((o) => o.url && samePath(o.url) && offerPrice(o) !== null) || list.find((o) => offerPrice(o) !== null) || list[0];
    if (!offer) return res;
    res.price = offerPrice(offer);
    res.currency = str(offer.priceCurrency) || str((toArray(offer.priceSpecification)[0] || {}).priceCurrency);
    res.availability = availability(offer.availability);
    const strike = toArray(offer.priceSpecification).find(isStrike);
    if (strike) res.originalPrice = parsePrice(strike.price);
    return res;
  };
  const products = [];
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 12) return;
    if (Array.isArray(node)) { node.forEach((n) => walk(n, depth + 1)); return; }
    if (hasType(node, 'Product') || hasType(node, 'ProductGroup') || hasType(node, 'IndividualProduct')) products.push(node);
    if (hasType(node, 'Product') || hasType(node, 'ItemList') || hasType(node, 'OfferCatalog') || hasType(node, 'SearchResultsPage')) return;
    Object.values(node).forEach((v) => { if (v && typeof v === 'object') walk(v, depth + 1); });
  };
  doc.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
    try { walk(JSON.parse(s.textContent), 0); } catch { try { walk(JSON.parse(s.textContent.replace(/[\u0000-\u001f]+/g, ' ')), 0); } catch { /* broken block */ } }
  });
  const parsed = products.map((p) => {
    let info = offersInfo(p.offers);
    if (info.price === null && Array.isArray(p.hasVariant)) {
      const variants = p.hasVariant.filter((v) => v && typeof v === 'object');
      const offerUrl = (v) => v.url || (toArray(v.offers)[0] || {}).url;
      const match = variants.find((v) => offerUrl(v) && sameUrl(offerUrl(v))) || variants.find((v) => offerUrl(v) && samePath(offerUrl(v))) || variants.find((v) => offersInfo(v.offers).price !== null);
      if (match) info = offersInfo(match.offers);
    }
    const brand = p.brand && typeof p.brand === 'object' ? str(p.brand.name) : str(p.brand);
    return { title: str(p.name), image: imageUrl(p.image), description: str(p.description), brand, sku: str(p.sku), ...info };
  });
  const ld = parsed.find((p) => p.price !== null) || parsed[0];
  if (ld) {
    out.isProduct = true;
    Object.assign(out, { title: ld.title, image: ld.image, description: ld.description, brand: ld.brand, sku: ld.sku, price: ld.price, currency: ld.currency, originalPrice: ld.originalPrice, availability: ld.availability });
    if (ld.price !== null) out.source = 'json-ld';
  }

  // ---------- 2. meta tags ----------
  const meta = (k) => { const m = doc.querySelector(`meta[property="${k}"], meta[name="${k}"]`); return m ? m.getAttribute('content') : null; };
  const productName = out.title; // the shop's own product name (JSON-LD): never trimmed
  out.title = out.title || meta('og:title') || meta('twitter:title');
  out.image = out.image || meta('og:image') || meta('twitter:image');
  out.description = out.description || meta('og:description') || meta('description');
  if (/^(og:)?product(\.item)?$/i.test((meta('og:type') || '').trim())) out.isProduct = true;
  if (out.price === null) {
    const p = parsePrice(meta('product:price:amount') || meta('og:price:amount') || meta('product:sale_price:amount'));
    if (p !== null) { out.price = p; out.currency = out.currency || meta('product:price:currency') || meta('og:price:currency'); out.source = 'meta'; }
  }
  out.availability = out.availability || availability(meta('product:availability') || meta('og:availability'));

  // ---------- 3. microdata ----------
  if (out.price === null) {
    const el = doc.querySelector('[itemprop="price"]');
    if (el) {
      const p = el.getAttribute('content') ? parsePrice(el.getAttribute('content')) : firstPrice(el.textContent);
      if (p !== null) {
        out.price = p;
        const cur = doc.querySelector('[itemprop="priceCurrency"]');
        out.currency = out.currency || (cur && (cur.getAttribute('content') || cur.textContent.trim())) || null;
        out.source = 'microdata';
      }
    }
  }

  // ---------- 4. the price element the user picked (works on any page) ----------
  if (pickedSelector) {
    let el = null;
    try { el = doc.querySelector(pickedSelector); } catch { /* invalid selector */ }
    const text = el ? (el.getAttribute('content') || el.textContent || '').trim() : '';
    const p = firstPrice(text);
    if (p !== null) { out.price = p; out.currency = out.currency || currencyFromText(text); out.source = 'picked'; }
    else if (out.source !== 'json-ld') { out.price = null; out.source = null; } // the picked element is gone: don't guess
  }

  // ---------- finishing ----------
  // Page titles often end in " | Shop" or " - Shop": drop that, but only from page titles, and only at a separator with
  // spaces around it ("Sony WH-1000XM5" stays whole)
  const title = (out.title || doc.title || '').replace(/\s+/g, ' ').trim();
  out.title = (productName ? title : title.replace(/\s+[|–—-]\s+[^|–—]{2,40}$/, '')).slice(0, 300) || null;
  if (out.description) out.description = out.description.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500) || null;
  try { if (out.image) out.image = new URL(out.image, pageUrl).href; } catch { out.image = null; }
  if (out.currency) out.currency = String(out.currency).trim().toUpperCase().slice(0, 3);
  if (out.originalPrice !== null && out.price !== null && out.originalPrice <= out.price) out.originalPrice = null;
  return out;
}

// Product rules: what a product looks like and what a new price read does to it. Pure functions, no chrome.* APIs.

export const INTERVALS = [60, 180, 360, 720, 1440]; // minutes between scheduled checks
export const MAX_PRODUCTS = 200;

const TRACKING_PARAMS = /^(utm_\w+|gclid|fbclid|msclkid|mc_\w+|srsltid|_ga|gad_source|gbraid|wbraid)$/i;

/** The product page as we store it: http(s), without #hash or tracking tags. null if it isn't a usable URL. */
export function cleanUrl(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > 2048) return null;
  let u;
  try { u = new URL(input.trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (TRACKING_PARAMS.test(k)) u.searchParams.delete(k);
  return u.href;
}

/** Is this the page of a tracked product? Also when the link you added sends you on to another address. */
export const isPageOf = (p, url) => p.url === url || (!!p.finalUrl && cleanUrl(p.finalUrl) === url);

const shopName = (url) => new URL(url).hostname.replace(/^www\./, '');

/** A list name: trimmed, single spaces, 1–60 characters. null if not valid. */
export function listName(input) {
  const name = typeof input === 'string' ? input.trim().replace(/\s+/g, ' ') : '';
  return name && name.length <= 60 ? name : null;
}

const iso = (t) => new Date(t).toISOString();

const noPriceError = (picked) => (picked
  ? 'The price you picked is no longer on the page. Use “Pick price” to click it again.'
  : 'No price found on the page. Use “Pick price” to click it on the page.');
export const GONE_ERROR = 'The shop says this page no longer exists. Check the link, or stop tracking it.';

const isCode = (c) => /^[A-Z]{3}$/.test(c ?? '');
/** Prices in different currencies can't be compared. */
export const otherCurrency = (p, r) => !!p.price && isCode(p.currency) && isCode(r.currency) && p.currency !== r.currency;

/** A new product from its first page read (r: see content/extract.js). */
export function newProduct(id, url, r, now) {
  return {
    id, url, finalUrl: r.finalUrl ?? null, shop: shopName(url),
    title: r.title ?? null, image: r.image ?? null, description: r.description ?? null, brand: r.brand ?? null, sku: r.sku ?? null,
    currency: r.currency ?? null, price: r.price ?? null, originalPrice: r.price !== null ? (r.originalPrice ?? null) : null,
    availability: r.availability ?? null,
    startPrice: r.price ?? null, lowestPrice: r.price ?? null, previousPrice: null,
    addedAt: iso(now), checkedAt: iso(now), changedAt: null, error: r.price === null ? noPriceError(false) : null,
    targetPrice: null, notify: true, listIds: [], selector: null,
    needsTab: r.needsTab ?? false, // the price only shows in a real page (see background/pages.js readPage)
    triedWithoutTabAt: r.triedWithoutTabAt ?? null,
  };
}

/** The first price-history row of a new product (none without a price). */
export const firstHistory = (p) => (p.price === null ? [] : [{ at: p.addedAt, price: p.price, originalPrice: p.originalPrice, availability: p.availability }]);

/**
 * A new page read for an existing product. Returns the updated product, a history row to add (or null) and
 * `changed`: a price change, a first price, or back in stock.
 */
export function applyRead(before, lastRow, r, now) {
  const t = iso(now);
  if (otherCurrency(before, r)) {
    const error = `The shop now shows this price in ${r.currency} instead of ${before.currency}. Use “Pick price” to continue in ${r.currency}.`;
    return { product: { ...before, checkedAt: t, error }, row: null, changed: false };
  }
  // A price of 0 saved by version 1.1 or older was a sold-out product, not a price
  const p = { ...before, price: before.price || null, startPrice: before.startPrice || null, lowestPrice: before.lowestPrice || null, previousPrice: before.previousPrice || null };
  const hasPrice = r.price !== null;
  const priceChanged = hasPrice && p.price !== null && r.price !== p.price;
  const soldOut = r.availability === 'Out of stock' && p.price !== null; // many shops then hide the price: not a problem
  const product = {
    ...p,
    finalUrl: hasPrice ? (r.finalUrl ?? p.finalUrl) : p.finalUrl, // without a price it may be the shop's home page
    title: r.title ?? p.title, image: r.image ?? p.image, description: r.description ?? p.description,
    brand: r.brand ?? p.brand, sku: r.sku ?? p.sku, currency: r.currency ?? p.currency, availability: r.availability ?? p.availability,
    price: hasPrice ? r.price : p.price, // no price found: keep the last known one
    originalPrice: hasPrice ? (r.originalPrice ?? null) : p.originalPrice,
    startPrice: p.startPrice ?? r.price,
    lowestPrice: hasPrice ? Math.min(p.lowestPrice ?? r.price, r.price) : p.lowestPrice,
    previousPrice: priceChanged ? p.price : p.previousPrice,
    changedAt: priceChanged ? t : p.changedAt,
    checkedAt: t, error: hasPrice || soldOut ? null : noPriceError(!!p.selector),
    needsTab: hasPrice && typeof r.needsTab === 'boolean' ? r.needsTab : (p.needsTab ?? false),
    triedWithoutTabAt: r.triedWithoutTabAt ?? p.triedWithoutTabAt ?? null,
  };
  const row = hasPrice && (!lastRow || lastRow.price !== r.price || lastRow.originalPrice !== (r.originalPrice ?? null) || (r.availability && lastRow.availability !== r.availability))
    ? { at: t, price: r.price, originalPrice: r.originalPrice ?? null, availability: r.availability ?? null }
    : null;
  const backInStock = r.availability === 'In stock' && !!p.availability && p.availability !== 'In stock';
  return { product, row, changed: priceChanged || (hasPrice && p.price === null) || backInStock };
}

/**
 * Does this change count on the toolbar icon? A price drop or back in stock counts, as the bell on the product says:
 * off → never; with a target price → only at or below that price; otherwise always.
 */
export function isNews(before, after) {
  if (!after.notify) return false;
  if (after.targetPrice !== null && !(after.price !== null && after.price <= after.targetPrice)) return false;
  const dropped = before.price !== null && after.price !== null && after.price < before.price;
  const backInStock = !!before.availability && before.availability !== 'In stock' && after.availability === 'In stock';
  return dropped || backInStock;
}

/**
 * Products due for a scheduled check, oldest first. A round takes minutes, so products are checked a while after the
 * alarm: at the next alarm everything not checked in the last half interval is due, or late ones would skip a round.
 * Pages that no longer exist are tried once a day.
 */
export function dueProducts(products, intervalMinutes, now) {
  const time = (p) => (p.checkedAt ? Date.parse(p.checkedAt) : 0);
  const wait = (p) => (p.error === GONE_ERROR ? Math.max(intervalMinutes / 2, 23 * 60) : intervalMinutes / 2);
  return products.filter((p) => time(p) <= now - wait(p) * 60_000).sort((a, b) => time(a) - time(b));
}

export function money(value, currency) {
  if (value === null || value === undefined) return '—';
  try { return new Intl.NumberFormat('en-GB', { style: 'currency', currency: currency || 'EUR' }).format(value); }
  catch { return `${value.toFixed(2)} ${currency ?? ''}`.trim(); }
}

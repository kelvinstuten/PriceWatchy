// The page reader, on small stand-ins for a page (node has no DOM): which product is this page about, and what is a price.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractProduct } from '../content/extract.js';

const URL_ = 'https://shop.nl/lamp';
const product = (name, price, extra = {}) => ({ '@type': 'Product', name, ...(price === undefined ? {} : { offers: { price, priceCurrency: 'EUR' } }), ...extra });

function page(h1, ld, { picked = {}, meta = {} } = {}) {
  const text = (t) => ({ textContent: t, getAttribute: () => null });
  return {
    title: `${h1} | Shop`, body: { innerText: '' },
    querySelector: (s) => {
      const m = s.match(/^meta\[property="([^"]+)"/);
      if (m) return m[1] in meta ? { getAttribute: () => meta[m[1]] } : null;
      return s in picked ? text(picked[s]) : null;
    },
    querySelectorAll: (s) => (s === 'h1' ? [text(h1)] : s.startsWith('script') ? ld.map((x) => text(JSON.stringify(x))) : []),
  };
}
const read = (doc, selector = null) => { globalThis.document ??= {}; return extractProduct(selector, true, doc, URL_); };

test('a related product never stands in for the one the page is about', () => {
  let r = read(page('Main lamp', [product('Main lamp'), product('Cheap bulb', 5)]));
  assert.deepEqual([r.title, r.price], ['Main lamp', null]);
  r = read(page('Main lamp', [product('Lamp', 5), product('Main lamp', 100)]));
  assert.deepEqual([r.title, r.price], ['Main lamp', 100]);
  r = read(page('Main lamp', [product('Main lamp'), product('Main lamp', 100)])); // described twice, once without a price
  assert.equal(r.price, 100);
  r = read(page('Welkom', [product('Something else'), product('Tafellamp', 30)])); // nothing fits: the first with a price
  assert.equal(r.price, 30);
  r = read(page('Welkom', [product('Bulb', 5), product('Tafellamp', 30, { url: '/lamp' })])); // its address says which one
  assert.equal(r.price, 30);
});

test('0 is not a price', () => {
  assert.equal(read(page('Main lamp', [product('Main lamp', 0)])).price, null);
  assert.equal(read(page('Main lamp', [product('Main lamp', '0.00')])).price, null);
});

test('a picked price wins, and when it is gone nothing else is guessed', () => {
  const ld = [product('Main lamp', 100)];
  assert.equal(read(page('Main lamp', ld, { picked: { '#p': '€ 80,00' } }), '#p').price, 80);
  assert.equal(read(page('Main lamp', ld), '#p').price, null);
});

test('a currency symbol becomes its code', () => {
  const r = read(page('Main lamp', [], { meta: { 'product:price:amount': '12.50', 'product:price:currency': '€' } }));
  assert.deepEqual([r.price, r.currency], [12.5, 'EUR']);
});

test('a page swapped without loading is not trusted, except in a tab the extension opened itself', () => {
  const doc = page('Product B', [product('Product A', 10)], { picked: { '#p': '€ 200,00' } });
  const real = [globalThis.document, performance.getEntriesByType];
  globalThis.document = doc;
  performance.getEntriesByType = () => [{ name: 'https://shop.nl/product-a', responseStatus: 200 }];
  try {
    const own = extractProduct(null, false, doc, URL_);
    assert.deepEqual([own.stale, own.price, own.title], [true, null, null]);
    const picked = extractProduct('#p', false, doc, URL_);
    assert.deepEqual([picked.price, picked.currency, picked.title], [200, 'EUR', null]);
    assert.deepEqual([extractProduct(null, true, doc, URL_).stale, extractProduct(null, true, doc, URL_).price], [false, 10]);
  } finally { [globalThis.document, performance.getEntriesByType] = real; }
});

test('an absurdly long price or description does not slow reading down', () => {
  const start = performance.now();
  const r = read(page('Main lamp', [product('Main lamp', ','.repeat(500_000) + '5', { description: '<a'.repeat(500_000) })]));
  assert.equal(r.price, null);
  assert.ok(performance.now() - start < 2000);
});

test('prices and currencies the way shops write them', () => {
  const cases = {
    '€ 1.299,00': [1299, 'EUR'], '1.299,-': [1299, null], '1 299,00 €': [1299, 'EUR'], '£1,299.00': [1299, 'GBP'], "CHF 1'299.00": [1299, 'CHF'],
    '2 voor € 5,00': [5, 'EUR'], '-20% € 80,00': [80, 'EUR'], '3-pack €9.99': [9.99, 'EUR'], '128GB € 569,00': [569, 'EUR'], '19,99€ 29,99€': [19.99, 'EUR'],
    '€19,99€19,99': [19.99, 'EUR'], 'C$ 10': [10, 'CAD'], '10 zł': [10, 'PLN'], '1 299 kr': [1299, null], '129': [129, null], '$ 1,234,567.89': [1234567.89, 'USD'],
  };
  for (const [text, want] of Object.entries(cases)) {
    const r = read(page('Main lamp', [], { picked: { '#p': text } }), '#p');
    assert.deepEqual([r.price, r.currency], want, text);
  }
});

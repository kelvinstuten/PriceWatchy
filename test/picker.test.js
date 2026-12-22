// The "click the price" bar, on a stand-in page: only the user's own click may choose the price.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startPicker } from '../content/picker.js';

test("a click sent by the page itself is ignored; the user's click picks the price", () => {
  const part = () => ({ style: {}, addEventListener: () => {}, hidden: true, textContent: '' });
  const body = {};
  const price = { textContent: '€ 45,00', parentElement: body, getAttribute: (a) => (a === 'data-testid' ? 'price' : null), getBoundingClientRect: () => ({ left: 0, top: 0, width: 1, height: 1 }) };
  const on = {}, sent = [];
  globalThis.window = {};
  globalThis.CSS = { escape: (s) => s };
  globalThis.chrome = { runtime: { sendMessage: (m) => sent.push(m) } };
  globalThis.document = {
    body, documentElement: { appendChild: () => {} },
    createElement: () => ({ style: {}, remove: () => {}, attachShadow: () => ({ querySelector: part }) }),
    elementFromPoint: () => price, querySelectorAll: () => [price],
    addEventListener: (type, f) => { on[type] = f; }, removeEventListener: () => {},
  };
  const event = (isTrusted) => ({ isTrusted, clientX: 1, clientY: 1, composedPath: () => [], preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  startPicker(7);
  on.mousemove(event(true));
  on.click(event(false));
  assert.deepEqual(sent, []);
  on.click(event(true));
  assert.deepEqual(sent, [{ type: 'picked', productId: 7, selector: '[data-testid="price"]' }]);
});

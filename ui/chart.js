// The price history of one product: a step chart up to "now" and a table of every change.
import { dateTime, esc, money } from './format.js';

/** rows: the product's history (oldest first). width: the list's width in pixels, so text isn't stretched. */
export function historyHtml(p, rows, width) {
  if (!rows) return '<div class="sub">Loading…</div>';
  const pts = rows.filter((r) => r.price !== null);
  if (!pts.length) return '<div class="sub">No prices yet.</div>';

  const W = Math.max(260, Math.round(width - 32));
  const H = 180, padL = 10, padR = 14, padT = 24, padB = 30;
  const t0 = new Date(pts[0].at).getTime();
  const t1 = Math.max(Date.now(), t0 + 60_000);
  const minP = Math.min(...pts.map((r) => r.price)), maxP = Math.max(...pts.map((r) => r.price));
  const [lo, hi] = minP === maxP ? [minP - 1, maxP + 1] : [minP, maxP]; // a flat line sits in the middle
  const x = (t) => padL + ((t - t0) / (t1 - t0)) * (W - padL - padR);
  const y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);

  let line = '';
  pts.forEach((r, i) => {
    const tx = x(new Date(r.at).getTime()), ty = y(r.price);
    line += i === 0 ? `M${tx},${ty}` : `H${tx}V${ty}`;
  });
  line += `H${x(t1)}`;

  // Guides at the highest and lowest price (one when the price never changed)
  const guide = (v) => `<line x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}" stroke="var(--border)" stroke-dasharray="3 4"/>
    <text x="${padL}" y="${y(v) - 6}" font-size="11" fill="var(--muted)">${esc(money(v, p.currency))}</text>`;
  const guides = minP === maxP ? guide(maxP) : guide(maxP) + guide(minP);

  // Time axis: start, every change where there's room, and "Now". Short spans show times instead of dates.
  const short = t1 - t0 < 36 * 3600_000;
  const today = new Date().toDateString();
  const label = (t) => {
    const d = new Date(t);
    const day = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    if (!short) return day;
    const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === today ? time : `${day}, ${time}`;
  };
  const ticks = [{ t: t0, text: label(t0), anchor: 'start' }];
  for (const r of pts.slice(1)) {
    const t = new Date(r.at).getTime();
    if (x(t) - x(ticks.at(-1).t) >= 70 && x(t1) - x(t) >= 60) ticks.push({ t, text: label(t), anchor: 'middle' });
  }
  ticks.push({ t: t1, text: 'Now', anchor: 'end' });
  const axis = ticks.map((k) => `<line x1="${x(k.t)}" x2="${x(k.t)}" y1="${H - padB + 4}" y2="${H - padB + 8}" stroke="var(--muted)"/>
    <text x="${k.anchor === 'end' ? W - padR : x(k.t)}" y="${H - 8}" font-size="11" fill="var(--muted)" text-anchor="${k.anchor}">${esc(k.text)}</text>`).join('');
  const dots = pts.map((r) => `<circle cx="${x(new Date(r.at).getTime())}" cy="${y(r.price)}" r="3.5" fill="var(--accent)"><title>${esc(dateTime(r.at))}: ${esc(money(r.price, p.currency))}</title></circle>`).join('');

  const chart = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Price history from ${esc(dateTime(pts[0].at))} until now">
    ${guides}
    <line x1="${padL}" x2="${W - padR}" y1="${H - padB + 4}" y2="${H - padB + 4}" stroke="var(--border)"/>
    ${axis}
    <path d="${line}" fill="none" stroke="var(--accent)" stroke-width="2"/>
    ${dots}
  </svg>`;

  const tableRows = [...pts].reverse().map((r, i, newestFirst) => {
    const prev = newestFirst[i + 1];
    const diff = prev ? r.price - prev.price : 0;
    const badge = diff ? `<span class="badge ${diff < 0 ? 'down' : 'up'}">${diff < 0 ? '▼' : '▲'} ${esc(money(Math.abs(diff), p.currency))}</span>` : '';
    return `<tr><td>${esc(dateTime(r.at))}</td><td class="num">${esc(money(r.price, p.currency))}</td><td>${badge}</td><td>${r.originalPrice ? `<span class="was">${esc(money(r.originalPrice, p.currency))}</span>` : ''}</td><td>${esc(r.availability ?? '')}</td></tr>`;
  }).join('');
  return `${chart}<table><thead><tr><th>Date</th><th class="num">Price</th><th>Change</th><th>Was</th><th>Stock</th></tr></thead><tbody>${tableRows}</tbody></table>`;
}

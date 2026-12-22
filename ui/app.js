// The app page (ui/app.html) and the toolbar popup (ui/app.html?view=popup): products, lists, panels, price chart.
// Data comes from the background worker ({ cmd: 'state' }); every change is a command to it. When anything changes
// (a check, another tab, sync), chrome.storage reports it and the page redraws.
import { historyHtml } from './chart.js';
import { ago, dateTime, dayLabel, esc, money, parseAmount, priceHtml, safeUrl } from './format.js';
import { KEY_ICON, menuHtml, setupMenu } from './menu.js';
import { send } from './send.js';

const $ = (s) => document.querySelector(s);
const IS_POPUP = document.documentElement.classList.contains('popup');
const BACKUP_REMIND_DAYS = 30;
const readSetting = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const saveSetting = (key, value) => { try { localStorage.setItem(key, value); } catch { /* not remembered */ } };

// ---------- State ----------

let data = { products: [], lists: [], unseen: [], settings: {}, lastCheckAt: null, checking: false };
const highlighted = new Set(); // changed since you last looked: stays marked while this page is open
const histories = new Map();
let currentList = 'all';
let filter = 'all';
let compact = IS_POPUP || readSetting('view') !== 'comfortable';
let panel = null; // the one open panel: { kind: 'history' | 'notify' | 'lists', id }
let creatingList = false, renamingList = false;
let creatingListFor = null; // product whose Lists panel shows the "new list" field
let pendingTarget = null; // product where "Target" is chosen but no price saved yet

function msg(text, isError = false) {
  $('#msg').textContent = text;
  $('#msg').className = `msg${isError ? ' err' : ''}`;
}

async function load() {
  data = await send('state');
  for (const id of data.unseen) highlighted.add(id);
  if (currentList !== 'all' && !data.lists.some((l) => l.id === currentList)) currentList = 'all';
  if (panel?.kind === 'history') histories.set(panel.id, await send('history', { productId: panel.id }));
  if (document.visibilityState === 'visible' && data.unseen.length) send('seen').catch(() => {}); // clears the number on the icon
  if (!busy()) render();
}

/** Don't redraw under the user's hands: while typing a name or price, a delete waits for its second click, or the menu is open. */
function busy() {
  const active = document.activeElement;
  return (active?.tagName === 'INPUT' && !!active.closest('#sidebar, #listHeader, .panel'))
    || !!document.querySelector('[data-armed], #settingsMenu[open]');
}

// ---------- Helpers for products ----------

const activeList = () => (currentList === 'all' ? null : data.lists.find((l) => l.id === currentList) ?? null);
const inList = (p, listId) => p.listIds.includes(listId);
const notifyMode = (p) => (!p.notify ? 'off' : p.targetPrice !== null ? 'target' : 'all');
const isDrop = (p) => p.startPrice !== null && p.price !== null && p.price < p.startPrice; // cheaper than when added
const onSale = (p) => p.originalPrice !== null && p.price !== null && p.originalPrice > p.price;

function matchesFilter(p) {
  if (filter === 'down') return isDrop(p);
  if (filter === 'sale') return onSale(p);
  if (filter === 'error') return !!p.error;
  return true;
}

/** Prices added up per currency, e.g. "€414.95" or "€120.00 + US$57.00". */
function totals(items, key) {
  const sums = new Map();
  for (const p of items) if (p[key] !== null) sums.set(p.currency || 'EUR', (sums.get(p.currency || 'EUR') ?? 0) + p[key]);
  return sums;
}
const totalsText = (sums) => (sums.size ? [...sums].map(([cur, v]) => money(Math.round(v * 100) / 100, cur)).join(' + ') : '—');

const svg = (paths) => `<svg class="ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const BELL = '<path d="M10 5a2 2 0 1 1 4 0a7 7 0 0 1 4 6v3a4 4 0 0 0 2 3H4a4 4 0 0 0 2-3v-3a7 7 0 0 1 4-6"/><path d="M9 17v1a3 3 0 0 0 6 0v-1"/>';
const ICON = {
  history: svg('<path d="M4 19h16"/><path d="M4 15l4-6l4 3l4-6l4 4"/>'),
  all: svg(BELL),
  target: svg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="0.5"/>'),
  off: svg(`${BELL}<path d="M3 3l18 18"/>`),
  lists: svg('<path d="M9 6h11"/><path d="M9 12h11"/><path d="M9 18h11"/><path d="M5 6v.01"/><path d="M5 12v.01"/><path d="M5 18v.01"/>'),
  check: svg('<path d="M20 11a8.1 8.1 0 0 0-15.5-2m-.5-4v4h4"/><path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4"/>'),
  pick: svg('<path d="M5 4l5.5 15l2.3-6.2L19 10.5z"/>'),
  delete: svg('<path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4h6v3"/>'),
  tick: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
};
const BELL_TITLE = { all: 'Counts every price drop', target: 'Counts only at or below your target price', off: "Doesn't count changes for this product" };
/** Compact: icon only. Comfortable: icon with a text label. */
const buttonContent = (icon, label) => (compact ? icon : `${icon}<span class="lbl">${esc(label)}</span>`);

// ---------- Drawing ----------

/** Finds the focused button or link again after a redraw, so keyboard users keep their place. */
function focusedSelector() {
  const el = document.activeElement;
  const card = el.closest('.card');
  const attr = ['data-act', 'data-notify', 'data-list-toggle', 'data-list', 'data-menu', 'data-close-message'].find((a) => el.hasAttribute(a));
  const own = attr ? `[${attr}="${el.getAttribute(attr)}"]` : el.matches('a.title') ? 'a.title' : el.matches('summary') ? '#settingsMenu > summary' : el.id ? `#${el.id}` : null;
  return own && (card ? `.card[data-id="${card.dataset.id}"] ${own}` : own);
}

function render() {
  const focused = focusedSelector();
  const remindBackup = needsBackup();
  $('#menuSlot').innerHTML = menuHtml(remindBackup);
  $('#banner').innerHTML = showWelcome() ? welcomeBannerHtml() : remindBackup ? backupBannerHtml() : '';
  $('#status').textContent = statusText();
  document.body.classList.toggle('compact', compact);
  document.querySelectorAll('#viewToggle button').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.view === 'compact') === compact)));
  renderSidebar();
  renderListHeader();
  renderProducts();
  if (focused && document.activeElement === document.body) document.querySelector(focused)?.focus({ preventScroll: true });
}

function statusText() {
  const every = { 60: 'hour', 180: '3 hours', 360: '6 hours', 720: '12 hours', 1440: 'day' }[data.settings.interval] ?? `${data.settings.interval} min`;
  return `Checks every ${every}${data.checking ? ' · checking now…' : data.lastCheckAt ? ` · last run ${ago(data.lastCheckAt)}` : ''}`;
}

/** A new, empty device: show how to bring products over from another computer (until done or closed). */
const showWelcome = () => !data.products.length && !data.settings.sync && !data.settings.welcomeClosed;

/**
 * With sync on, products are also in the browser account. Otherwise a reminder 30 days after the last backup,
 * or 30 days after the reminder was closed.
 */
function needsBackup() {
  const { sync, lastBackupAt, backupReminderClosedAt } = data.settings;
  const last = Math.max(Date.parse(lastBackupAt ?? 0) || 0, Date.parse(backupReminderClosedAt ?? 0) || 0);
  return data.products.length > 0 && !sync && Date.now() - last > BACKUP_REMIND_DAYS * 86_400_000;
}

const closeButton = (which) => `<button type="button" class="banner-close" data-close-message="${which}" title="Close" aria-label="Close">×</button>`;

function welcomeBannerHtml() {
  return `<div class="banner">${KEY_ICON}<span><b>Already using PriceWatchy on another computer?</b> Turn on sync to bring your products over (the same browser, signed in to the same account), or restore a backup file. New here? Just add your first product.</span>
    <span class="banner-actions"><button type="button" data-menu="sync">Turn on sync</button><button type="button" data-menu="restore">Restore a backup</button></span>${closeButton('welcome')}</div>`;
}

function backupBannerHtml() {
  const n = data.products.length;
  const why = data.settings.lastBackupAt ? 'Your last backup is over a month old.' : `Keep your ${n} product${n === 1 ? '' : 's'} safe in case you remove the extension or switch computers.`;
  return `<div class="banner">${KEY_ICON}<span><b>Your products only live in this browser.</b> ${why}</span>
    <span class="banner-actions"><button type="button" data-menu="backup">Download backup</button><button type="button" data-menu="sync">Turn on sync</button><button type="button" class="link" data-menu="advanced">Advanced</button></span>${closeButton('backup')}</div>`;
}

$('#banner').addEventListener('click', (e) => {
  const close = e.target.closest('[data-close-message]');
  if (!close) return;
  const which = close.dataset.closeMessage;
  act('closeMessage', { which }, which === 'backup' ? "OK, we'll remind you again in 30 days." : 'You can always turn on sync or restore a backup under Settings.');
});

function renderSidebar() {
  const item = (id, name, n) => `<button class="nav-item" data-list="${esc(id)}" aria-current="${currentList === id}"><span class="nm">${esc(name)}</span><span class="n">${n}</span></button>`;
  $('#sidebar').innerHTML = `
    <div class="side-label">Lists</div>
    ${item('all', 'All products', data.products.length)}
    ${data.lists.map((l) => item(l.id, l.name, data.products.filter((p) => inList(p, l.id)).length)).join('')}
    ${creatingList
      ? '<form class="inline-form" id="newListForm"><input id="newListName" maxlength="60" placeholder="List name" aria-label="New list name" required><button type="submit">Add</button></form>'
      : '<button class="nav-item nav-new" id="newListBtn">+ New list</button>'}`;
  if (creatingList) $('#newListName').focus();
}

function renderListHeader() {
  const l = activeList();
  $('#urlInput').placeholder = l ? `Paste a product page URL to add to “${l.name}”…` : 'Paste a product page URL…';
  const items = l ? data.products.filter((p) => inList(p, l.id)) : data.products;
  if (!l && !items.length) { $('#listHeader').innerHTML = ''; return; } // nothing to add up yet
  const now = totals(items, 'price'), then = totals(items, 'startPrice');
  let diffText = '—', diffClass = '';
  if (now.size) {
    const diffs = [...now].map(([cur, v]) => [cur, Math.round((v - (then.get(cur) ?? v)) * 100) / 100]).filter(([, d]) => d !== 0);
    diffText = diffs.length ? diffs.map(([cur, d]) => `${money(Math.abs(d), cur)} ${d < 0 ? 'cheaper' : 'more'}`).join(' · ') : 'No change';
    diffClass = diffs.length && diffs.every(([, d]) => d < 0) ? 'good' : diffs.length && diffs.every(([, d]) => d > 0) ? 'bad' : '';
  }
  const metrics = `
    <div class="metrics">
      <div class="metric"><div class="k">Total now</div><div class="v">${esc(totalsText(now))}</div></div>
      <div class="metric"><div class="k">When added</div><div class="v">${esc(totalsText(then))}</div></div>
      <div class="metric"><div class="k">Difference</div><div class="v ${diffClass}">${esc(diffText)}</div></div>
    </div>`;
  if (!l) { $('#listHeader').innerHTML = metrics; return; } // All products: only the totals
  $('#listHeader').innerHTML = `
    <div class="list-head">
      ${renamingList
        ? `<form class="inline-form" id="renameForm" style="flex:1;max-width:360px"><input id="renameInput" maxlength="60" value="${esc(l.name)}" aria-label="List name" required><button type="submit">Save</button><button type="button" id="renameCancel">Cancel</button></form>`
        : `<h2>${esc(l.name)}</h2>`}
      <div class="head-actions">
        ${renamingList ? '' : '<button id="renameBtn">Rename</button>'}
        <button id="deleteListBtn" title="Its products stay in All products">Delete list</button>
      </div>
    </div>
    ${metrics}`;
  if (renamingList) $('#renameInput').select();
}

function renderProducts() {
  const l = activeList();
  const base = l ? data.products.filter((p) => inList(p, l.id)) : data.products;
  const shown = base.filter(matchesFilter);
  $('#count').textContent = `${shown.length} of ${base.length} products`;
  const empty = !data.products.length ? (IS_POPUP ? 'No products yet. Open a product page in a shop and click Track this page.' : 'No products yet. Paste a product page URL above to get started.')
    : l && !base.length ? 'This list is empty. Paste a URL above to add a product to it, or open “Lists” on any product in All products.'
      : !shown.length ? 'No products match this filter.' : null;
  $('#list').innerHTML = empty ? `<div class="empty-state">${esc(empty)}</div>` : shown.map(cardHtml).join('');
}

function cardHtml(p) {
  const img = safeUrl(p.image);
  const link = safeUrl(p.finalUrl || p.url);
  const sale = onSale(p);
  const mode = notifyMode(p);
  const open = (kind) => panel?.kind === kind && panel.id === p.id;
  return `
    <article class="card ${highlighted.has(p.id) ? 'highlight' : ''}" data-id="${esc(p.id)}">
      <div class="row">
        <a class="thumb-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer" tabindex="-1" aria-hidden="true">${img ? `<img class="thumb" src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<div class="thumb empty">🛍</div>'}</a>
        <div>
          <a class="title" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${esc(p.title || p.url)}</a>
          <div class="meta">
            <span>${esc(p.shop)}</span>
            <span title="Added on ${esc(new Date(p.addedAt).toLocaleString('en-GB', { dateStyle: 'full', timeStyle: 'short' }))}">· Added ${esc(dayLabel(p.addedAt))}</span>
            ${p.brand ? `<span>· ${esc(p.brand)}</span>` : ''}
            ${p.availability ? `<span>· ${esc(p.availability)}</span>` : ''}
            ${p.sku ? `<span class="sku">· ${esc(p.sku)}</span>` : ''}
          </div>
          ${p.description ? `<div class="desc">${esc(p.description)}</div>` : ''}
        </div>
        <div class="price-col">
          <div>${sale ? `<span class="was">${esc(money(p.originalPrice, p.currency))}</span>` : ''}<span class="price">${priceHtml(p.price, p.currency)}</span></div>
          <div class="badges">
            ${changeBadge(p)}
            ${sale ? `<span class="badge down">−${Math.round((1 - p.price / p.originalPrice) * 100)}% off</span>` : ''}
            ${targetBadge(p)}
          </div>
          <div class="stats">Lowest ${esc(money(p.lowestPrice, p.currency))} · Start ${esc(money(p.startPrice, p.currency))}</div>
          <div class="stats">Checked ${esc(ago(p.checkedAt))}</div>
        </div>
      </div>
      ${p.error ? `<div class="error"><span class="badge warn">⚠ ${esc(p.error)}</span></div>` : ''}
      <div class="actions">
        <button data-act="history" title="Price history" aria-label="Price history" aria-expanded="${open('history')}">${buttonContent(ICON.history, open('history') ? 'Hide history' : 'Price history')}</button>
        <button data-act="notify" title="${BELL_TITLE[mode]}" aria-label="${BELL_TITLE[mode]}" aria-expanded="${open('notify')}" class="${mode === 'target' ? 'ic-target' : ''}">${buttonContent(ICON[mode], 'Notify')}</button>
        <button data-act="lists" title="Lists" aria-label="Lists" aria-expanded="${open('lists')}">${buttonContent(ICON.lists, 'Lists')}</button>
        <button data-act="check" title="Check now" aria-label="Check now">${buttonContent(ICON.check, 'Check')}</button>
        <button data-act="pick" title="Pick price: wrong or missing? Click the right one on the page" aria-label="Pick price">${buttonContent(ICON.pick, 'Pick price')}</button>
        <button data-act="delete" title="Stop tracking" aria-label="Stop tracking">${buttonContent(ICON.delete, 'Delete')}</button>
      </div>
      ${open('notify') ? notifyPanelHtml(p) : ''}
      ${open('lists') ? listsPanelHtml(p) : ''}
      ${open('history') ? `<div class="history">${historyHtml(p, histories.get(p.id), $('#list').clientWidth || 600)}</div>` : ''}
    </article>`;
}

function changeBadge(p) {
  // Since the product was added; hovering also shows the most recent change
  if (p.startPrice === null || p.price === null || p.startPrice === p.price) return '';
  const diff = p.price - p.startPrice;
  const pct = (diff / p.startPrice) * 100;
  const last = p.previousPrice !== null && p.changedAt ? ` · last change ${dateTime(p.changedAt)}, from ${money(p.previousPrice, p.currency)}` : '';
  const title = `Since you added it ${dayLabel(p.addedAt)}: ${money(p.startPrice, p.currency)} → ${money(p.price, p.currency)}${last}`;
  return `<span class="badge ${diff < 0 ? 'down' : 'up'}" title="${esc(title)}">${diff < 0 ? '▼' : '▲'} ${esc(money(Math.abs(diff), p.currency))} (${pct > 0 ? '+' : ''}${pct.toFixed(1)}%)</span>`;
}

function targetBadge(p) {
  if (p.targetPrice === null || !p.notify) return '';
  return p.price !== null && p.price <= p.targetPrice
    ? `<span class="badge down" title="At or below your target of ${esc(money(p.targetPrice, p.currency))}">🎯 Target reached</span>`
    : `<span class="badge target" title="Target price">🎯 ${esc(money(p.targetPrice, p.currency))}</span>`;
}

function notifyPanelHtml(p) {
  // While choosing "Target" without a saved target, show the price field before anything is saved
  const mode = pendingTarget === p.id ? 'target' : notifyMode(p);
  const option = (value, label) => `<button type="button" role="radio" aria-checked="${mode === value}" data-notify="${value}">${ICON[value]}<span>${label}</span></button>`;
  const suggestion = p.price !== null ? (Math.floor(p.price * 0.9 * 100) / 100).toFixed(2) : '';
  const hint = { all: 'Every price drop and back in stock count on the icon.', target: 'Only counts at or below this price. Back in stock follows this setting too.', off: "Prices are still checked; changes just don't count on the icon." }[mode];
  return `<div class="panel">
    <div class="k">Count on the icon</div>
    <div class="nrow">
      <div class="nseg" role="radiogroup" aria-label="Count on the icon">${option('all', 'Every drop')}${option('target', 'Target')}${option('off', 'Off')}</div>
      ${mode === 'target' ? `<form class="nprice" data-target-form>
        <span>at or below</span>
        <input type="text" inputmode="decimal" autocomplete="off" spellcheck="false" placeholder="${esc(suggestion)}" value="${p.targetPrice !== null ? p.targetPrice.toFixed(2) : ''}" aria-label="Target price">
        <button type="submit">Save</button>
      </form>` : ''}
    </div>
    <div class="sub nhint">${hint}</div>
  </div>`;
}

function listsPanelHtml(p) {
  const chips = data.lists.map((l) => {
    const on = inList(p, l.id);
    return `<button type="button" class="lchip" data-list-toggle="${esc(l.id)}" aria-pressed="${on}" title="${on ? 'Remove from' : 'Add to'} “${esc(l.name)}”">${on ? ICON.tick : ICON.plus}<span>${esc(l.name)}</span></button>`;
  }).join('');
  return `<div class="panel">
    <div class="k">In lists</div>
    <div class="list-chips">
      ${chips}
      ${creatingListFor === p.id
        ? '<form class="inline-form lchip-form" data-new-list-form><input maxlength="60" placeholder="List name" aria-label="New list name" required><button type="submit">Add</button></form>'
        : `<button type="button" class="lchip" data-new-list>${ICON.plus}<span>New list</span></button>`}
    </div>
  </div>`;
}

// ---------- Actions ----------

/** Runs a command, shows what happened and redraws (also when nothing changed, e.g. a rename to the same name). */
async function act(cmd, args, done) {
  try {
    const result = await send(cmd, args);
    if (done) msg(done);
    return result ?? true;
  } catch (err) {
    msg(err.message, true);
    return false;
  } finally {
    render();
  }
}

let revealPanel = false; // the popup scrolls a panel into view once, right after it opens

/** Opens one panel and closes any other. Returns true if it is now open. */
function togglePanel(kind, id) {
  const wasOpen = panel?.kind === kind && panel.id === id;
  panel = wasOpen ? null : { kind, id };
  revealPanel = !wasOpen;
  creatingListFor = null;
  pendingTarget = null;
  return !wasOpen;
}

/** "Sure? Click again": a second click within 4 seconds confirms. Returns true on the confirming click. */
function confirmed(btn, label, restore) {
  if (btn.dataset.armed === '1') return true;
  btn.dataset.armed = '1';
  btn.textContent = label;
  btn.classList.add('danger');
  setTimeout(() => {
    if (!btn.isConnected) return;
    delete btn.dataset.armed;
    btn.innerHTML = restore;
    btn.classList.remove('danger');
    render(); // changes that came in meanwhile
  }, 4000);
  return false;
}

$('#addForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const l = activeList();
  $('#addBtn').disabled = true;
  msg('Opening the page and reading the product…');
  try {
    const p = await send('add', { url: $('#urlInput').value.trim(), listId: l ? l.id : null });
    $('#urlInput').value = '';
    const where = l ? ` to “${l.name}”` : '';
    if (p.addedToList) msg(`Already tracking ${p.title} — added it${where}.`);
    else if (p.price === null) msg(`Added${where}: ${p.title ?? p.shop} — no price in the page data, so it opened for you to click the price.`, true);
    else msg(`Added${where}: ${p.title} — ${money(p.price, p.currency)}`);
  } catch (err) { msg(err.message, true); }
  finally { $('#addBtn').disabled = false; }
});

$('#list').addEventListener('click', async (e) => {
  const card = e.target.closest('.card');
  if (!card) return;
  const id = Number(card.dataset.id);
  const p = data.products.find((x) => x.id === id);
  const btn = e.target.closest('button');
  if (!btn || !p) return;

  if (btn.dataset.act === 'history') {
    if (togglePanel('history', id)) histories.set(id, await send('history', { productId: id }));
    return render();
  }
  if (btn.dataset.act === 'notify' || btn.dataset.act === 'lists') { togglePanel(btn.dataset.act, id); return render(); }
  if (btn.dataset.act === 'pick') return act('pickPrice', { productId: id }, 'Click the price on the page that opened.');
  if (btn.dataset.act === 'check') {
    if (btn.classList.contains('spinning')) return;
    btn.classList.add('spinning');
    if (!compact) btn.querySelector('.lbl').textContent = 'Checking…';
    const result = await act('check', { productId: id });
    if (result?.queued) msg('Checking it right after the round that is running now.');
    return;
  }
  if (btn.dataset.act === 'delete') {
    if (!confirmed(btn, 'Sure? Click again', buttonContent(ICON.delete, 'Delete'))) return;
    btn.disabled = true;
    if (panel?.id === id) panel = null;
    return act('delete', { productId: id }, `Deleted: ${p.title ?? 'product'}`);
  }

  // Bell panel
  const mode = btn.dataset.notify;
  const name = p.title ?? 'this product';
  if (mode === 'all') return act('setNotify', { productId: id, notify: true, targetPrice: null }, `Every price drop of ${name} counts on the icon.`);
  if (mode === 'off') return act('setNotify', { productId: id, notify: false }, `Changes of ${name} no longer count on the icon. Prices are still checked.`);
  if (mode === 'target') {
    if (p.targetPrice !== null) return act('setNotify', { productId: id, notify: true }, `Counts when ${name} is at or below ${money(p.targetPrice, p.currency)}.`);
    pendingTarget = id; // ask for a price first
    render();
    return document.querySelector(`.card[data-id="${id}"] [data-target-form] input`)?.focus();
  }

  // Lists panel
  if (btn.dataset.newList !== undefined) {
    creatingListFor = id;
    render();
    return document.querySelector(`.card[data-id="${id}"] [data-new-list-form] input`)?.focus();
  }
  if (btn.dataset.listToggle) {
    const listId = Number(btn.dataset.listToggle);
    const adding = btn.getAttribute('aria-pressed') !== 'true';
    const listName = data.lists.find((l) => l.id === listId)?.name ?? 'list';
    btn.disabled = true;
    return act('setInList', { listId, productId: id, inList: adding }, adding ? `Added to “${listName}”.` : `Removed from “${listName}”.`);
  }
});

// Forms: the field is let go on submit, so the page can redraw (it doesn't while you're typing)
$('#list').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = Number(e.target.closest('.card').dataset.id);
  const p = data.products.find((x) => x.id === id);
  const input = e.target.querySelector('input');
  input.blur();
  if (e.target.matches('[data-target-form]')) {
    const value = parseAmount(input.value);
    if (!(value > 0)) { msg('Enter a target price above 0, e.g. 44.99', true); return input.focus(); }
    if (await act('setNotify', { productId: id, notify: true, targetPrice: value }, `Counts when ${p?.title ?? 'this product'} is at or below ${money(value, p?.currency)}.`)) {
      pendingTarget = null;
      render();
    }
  }
  if (e.target.matches('[data-new-list-form]') && input.value.trim()) {
    try {
      const list = await send('createList', { name: input.value });
      await send('setInList', { listId: list.id, productId: id, inList: true });
      creatingListFor = null;
      msg(`List “${list.name}” created and the product added.`);
    } catch (err) { msg(err.message, true); }
  }
});

$('#list').addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && creatingListFor !== null && e.target.closest('[data-new-list-form]')) { creatingListFor = null; render(); }
});

// A shop image that doesn't load becomes the bag icon
$('#list').addEventListener('error', (e) => {
  if (e.target.tagName === 'IMG') e.target.replaceWith(Object.assign(document.createElement('div'), { className: 'thumb empty', textContent: '🛍' }));
}, true);

// Sidebar: switch lists, create a list
$('#sidebar').addEventListener('click', (e) => {
  const nav = e.target.closest('button[data-list]');
  if (nav) {
    currentList = nav.dataset.list === 'all' ? 'all' : Number(nav.dataset.list);
    renamingList = false;
    return render();
  }
  if (e.target.closest('#newListBtn')) { creatingList = true; render(); }
});

$('#sidebar').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#newListName').blur();
  const name = $('#newListName').value.trim();
  if (!name) return;
  try {
    const list = await send('createList', { name });
    creatingList = false;
    currentList = list.id;
    msg(`List “${list.name}” created. Paste a URL to add products, or use “Lists” on a product.`);
  } catch (err) { msg(err.message, true); }
});

$('#sidebar').addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && creatingList) { creatingList = false; render(); }
});
$('#sidebar').addEventListener('focusout', () => {
  // An empty "new list" field closes when it loses focus
  setTimeout(() => { if (creatingList && !$('#sidebar').contains(document.activeElement) && !$('#newListName')?.value) { creatingList = false; render(); } }, 150);
});

// List header: rename, delete
$('#listHeader').addEventListener('click', async (e) => {
  const l = activeList();
  if (!l) return;
  if (e.target.closest('#renameBtn')) { renamingList = true; return render(); }
  if (e.target.closest('#renameCancel')) { renamingList = false; return render(); }
  const del = e.target.closest('#deleteListBtn');
  if (del && confirmed(del, 'Sure? Click again', 'Delete list')) {
    currentList = 'all';
    act('deleteList', { listId: l.id }, `List “${l.name}” deleted. Its products are still tracked.`);
  }
});

$('#listHeader').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#renameInput').blur();
  const l = activeList();
  if (l && await act('renameList', { listId: l.id, name: $('#renameInput').value })) {
    renamingList = false;
    render();
  }
});

$('#filters').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  filter = chip.dataset.filter;
  document.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
  render();
});

$('#viewToggle').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-view]');
  if (!b) return;
  compact = b.dataset.view === 'compact';
  saveSetting('view', compact ? 'compact' : 'comfortable');
  render();
});

$('#checkAll').addEventListener('click', async () => {
  const result = await act('checkAll', {});
  if (result) msg(result.started ? 'Checking all products…' : 'A check is already running.');
});

// The price chart is drawn at the list's width: redraw it when the window is resized
let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (panel?.kind === 'history') render(); }, 150);
});

// ---------- Popup only: the page you're on, the full app, panels in view ----------

if (IS_POPUP) {
  $('#trackTab').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    btn.disabled = true;
    msg('Reading the page…');
    try {
      const { product: p, existed, picking } = await send('trackTab', { tabId: tab?.id });
      if (picking) { msg('No price in the page data: click the price on the page.'); return setTimeout(() => window.close(), 1400); }
      else if (existed) msg(`You are already tracking this: ${p.title ?? p.shop}.`);
      else {
        const l = activeList(); // add it to the open list, like the app does
        if (l) await send('setInList', { listId: l.id, productId: p.id, inList: true });
        msg(`Added${l ? ` to “${l.name}”` : ''}: ${p.title ?? p.shop} — ${money(p.price, p.currency)}`);
      }
    } catch (err) { msg(err.message, true); }
    finally { btn.disabled = false; }
  });

  $('#openApp').addEventListener('click', () => send('openApp').then(() => window.close(), (err) => msg(err.message, true)));

  // An opened panel makes a card taller than the popup: scroll it into view (once, when it opens)
  new MutationObserver(() => {
    if (!revealPanel || !panel) return;
    const card = document.querySelector(`#list .card[data-id="${panel.id}"]`);
    if (!card?.querySelector('.history .sub, .history svg, .panel')) return;
    if (card.querySelector('.history .sub')?.textContent === 'Loading…') return; // wait for the chart
    revealPanel = false;
    requestAnimationFrame(() => card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }).observe($('#list'), { childList: true });
}

// ---------- Start ----------

setupMenu({ send, msg, productCount: () => data.products.length, isPopup: IS_POPUP });
// Updates wait while the menu is open (see busy): catch up when it closes
document.addEventListener('toggle', (e) => { if (e.target.id === 'settingsMenu' && !e.target.open) render(); }, true);

let reloadTimer;
const reload = () => { clearTimeout(reloadTimer); reloadTimer = setTimeout(() => load().catch((err) => msg(err.message, true)), 100); };
chrome.storage.onChanged.addListener(reload); // checks, other tabs, sync: the page follows
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reload(); });
setInterval(() => { $('#status').textContent = statusText(); }, 60_000); // keeps "last run … ago" current
load().catch((err) => msg(err.message, true));

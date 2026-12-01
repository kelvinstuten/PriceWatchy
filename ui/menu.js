// The Settings menu: download a backup, restore one, theme, and the Advanced page.
import { dayLabel, esc } from './format.js';

const icon = (paths) => `<svg class="ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const ICONS = {
  gear: icon('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>'),
  download: icon('<path d="M12 4v11"/><path d="M8 11l4 4 4-4"/><path d="M4 19h16"/>'),
  upload: icon('<path d="M12 15V4"/><path d="M8 8l4-4 4 4"/><path d="M4 19h16"/>'),
  theme: icon('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2"/>'),
  sliders: icon('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>'),
};
export const KEY_ICON = icon('<circle cx="8" cy="15" r="4"/><path d="M10.85 12.15L19 4"/><path d="M18 5l2 2"/><path d="M15 8l2 2"/>');

/** The menu button. remindBackup adds a dot when there's no recent backup. */
export function menuHtml(remindBackup) {
  const dot = remindBackup ? '<span class="warn-dot" title="No recent backup"></span>' : '';
  return `<details class="menu" id="settingsMenu">
    <summary aria-label="Settings">${ICONS.gear}<span>Settings</span>${dot}</summary>
    <div class="menu-pop" role="menu">
      <button data-menu="backup">${ICONS.download}<span>Download backup</span>${dot}</button>
      <button data-menu="restore">${ICONS.upload}<span>Restore a backup</span></button>
      <button data-menu="theme">${ICONS.theme}<span>Theme</span></button>
      <hr>
      <button data-menu="advanced">${ICONS.sliders}<span>Advanced</span></button>
    </div>
  </details>`;
}

/** Saves a backup file. Shared with the Advanced page. Returns the backup. */
export async function downloadBackup(send) {
  const backup = await send('exportBackup');
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([JSON.stringify(backup, null, 1)], { type: 'application/json' })),
    download: `pricewatchy-backup-${backup.exportedAt.slice(0, 10)}.json`,
  });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  return backup;
}

/** Lets the user choose a backup file: { backup, fileName }, { invalid: true }, or null when cancelled. */
export function chooseBackupFile() {
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'application/json,.json' });
    input.oncancel = () => resolve(null);
    input.onchange = async () => {
      try {
        const backup = JSON.parse(await input.files[0].text());
        resolve(backup?.format === 'pricewatchy-backup' && Array.isArray(backup.db?.products) ? { backup, fileName: input.files[0].name } : { invalid: true });
      } catch { resolve({ invalid: true }); }
    };
    input.click();
  });
}

/** Wires the menu. app: { send, msg, productCount(), isPopup } */
export function setupMenu(app) {
  document.addEventListener('click', (e) => {
    const menu = document.querySelector('#settingsMenu');
    if (menu && !e.target.closest('#settingsMenu')) menu.open = false; // a click outside closes it
    const item = e.target.closest('[data-menu]');
    if (!item) return;
    if (menu) menu.open = false;
    ({ backup, restore, sync: turnOnSync, theme: openTheme, advanced: openAdvanced })[item.dataset.menu]?.();
  });

  async function backup() {
    try {
      const b = await downloadBackup(app.send);
      const n = b.db.products.length;
      app.msg(`Backup downloaded (${n} product${n === 1 ? '' : 's'}). Keep the file somewhere safe, like your cloud drive.`);
    } catch (err) { app.msg(err.message, true); }
  }

  async function turnOnSync() {
    try {
      await app.send('settings', { sync: true });
      app.msg(app.productCount()
        ? 'Sync is on: your products also go to your browser account. Turn it off under Settings → Advanced.'
        : 'Sync is on. Products from your other computers appear here in a moment, if sync is on there too.');
    } catch (err) { app.msg(err.message, true); }
  }

  async function restore() {
    // A file picker closes the toolbar popup, so from there restoring continues on the Advanced page
    if (app.isPopup) return openAdvanced('#restore');
    const chosen = await chooseBackupFile();
    if (!chosen) return; // cancelled
    if (chosen.invalid) return app.msg("That file isn't a pricewatchy backup.", true);
    const { backup: b, fileName } = chosen;
    const n = b.db.products.length, lists = b.db.lists.length, have = app.productCount();
    const plural = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;
    const d = sheet('restoreDialog', 'Restore this backup?', `
      <p class="lead"><b>${esc(fileName)}</b> from ${esc(b.exportedAt ? dayLabel(b.exportedAt) : 'an unknown date')}: ${plural(n, 'product')} and ${plural(lists, 'list')}.</p>
      ${have ? `<p class="lead">This <b>replaces</b> the ${plural(have, 'product')} in this browser. Back those up first if you want to keep them.</p>` : ''}
      <div class="sheet-actions">
        ${have ? '<button type="button" data-restore="first">Back up this browser first</button>' : ''}
        <button type="button" data-restore="cancel">Cancel</button>
        <button type="button" data-restore="go" class="${have ? 'danger-outline' : 'primary'}">${have ? 'Replace with backup' : 'Restore'}</button>
      </div>`);
    d.onclick = async (e) => {
      const action = e.target.closest('[data-restore]')?.dataset.restore;
      if (action === 'cancel') d.close();
      if (action === 'first') backup();
      if (action !== 'go') return;
      try {
        const count = await app.send('importBackup', { backup: b });
        d.close();
        app.msg(`Restored ${plural(count, 'product')}.`);
      } catch (err) { app.msg(err.message, true); }
    };
  }

  function openTheme() {
    const current = document.documentElement.dataset.theme ?? 'auto';
    const d = sheet('themeDialog', 'Theme', `
      <p class="lead">For the popup and the full app in this browser.</p>
      <div class="nseg" role="radiogroup" aria-label="Theme">
        ${[['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']].map(([v, label]) => `<button type="button" role="radio" aria-checked="${v === current}" data-theme="${v}"><span>${label}</span></button>`).join('')}
      </div>
      <p class="note">Auto follows your computer's light or dark setting.</p>`);
    d.onclick = (e) => {
      const choice = e.target.closest('button[data-theme]')?.dataset.theme;
      if (!choice) return;
      setTheme(choice);
      openTheme(); // redraw with the new choice selected
    };
  }

  function openAdvanced(hash = '') {
    const url = chrome.runtime.getURL(`ui/advanced.html${hash}`);
    if (app.isPopup) { chrome.tabs.create({ url }); window.close(); } else location.href = url;
  }
}

/** 'auto' | 'light' | 'dark', remembered in this browser (read again by before-paint.js). */
function setTheme(theme) {
  try { theme === 'auto' ? localStorage.removeItem('theme') : localStorage.setItem('theme', theme); } catch {}
  if (theme === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = theme;
}

/** A dialog. Reused per id; a click on the backdrop or × closes it. */
function sheet(id, title, bodyHtml) {
  let d = document.getElementById(id);
  if (!d) {
    d = Object.assign(document.createElement('dialog'), { id, className: 'sheet' });
    d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('.sheet-close')) d.close(); });
    document.body.append(d);
  }
  d.innerHTML = `<div class="sheet-body"><div class="sheet-head"><h2>${title}</h2><button class="sheet-close" aria-label="Close">×</button></div>${bodyHtml}</div>`;
  if (!d.open) d.showModal();
  return d;
}

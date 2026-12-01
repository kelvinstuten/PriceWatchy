// The Advanced page: how often prices are checked, sync between browsers, backup and some numbers.
import { dateTime } from './format.js';
import { chooseBackupFile, downloadBackup } from './menu.js';
import { send } from './send.js';

const $ = (s) => document.querySelector(s);
const say = (sel, text) => { $(sel).textContent = text; };

let note = null; // the outcome of an action here; a refresh doesn't replace it

async function load() {
  const { products, lists, settings } = await send('state');
  $('#interval').value = String(settings.interval);
  $('#sync').checked = settings.sync;
  say('#syncStatus', !settings.sync ? 'Off: your products stay in this browser only.'
    : settings.syncError ? `Problem: ${settings.syncError}`
      : settings.lastSyncAt ? `On. Last synced ${dateTime(settings.lastSyncAt)}.` : 'On.');
  say('#backupStatus', note ?? (settings.lastBackupAt ? `Last backup: ${dateTime(settings.lastBackupAt)}.` : 'No backup yet. Your products only live in this browser.'));
  const stats = [['Products', products.length], ['Lists', lists.length], ['With issues', products.filter((p) => p.error).length], ['Price drops now', products.filter((p) => p.previousPrice !== null && p.price < p.previousPrice).length]];
  $('#stats').replaceChildren(...stats.map(([k, v]) => {
    const box = Object.assign(document.createElement('div'), { className: 'metric' });
    box.append(Object.assign(document.createElement('div'), { className: 'k', textContent: k }), Object.assign(document.createElement('div'), { className: 'v', textContent: v }));
    return box;
  }));
}

$('#interval').addEventListener('change', async (e) => {
  try { await send('settings', { interval: Number(e.target.value) }); say('#intervalStatus', 'Saved ✓'); }
  catch (err) { say('#intervalStatus', err.message); }
});

$('#sync').addEventListener('change', async (e) => {
  try { await send('settings', { sync: e.target.checked }); }
  catch (err) { say('#syncStatus', err.message); }
});

$('#backup').addEventListener('click', async () => {
  try { await downloadBackup(send); } catch (err) { say('#backupStatus', err.message); }
});

// Restore: choose a file, then a second click replaces everything
let pending = null;
$('#restore').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  if (pending) {
    try {
      const n = await send('importBackup', { backup: pending });
      note = `Restored ${n} product${n === 1 ? '' : 's'} ✓`;
      say('#backupStatus', note);
    } catch (err) { say('#backupStatus', err.message); }
    pending = null;
    btn.textContent = 'Restore a backup…';
    btn.classList.remove('danger-outline');
    return;
  }
  const chosen = await chooseBackupFile();
  if (!chosen) return; // cancelled
  if (chosen.invalid) return say('#backupStatus', "That file isn't a pricewatchy backup.");
  pending = chosen.backup;
  const n = pending.db.products.length;
  btn.textContent = `Replace everything with ${n} product${n === 1 ? '' : 's'}?`;
  btn.classList.add('danger-outline');
  say('#backupStatus', 'Click again to replace what is in this browser now.');
});

chrome.storage.onChanged.addListener(() => { load().catch(() => {}); }); // e.g. the result of a sync
load().then(() => {
  if (location.hash !== '#restore') return; // came here from the popup's "Restore a backup"
  $('#restore').focus();
  say('#backupStatus', 'Click “Restore a backup…” to choose your backup file.');
}, (err) => say('#backupStatus', err.message));

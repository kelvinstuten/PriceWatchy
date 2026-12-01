// Runs before the page is drawn (a plain script in <head>), so nothing flashes:
// the light/dark choice from Settings → Theme, and whether this page is the toolbar popup (app.html?view=popup).
try {
  const theme = localStorage.getItem('theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch { /* storage blocked: follow the system setting */ }
if (new URLSearchParams(location.search).get('view') === 'popup') document.documentElement.classList.add('popup');

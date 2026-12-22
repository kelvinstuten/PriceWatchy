# PriceWatchy browser extension

![PriceWatchy](store/promo-marquee-1400x560.png)

Stop checking the same product page every day. PriceWatchy watches the price for you, in any online store, and shows you when it drops. It runs in your own browser: no account, no server, no tracking. Works in Chrome, Edge and Brave.

<a href="https://chromewebstore.google.com/detail/pricewatchy/fhpepjgenabajhnfbcbpffohmfhjejkc"><img src="store/chrome-web-store-badge.png" width="280" alt="Available in the Chrome Web Store"></a>

- **Click the icon**: the popup. **Track this page** adds the product you're looking at; the coral **Open app** button opens the large version in a tab.
- **Right-click a page → Track this page with PriceWatchy** does the same without the popup.
- **No price in the page data?** A bar asks you to click the price once; PriceWatchy remembers that spot. **Pick price** on a product does the same later, when a price is wrong or disappeared after a redesign.
- **Checks** run on a schedule (every 3 hours by default), invisibly where possible: the page is downloaded with your own browser connection and read without a tab. Only products whose price appears through JavaScript (e.g. Zara, Uniqlo, Nespresso) are checked in a minimized window that closes itself; each product remembers which way works, and one on the window tries without it again once a day (a shop can block a moment). Visiting a tracked product yourself also updates it.
- **A number on the icon**, like unread mail: products that changed since you last looked. The bell on each product decides what counts: every drop, only at your target price, or off.
- **Settings**: download a backup, restore one, theme (auto/light/dark), Advanced (check interval, sync between browsers, numbers).

Because your own browser opens the shop pages, shops that block servers (Albert Heijn, Zalando, Kruidvat, Action) work, and so do prices that only appear through JavaScript (Zara, Uniqlo, Nespresso).

## Screenshots

<p>
  <img src="store/screenshot-1-popup.png" width="49%" alt="The popup: track the page you're on">
  <img src="store/screenshot-2-history.png" width="49%" alt="Price history since you added a product">
  <img src="store/screenshot-3-target.png" width="49%" alt="Target price and the number on the icon, dark theme">
  <img src="store/screenshot-4-lists.png" width="49%" alt="Lists and what you save">
  <img src="store/screenshot-5-privacy.png" width="49%" alt="Private by design: the Advanced page">
</p>

The images in `store/` are the Chrome Web Store graphics; the listing texts are in [STORE.md](STORE.md), the privacy policy in [PRIVACY.md](PRIVACY.md).

## Install

Get it from the [Chrome Web Store](https://chromewebstore.google.com/detail/pricewatchy/fhpepjgenabajhnfbcbpffohmfhjejkc). It works in Chrome, Edge, Brave and other Chromium browsers. Pin the coral tag icon to the toolbar.

It asks to "read and change data on all websites": it needs that to open and read the shop pages you add.

<details>
<summary>Install from source (developer mode)</summary>

1. Open `chrome://extensions` and turn on **Developer mode**.
2. **Load unpacked** → choose this folder.
3. Pin the coral tag icon to the toolbar.

</details>

## Your data

- Stored in this browser only. **Removing the extension deletes it**, so download a backup now and then, or turn on sync. Until you do one of the two, a yellow reminder shows (again 30 days after the last backup, or after you close it).
- **On another computer:** install the extension; the yellow welcome message offers **Turn on sync** and **Restore a backup** (both also under Settings). Close it with × if you don't need it.
- **Sync between browsers** (Advanced, off by default) uses the browser's own extension sync, e.g. Chrome on two computers with the same Google account. Products, lists, target prices, bell settings and picked price spots are synced; each browser checks prices itself. The limit is roughly 150 products. Between different browsers (Chrome → Firefox), use a backup file. In Brave this depends on Brave Sync, which isn't confirmed to sync extension data: check it with two Brave installs, or use backup files there.

## Code

```
manifest.json
icons/          logo.svg is the logo; icon-16/32/48/128.png are exported from it for the toolbar
background/     the service worker — the only code that writes storage
  main.js         connects everything to Chrome: messages, alarms, right-click menu, opening the app
  commands.js     what the pages can ask for ({ cmd: 'add', url }, { cmd: 'state' }, …)
  checks.js       price checks and the number on the icon
  pages.js        reading shop pages (invisibly first, else in a tab), the price picker, short messages on the page
  reader.html/.js hidden page (chrome.offscreen) that reads a downloaded page with the same reader
  sync.js         runs sync against chrome.storage.sync
core/           plain logic without chrome.* calls, tested in node
  model.js        what a product is and what a new price read does to it
  products.js     every change to the data (add, delete, lists, bell, settings, backup)
  store.js        storage: one "db" key + one price-history key per product
  sync.js         merge rules for sync between browsers
content/        runs inside shop pages
  extract.js      reads the product: JSON-LD → meta tags → microdata → the picked price
  picker.js       the "click the price" bar
ui/             the pages
  app.html        the full app, and the popup (app.html?view=popup)
  app.js          drawing and actions; data comes from the background, redraws when storage changes
  chart.js        the price-history chart
  menu.js         the Settings menu: backup, restore, theme, Advanced
  format.js       prices, dates, safe HTML
  send.js         sends a command to the background
  before-paint.js light/dark and popup mode, before the page is drawn
  advanced.html/.js
  app.css
test/           node --test test/*.test.js
store/          Chrome Web Store graphics and the README badge (not in the zip); texts in STORE.md, privacy policy in PRIVACY.md
LICENSE         source-available, all rights reserved; contributions through pull requests
```

How it fits together: the pages never touch storage. They send a command (`send('add', { url })`), the background does it, and `chrome.storage.onChanged` makes every open page redraw — so the popup, the full app and the Advanced page always agree.

## Tests

```bash
node --test test/*.test.js
```

They cover every command the pages send, reading the right product and price from a page, checks and the icon count, backup and restore, sync between two simulated browsers (deletes, edits on both sides, a failed push), and converting data from extension 0.3.

## License

Source-available, all rights reserved. You can use PriceWatchy and contribute through pull requests; you can't reuse or redistribute its code. See [LICENSE](LICENSE).

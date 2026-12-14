# Chrome Web Store listing

Copy-paste texts for the Developer Dashboard. Upload `dist/PriceWatchy-<version>.zip` (the extension files only: manifest.json, background/, content/, core/, icons/, ui/).

## Store listing

**Title:** PriceWatchy – Price tracker for any online store (taken from `manifest.json`; the icon's tooltip stays "PriceWatchy", the extensions menu shows the full name)

**Summary** (from `manifest.json`): Price tracker for any online store: see on the icon when a price drops. Runs in your browser. No account, no server, no tracking.

**Category:** Lifestyle → Shopping

**Language:** English

**Description:**

```
Stop checking the same product page every day. PriceWatchy watches the price for you, in any online store, and shows you when it drops.

WHAT YOU GET
• Track any product in any online store with one click, or right-click the page
• See on the icon which prices changed, like unread mail
• Set a target price and only get notified when it's reached
• See how much cheaper something is than when you added it, with a price history chart
• Make lists, like gifts or a new kitchen, and see what you save in total

WORKS WHERE OTHERS DON'T
Your own browser checks the prices, so it also works in shops that block price-tracking websites, and with prices that only appear once the page has loaded.

PRIVATE BY DESIGN
No account, no server, no tracking. Your products and prices stay in your own browser. Back them up to a file, or sync them between your own computers with your browser account.

Browser tools that run locally. No account. No server. No tracking.
Works in Chrome, Brave, Edge and other Chromium-based browsers.
```

**Your story** (not in the description yet): once you have it, add this section after the first paragraph, in your own words, two sentences:

```
WHY I BUILT IT
…
```

**Developer profile** (Account → Publisher, not part of this listing):

```
I build small browser tools that run locally. No account. No server. No tracking.
```

**Graphics:**
- Store icon: `icons/icon-128.png`
- Screenshots (1280×800): `store/screenshot-1-popup.png`, `store/screenshot-2-history.png`, `store/screenshot-3-target.png`, `store/screenshot-4-lists.png`, `store/screenshot-5-privacy.png`
- Small promo tile (440×280): `store/promo-small-440x280.png`
- Marquee promo tile (1400×560): `store/promo-marquee-1400x560.png`

## Privacy practices

**Single purpose:**

```
Tracks the prices of products the user chooses in online shops and shows when they change.
```

**Permission justification — storage:**

```
Stores the user's products, lists, settings and price history locally in the browser. Only when the user turns on sync, products, lists, target prices and bell settings are also stored with chrome.storage.sync so they sync between the user's own browsers.
```

**Permission justification — unlimitedStorage:**

```
The price history of every tracked product grows with each check. This keeps that history from running into the default local storage limit.
```

**Permission justification — alarms:**

```
Runs the scheduled price checks at the interval the user chooses (every 3 hours by default).
```

**Permission justification — scripting:**

```
Injects the extension's own scripts into product pages the user tracks: to read the product name and price, to let the user click the price once when it can't be found automatically, and to show a short confirmation message on the page.
```

**Permission justification — tabs:**

```
Reads the URL of the active tab when the user clicks Track this page, notices when the user visits a product they track so its price can be updated, opens product pages in a minimized window for checks that need one (and closes them again), and opens the extension's own app page.
```

**Permission justification — contextMenus:**

```
Adds a "Track this page with PriceWatchy" item to the right-click menu.
```

**Permission justification — offscreen:**

```
Opens a hidden extension page to read downloaded product pages with DOMParser, which the service worker doesn't have. This lets prices be checked without opening a tab.
```

**Host permission justification:**

```
Users can track products in any webshop, so the extension needs to open and read product pages on any site. Only the pages of products the user added are downloaded and read, locally in the browser. Nothing is sent to the developer or any other server.
```

**Remote code:** No, I am not using remote code.

**Data usage:** tick none of the data types. Tick all three certifications (no selling, no unrelated use, no creditworthiness use).

**Privacy policy URL:** https://github.com/kelvinstuten/PriceWatchy/blob/main/PRIVACY.md

## Test instructions (optional)

```
No account or login needed.
1. Open a product page in a webshop, e.g. https://www.zalando.nl or https://www.kruidvat.nl (any product).
2. Click the PriceWatchy icon and press Track this page. The product appears with its price.
3. Press Open app for the full view: price history, lists and Settings (backup, restore, theme, Advanced).
4. In the full app, Check all now runs a price check right away.
```

## Distribution

- **Payments:** Free
- **Visibility:** Public (or Unlisted to share by link only)
- **Regions:** All regions

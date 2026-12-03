// What the popup and the app pages can ask the background worker to do: { cmd, ...args } → result.
// No chrome.* calls here (tabs, checks and opening the app are passed in), so it runs in tests too.
import {
  UserError, addProduct, closeMessage, createList, deleteList, deleteProduct, exportBackup, importBackup, markSeen, renameList,
  retryWithoutTab, setInList, setNotify, setSettings,
} from '../core/products.js';
import { cleanUrl } from '../core/model.js';

/**
 * deps: store, checks ({ check(ids), checkAll(), isChecking() }), openApp(), settingsChanged(settings),
 * tabs: { urlOf(tabId), read(url), readTab(tabId), startPickerIn(tabId, productId), pickInNewTab(url, productId) }
 */
export function createCommands({ store, checks, tabs, openApp, settingsChanged }) {
  const id = (v) => {
    if (!Number.isInteger(v)) throw new UserError('Unknown product or list.');
    return v;
  };

  const commands = {
    /** Everything the pages show. Pages never read storage themselves: the background is its only user. */
    async state() {
      const db = await store.read();
      const lists = [...db.lists].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      return { products: db.products, lists, unseen: db.unseen, settings: db.settings, lastCheckAt: db.lastCheckAt, checking: await checks.isChecking() };
    },
    history: async ({ productId }) => store.history(id(productId)),

    /** A pasted link: read invisibly, or in a background tab if needed. Without a price, the product opens with the picker. */
    async add({ url, listId = null }) {
      const product = await addProduct(store, { url, listId: listId === null ? null : id(listId), read: tabs.read });
      if (!product.addedToList && product.price === null) tabs.pickInNewTab(product.url, product.id);
      return product;
    },

    /** The page in a tab (popup's "Track this page", right-click menu): read as the user sees it. */
    async trackTab({ tabId }) {
      const url = cleanUrl(await tabs.urlOf(id(tabId)));
      if (!url) throw new UserError('Open a product page in a shop first.');
      const existing = (await store.read()).products.find((p) => p.url === url);
      if (existing) return { product: existing, existed: true };
      const product = await addProduct(store, { url, read: () => tabs.readTab(tabId), allowWithoutPrice: true });
      if (product.price !== null) return { product };
      await tabs.startPickerIn(tabId, product.id);
      return { product, picking: true };
    },

    /** Waits for the result, unless a round is running: then it joins the queue and the page hears back right away. */
    async check({ productId }) {
      const busy = await checks.isChecking();
      const done = checks.check([id(productId)]);
      if (busy) return { queued: true };
      await done;
      return { queued: false };
    },
    checkAll: () => { checks.checkAll().catch(() => {}); }, // runs on in the background
    /** "Try without a window again": every product gets a new chance, checked right away. */
    async retryWithoutTab() {
      const count = await retryWithoutTab(store);
      checks.checkAll().catch(() => {});
      return count;
    },
    setNotify: ({ productId, notify, targetPrice }) => setNotify(store, id(productId), { notify, targetPrice }),
    delete: ({ productId }) => deleteProduct(store, id(productId)),
    createList: ({ name }) => createList(store, name),
    renameList: ({ listId, name }) => renameList(store, id(listId), name),
    deleteList: ({ listId }) => deleteList(store, id(listId)),
    setInList: ({ listId, productId, inList }) => setInList(store, id(listId), id(productId), inList === true),
    seen: () => markSeen(store),
    closeMessage: ({ which }) => closeMessage(store, which),
    async settings({ interval, sync }) {
      const settings = await setSettings(store, { interval, sync });
      await settingsChanged(settings);
      return settings;
    },
    exportBackup: () => exportBackup(store),
    async importBackup({ backup }) {
      const count = await importBackup(store, backup);
      await settingsChanged((await store.read()).settings); // the backup's check interval and sync setting
      return count;
    },
    openApp: () => openApp(),
  };

  /** Always answers with a promise, also when a command rejects its input straight away. */
  return async function run(msg) {
    if (!Object.hasOwn(commands, msg?.cmd)) throw new Error(`Unknown command: ${msg?.cmd}`);
    return commands[msg.cmd](msg);
  };
}

/** The message for the user: our own messages and problems with a shop page as they are, anything else generic. */
export function errorMessage(e) {
  const text = e instanceof Error ? e.message : String(e);
  if (e instanceof UserError || /took too long|Couldn't open|Couldn't read/.test(text)) return text;
  console.error('[PriceWatchy]', e);
  return 'Something went wrong. Try again.';
}

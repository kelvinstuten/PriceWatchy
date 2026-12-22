// In-memory stand-in for chrome.storage.local, for the tests.
export function memoryKv(initial = {}) {
  const data = new Map(Object.entries(structuredClone(initial)));
  return {
    async get(keys) {
      if (keys === null) return structuredClone(Object.fromEntries(data)); // everything, like chrome.storage
      const out = {};
      for (const k of [].concat(keys)) if (data.has(k)) out[k] = structuredClone(data.get(k));
      return out;
    },
    async set(obj) { for (const [k, v] of Object.entries(obj)) data.set(k, structuredClone(v)); },
    async remove(keys) { for (const k of [].concat(keys)) data.delete(k); },
  };
}

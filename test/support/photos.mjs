// Pictures for the photo tests, and a Cache Storage in memory, which happy-dom does not have.

/** A Blob that begins as a JPEG does; `seed` makes its bytes, and so its `photo`, its own. */
export function jpegOf(seed = 1, size = 40) {
  const bytes = new Uint8Array(size).fill(seed);
  bytes.set([0xff, 0xd8, 0xff]);
  return new Blob([bytes], { type: 'image/jpeg' });
}

export const bytesOf = async (blob) => Array.from(new Uint8Array(await blob.arrayBuffer()));

/**
 * Installs `caches`. `stored(name)` lists the keys of one cache, `refuseWith` makes every use of it
 * reject, and `remove` takes it away again.
 */
export function installFakeCaches() {
  const stores = new Map();
  let refusal = null;
  const check = async () => {
    if (refusal) throw refusal;
  };
  const cacheOf = (entries) => ({
    match: async (key) => {
      await check();
      const kept = entries.get(String(key));
      return kept && new Response(kept.blob, { headers: { 'Content-Type': kept.type } });
    },
    put: async (key, response) => {
      await check();
      entries.set(String(key), { blob: await response.blob(), type: response.headers.get('Content-Type') });
    },
    delete: async (key) => {
      await check();
      return entries.delete(String(key));
    },
    keys: async () => {
      await check();
      return [...entries.keys()].map((url) => ({ url }));
    },
  });
  globalThis.caches = {
    open: async (name) => {
      await check();
      if (!stores.has(name)) stores.set(name, new Map());
      return cacheOf(stores.get(name));
    },
    delete: async (name) => {
      await check();
      return stores.delete(name);
    },
  };
  return {
    stored: (name) => [...(stores.get(name)?.keys() ?? [])],
    refuseWith: (error) => {
      refusal = error;
    },
    remove: () => {
      delete globalThis.caches;
    },
  };
}

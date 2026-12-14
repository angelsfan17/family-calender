/*
 * photos.js — wallpaper photos added from your phones (or the iPad). Needs sync.js.
 *
 * Each photo is shrunk on the device that adds it, then sent to your Worker:
 *   /photo-data/<id>     the picture (up to 2048 pixels wide)
 *   /photo-data/<id>-t   a small thumbnail for the phone page
 *   /photos              the list of photos (synced like notes and chores)
 * They're private: they can only be loaded with your access key.
 * Devices keep a copy of each picture they've loaded, so the slideshow works even if the internet drops.
 */
(function (root) {
  'use strict';

  const Store = root.makeSyncStore({ key: 'wallcal.photos.v1', path: '/photos', label: 'Photos' });
  const CACHE = 'wallcal-photos-v1';
  const FULL = { size: 2048, maxBytes: 1200000 };
  const THUMB = { size: 480, maxBytes: 120000 };

  const list = () => Store.all().filter(x => x.type === 'photo').sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const auth = () => ({ Authorization: `Bearer ${((Store.getConfig() || {}).accessKey || '').trim()}` });
  const cacheKey = (id) => new URL(`__photo-cache/${id}`, location.href).href;
  const hasCaches = () => typeof caches !== 'undefined';

  /* ---------- Shrinking ---------- */

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file isn’t a photo this device can open.')); };
      img.src = url;
    });
  }

  function toBlob(canvas, quality) {
    return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
  }

  async function shrink(img, { size, maxBytes }) {
    let scale = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight));
    for (let attempt = 0; attempt < 6; attempt++) {
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      for (const q of [0.85, 0.75, 0.65]) {
        const blob = await toBlob(c, q);
        if (blob && blob.size <= maxBytes) { c.width = c.height = 0; return { blob, w, h }; }
      }
      c.width = c.height = 0; // free memory right away (matters on older iPads)
      scale *= 0.8;
    }
    throw new Error('That photo is too big to shrink.');
  }

  /* ---------- Uploading ---------- */

  async function sendPicture(base, id, blob) {
    const res = await fetch(`${base}/photo-data/${id}`, {
      method: 'PUT', headers: { ...auth(), 'Content-Type': 'image/jpeg' }, body: blob
    });
    if (res.status === 501) throw new Error('The database (DB) isn’t set up in Cloudflare yet.');
    if (res.status === 401) throw new Error('Wrong access key.');
    if (res.status === 404 || res.status === 405) throw new Error('The Worker needs the newest code.');
    if (!res.ok) throw new Error(`Upload failed (error ${res.status}).`);
    await remember(id, blob);
  }

  // Add one photo file. Throws an Error with a friendly message if it fails.
  async function add(file) {
    const base = Store.base();
    if (!base) throw new Error('Connect to your proxy first (⚙︎).');
    const img = await loadImage(file);
    const id = root.newId();
    const full = await shrink(img, FULL);
    const thumb = await shrink(img, THUMB);
    try {
      await sendPicture(base, id, full.blob);
      await sendPicture(base, `${id}-t`, thumb.blob);
    } catch (e) {
      if (e.message === 'Failed to fetch') throw new Error('Can’t reach the proxy. Check your internet connection.');
      throw e;
    }
    Store.put({ id, type: 'photo', w: full.w, h: full.h, createdAt: Date.now() });
    return id;
  }

  /* ---------- Loading (with a copy kept on this device) ---------- */

  async function remember(id, blob) {
    if (!hasCaches()) return;
    try {
      const c = await caches.open(CACHE);
      await c.put(cacheKey(id), new Response(blob, { headers: { 'Content-Type': blob.type || 'image/jpeg' } }));
    } catch (e) { /* storage full or unavailable: just load from the internet next time */ }
  }

  async function getBlob(id) {
    if (hasCaches()) {
      try {
        const hit = await (await caches.open(CACHE)).match(cacheKey(id));
        if (hit) return await hit.blob();
      } catch (e) { /* fall through */ }
    }
    const base = Store.base();
    if (!base) throw new Error('no proxy');
    const res = await fetch(`${base}/photo-data/${id}`, { headers: auth() });
    if (!res.ok) throw new Error(`error ${res.status}`);
    const blob = await res.blob();
    await remember(id, blob);
    return blob;
  }

  // A temporary address for showing the picture. Call URL.revokeObjectURL() when done with it.
  async function objectURL(id, thumb = false) {
    return URL.createObjectURL(await getBlob(thumb ? `${id}-t` : id));
  }

  // Download photos this device doesn't have yet (one at a time), and forget deleted ones.
  let prefetching = false;
  async function prefetchAll() {
    if (prefetching || !hasCaches()) return;
    prefetching = true;
    try {
      const c = await caches.open(CACHE);
      const ids = new Set(list().map(p => p.id));
      for (const req of await c.keys()) {
        const id = req.url.split('/').pop().replace(/-t$/, '');
        if (!ids.has(id)) await c.delete(req);
      }
      for (const id of ids) {
        if (!(await c.match(cacheKey(id)))) { try { await getBlob(id); } catch (e) { break; } }
      }
    } catch (e) { /* try again after the next sync */ }
    prefetching = false;
  }

  root.Photos = { Store, list, add, objectURL, prefetchAll };
})(window);

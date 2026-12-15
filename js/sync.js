/*
 * sync.js — keeps a set of records on this device and syncs them through your Cloudflare Worker.
 * Used by sticky notes (/notes) and chores (/chores).
 *
 * Every record has an id and updatedAt. When two devices change the same record, the newest wins.
 * Deleting keeps a small "deleted" marker for a while so the deletion reaches every device.
 */
(function (root) {
  'use strict';

  // A phone scanned the connect code on the wall (☰ → 📱 Phones): save the proxy address and access key,
  // so this phone syncs without typing anything. The code's part after "#" never leaves the phone.
  (function connectFromCode() {
    const m = location.hash.match(/^#pair=([A-Za-z0-9_-]+)$/);
    if (!m) return;
    let info;
    try {
      const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
      info = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0))));
    } catch (e) { return; }
    if (!info || !/^https?:\/\/[^\s]+$/.test(info.p || '') || !info.k) return;
    const KEY = 'wallcal.settings.v1';
    let s = {};
    try { s = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { /* start fresh */ }
    s.proxyUrl = info.p; s.accessKey = info.k;
    localStorage.setItem(KEY, JSON.stringify(s));
    const done = () => { history.replaceState(null, '', location.pathname + location.search); note.remove(); };
    const note = document.createElement('div');
    note.className = 'pair-note';
    note.innerHTML = '<b>✅ This phone is connected to the wall calendar.</b>' +
      '<span>Want it on your Home Screen? Tap <b>Share</b> (the square with the arrow) → <b>Add to Home Screen</b> now, before tapping Done.</span>' +
      '<button type="button">Done</button>';
    note.querySelector('button').onclick = done;
    const show = () => document.body.appendChild(note);
    if (document.body) show(); else document.addEventListener('DOMContentLoaded', show);
  })();

  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  function makeSyncStore({ key, path, label }) {
    return {
      items: {},          // id → record (including deletion markers)
      dirty: new Set(),   // ids changed here that the server hasn't confirmed yet
      status: 'local',    // 'local' | 'synced' | 'nostorage' | 'error'
      lastError: '',
      getConfig: () => ({}),
      listeners: new Set(),
      syncing: false,
      again: false,
      waiters: [],

      init(getConfig) {
        this.getConfig = getConfig;
        try {
          const d = JSON.parse(localStorage.getItem(key) || '{}');
          this.items = d.items || d.notes || {};
          this.dirty = new Set(d.dirty || []);
        } catch (e) { /* start empty */ }
      },
      persist() {
        try { localStorage.setItem(key, JSON.stringify({ items: this.items, dirty: [...this.dirty] })); }
        catch (e) { console.warn(`Could not save ${label} on this device`, e); }
      },
      onChange(fn) { this.listeners.add(fn); },
      emit() { this.listeners.forEach(fn => { try { fn(); } catch (e) { console.error(e); } }); },

      all() { return Object.values(this.items).filter(x => !x.deleted); },
      list() { return this.all().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)); },
      get(id) { const x = this.items[id]; return x && !x.deleted ? x : null; },

      put(item) {
        item.updatedAt = Math.max(Date.now(), ((this.items[item.id] || {}).updatedAt || 0) + 1);
        this.items[item.id] = item;
        this.dirty.add(item.id);
        this.persist();
        this.emit();
        this.sync();
      },
      remove(id) {
        const x = this.items[id];
        if (x && !x.deleted) this.put({ id, type: x.type, deleted: true, createdAt: x.createdAt });
      },

      base() {
        const c = this.getConfig() || {};
        let b = (c.proxyUrl || '').trim().replace(/\/+$/, '');
        if (!b) return null;
        if (!/^https?:\/\//i.test(b)) b = 'https://' + b;
        return b;
      },
      setStatus(s, err = '') {
        const changed = this.status !== s || this.lastError !== err;
        this.status = s; this.lastError = err;
        if (changed) this.emit();
      },

      // Resolves when this sync (or the one already running) has finished.
      sync() {
        const done = new Promise(resolve => this.waiters.push(resolve));
        if (this.syncing) { this.again = true; return done; }
        this.run();
        return done;
      },

      async run() {
        this.syncing = true;
        const waiters = this.waiters.splice(0);
        try {
          const base = this.base();
          if (!base) { this.setStatus('local'); return; }
          const auth = { Authorization: `Bearer ${(this.getConfig().accessKey || '').trim()}` };
          const res = await fetch(`${base}${path}`, { headers: auth, cache: 'no-store' });
          if (res.status === 501) { this.setStatus('nostorage'); return; }
          if (res.status === 401) throw new Error('wrong access key');
          if (res.status === 404 || res.status === 405) throw new Error('the Worker needs the newest code');
          if (!res.ok) throw new Error(`error ${res.status}`);
          const server = {};
          for (const x of (await res.json()).notes || []) server[x.id] = x;

          // Take anything newer from the server.
          let changed = false;
          for (const x of Object.values(server)) {
            const mine = this.items[x.id];
            if (!mine || x.updatedAt > mine.updatedAt) {
              this.items[x.id] = x;
              this.dirty.delete(x.id);
              changed = true;
            }
          }
          // Anything here the server doesn't have yet gets sent up.
          for (const x of Object.values(this.items)) if (!server[x.id] && !x.deleted) this.dirty.add(x.id);

          for (const id of [...this.dirty]) {
            const x = this.items[id];
            if (!x) { this.dirty.delete(id); continue; }
            const put = await fetch(`${base}${path}/${encodeURIComponent(id)}`, {
              method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(x)
            });
            if (put.status === 501) { this.setStatus('nostorage'); return; }
            if (put.ok) this.dirty.delete(id);
          }
          // Forget deletion markers once the server has them and they're over a week old.
          const weekAgo = Date.now() - 7 * 86400000;
          for (const [id, x] of Object.entries(this.items)) {
            if (x.deleted && !this.dirty.has(id) && x.updatedAt < weekAgo) { delete this.items[id]; changed = true; }
          }
          this.persist();
          if (changed) this.emit();
          this.setStatus('synced');
        } catch (e) {
          this.setStatus('error', e.message === 'Failed to fetch' ? 'can’t reach the proxy' : e.message);
        } finally {
          this.syncing = false;
          waiters.forEach(r => r());
          if (this.again) { this.again = false; this.run(); }
        }
      },

      describe() {
        switch (this.status) {
          case 'synced': return `${label} sync with your phones ✅`;
          case 'nostorage': return `${label} are only on this device: the database (DB) isn’t set up in Cloudflare yet.`;
          case 'error': return `${label} couldn’t sync (${this.lastError}). They’re saved here and will sync later.`;
          default: return `${label} are only on this device (no proxy address set).`;
        }
      }
    };
  }

  root.makeSyncStore = makeSyncStore;
  root.newId = newId;
})(window);

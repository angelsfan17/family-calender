/*
 * notes.js — sticky notes you can draw on (Apple Pencil or finger) or type.
 * Shared by the wall calendar (index.html) and the phone page (notes.html).
 *
 *   Notes.Store   keeps the notes, saves them on this device, and syncs them through your Worker
 *   Notes.render  draws a note onto a <canvas>
 *   Notes.Editor  the big drawing screen
 *
 * A note looks like:
 *   { id, color, x, y, text, strokes: [{ c: ink color, w: width, pts: [x, y, pressure, x, y, pressure, …] }],
 *     createdAt, updatedAt, deleted }
 * x/y (where it sits on the wall) and stroke points are fractions (0–1), so they fit any screen size.
 */
(function (root) {
  'use strict';

  const NOTE_COLORS = ['#ffe680', '#ffb8cc', '#b5e2ff', '#c6f2b4', '#ffd3a8'];
  const INKS = ['#1f2937', '#dc2626', '#2563eb', '#15803d'];
  const STORE_KEY = 'wallcal.notes.v1';

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const r3 = (n) => Math.round(n * 1000) / 1000;

  // A small fixed tilt per note, so they look hand-placed.
  function tilt(id) {
    let h = 0;
    for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) | 0;
    return ((Math.abs(h) % 7) - 3) * 0.8;
  }

  /* ================= Drawing ================= */

  function setupCanvas(canvas, size) {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    canvas.style.width = size + 'px';
    canvas.style.height = size + 'px';
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }

  // Draw one piece of a stroke (from point i-1 to point i), thicker where the Pencil pressed harder.
  function drawSegment(ctx, s, i, size) {
    const p = s.pts;
    const base = (s.w || 0.012) * size;
    ctx.strokeStyle = s.c;
    ctx.fillStyle = s.c;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (i === 0) {
      ctx.beginPath();
      ctx.arc(p[0] * size, p[1] * size, base * (0.4 + p[2] * 1.2) / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    const a = (i - 1) * 3, b = i * 3;
    ctx.lineWidth = base * (0.4 + ((p[a + 2] + p[b + 2]) / 2) * 1.2);
    ctx.beginPath();
    ctx.moveTo(p[a] * size, p[a + 1] * size);
    ctx.lineTo(p[b] * size, p[b + 1] * size);
    ctx.stroke();
  }

  function drawStroke(ctx, s, size) {
    const n = s.pts.length / 3;
    for (let i = 0; i < n; i++) drawSegment(ctx, s, i, size);
  }

  function wrapLines(ctx, text, maxW) {
    const out = [];
    for (const para of String(text).split('\n')) {
      let line = '';
      for (const word of para.split(/\s+/)) {
        const test = line ? line + ' ' + word : word;
        if (ctx.measureText(test).width <= maxW || !line) line = test;
        else { out.push(line); line = word; }
      }
      out.push(line);
    }
    return out;
  }

  // Typed text: as big as fits, centered, in a handwriting-style font.
  function drawText(ctx, text, size) {
    if (!text || !text.trim()) return;
    ctx.fillStyle = '#1f2937';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let fs = size * 0.17, lines = [];
    for (; fs > size * 0.05; fs *= 0.9) {
      ctx.font = `600 ${fs}px "Marker Felt", "Chalkboard SE", "Comic Sans MS", -apple-system, sans-serif`;
      lines = wrapLines(ctx, text.trim(), size * 0.84);
      if (lines.length * fs * 1.2 <= size * 0.86 && lines.every(l => ctx.measureText(l).width <= size * 0.9)) break;
    }
    const lh = fs * 1.2;
    const top = size / 2 - ((lines.length - 1) * lh) / 2;
    lines.forEach((l, i) => ctx.fillText(l, size / 2, top + i * lh));
  }

  function render(canvas, note, size) {
    const ctx = setupCanvas(canvas, size);
    ctx.clearRect(0, 0, size, size);
    drawText(ctx, note.text, size);
    for (const s of note.strokes || []) drawStroke(ctx, s, size);
  }

  /* ================= Store & sync ================= */

  const Store = {
    notes: {},          // id → note (deleted notes are kept briefly so the deletion syncs)
    dirty: new Set(),   // ids changed here that the server hasn't confirmed yet
    status: 'local',    // 'local' | 'synced' | 'nostorage' | 'error'
    lastError: '',
    getConfig: () => ({}),
    listeners: new Set(),
    syncing: false,
    again: false,

    init(getConfig) {
      this.getConfig = getConfig;
      try {
        const d = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
        this.notes = d.notes || {};
        this.dirty = new Set(d.dirty || []);
      } catch (e) { /* start empty */ }
    },
    persist() {
      try { localStorage.setItem(STORE_KEY, JSON.stringify({ notes: this.notes, dirty: [...this.dirty] })); }
      catch (e) { console.warn('Could not save notes on this device', e); }
    },
    onChange(fn) { this.listeners.add(fn); },
    emit() { this.listeners.forEach(fn => { try { fn(); } catch (e) { console.error(e); } }); },
    list() {
      return Object.values(this.notes).filter(n => !n.deleted).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    },
    newNote(x, y) {
      return {
        id: uid(), color: NOTE_COLORS[Math.floor(Math.random() * NOTE_COLORS.length)],
        x, y, text: '', strokes: [], createdAt: Date.now(), updatedAt: Date.now()
      };
    },
    put(note) {
      note.updatedAt = Date.now();
      this.notes[note.id] = note;
      this.dirty.add(note.id);
      this.persist();
      this.emit();
      this.sync();
    },
    remove(id) {
      const n = this.notes[id];
      if (n) this.put({ id, deleted: true, createdAt: n.createdAt });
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

    async sync() {
      if (this.syncing) { this.again = true; return; }
      const base = this.base();
      if (!base) { this.setStatus('local'); return; }
      this.syncing = true;
      try {
        const auth = { Authorization: `Bearer ${(this.getConfig().accessKey || '').trim()}` };
        const res = await fetch(`${base}/notes`, { headers: auth, cache: 'no-store' });
        if (res.status === 501) { this.setStatus('nostorage'); return; }
        if (res.status === 401) throw new Error('wrong access key');
        if (!res.ok) throw new Error(`error ${res.status}`);
        const server = {};
        for (const n of (await res.json()).notes || []) server[n.id] = n;

        // Take anything newer from the server.
        let changed = false;
        for (const n of Object.values(server)) {
          const mine = this.notes[n.id];
          if (!mine || n.updatedAt > mine.updatedAt) {
            this.notes[n.id] = n;
            this.dirty.delete(n.id);
            changed = true;
          }
        }
        // Anything here the server doesn't have yet gets sent up.
        for (const n of Object.values(this.notes)) if (!server[n.id] && !n.deleted) this.dirty.add(n.id);

        for (const id of [...this.dirty]) {
          const n = this.notes[id];
          if (!n) { this.dirty.delete(id); continue; }
          const put = await fetch(`${base}/notes/${encodeURIComponent(id)}`, {
            method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(n)
          });
          if (put.status === 501) { this.setStatus('nostorage'); return; }
          if (put.ok) this.dirty.delete(id);
        }
        // Forget deletions once the server has them and they're over a week old.
        const weekAgo = Date.now() - 7 * 86400000;
        for (const [id, n] of Object.entries(this.notes)) {
          if (n.deleted && !this.dirty.has(id) && n.updatedAt < weekAgo) { delete this.notes[id]; changed = true; }
        }
        this.persist();
        if (changed) this.emit();
        this.setStatus('synced');
      } catch (e) {
        this.setStatus('error', e.message === 'Failed to fetch' ? 'can’t reach the proxy' : e.message);
      } finally {
        this.syncing = false;
        if (this.again) { this.again = false; this.sync(); }
      }
    },

    describe() {
      switch (this.status) {
        case 'synced': return 'Notes sync with your phones ✅';
        case 'nostorage': return 'Notes are only on this device: the notes database (DB) isn’t set up in Cloudflare yet.';
        case 'error': return `Notes couldn’t sync (${this.lastError}). They’re saved here and will sync later.`;
        default: return 'Notes are only on this device (no proxy address set).';
      }
    }
  };

  /* ================= Editor ================= */

  const Editor = {
    el: null, canvas: null, ctx: null, size: 0,
    note: null, opts: null, ink: INKS[0], current: null, penSeen: false, deleteArmed: false,

    build() {
      const el = document.createElement('div');
      el.className = 'note-editor hidden';
      el.innerHTML = `
        <div class="ne-card">
          <div class="ne-tools">
            <div class="ne-swatches" data-kind="paper">${NOTE_COLORS.map(c => `<button class="ne-sw" data-paper="${c}" style="background:${c}" aria-label="Note color"></button>`).join('')}</div>
            <div class="ne-swatches" data-kind="ink">${INKS.map(c => `<button class="ne-ink" data-ink="${c}" style="--ink:${c}" aria-label="Pen color"></button>`).join('')}</div>
            <div class="ne-btns">
              <button class="pill-btn" data-act="undo">↶ Undo</button>
              <button class="pill-btn" data-act="clear">Clear</button>
            </div>
          </div>
          <div class="ne-paper"><canvas></canvas></div>
          <input class="ne-text" type="text" maxlength="200" placeholder="…or type a note">
          <div class="ne-actions">
            <button class="pill-btn danger" data-act="delete">Delete</button>
            <span class="ne-spacer"></span>
            <button class="pill-btn" data-act="cancel">Cancel</button>
            <button class="pill-btn primary" data-act="done">Done</button>
          </div>
        </div>`;
      document.body.appendChild(el);
      this.el = el;
      this.canvas = el.querySelector('canvas');
      this.wire();
    },

    open(note, opts = {}) {
      if (!this.el) this.build();
      this.note = JSON.parse(JSON.stringify(note));
      this.note.strokes = this.note.strokes || [];
      this.opts = opts;
      this.deleteArmed = false;
      this.el.querySelector('[data-act="delete"]').textContent = 'Delete';
      this.el.querySelector('[data-act="delete"]').style.visibility = opts.isNew ? 'hidden' : '';
      this.el.querySelector('.ne-text').value = this.note.text || '';
      this.el.classList.remove('hidden');
      this.layout();
      this.pick();
    },
    close() { if (this.el) this.el.classList.add('hidden'); this.current = null; },
    isOpen() { return !!this.el && !this.el.classList.contains('hidden'); },

    layout() {
      const avail = Math.min(window.innerWidth - 48, window.innerHeight - 250, 640);
      this.size = Math.max(220, Math.floor(avail));
      this.el.querySelector('.ne-paper').style.background = this.note.color;
      this.redraw();
    },
    redraw() {
      this.ctx = setupCanvas(this.canvas, this.size);
      this.ctx.clearRect(0, 0, this.size, this.size);
      for (const s of this.note.strokes) drawStroke(this.ctx, s, this.size);
    },
    pick() {
      this.el.querySelectorAll('.ne-sw').forEach(b => b.classList.toggle('on', b.dataset.paper === this.note.color));
      this.el.querySelectorAll('.ne-ink').forEach(b => b.classList.toggle('on', b.dataset.ink === this.ink));
    },

    point(e) {
      const r = this.canvas.getBoundingClientRect();
      const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
      const p = e.pointerType === 'pen' ? (e.pressure || 0.5) : 0.5;
      return [r3(x), r3(y), Math.round(p * 100) / 100];
    },

    wire() {
      const c = this.canvas;
      c.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'pen') this.penSeen = true;
        if (this.penSeen && e.pointerType === 'touch') return; // palm rejection once a Pencil is used
        e.preventDefault();
        try { c.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        this.current = { c: this.ink, w: e.pointerType === 'pen' ? 0.011 : 0.016, pts: this.point(e), id: e.pointerId };
        this.note.strokes.push(this.current);
        drawSegment(this.ctx, this.current, 0, this.size);
      });
      c.addEventListener('pointermove', (e) => {
        const s = this.current;
        if (!s || e.pointerId !== s.id) return;
        e.preventDefault();
        const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
        for (const ev of (events.length ? events : [e])) {
          const [x, y, p] = this.point(ev);
          const n = s.pts.length;
          if (Math.hypot(x - s.pts[n - 3], y - s.pts[n - 2]) < 0.003) continue; // skip tiny moves (keeps notes small)
          s.pts.push(x, y, p);
          drawSegment(this.ctx, s, s.pts.length / 3 - 1, this.size);
        }
      });
      const end = (e) => { if (this.current && e.pointerId === this.current.id) { delete this.current.id; this.current = null; } };
      c.addEventListener('pointerup', end);
      c.addEventListener('pointercancel', end);

      this.el.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.dataset.paper) { this.note.color = b.dataset.paper; this.layout(); this.pick(); return; }
        if (b.dataset.ink) { this.ink = b.dataset.ink; this.pick(); return; }
        switch (b.dataset.act) {
          case 'undo': this.note.strokes.pop(); this.redraw(); break;
          case 'clear': this.note.strokes = []; this.el.querySelector('.ne-text').value = ''; this.redraw(); break;
          case 'cancel': this.close(); break;
          case 'done': {
            this.note.text = this.el.querySelector('.ne-text').value;
            this.note.strokes.forEach(s => delete s.id);
            const empty = !this.note.strokes.length && !this.note.text.trim();
            this.close();
            if (empty && this.opts.isNew) break;             // nothing drawn: don't create a blank note
            if (empty) { this.opts.onDelete && this.opts.onDelete(this.note); break; }
            this.opts.onSave && this.opts.onSave(this.note);
            break;
          }
          case 'delete':
            if (!this.deleteArmed) { this.deleteArmed = true; b.textContent = 'Tap again to delete'; break; }
            this.close();
            this.opts.onDelete && this.opts.onDelete(this.note);
            break;
        }
      });
      window.addEventListener('resize', () => { if (this.isOpen()) this.layout(); });
    }
  };

  root.Notes = { Store, Editor, render, tilt, NOTE_COLORS };
})(window);

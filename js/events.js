/*
 * events.js — events added on the wall or a phone (not in Google Calendar). Needs sync.js and chores.js
 * (events use the same People list as chores, plus "Family").
 *
 * Synced through your Worker (/events):
 *   { id, type:'event', title, date:'YYYY-MM-DD', allDay, start:'HH:MM', end:'HH:MM',
 *     who: personId | 'family', repeat: 'none' | 'weekly' | 'yearly', where, createdAt }
 */
(function (root) {
  'use strict';

  const Store = root.makeSyncStore({ key: 'wallcal.events.v1', path: '/events', label: 'Added events' });
  const FAMILY = { id: 'family', name: 'Family', color: '#9a6fd1' };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const at = (day, hhmm) => { const [h, m] = (hhmm || '09:00').split(':').map(Number); const x = new Date(day); x.setHours(h || 0, m || 0, 0, 0); return x; };

  let host = { use24h: () => false, onChange: () => {} };
  function configure(opts) { host = Object.assign(host, opts); }

  const people = () => (root.Chores && root.Chores.people ? root.Chores.people().filter(p => (p.name || '').trim()) : []);
  const whoOf = (id) => people().find(p => p.id === id) || FAMILY;
  const list = () => Store.all().filter(x => x.type === 'event' && !(x.google && x.google.kind === 'deleted'));

  /* ---------- Two-way Google sync (through the Worker's /gcal and each person's helper script) ---------- */

  // A short, store-safe id for a Google event's uid ("abc123@google.com").
  const hashId = (s) => {
    let a = 5381, b = 52711;
    for (let i = 0; i < s.length; i++) { const k = s.charCodeAt(i); a = (Math.imul(a, 33) ^ k) >>> 0; b = (Math.imul(b, 31) ^ k) >>> 0; }
    return 'g_' + a.toString(36) + b.toString(36);
  };
  const Google = {
    slots: [], loading: null,
    names() { const m = Store.get('gcal-names'); return (m && m.names) || {}; },
    info(slot) { return this.names()[slot] || { name: `Google calendar ${slot}`, color: '#4f7cd8' }; },
    // The wall knows each calendar's name and color; it shares them so phones can show them too.
    setNames(names) {
      const now = JSON.stringify(this.names()), next = JSON.stringify(names);
      if (now !== next) Store.put({ id: 'gcal-names', type: 'meta', names, createdAt: Date.now() });
    },
    auth() { return { Authorization: 'Bearer ' + ((Store.getConfig() || {}).accessKey || '') }; },
    load() {
      const base = Store.base();
      if (!base) { this.slots = []; return Promise.resolve([]); }
      this.loading = fetch(base + '/gcal', { headers: this.auth() })
        .then(r => (r.ok ? r.json() : { slots: [] }))
        .then(d => { const before = this.slots.join(); this.slots = (d.slots || []).map(Number); this.keySet = d.keySet; this.workerKnows = 'keySet' in d; if (before !== this.slots.join()) host.onChange(); return this.slots; })
        .catch(() => this.slots);
      return this.loading;
    },
    async send(slot, payload) {
      const base = Store.base();
      if (!base) throw new Error('No proxy address set');
      let r;
      try {
        r = await fetch(`${base}/gcal/${slot}`, { method: 'POST', headers: { ...this.auth(), 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      } catch (e) { throw new Error('Can’t reach the proxy. Check the internet connection.'); }
      let d;
      try { d = await r.json(); } catch (e) { throw new Error(`The Worker answered ${r.status}. Is the newest worker.js deployed?`); }
      if (!d.ok) throw new Error(d.error || 'Google didn’t accept it');
      return d;
    },
    payload(d) {
      const ev = { title: d.title, where: d.where || '', allDay: !!d.allDay, date: d.date, repeat: d.repeat || 'none' };
      if (!d.allDay) {
        const day = parseDay(d.date), s = at(day, d.start);
        let e = d.end ? at(day, d.end) : null;
        if (!e || e <= s) e = new Date(s.getTime() + 3600000);
        ev.startISO = s.toISOString(); ev.endISO = e.toISOString();
      }
      return ev;
    },
    // Changes made here show right away; Google's own calendar feed can take a few minutes to catch up.
    shadows() { return Store.all().filter(x => x.google && x.google.uid); },
    // Called by the wall after each calendar refresh: drop the stand-ins Google now shows itself.
    tidy(findInFeed) {
      for (const x of this.shadows()) {
        const seen = findInFeed(x.google.slot, x.google.uid, x);
        const done = x.google.kind === 'deleted' ? !seen.present : x.google.kind === 'edit' ? seen.matches : seen.present;
        if (done || Date.now() > (x.shadowUntil || 0)) Store.remove(x.id);
      }
    },
    hashId
  };

  function fmtTime(d) {
    if (host.use24h()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    let h = d.getHours(); const m = d.getMinutes(), ap = h < 12 ? 'am' : 'pm';
    h = h % 12 || 12;
    return m ? `${h}:${pad(m)}${ap}` : `${h}${ap}`;
  }

  /* ---------- Turning saved events into calendar entries ---------- */

  function occurrence(ev, day) {
    let start, end;
    if (ev.allDay) { start = day; end = addDays(day, 1); }
    else {
      start = at(day, ev.start);
      end = ev.end ? at(day, ev.end) : null;
      if (!end || end <= start) end = new Date(start.getTime() + 3600000);
    }
    const who = ev.google ? Google.info(ev.google.slot) : whoOf(ev.who);
    return {
      uid: `added-${ev.id}-${ymd(day)}`, id: ev.id, added: true, title: ev.title, location: ev.where || '',
      description: '', allDay: !!ev.allDay, start, end, color: who.color, calName: who.name, who: ev.who, google: ev.google || null
    };
  }

  function between(rangeStart, rangeEnd) {
    const out = [];
    for (const ev of list()) {
      if (!ev.date) continue;
      const base = parseDay(ev.date);
      const days = [];
      if (ev.repeat === 'weekly') {
        let k = Math.max(0, Math.floor((rangeStart - base) / (7 * 86400000)) - 1);
        for (let d = addDays(base, 7 * k); d < rangeEnd; d = addDays(base, 7 * ++k)) days.push(d);
      } else if (ev.repeat === 'yearly') {
        for (let y = Math.max(base.getFullYear(), rangeStart.getFullYear() - 1); y <= rangeEnd.getFullYear(); y++) {
          const d = new Date(y, base.getMonth(), base.getDate());
          if (d.getMonth() === base.getMonth()) days.push(d); // Feb 29 only in leap years
        }
      } else days.push(base);
      for (const d of days) {
        const o = occurrence(ev, d);
        if (o.start < rangeEnd && o.end > rangeStart) out.push(o);
      }
    }
    return out.sort((a, b) => (b.allDay - a.allDay) || (a.start - b.start));
  }

  /* ---------- Add / edit form ---------- */

  const Editor = {
    el: null, draft: null, armed: false,
    open(ev, opts = {}) {
      if (!this.el) {
        this.el = document.createElement('div');
        this.el.className = 'ch-modal hidden ev-editor-modal';
        document.body.appendChild(this.el);
        this.wire();
      }
      this.isNew = !ev;
      // Editing an event that lives in Google Calendar (from the wall, or one saved there from here)?
      this.gEdit = opts.google || (ev && ev.google && ev.google.kind !== 'deleted' ? { slot: ev.google.slot, uid: ev.google.uid } : null);
      this.saveTo = null; // null = pick automatically from "Who"
      this.saving = false;
      if (this.isNew || this.gEdit) Google.load().then(() => { if (this.isOpen() && !this.saving) this.render(); });
      this.draft = ev ? JSON.parse(JSON.stringify(ev)) : {
        id: root.newId(), type: 'event', title: '', date: opts.date || ymd(new Date()), allDay: false,
        start: opts.start || '18:00', end: opts.start ? `${pad((Number(opts.start.slice(0, 2)) + 1) % 24)}${opts.start.slice(2)}` : '19:00', who: 'family', repeat: 'none', where: '', createdAt: Date.now()
      };
      this.armed = false;
      this.el.innerHTML = ''; // start clean: don't carry over what was typed for another event
      this.render();
      this.el.classList.remove('hidden');
      if (this.isNew) setTimeout(() => this.el.querySelector('.ev-e-title').focus(), 50);
    },
    isOpen() { return !!this.el && !this.el.classList.contains('hidden'); },
    close() { this.el.classList.add('hidden'); },
    // Where this event will be saved: a Google calendar slot number, or 'app'.
    target() {
      if (this.gEdit) return this.gEdit.slot;
      if (!this.isNew || !Google.slots.length) return 'app';
      if (this.saveTo != null) return this.saveTo;
      const person = people().find(p => p.id === this.draft.who);
      const slot = person && Google.slots.find(s => Google.info(s).name.trim().toLowerCase() === person.name.trim().toLowerCase());
      return slot || 'app';
    },
    keepInputs() {
      const q = (s) => this.el.querySelector(s);
      if (!q('.ev-e-title')) return;
      const d = this.draft;
      d.title = q('.ev-e-title').value;
      d.date = q('.ev-e-date').value;
      d.where = q('.ev-e-where').value;
      if (q('.ev-e-start')) { d.start = q('.ev-e-start').value; d.end = q('.ev-e-end').value; }
    },
    render() {
      this.keepInputs();
      const d = this.draft;
      this.el.innerHTML = `<div class="ch-card">
          <h2>${this.isNew ? 'New event' : 'Edit event'}</h2>
          <input class="ch-input ev-e-title" type="text" maxlength="80" placeholder="e.g. Dinner at Mom’s 🍝" value="${esc(d.title)}">
          <div class="ev-row">
            <label class="ev-field">Date<input class="ch-input ev-e-date" type="date" value="${esc(d.date)}"></label>
            <div class="seg ch-seg">
              <button data-allday="0" class="${d.allDay ? '' : 'on'}">At a time</button>
              <button data-allday="1" class="${d.allDay ? 'on' : ''}">All day</button>
            </div>
          </div>
          ${d.allDay ? '' : `<div class="ev-row">
            <label class="ev-field">Starts<input class="ch-input ev-e-start" type="time" value="${esc(d.start)}"></label>
            <label class="ev-field">Ends<input class="ch-input ev-e-end" type="time" value="${esc(d.end)}"></label>
          </div>`}
          ${this.gEdit ? `<div class="ch-label">Calendar</div>
          <div class="ev-gcal" style="--c:${esc(Google.info(this.gEdit.slot).color)}"><span class="dot"></span>Google Calendar · ${esc(Google.info(this.gEdit.slot).name)}</div>` : `
          <div class="ch-label">Who</div>
          <div class="ch-who">${[...people(), FAMILY].map(p =>
            `<button class="ch-chip ${d.who === p.id ? 'on' : ''}" data-who="${p.id}" style="--c:${esc(p.color)}">${esc(p.name)}</button>`).join('')}
            ${root.Chores && root.Chores.Manager ? '<button class="ch-chip ev-people-edit" data-e="people">✏️ Edit people</button>' : ''}</div>`}
          ${this.isNew && Google.slots.length ? `<div class="ch-label">Save to</div>
          <div class="ch-who">
            <button class="ch-chip ${this.target() === 'app' ? 'on' : ''}" data-saveto="app" style="--c:#8c7d70">📱 Just this calendar app</button>
            ${Google.slots.map(s => `<button class="ch-chip ${this.target() === s ? 'on' : ''}" data-saveto="${s}" style="--c:${esc(Google.info(s).color)}">Google · ${esc(Google.info(s).name)}</button>`).join('')}
          </div>` : ''}
          ${this.gEdit ? '' : `<div class="ch-label">Repeats</div>
          <div class="seg ch-seg">
            <button data-rep="none" class="${d.repeat === 'none' || !d.repeat ? 'on' : ''}">Never</button>
            <button data-rep="weekly" class="${d.repeat === 'weekly' ? 'on' : ''}">Every week</button>
            <button data-rep="yearly" class="${d.repeat === 'yearly' ? 'on' : ''}">Every year</button>
          </div>`}
          <div class="ch-label">Where (optional)</div>
          <input class="ch-input ev-e-where" type="text" maxlength="80" value="${esc(d.where || '')}">
          <p class="ch-error"></p>
          <div class="ne-actions">
            ${this.isNew ? '' : `<button class="pill-btn danger" data-e="delete">${this.armed ? (this.gEdit ? 'Tap again to delete from Google' : 'Tap again to delete') : 'Delete'}</button>`}
            <span class="ne-spacer"></span>
            <button class="pill-btn" data-e="cancel">Cancel</button>
            <button class="pill-btn primary" data-e="save">${this.saving ? 'Saving to Google…' : this.target() === 'app' ? 'Save' : 'Save to Google'}</button>
          </div>
        </div>`;
    },
    // Send a change to Google; keep the form open with the reason if it fails.
    async toGoogle(slot, payload, after) {
      this.saving = true; this.render();
      try {
        const res = await Google.send(slot, payload);
        after(res);
        this.saving = false;
        this.close();
        if (host.onGoogle) host.onGoogle();
      } catch (err) {
        this.saving = false; this.armed = false; this.render();
        this.el.querySelector('.ch-error').textContent = '⚠️ ' + err.message;
      }
    },
    wire() {
      this.el.addEventListener('click', (e) => {
        if (e.target === this.el) { this.close(); return; }
        const b = e.target.closest('button');
        if (!b || this.saving) return;
        const d = this.draft;
        if (b.dataset.e === 'people') { this.close(); return root.Chores.Manager.open('people'); }
        if (b.dataset.saveto) { this.keepInputs(); this.saveTo = b.dataset.saveto === 'app' ? 'app' : Number(b.dataset.saveto); return this.render(); }
        if (b.dataset.who) { this.keepInputs(); d.who = b.dataset.who; return this.render(); }
        if (b.dataset.allday) { this.keepInputs(); d.allDay = b.dataset.allday === '1'; return this.render(); }
        if (b.dataset.rep) { this.keepInputs(); d.repeat = b.dataset.rep; return this.render(); }
        if (b.dataset.e === 'cancel') return this.close();
        if (b.dataset.e === 'delete') {
          if (!this.armed) { this.keepInputs(); this.armed = true; return this.render(); }
          if (this.gEdit) {
            const g = this.gEdit;
            return this.toGoogle(g.slot, { action: 'delete', uid: g.uid }, () =>
              Store.put({ id: hashId(g.uid), type: 'event', title: d.title, date: d.date, google: { slot: g.slot, uid: g.uid, kind: 'deleted' },
                shadowUntil: Date.now() + 24 * 3600000, createdAt: Date.now() }));
          }
          Store.remove(d.id);
          return this.close();
        }
        if (b.dataset.e === 'save') {
          this.keepInputs();
          d.title = d.title.trim();
          d.where = (d.where || '').trim();
          const err = !d.title ? 'Give the event a name.' : !d.date ? 'Pick a date.'
            : !d.allDay && !d.start ? 'Pick a start time.' : '';
          if (err) { this.el.querySelector('.ch-error').textContent = err; return; }
          const slot = this.target();
          if (slot !== 'app') {
            const g = this.gEdit;
            return this.toGoogle(slot, { action: g ? 'update' : 'create', uid: g ? g.uid : undefined, event: Google.payload(d) }, (res) => {
              const uid = g ? g.uid : res.uid;
              if (!uid) return;
              Store.put(Object.assign({}, d, { id: hashId(uid), type: 'event', repeat: g ? 'none' : d.repeat,
                google: { slot, uid, kind: g ? 'edit' : 'new' }, shadowUntil: Date.now() + 6 * 3600000 }));
            });
          }
          Store.put(d);
          this.close();
        }
      });
    }
  };

  /* ---------- Upcoming list (phone page) ---------- */

  function renderUpcoming(el, days = 30) {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const dayOf = (o) => { const d = new Date(Math.max(o.start, today)); d.setHours(0, 0, 0, 0); return +d; };
    const items = between(today, addDays(today, days)).sort((a, b) => (dayOf(a) - dayOf(b)) || (b.allDay - a.allDay) || (a.start - b.start));
    if (!items.length) { el.innerHTML = '<p class="np-empty">No added events coming up. Tap ＋ to add one. It shows up on the wall calendar.</p>'; return; }
    let html = '', lastDay = '';
    for (const o of items) {
      const day = new Date(Math.max(o.start, today)); day.setHours(0, 0, 0, 0);
      const key = ymd(day);
      if (key !== lastDay) {
        lastDay = key;
        const diff = Math.round((day - today) / 86400000);
        const label = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : day.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
        html += `<h3 class="up-day">${label}</h3>`;
      }
      html += `<button class="up-ev" data-id="${o.id}" style="--c:${esc(o.color)}">
          <span class="up-time">${o.allDay ? 'All day' : fmtTime(o.start)}</span>
          <span class="up-title">${esc(o.title)}${o.location ? `<small>📍 ${esc(o.location)}</small>` : ''}</span>
          <span class="up-who">${esc(o.calName)}</span>
        </button>`;
    }
    el.innerHTML = html;
  }

  Store.onChange(() => host.onChange());

  root.Events = { Store, configure, between, Editor, renderUpcoming, Google, get: (id) => Store.get(id) };
})(window);

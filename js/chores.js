/*
 * chores.js — chores with check-offs and stars. Shared by the wall calendar and the phone page (chores.html).
 * Needs sync.js.
 *
 * Three kinds of records sync through your Worker (/chores):
 *   person  { id, type:'person', name, color }
 *   chore   { id, type:'chore', title, who: personId | 'anyone', stars: 1–3,
 *             repeat: { type:'daily' } | { type:'weekly', days:[0–6] } | { type:'once', date:'YYYY-MM-DD' } }
 *   done    { id: choreId_YYYY-MM-DD (or choreId_once), type:'done', choreId, date, by: personId, stars }
 */
(function (root) {
  'use strict';

  const Store = root.makeSyncStore({ key: 'wallcal.chores.v1', path: '/chores', label: 'Chores' });
  const COLORS = ['#3b82f6', '#f97316', '#10b981', '#a855f7', '#ef4444', '#eab308', '#06b6d4'];
  const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const DAY_LETTER = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  const ANYONE = { id: 'anyone', name: 'Anyone', color: '#8e8e93' };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const byCreated = (a, b) => (a.createdAt || 0) - (b.createdAt || 0);

  // The page using this file can tell us its week start and its calendar people.
  let host = { weekStart: () => 0, seedPeople: () => [], onChange: () => {} };
  function configure(opts) { host = Object.assign(host, opts); }

  /* ================= Data ================= */

  const people = () => Store.all().filter(x => x.type === 'person').sort(byCreated);
  const chores = () => Store.all().filter(x => x.type === 'chore').sort(byCreated);
  const personOf = (id) => people().find(p => p.id === id) || null;

  // First run on the wall: start the chore people list with the calendar people.
  function seedPeopleIfEmpty() {
    if (Store.status === 'error') return; // can't tell yet whether a phone already added people
    if (Object.values(Store.items).some(x => x.type === 'person')) return;
    host.seedPeople().forEach((p, i) => {
      Store.put({ id: root.newId(), type: 'person', name: p.name || `Person ${i + 1}`, color: p.color || COLORS[i % COLORS.length], createdAt: Date.now() + i });
    });
  }

  function isDueOn(ch, day) {
    const r = ch.repeat || { type: 'daily' };
    if (r.type === 'once') return r.date === ymd(day);
    if (r.type === 'weekly') return (r.days || []).includes(day.getDay());
    return true; // daily
  }
  const isOnce = (ch) => ch.repeat && ch.repeat.type === 'once';
  const doneId = (ch, day) => (isOnce(ch) ? `${ch.id}_once` : `${ch.id}_${ymd(day)}`);
  const isDone = (ch, day) => !!Store.get(doneId(ch, day));

  // Today's chores: due today, plus one-time chores from earlier days that weren't done.
  function today(now = new Date()) {
    const day = startOfDay(now), todayStr = ymd(day);
    return chores()
      .filter(ch => isDueOn(ch, day) || (isOnce(ch) && ch.repeat.date < todayStr && !isDone(ch, day)))
      .map(ch => ({ ch, done: isDone(ch, day), overdue: isOnce(ch) && ch.repeat.date < todayStr }));
  }
  const leftToday = () => today().filter(x => !x.done).length;

  // Stars earned this week, per person.
  function weekStars(now = new Date()) {
    const d = startOfDay(now);
    const ws = addDays(d, -((d.getDay() - host.weekStart() + 7) % 7));
    const from = ymd(ws), to = ymd(addDays(ws, 7));
    const totals = {};
    for (const r of Store.all()) {
      if (r.type === 'done' && r.date >= from && r.date < to) totals[r.by] = (totals[r.by] || 0) + (r.stars || 1);
    }
    return totals;
  }

  function check(ch, by) {
    Store.put({ id: doneId(ch, new Date()), type: 'done', choreId: ch.id, date: ymd(new Date()), by, stars: ch.stars || 1, createdAt: Date.now() });
  }
  function uncheck(ch) { Store.remove(doneId(ch, new Date())); }

  function repeatText(ch) {
    const r = ch.repeat || { type: 'daily' };
    if (r.type === 'once') {
      const [y, m, d] = (r.date || '').split('-').map(Number);
      return r.date ? 'Once · ' + new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : 'Once';
    }
    if (r.type === 'weekly') {
      const days = (r.days || []).slice().sort((a, b) => ((a - host.weekStart() + 7) % 7) - ((b - host.weekStart() + 7) % 7));
      return days.length === 7 ? 'Every day' : days.map(i => DAY_SHORT[i]).join(', ') || 'No days picked';
    }
    return 'Every day';
  }

  /* ================= Today's board (wall panel and phone page) ================= */

  function renderBoard(el) {
    const items = today();
    const ppl = people();
    const groups = [...ppl, ANYONE].map(p => ({
      p, rows: items.filter(x => (x.ch.who === p.id) || (p.id === 'anyone' && !personOf(x.ch.who)))
    })).filter(g => g.rows.length);
    const left = items.filter(x => !x.done).length;

    let html = `<div class="ch-head">
        <div class="ch-title">Today’s chores</div>
        <div class="ch-left">${items.length ? (left ? `${left} left` : 'All done 🎉') : ''}</div>
        <button class="ch-manage" data-ch-act="manage" aria-label="Edit chores">✏️</button>
      </div>`;

    if (!chores().length) {
      html += `<div class="ch-empty">No chores yet. Tap ✏️ to add some.</div>`;
    } else if (!items.length) {
      html += `<div class="ch-empty">Nothing due today 🎉</div>`;
    }
    for (const g of groups) {
      // Unfinished first, then done.
      const rows = g.rows.slice().sort((a, b) => a.done - b.done);
      html += `<div class="ch-group" style="--c:${esc(g.p.color)}">
        <div class="ch-gh"><span class="dot"></span>${esc(g.p.name)}</div>
        ${rows.map(x => `<button class="ch-row ${x.done ? 'done' : ''} ${x.overdue ? 'overdue' : ''}" data-ch-toggle="${x.ch.id}">
            <span class="ch-box">${x.done ? '✓' : ''}</span>
            <span class="ch-text">${esc(x.ch.title)}</span>
            <span class="ch-pts">${'⭐'.repeat(x.ch.stars || 1)}</span>
          </button>`).join('')}
      </div>`;
    }

    // This week's star tally.
    const totals = weekStars();
    const board = ppl.map(p => ({ p, n: totals[p.id] || 0 })).sort((a, b) => b.n - a.n);
    if (board.some(b => b.n > 0)) {
      const top = board[0].n;
      html += `<div class="ch-week"><span>This week</span>${board.map(b =>
        `<span class="ch-score" style="--c:${esc(b.p.color)}">${b.n === top && top > 0 ? '👑 ' : ''}${esc(b.p.name)} <b>⭐ ${b.n}</b></span>`).join('')}</div>`;
    }
    el.innerHTML = html;
  }

  // Wire a board's taps once. Taps on a chore check it off (asking who did it for "Anyone" chores).
  function wireBoard(el) {
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-ch-act="manage"]')) { Manager.open(); return; }
      const row = e.target.closest('[data-ch-toggle]');
      if (!row) return;
      const ch = Store.get(row.dataset.chToggle);
      if (!ch) return;
      if (isDone(ch, new Date())) { uncheck(ch); return; }
      const owner = personOf(ch.who);
      if (owner) { check(ch, owner.id); return; }
      Picker.open(ch);
    });
  }

  /* ================= Pop-ups ================= */

  function modal(cls) {
    const el = document.createElement('div');
    el.className = `ch-modal hidden ${cls}`;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => { if (e.target === el) el.classList.add('hidden'); });
    return el;
  }
  const isModalOpen = () => !!document.querySelector('.ch-modal:not(.hidden)');

  // "Who did it?" for Anyone chores.
  const Picker = {
    el: null,
    open(ch) {
      if (!this.el) this.el = modal('ch-picker');
      const ppl = people();
      this.el.innerHTML = `<div class="ch-card">
          <h2>Who did “${esc(ch.title)}”?</h2>
          <div class="ch-who big">${ppl.map(p => `<button class="ch-chip" data-by="${p.id}" style="--c:${esc(p.color)}">${esc(p.name)}</button>`).join('')}</div>
          <div class="ne-actions"><span class="ne-spacer"></span><button class="pill-btn" data-x>Cancel</button></div>
        </div>`;
      this.el.onclick = (e) => {
        if (e.target === this.el || e.target.closest('[data-x]')) { this.el.classList.add('hidden'); return; }
        const b = e.target.closest('[data-by]');
        if (b) { check(ch, b.dataset.by); this.el.classList.add('hidden'); }
      };
      this.el.classList.remove('hidden');
    }
  };

  // Add or edit one chore.
  const Editor = {
    el: null, draft: null, armed: false,
    open(ch) {
      if (!this.el) { this.el = modal('ch-editor-modal'); this.wire(); }
      const isNew = !ch;
      this.draft = ch ? JSON.parse(JSON.stringify(ch)) : {
        id: root.newId(), type: 'chore', title: '', who: (people()[0] || ANYONE).id, stars: 1,
        repeat: { type: 'daily' }, createdAt: Date.now()
      };
      this.isNew = isNew;
      this.armed = false;
      this.el.innerHTML = ''; // start clean: don't carry over what was typed for another chore
      this.render();
      this.el.classList.remove('hidden');
      if (isNew) setTimeout(() => this.el.querySelector('.ch-e-title').focus(), 50);
    },
    render() {
      const d = this.draft, r = d.repeat || { type: 'daily' };
      const ws = host.weekStart();
      const order = [0, 1, 2, 3, 4, 5, 6].map(i => (i + ws) % 7);
      const title = this.el.querySelector('.ch-e-title');
      const typed = title ? title.value : d.title;
      this.el.innerHTML = `<div class="ch-card">
          <h2>${this.isNew ? 'New chore' : 'Edit chore'}</h2>
          <input class="ch-input ch-e-title" type="text" maxlength="60" placeholder="e.g. Take out the trash 🗑️" value="${esc(typed)}">
          <div class="ch-label">Who</div>
          <div class="ch-who">${[...people(), ANYONE].map(p =>
            `<button class="ch-chip ${d.who === p.id ? 'on' : ''}" data-who="${p.id}" style="--c:${esc(p.color)}">${esc(p.name)}</button>`).join('')}</div>
          <div class="ch-label">Repeats</div>
          <div class="seg ch-seg">
            <button data-rep="daily" class="${r.type === 'daily' ? 'on' : ''}">Every day</button>
            <button data-rep="weekly" class="${r.type === 'weekly' ? 'on' : ''}">Some days</button>
            <button data-rep="once" class="${r.type === 'once' ? 'on' : ''}">Once</button>
          </div>
          ${r.type === 'weekly' ? `<div class="ch-days">${order.map(i =>
            `<button class="ch-day ${(r.days || []).includes(i) ? 'on' : ''}" data-day="${i}" aria-label="${DAY_SHORT[i]}">${DAY_LETTER[i]}</button>`).join('')}</div>` : ''}
          ${r.type === 'once' ? `<input class="ch-input ch-e-date" type="date" value="${esc(r.date || ymd(new Date()))}">` : ''}
          <div class="ch-label">Stars</div>
          <div class="ch-stars">${[1, 2, 3].map(n => `<button class="ch-star ${d.stars === n ? 'on' : ''}" data-stars="${n}">${'⭐'.repeat(n)}</button>`).join('')}</div>
          <p class="ch-error"></p>
          <div class="ne-actions">
            ${this.isNew ? '' : `<button class="pill-btn danger" data-e="delete">${this.armed ? 'Tap again to delete' : 'Delete'}</button>`}
            <span class="ne-spacer"></span>
            <button class="pill-btn" data-e="cancel">Cancel</button>
            <button class="pill-btn primary" data-e="save">Save</button>
          </div>
        </div>`;
    },
    keepInputs() {
      const t = this.el.querySelector('.ch-e-title'); if (t) this.draft.title = t.value;
      const dt = this.el.querySelector('.ch-e-date'); if (dt && this.draft.repeat.type === 'once') this.draft.repeat.date = dt.value;
    },
    wire() {
      this.el.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        const d = this.draft;
        this.keepInputs();
        if (b.dataset.who) { d.who = b.dataset.who; return this.render(); }
        if (b.dataset.rep) {
          const t = b.dataset.rep;
          if (t === 'weekly') d.repeat = { type: 'weekly', days: (d.repeat && d.repeat.days) || [new Date().getDay()] };
          else if (t === 'once') d.repeat = { type: 'once', date: (d.repeat && d.repeat.date) || ymd(new Date()) };
          else d.repeat = { type: 'daily' };
          return this.render();
        }
        if (b.dataset.day) {
          const i = Number(b.dataset.day), days = new Set(d.repeat.days || []);
          days.has(i) ? days.delete(i) : days.add(i);
          d.repeat.days = [...days];
          return this.render();
        }
        if (b.dataset.stars) { d.stars = Number(b.dataset.stars); return this.render(); }
        if (b.dataset.e === 'cancel') { this.el.classList.add('hidden'); return; }
        if (b.dataset.e === 'delete') {
          if (!this.armed) { this.armed = true; return this.render(); }
          Store.remove(d.id);
          this.el.classList.add('hidden');
          return;
        }
        if (b.dataset.e === 'save') {
          d.title = (d.title || '').trim();
          const err = !d.title ? 'Give the chore a name.'
            : d.repeat.type === 'weekly' && !(d.repeat.days || []).length ? 'Pick at least one day.'
            : d.repeat.type === 'once' && !d.repeat.date ? 'Pick a date.' : '';
          if (err) { this.el.querySelector('.ch-error').textContent = err; return; }
          Store.put(d);
          this.el.classList.add('hidden');
        }
      });
    }
  };

  // The list of all chores, plus the people list.
  const Manager = {
    el: null, armedPerson: null,
    open(section) {
      if (!this.el) { this.el = modal('ch-manager-modal'); this.wire(); }
      this.armedPerson = null;
      this.render();
      this.el.classList.remove('hidden');
      if (section === 'people') {
        const h = this.el.querySelector('.ch-people-head');
        if (h) setTimeout(() => h.scrollIntoView({ block: 'start', behavior: 'smooth' }), 50);
      }
    },
    render() {
      if (!this.el) return;
      const list = chores();
      this.el.innerHTML = `<div class="ch-card ch-manager">
          <div class="ch-mh"><h2>Chores</h2><button class="pill-btn primary" data-m="close">Done</button></div>
          <div class="ch-mlist">${list.length ? list.map(ch => {
            const p = personOf(ch.who) || ANYONE;
            return `<button class="ch-mrow" data-edit="${ch.id}" style="--c:${esc(p.color)}">
                <span class="dot"></span><span class="ch-mt">${esc(ch.title)}</span>
                <span class="ch-ms">${esc(p.name)} · ${esc(repeatText(ch))} · ${'⭐'.repeat(ch.stars || 1)}</span></button>`;
          }).join('') : '<p class="ch-empty">No chores yet.</p>'}</div>
          <button class="pill-btn" data-m="new">＋ New chore</button>
          <h3 class="ch-people-head">People</h3>
          <p class="ch-hint">Who chores and events can be for. Tap ✕ twice to remove someone. Add anyone, even without a calendar.</p>
          <div class="ch-people">${people().map(p => `
            <div class="ch-person" data-pid="${p.id}">
              <input class="ch-input ch-p-name" type="text" maxlength="30" value="${esc(p.name)}" placeholder="Name">
              <input class="ch-p-color" type="color" value="${esc(p.color)}">
              <button class="rm" data-rm-person="${p.id}">${this.armedPerson === p.id ? 'Remove?' : '✕'}</button>
            </div>`).join('')}</div>
          <button class="pill-btn" data-m="add-person">＋ Add person</button>
        </div>`;
    },
    wire() {
      this.el.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.dataset.m === 'close') { this.el.classList.add('hidden'); return; }
        if (b.dataset.m === 'new') { Editor.open(null); return; }
        if (b.dataset.edit) { Editor.open(Store.get(b.dataset.edit)); return; }
        if (b.dataset.m === 'add-person') {
          const n = people().length;
          Store.put({ id: root.newId(), type: 'person', name: '', color: COLORS[n % COLORS.length], createdAt: Date.now() });
          setTimeout(() => { const ins = this.el.querySelectorAll('.ch-p-name'); if (ins.length) ins[ins.length - 1].focus(); }, 50);
          return;
        }
        if (b.dataset.rmPerson) {
          if (this.armedPerson !== b.dataset.rmPerson) { this.armedPerson = b.dataset.rmPerson; this.render(); return; }
          Store.remove(b.dataset.rmPerson); // their chores fall back to "Anyone"
          this.armedPerson = null;
        }
      });
      // Save name/color edits when you finish typing or pick a color.
      this.el.addEventListener('change', (e) => {
        const row = e.target.closest('[data-pid]');
        const p = row && Store.get(row.dataset.pid);
        if (!p) return;
        Store.put(Object.assign({}, p, {
          name: row.querySelector('.ch-p-name').value.trim() || p.name,
          color: row.querySelector('.ch-p-color').value
        }));
      });
    }
  };

  // Keep open lists fresh when data changes (but don't redraw under someone typing).
  Store.onChange(() => {
    const a = document.activeElement;
    const typing = Manager.el && a && a.tagName === 'INPUT' && Manager.el.contains(a);
    if (Manager.el && !Manager.el.classList.contains('hidden') && !typing) Manager.render();
    host.onChange();
  });

  root.Chores = { Store, configure, people, seedPeopleIfEmpty, renderBoard, wireBoard, leftToday, today, isModalOpen, Manager };
})(window);

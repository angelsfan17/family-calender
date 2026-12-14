/*
 * food.js — the grocery list and the dinner plan. Shared by the wall calendar and the phone page (food.html).
 * Needs sync.js.
 *
 * Synced through your Worker (/food):
 *   grocery item  { id, type:'item', text, done, doneAt, createdAt }
 *   dinner        { id:'meal_YYYY-MM-DD', type:'meal', date:'YYYY-MM-DD', text }
 */
(function (root) {
  'use strict';

  const Store = root.makeSyncStore({ key: 'wallcal.food.v1', path: '/food', label: 'Groceries and meals' });

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

  /* ================= Groceries ================= */

  const items = () => Store.all().filter(x => x.type === 'item');
  const todo = () => items().filter(x => !x.done).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const done = () => items().filter(x => x.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));

  function addItems(text) {
    // "milk, eggs, bread" adds three items.
    const names = text.split(/[,\n]/).map(s => s.trim()).filter(Boolean);
    const have = new Map(items().map(x => [x.text.toLowerCase(), x]));
    names.forEach((name, i) => {
      const same = have.get(name.toLowerCase());
      if (same && !same.done) return; // already on the list
      if (same) { const back = Object.assign({}, same, { done: false, doneAt: 0, createdAt: Date.now() + i }); Store.put(back); have.set(name.toLowerCase(), back); return; }
      const item = { id: root.newId(), type: 'item', text: name.slice(0, 60), done: false, createdAt: Date.now() + i };
      Store.put(item);
      have.set(name.toLowerCase(), item);
    });
  }
  function toggle(id) {
    const x = Store.get(id);
    if (x) Store.put(Object.assign({}, x, { done: !x.done, doneAt: x.done ? 0 : Date.now() }));
  }
  function clearDone() { done().forEach(x => Store.remove(x.id)); }

  // Checked-off items tidy themselves away after two days.
  function tidy() {
    const cutoff = Date.now() - 2 * 86400000;
    done().filter(x => x.doneAt && x.doneAt < cutoff).forEach(x => Store.remove(x.id));
  }

  function renderGroceries(el) {
    const left = todo(), got = done();
    const keep = el.querySelector('.gr-input');
    const typed = keep ? keep.value : '';
    const hadFocus = keep && document.activeElement === keep;
    el.innerHTML = `
      <form class="gr-add" autocomplete="off">
        <input class="gr-input" type="text" enterkeyhint="done" placeholder="Add an item…" maxlength="120" value="${esc(typed)}">
        <button class="gr-plus" type="submit" aria-label="Add">＋</button>
      </form>
      ${left.length || got.length ? '' : '<p class="ch-empty">The list is empty. Add things here or from your phone.</p>'}
      <div class="gr-list">${left.map(x => `<button class="gr-item" data-item="${x.id}"><span class="gr-box"></span><span>${esc(x.text)}</span></button>`).join('')}</div>
      ${got.length ? `<div class="gr-list gr-done">${got.map(x => `<button class="gr-item done" data-item="${x.id}"><span class="gr-box">✓</span><span>${esc(x.text)}</span></button>`).join('')}</div>
        <button class="pill-btn gr-clear" data-gr="clear">Clear ${got.length} checked</button>` : ''}`;
    if (hadFocus) { const i = el.querySelector('.gr-input'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
  }

  function wireGroceries(el) {
    el.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = el.querySelector('.gr-input');
      if (!input.value.trim()) return;
      const text = input.value;
      input.value = '';
      addItems(text);
    });
    el.addEventListener('click', (e) => {
      const it = e.target.closest('[data-item]');
      if (it) { toggle(it.dataset.item); return; }
      if (e.target.closest('[data-gr="clear"]')) clearDone();
    });
  }

  /* ================= Dinner plan ================= */

  const mealId = (date) => `meal_${date}`;
  function mealFor(date) {
    const m = Store.get(mealId(typeof date === 'string' ? date : ymd(date)));
    return m && m.text ? m.text : '';
  }
  function setMeal(date, text) {
    const id = mealId(date);
    text = (text || '').trim().slice(0, 60);
    if (!text) { Store.remove(id); return; }
    Store.put({ id, type: 'meal', date, text, createdAt: Date.now() });
  }
  // Recent dinners, newest first, no repeats: quick picks in the editor.
  function recentMeals(limit = 12) {
    const seen = new Set(), out = [];
    Store.all().filter(x => x.type === 'meal' && x.text)
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
      .forEach(m => { const k = m.text.toLowerCase(); if (!seen.has(k) && out.length < limit) { seen.add(k); out.push(m.text); } });
    return out;
  }

  const MealEditor = {
    el: null, date: '',
    open(date) {
      if (!this.el) {
        this.el = document.createElement('div');
        this.el.className = 'ch-modal hidden meal-modal';
        document.body.appendChild(this.el);
        this.wire();
      }
      this.date = date;
      const d = parseDay(date);
      const label = d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
      const recent = recentMeals();
      this.el.innerHTML = `<div class="ch-card">
          <h2>🍽️ Dinner · ${esc(label)}</h2>
          <form class="meal-form" autocomplete="off">
            <input class="ch-input meal-input" type="text" maxlength="60" enterkeyhint="done" placeholder="e.g. Tacos 🌮" value="${esc(mealFor(date))}">
          </form>
          ${recent.length ? `<div class="ch-label">Recent</div><div class="ch-who">${recent.map(t => `<button class="ch-chip meal-pick" style="--c:var(--accent)" data-pick="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}
          <div class="ne-actions">
            ${mealFor(date) ? '<button class="pill-btn danger" data-m="clear">Clear</button>' : ''}
            <span class="ne-spacer"></span>
            <button class="pill-btn" data-m="cancel">Cancel</button>
            <button class="pill-btn primary" data-m="save">Save</button>
          </div>
        </div>`;
      this.el.classList.remove('hidden');
      setTimeout(() => { const i = this.el.querySelector('.meal-input'); if (!i.value) i.focus(); }, 50);
    },
    close() { this.el.classList.add('hidden'); },
    wire() {
      this.el.addEventListener('submit', (e) => { e.preventDefault(); setMeal(this.date, this.el.querySelector('.meal-input').value); this.close(); });
      this.el.addEventListener('click', (e) => {
        if (e.target === this.el) return this.close();
        const pick = e.target.closest('[data-pick]');
        if (pick) { setMeal(this.date, pick.dataset.pick); return this.close(); }
        const b = e.target.closest('[data-m]');
        if (!b) return;
        if (b.dataset.m === 'cancel') return this.close();
        if (b.dataset.m === 'clear') { setMeal(this.date, ''); return this.close(); }
        if (b.dataset.m === 'save') { setMeal(this.date, this.el.querySelector('.meal-input').value); this.close(); }
      });
    }
  };

  // This week's dinners as a list (phone page).
  function renderWeekMeals(el, days = 7) {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    let html = '';
    for (let i = 0; i < days; i++) {
      const d = new Date(today); d.setDate(d.getDate() + i);
      const date = ymd(d), text = mealFor(date);
      const label = i === 0 ? 'Tonight' : i === 1 ? 'Tomorrow' : d.toLocaleDateString(undefined, { weekday: 'long' });
      html += `<button class="meal-row ${text ? '' : 'empty'}" data-meal="${date}"><span class="meal-day">${label}</span><span class="meal-text">${text ? esc(text) : '＋ Add dinner'}</span></button>`;
    }
    el.innerHTML = html;
  }

  root.Food = { Store, todo, done, addItems, toggle, clearDone, tidy, renderGroceries, wireGroceries, mealFor, setMeal, MealEditor, renderWeekMeals, ymd };
})(window);

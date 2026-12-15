/*
 * app.js — the Family Wall Calendar.
 *
 * Sections:
 *   1. Settings (saved on this iPad only, in the browser's local storage)
 *   2. Calendar data (fetched through your Cloudflare Worker)
 *   3. Drawing the week and month views
 *   4. Screen modes: normal, wallpaper (idle) and night
 *   5. Weather
 *   6. Motion wake (camera)
 *   7. Settings screen
 *   8. Start-up
 */
(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');

  /* ================= 1. Settings ================= */

  const SETTINGS_KEY = 'wallcal.settings.v1';
  const CACHE_KEY = 'wallcal.cache.v1';
  const DEFAULT_COLORS = ['#3b82f6', '#f97316', '#10b981', '#a855f7', '#ef4444'];
  // Calendar links added in the app (kept privately in your Cloudflare database, synced like notes).
  const AddedCals = window.makeSyncStore({ key: 'wallcal.calendars.v1', path: '/calendars', label: 'Added calendars' });

  const DEFAULTS = {
    proxyUrl: '',
    accessKey: '',
    people: [
      { name: 'Me', color: DEFAULT_COLORS[0] },
      { name: 'Fiancé', color: DEFAULT_COLORS[1] }
    ],
    theme: 'light',
    scale: '1',
    defaultView: 'week',
    seasonal: 'auto',
    birthdayDays: 7,
    weekStart: 0,
    use24h: false,
    idleMinutes: 3,
    photoSeconds: 30,
    photoSource: 'both',
    nightEnabled: true,
    nightStart: '22:00',
    nightEnd: '06:00',
    nightWakeSeconds: 60,
    motionEnabled: false,
    motionSensitivity: 'medium',
    motionAtNight: false,
    weatherPlace: '',
    weatherLat: null,
    weatherLon: null,
    units: 'fahrenheit',
    refreshMinutes: 10,
    countdowns: [{ title: 'Our wedding 💍', date: '' }],
    choresPanel: true,
    readoutOn: false,
    readoutTime: '07:00',
    readoutDays: 'every',
    readoutVoice: '',
    autoUpdate: true
  };

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
      return Object.assign({}, DEFAULTS, saved);
    } catch (e) {
      return Object.assign({}, DEFAULTS);
    }
  }
  function saveSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }

  let settings = loadSettings();

  const state = {
    view: settings.defaultView,
    anchor: startOfDay(new Date()),
    templates: [],        // parsed events per person
    demo: false,
    lastSync: null,
    syncErrors: [],
    hidden: new Set(),    // people hidden via the legend
    rendered: [],         // events drawn on screen (for tap-to-open)
    mode: 'active',       // 'active' | 'wallpaper' | 'night'
    preview: null,        // forced mode from "Preview" buttons
    lastInteraction: Date.now(),
    wakeUntil: 0,
    swallowClickUntil: 0,
    weather: null,
    photos: [],
    folderPhotos: [],
    photoSourceUsed: '',
    photoIndex: 0,
    photoTimer: null,
    wakeLock: null,
    lastDay: new Date().toDateString()
  };

  /* ================= Date helpers ================= */

  function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
  function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function sameDay(a, b) { return a.toDateString() === b.toDateString(); }
  function weekStartOf(d) {
    const x = startOfDay(d);
    return addDays(x, -((x.getDay() - settings.weekStart + 7) % 7));
  }
  function fmtTime(d) {
    if (settings.use24h) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    let h = d.getHours(); const m = d.getMinutes();
    const ap = h < 12 ? 'am' : 'pm';
    h = h % 12 || 12;
    return m ? `${h}:${pad(m)}${ap}` : `${h}${ap}`;
  }
  function clockHTML(d) {
    if (settings.use24h) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const h = d.getHours() % 12 || 12;
    return `${h}:${pad(d.getMinutes())}<span class="ampm">${d.getHours() < 12 ? 'AM' : 'PM'}</span>`;
  }
  const fmtLongDate = (d) => d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  /* ================= 2. Calendar data ================= */

  function loadCache() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); } catch (e) { return {}; }
  }
  function saveCache(cache) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); }
    catch (e) { console.warn('Calendar cache too big to save offline copy', e); }
  }

  // Every calendar shown: the CAL_1, CAL_2… secrets in Cloudflare, then the ones added in the app.
  function calendars(s = settings) {
    const list = s.people.map((p, i) => ({ key: 's' + (i + 1), slot: i + 1, name: p.name || `Calendar ${i + 1}`, color: p.color }));
    AddedCals.all().filter(c => c.type === 'calendar').sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
      .forEach(c => list.push({ key: 'l' + c.id, linkId: c.id, name: c.name || 'Calendar', color: c.color || '#9a6fd1' }));
    return list;
  }

  async function fetchCalendar(cal) {
    const slot = cal.slot;
    let base = settings.proxyUrl.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base)) base = 'https://' + base; // "wall-calendar.x.workers.dev" works too
    const res = await fetch(cal.linkId ? `${base}/cal/link/${cal.linkId}` : `${base}/cal/${slot}`, {
      headers: { Authorization: `Bearer ${settings.accessKey.trim()}` },
      cache: 'no-store'
    });
    if (res.status === 401) throw new Error('wrong access key');
    if (res.status === 501 && cal.linkId) throw new Error('the database (DB) isn’t set up in Cloudflare');
    if (res.status === 404 && cal.linkId) {
      const msg = (await res.text().catch(() => '')).trim();
      throw new Error(/No added calendar/.test(msg) ? 'not saved to the Worker yet (it will retry)' : 'the Worker needs the newest code');
    }
    if (res.status === 404) {
      const msg = (await res.text().catch(() => '')).trim();
      if (/^No CAL_/i.test(msg)) throw new Error(`the Worker has no secret named exactly CAL_${slot}`);
      throw new Error('wrong proxy address: it should end at .workers.dev with nothing after it');
    }
    if (res.status === 502) {
      const msg = (await res.text().catch(() => '')).trim();
      const detail = /\((link \d+:.*)\)$/.exec(msg);   // the Worker's reason for each link
      if (detail && /link 2:/.test(detail[1])) throw new Error(`every link failed (${detail[1]})`);
      const reason = detail ? detail[1].replace(/^link 1: /, '') : msg;
      const g = /Google returned (\d+)/.exec(reason) || /returned (\d+)/.exec(msg);
      if (g && cal.linkId) throw new Error(`the calendar’s website rejected the link (${g[1]}): copy it again`);
      if (g) throw new Error(`Google rejected the link (${g[1]}): copy the “Secret address in iCal format” again`);
      if (reason) throw new Error(cal.linkId ? `the link is wrong: ${reason}` : `the link in Cloudflare is wrong: ${reason}`);
      throw new Error('the Worker couldn’t reach Google');
    }
    if (!res.ok) throw new Error(`error ${res.status}`);
    const text = await res.text();
    if (!/BEGIN:VCALENDAR/.test(text)) throw new Error('not a calendar (check the link)');
    // With several links in one secret, some may fail while others work.
    return { text, links: res.headers.get('X-Cal-Links') || '1/1', warning: res.headers.get('X-Cal-Errors') || '' };
  }

  async function syncCalendars() {
    if (!settings.proxyUrl.trim()) {
      state.demo = true;
      state.templates = {};
      settings.people.forEach((p, i) => { if (DemoCalendars[i]) state.templates['s' + (i + 1)] = ICal.parse(DemoCalendars[i]()); });
      state.syncErrors = [];
      state.lastSync = new Date();
      render();
      return;
    }
    state.demo = false;
    const old = loadCache();
    const cache = {};
    const errors = [];
    const cals = calendars();
    await Promise.all(cals.map(async (c) => {
      const prev = old[c.key] || (c.slot ? old[c.slot - 1] : null); // older versions saved by position
      if (prev) cache[c.key] = prev;
      try {
        const r = await fetchCalendar(c);
        cache[c.key] = { text: r.text, at: Date.now() };
        if (r.warning) errors.push(`${c.name}: ${r.warning}`);
      } catch (e) {
        errors.push(`${c.name}: ${e.message === 'Failed to fetch' ? 'can’t reach proxy' : e.message}`);
      }
    }));
    saveCache(cache);
    state.templates = {};
    for (const c of cals) if (cache[c.key]) state.templates[c.key] = ICal.parse(cache[c.key].text);
    state.syncErrors = errors;
    if (Object.keys(cache).length) state.lastSync = new Date();
    Events.Google.tidy(googleFeedCheck);
    render();
  }

  // All events between two dates, tagged with whose they are, sorted for display.
  function eventsBetween(start, end) {
    const out = [];
    const hiddenByGoogle = new Set(Events.Google.shadows().filter(x => x.google.kind !== 'new').map(x => x.google.uid));
    calendars().forEach((c) => {
      if (state.hidden.has(c.key)) return;
      const seen = new Set(); // the same event on two of one person's calendars shows once
      for (const e of ICal.expand(state.templates[c.key] || [], start, end)) {
        const key = `${e.uid}|${+e.start}|${e.title}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (c.slot && hiddenByGoogle.has(e.uid)) continue; // changed or deleted here; Google's feed hasn't caught up yet
        e.person = c.key; e.color = c.color; e.calName = c.name; e.slot = c.slot;
        out.push(e);
      }
    });
    // Events added on the wall or a phone (plus stand-ins for ones just saved to Google).
    if (!state.hidden.has('added')) {
      const inFeed = new Set(out.map(e => e.uid));
      out.push(...Events.between(start, end).filter(e => {
        if (!e.google) return true;
        if (state.hidden.has('s' + e.google.slot)) return false;
        return !(e.google.kind === 'new' && inFeed.has(e.google.uid));
      }));
    }
    out.sort((a, b) => (b.allDay - a.allDay) || (a.start - b.start) || a.title.localeCompare(b.title));
    return out;
  }

  // Is this Google event in the latest feed, and does it match what was saved here?
  function googleFeedCheck(slot, uid, shadow) {
    const tpls = (state.templates['s' + slot] || []).filter(t => t.uid === uid);
    if (!tpls.length) return { present: false, matches: false };
    const day = parseYmd(shadow.date || ymdLocal(new Date())), occ = ICal.expand(tpls, day, addDays(day, 1));
    const matches = occ.some(o => o.title === shadow.title && sameDay(o.start, day) &&
      (shadow.allDay ? o.allDay : !o.allDay && `${pad(o.start.getHours())}:${pad(o.start.getMinutes())}` === shadow.start));
    return { present: true, matches };
  }
  // Tell phones each Google calendar's name and color, and check which ones accept new events.
  function refreshGoogle() {
    Events.Google.load().then(slots => {
      const names = {};
      for (const s of slots) { const c = calendars().find(x => x.slot === s); if (c) names[s] = { name: c.name, color: c.color }; }
      if (slots.length) Events.Google.setNames(names);
    });
  }

  // The link inside the connect code: a phone page, with the proxy address and key after "#" (never sent to any server).
  function pairLink(base) {
    const json = JSON.stringify({ p: settings.proxyUrl.trim().replace(/\/+$/, ''), k: settings.accessKey.trim() });
    const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return `${base}notes.html#pair=${b64}`;
  }

  /* ================= 3. Drawing ================= */

  function render() {
    document.body.classList.toggle('dark', settings.theme === 'dark');
    document.documentElement.style.setProperty('--scale', settings.scale);
    $$('.seg button').forEach(b => b.classList.toggle('on', b.dataset.view === state.view));
    renderLegend();
    renderCountdownChip();
    renderStatus();
    applySeason();
    renderBirthdayChip();
    renderCal();
    renderChores();
    renderNotes();
    if (state.mode === 'wallpaper') renderWallpaperInfo();
  }

  function renderCal() {
    if (state.view === 'month') renderMonth();
    else if (state.view === 'day') renderDay();
    else if (state.view === 'list') renderAgenda();
    else renderWeek();
    // Shrink the date label a little if it doesn't fit (e.g. when the Today button shows too).
    const label = $('#range-label');
    label.style.fontSize = '';
    for (let size = 1.6; label.scrollWidth > label.clientWidth + 1 && size > 1.1; size -= 0.1) label.style.fontSize = size.toFixed(1) + 'rem';
  }
  const overlapsDay = (e, day, next) => e.start < next && (e.end > day || (+e.start === +e.end && e.start >= day));

  /* ----- Events over several days: thin bars that join up across the days ----- */
  const dayDiff = (a, b) => Math.round((startOfDay(b) - startOfDay(a)) / 86400000);
  const lastDayOf = (e) => startOfDay(e.allDay ? addDays(e.end, -1) : new Date(e.end - 1));
  // Several days: all-day events over 2+ days, or timed ones that last most of a day or more (not just 10pm–1am).
  const isMultiDay = (e) => startOfDay(e.start) < lastDayOf(e) && (e.allDay || e.end - e.start >= 20 * 3600000);
  // Lay out the bars for one row of 7 days: which columns each covers and which lane (line) it sits on.
  function spanBars(evs, rowStart, maxLanes) {
    const rowEnd = addDays(rowStart, 7), lanes = [], bars = [];
    const list = evs.filter(e => isMultiDay(e) && e.start < rowEnd && lastDayOf(e) >= rowStart).map(e => {
      const s = startOfDay(e.start), l = lastDayOf(e);
      return { e, a: Math.max(0, dayDiff(rowStart, s)), b: Math.min(6, dayDiff(rowStart, l)), contL: s < rowStart, contR: l >= rowEnd };
    }).sort((x, y) => x.a - y.a || (y.b - y.a) - (x.b - x.a) || x.e.start - y.e.start);
    for (const it of list) {
      let k = lanes.findIndex(end => end < it.a);
      if (k < 0) { if (lanes.length >= maxLanes) continue; k = lanes.length; lanes.push(-1); } // no room: shown as a normal card
      lanes[k] = it.b; it.lane = k; bars.push(it);
    }
    return { bars, lanes: lanes.length, shown: new Set(bars.map(b => b.e)) };
  }
  function spanBarHTML(it) {
    const idx = state.rendered.push(it.e) - 1, e = it.e;
    const time = !it.contL && !e.allDay ? `<span class="sb-t">${fmtTime(e.start)}</span>` : '';
    return `<div class="span-bar${it.contL ? ' cont-l' : ''}${it.contR ? ' cont-r' : ''}" data-ev="${idx}" ` +
      `style="--c:${esc(e.color)};grid-column:${it.a + 1} / ${it.b + 2};grid-row:${it.lane + 1}">${time}${esc(e.title)}</div>`;
  }
  // Put a bar layer right under the given row tops, and push each day's own events down to make room.
  function placeSpanLayer(layer, container, tops, rooms) {
    const base = container.getBoundingClientRect().top;
    const bottom = Math.max(...tops.map(el => el.getBoundingClientRect().bottom - base));
    layer.style.top = (bottom + 3) + 'px';
    for (const el of tops) {
      const room = rooms(el);
      if (room) room.style.marginTop = `calc(${(bottom - (el.getBoundingClientRect().bottom - base)).toFixed(1)}px + var(--span-room))`;
    }
  }

  function renderLegend() {
    $('#legend').innerHTML = calendars().map((c) =>
      `<button class="chip ${state.hidden.has(c.key) ? 'off' : ''}" data-person="${c.key}" style="--c:${esc(c.color)}">
         <span class="dot"></span>${esc(c.name)}</button>`).join('') +
      `<button class="chip note-chip" data-action="add-event">＋ Event</button>` +
      `<button class="chip note-chip" data-action="add-note">＋ Note</button>` +
      (Notes.Store.list().length
        ? `<button class="chip note-chip ${state.notesHidden ? 'off' : ''}" data-action="toggle-notes">📝 ${state.notesHidden ? 'Show' : 'Hide'} notes</button>`
        : '');
  }

  function renderStatus() {
    const el = $('#status');
    el.classList.remove('warn');
    if (state.demo) {
      el.textContent = 'Showing sample events · tap ☰ → Settings to connect your calendars';
    } else if (state.syncErrors.length) {
      el.classList.add('warn');
      el.textContent = '⚠︎ ' + state.syncErrors.join(' · ');
    } else if (state.lastSync) {
      el.textContent = `Updated ${fmtTime(state.lastSync)}`;
    } else {
      el.textContent = 'Loading…';
    }
  }

  function eventCard(e, day, now, extra = {}) {
    const idx = state.rendered.push(e) - 1;
    let time = '';
    if (!e.allDay) {
      if (e.start < day && e.end >= addDays(day, 1)) time = 'all day'; // a middle day of a longer event
      else if (e.start < day) time = `until ${fmtTime(e.end)}`;
      else time = fmtTime(e.start);
    }
    const done = !e.allDay && e.end < now ? ' done' : '';
    const badge = extra.badge ? `<span class="ev-badge">${extra.badge}</span>` : '';
    return `<div class="ev ${e.allDay ? 'allday' : ''}${done} ${extra.cls || ''}" data-ev="${idx}" style="--c:${esc(e.color)}">
      ${time || badge ? `<div class="ev-time">${time}${badge}</div>` : ''}
      <div class="ev-title">${esc(e.title)}</div></div>`;
  }

  function renderWeek() {
    state.rendered = [];
    const start = weekStartOf(state.anchor);
    const end = addDays(start, 7);
    const all = eventsBetween(start, end);
    const now = new Date();
    const today = startOfDay(now);
    const last = addDays(start, 6);
    const sameMonth = start.getMonth() === last.getMonth();
    $('#range-label').textContent = sameMonth
      ? start.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
      : `${start.toLocaleDateString(undefined, { month: 'short' })} – ${last.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}`;

    // Today's column is wider than the others.
    const thisWeek = today >= start && today < end;
    $('#today-btn').classList.toggle('hidden', thisWeek);
    // Today is wider; days already gone this week get narrower.
    const cols = Array.from({ length: 7 }, (_, i) => {
      const d = addDays(start, i);
      return !thisWeek ? '1fr' : sameDay(d, today) ? '1.5fr' : d < today ? '0.7fr' : '1fr';
    }).join(' ');

    const spans = spanBars(all, start, 4);
    let html = `<div class="week" style="grid-template-columns:${cols};--span-room:calc(${spans.lanes} * (var(--bar-h) + 0.3rem))">`;
    for (let i = 0; i < 7; i++) {
      const day = addDays(start, i), next = addDays(day, 1);
      const covered = spans.bars.some(b => b.a <= i && b.b >= i);
      const evs = all.filter(e => !spans.shown.has(e) && e.start < next && (e.end > day || (+e.start === +e.end && e.start >= day)));
      const isToday = sameDay(day, today);
      const cls = isToday ? 'today' : (day < today ? 'past' : '');
      const cards = isToday ? todayCards(evs, day, now) : evs.map(e => eventCard(e, day, now)).join('');
      const dateKey = ymdLocal(day), meal = Food.mealFor(dateKey);
      const mealBtn = meal ? `<button class="day-meal" data-meal="${dateKey}"><span>🍽️</span>${esc(meal)}</button>`
        : day >= today ? `<button class="day-meal empty" data-meal="${dateKey}">＋ Dinner</button>` : '';
      html += `<div class="day ${cls}">
        <div class="day-head" data-goday="${dateKey}"><span class="dow">${day.toLocaleDateString(undefined, { weekday: 'short' })}</span><span class="dnum">${day.getDate()}</span></div>
        <div class="day-events">${evs.length ? cards : covered ? '' : '<div class="day-empty">—</div>'}</div>
        ${mealBtn}
      </div>`;
    }
    // Keep each day's scroll position when redrawing.
    const scrolls = [...document.querySelectorAll('#cal .day-events')].map(el => el.scrollTop);
    const layer = spans.lanes ? `<div class="span-layer" style="grid-template-columns:${cols}">${spans.bars.map(spanBarHTML).join('')}</div>` : '';
    $('#cal').innerHTML = html + layer + '</div>';
    if (spans.lanes) placeSpanLayer($('#cal .span-layer'), $('#cal .week'), [...document.querySelectorAll('#cal .day-head')], (h) => h.nextElementSibling);
    document.querySelectorAll('#cal .day-events').forEach((el, i) => { if (scrolls[i]) el.scrollTop = scrolls[i]; });
  }

  // Today: events that are over fade out, a line marks "now", and the current and next events stand out.
  function todayCards(evs, day, now) {
    const timed = evs.filter(e => !e.allDay);
    const current = timed.filter(e => e.start <= now && e.end > now);
    const upcoming = timed.find(e => e.start > now);
    let html = '', lineDone = false;
    const line = `<div class="now-line">${fmtTime(now)}</div>`;
    for (const e of evs) {
      if (!lineDone && !e.allDay && e.end > now) { html += line; lineDone = true; }
      let extra = {};
      if (current.includes(e)) extra = { cls: 'now', badge: 'Now' };
      else if (e === upcoming) extra = { cls: 'next', badge: untilText(e.start - now) };
      html += eventCard(e, day, now, extra);
    }
    if (!lineDone && timed.length) html += line;
    return html;
  }

  function untilText(ms) {
    const min = Math.max(1, Math.round(ms / 60000));
    if (min < 60) return `in ${min} min`;
    const h = Math.floor(min / 60), m = min % 60;
    return m && h < 3 ? `in ${h}h ${m}m` : `in ${Math.round(min / 60)} hr`;
  }

  function renderMonth() {
    state.rendered = [];
    const first = new Date(state.anchor.getFullYear(), state.anchor.getMonth(), 1);
    const gridStart = weekStartOf(first);
    const lastOfMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0);
    const weeks = Math.ceil(((lastOfMonth - gridStart) / 86400000 + 1) / 7);
    const gridEnd = addDays(gridStart, weeks * 7);
    const all = eventsBetween(gridStart, gridEnd);
    const today = startOfDay(new Date());
    $('#range-label').textContent = first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const nowD = new Date();
    $('#today-btn').classList.toggle('hidden', nowD.getMonth() === first.getMonth() && nowD.getFullYear() === first.getFullYear());

    let html = '<div class="month"><div class="month-dows">';
    for (let i = 0; i < 7; i++) html += `<div>${addDays(gridStart, i).toLocaleDateString(undefined, { weekday: 'short' })}</div>`;
    html += `</div><div class="month-grid" style="grid-template-rows: repeat(${weeks}, 1fr)">`;
    const maxShown = weeks > 5 ? 3 : 4;
    const rows = Array.from({ length: weeks }, (_, w) => spanBars(all, addDays(gridStart, w * 7), weeks > 5 ? 2 : 3));
    for (let i = 0; i < weeks * 7; i++) {
      const day = addDays(gridStart, i), next = addDays(day, 1), row = rows[Math.floor(i / 7)];
      const evs = all.filter(e => !row.shown.has(e) && e.start < next && (e.end > day || (+e.start === +e.end && e.start >= day)));
      const cls = [day.getMonth() !== first.getMonth() ? 'other' : '', sameDay(day, today) ? 'today' : ''].join(' ');
      // Only make room for the bars that cross this day.
      const col = i % 7, lanesHere = row.bars.reduce((n, b) => (b.a <= col && b.b >= col ? Math.max(n, b.lane + 1) : n), 0);
      html += `<div class="mcell ${cls}" data-day="${day.getTime()}" style="--span-room:calc(${lanesHere} * (var(--mbar-h) + 0.2rem))"><div class="mnum">${day.getDate()}</div>` +
        (lanesHere ? '<div class="mspan-room"></div>' : '');
      const room = Math.max(1, maxShown - lanesHere);
      evs.slice(0, room).forEach(e => {
        html += e.allDay
          ? `<div class="mev allday" style="--c:${esc(e.color)}">${esc(e.title)}</div>`
          : `<div class="mev" style="--c:${esc(e.color)}"><span class="mdot"></span>${e.start >= day ? fmtTime(e.start) + ' ' : ''}${esc(e.title)}</div>`;
      });
      if (evs.length > room) html += `<div class="mmore">+${evs.length - room} more</div>`;
      html += '</div>';
    }
    html += rows.map((r, w) => r.lanes ? `<div class="span-layer month-layer" data-week="${w}">${r.bars.map(spanBarHTML).join('')}</div>` : '').join('');
    $('#cal').innerHTML = html + '</div></div>';
    const grid = $('#cal .month-grid'), cells = [...grid.querySelectorAll('.mcell')];
    grid.querySelectorAll('.month-layer').forEach(layer => {
      const w = Number(layer.dataset.week);
      placeSpanLayer(layer, grid, cells.slice(w * 7, w * 7 + 7).map(c => c.querySelector('.mnum')), () => null);
    });
    // Each day box shows only what fits; the rest is counted in "+N more".
    for (const c of cells) {
      if (c.scrollHeight <= c.clientHeight + 1) continue;
      let more = c.querySelector('.mmore');
      let hidden = more ? Number(more.textContent.replace(/\D/g, '')) : 0;
      if (!more) { more = document.createElement('div'); more.className = 'mmore'; c.appendChild(more); }
      const evs = [...c.querySelectorAll('.mev')];
      do { const last = evs.pop(); if (!last) break; last.remove(); hidden++; more.textContent = `+${hidden} more`; }
      while (c.scrollHeight > c.clientHeight + 1);
      if (!hidden) more.remove();
    }
  }

  /* ----- Day view: one day, hour by hour ----- */

  function renderDay() {
    state.rendered = [];
    const day = startOfDay(state.anchor), next = addDays(day, 1);
    const now = new Date(), today = startOfDay(now), isToday = sameDay(day, now);
    const evsAll = eventsBetween(day, next).filter(e => overlapsDay(e, day, next));
    const multi = evsAll.filter(isMultiDay), evs = evsAll.filter(e => !isMultiDay(e));
    const allDay = evs.filter(e => e.allDay), timed = evs.filter(e => !e.allDay);
    // Events over several days: one thin bar each across the top, saying which day of it this is.
    const spanStrip = multi.length ? `<div class="dv-spans">${multi.map(e => {
      const idx = state.rendered.push(e) - 1, s = startOfDay(e.start), l = lastDayOf(e);
      const n = dayDiff(s, day) + 1, total = dayDiff(s, l) + 1;
      const extra = e.allDay ? '' : sameDay(s, day) ? ` · starts ${fmtTime(e.start)}` : sameDay(l, day) ? ` · until ${fmtTime(e.end)}` : '';
      return `<div class="span-bar${s < day ? ' cont-l' : ''}${l > day ? ' cont-r' : ''}" data-ev="${idx}" style="--c:${esc(e.color)}">` +
        `${esc(e.title)}<span class="sb-sub">day ${n} of ${total}${extra}</span></div>`;
    }).join('')}</div>` : '';
    $('#range-label').textContent = isToday ? 'Today' : sameDay(day, addDays(today, 1)) ? 'Tomorrow'
      : day.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    $('#today-btn').classList.toggle('hidden', isToday);

    // Show 7am–9pm, stretched to fit any earlier or later events.
    const mins = (d) => d <= day ? 0 : d >= next ? 1440 : d.getHours() * 60 + d.getMinutes();
    let first = 7, last = 21;
    for (const e of timed) { first = Math.min(first, Math.floor(mins(e.start) / 60)); last = Math.max(last, Math.ceil(mins(e.end) / 60)); }
    if (isToday) { first = Math.min(first, now.getHours()); last = Math.max(last, now.getHours() + 1); }
    last = Math.min(24, Math.max(last, first + 1));

    // Events that overlap sit side by side.
    const items = timed.map(e => ({ e, s: Math.max(mins(e.start), first * 60), en: Math.min(Math.max(mins(e.end), mins(e.start) + 30), last * 60) }))
      .sort((a, b) => a.s - b.s || b.en - a.en);
    let group = [], groupEnd = -1;
    const finish = () => {
      const cols = [];
      for (const it of group) {
        let c = cols.findIndex(end => end <= it.s);
        if (c < 0) { c = cols.length; cols.push(0); }
        cols[c] = it.en; it.col = c;
      }
      group.forEach(it => { it.ncol = cols.length; });
      group = [];
    };
    for (const it of items) {
      if (group.length && it.s >= groupEnd) finish();
      if (!group.length) groupEnd = it.en;
      group.push(it); groupEnd = Math.max(groupEnd, it.en);
    }
    finish();

    const pos = (m) => ((m - first * 60) / 60).toFixed(3);
    let hours = '';
    for (let h = first; h < last; h++) {
      const label = settings.use24h ? `${pad(h)}:00` : `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
      const past = isToday && h < now.getHours() ? ' past' : '';
      hours += `<div class="dv-hour${past}" data-hour="${h}"><span class="dv-hl">${h === 12 && !settings.use24h ? 'Noon' : label}</span></div>`;
    }
    const current = timed.filter(e => e.start <= now && e.end > now), upcoming = timed.find(e => e.start > now);
    const slots = items.map(it => {
      let extra = {};
      if (isToday && current.includes(it.e)) extra = { cls: 'now', badge: 'Now' };
      else if (isToday && it.e === upcoming) extra = { cls: 'next', badge: untilText(it.e.start - now) };
      if (it.en - it.s <= 45) extra.cls = (extra.cls || '') + ' short';
      return `<div class="dv-slot" style="top:calc(var(--h) * ${pos(it.s)});height:calc(var(--h) * ${((it.en - it.s) / 60).toFixed(3)} - 3px);` +
        `left:calc(${(100 * it.col / it.ncol).toFixed(2)}% + 2px);width:calc(${(100 / it.ncol).toFixed(2)}% - 4px)">${eventCard(it.e, day, now, extra)}</div>`;
    }).join('');
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const nowLine = isToday && nowMin >= first * 60 && nowMin <= last * 60
      ? `<div class="dv-now" style="top:calc(var(--h) * ${pos(nowMin)})"><span>${fmtTime(now)}</span></div>` : '';

    // The side column: the date, weather, all-day events, dinner and a peek at tomorrow.
    const key = ymdLocal(day), meal = Food.mealFor(key);
    const tomorrow = eventsBetween(next, addDays(next, 1)).filter(e => overlapsDay(e, next, addDays(next, 1))).slice(0, 4);
    const side = `<div class="dv-side">
        <div class="dv-date"><div class="dv-dow">${day.toLocaleDateString(undefined, { weekday: 'long' })}</div>
          <div class="dv-dnum">${day.toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}</div></div>
        ${isToday && state.weather ? `<div class="dv-weather">${weatherText(true)}</div>` : ''}
        ${allDay.length ? `<div class="dv-h">All day</div><div class="dv-allday">${allDay.map(e => eventCard(e, day, now)).join('')}</div>` : ''}
        <div class="dv-h">Dinner</div>
        <button class="day-meal ${meal ? '' : 'empty'}" data-meal="${key}">${meal ? `<span>🍽️</span>${esc(meal)}` : '＋ Dinner'}</button>
        <div class="dv-h">${sameDay(next, addDays(today, 1)) ? 'Tomorrow' : next.toLocaleDateString(undefined, { weekday: 'long' })}</div>
        <div class="dv-tomorrow">${tomorrow.length ? tomorrow.map(e => `<div class="dv-tm" style="--c:${esc(e.color)}"><span class="mdot"></span>
          <span class="dv-tm-t">${e.allDay ? 'All day' : e.start < next ? 'Still on' : fmtTime(e.start)}</span> ${esc(e.title)}</div>`).join('') : '<div class="day-empty">Nothing yet</div>'}</div>
        <button class="pill-btn dv-add" data-action="add-event-day">＋ Add event</button>
      </div>`;

    const old = $('#cal .dv-scroll'), keepScroll = old && state.dayShown === key ? old.scrollTop : null;
    $('#cal').innerHTML = `<div class="dayview${isToday ? ' is-today' : ''}">
        <div class="dv-scroll">${spanStrip}<div class="dv-grid" style="height:calc(var(--h) * ${last - first})">${hours}${slots}${nowLine}</div></div>
        ${side}</div>`;
    // Make the hours fill the screen if there's room; otherwise scroll, starting near "now".
    const sc = $('#cal .dv-scroll'), rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const stripH = sc.querySelector('.dv-spans') ? sc.querySelector('.dv-spans').offsetHeight : 0;
    sc.style.setProperty('--h', Math.max(3.4 * rem, (sc.clientHeight - stripH) / (last - first)) + 'px');
    if (keepScroll != null) sc.scrollTop = keepScroll;
    else {
      const focus = isToday ? nowMin : items.length ? items[0].s : first * 60;
      sc.scrollTop = Math.max(0, (focus - first * 60) / 60 - 1) * parseFloat(sc.style.getPropertyValue('--h'));
    }
    state.dayShown = key;
  }

  /* ----- List view: the next two weeks ----- */

  function renderAgenda() {
    state.rendered = [];
    const start = startOfDay(state.anchor), end = addDays(start, 14);
    const now = new Date(), today = startOfDay(now);
    const all = eventsBetween(start, end);
    const last = addDays(end, -1), opts = { month: 'short', day: 'numeric' };
    $('#range-label').textContent = `${start.toLocaleDateString(undefined, opts)}–${last.toLocaleDateString(undefined, start.getMonth() === last.getMonth() ? { day: 'numeric' } : opts)}`;
    $('#today-btn').classList.toggle('hidden', sameDay(start, today));

    const col = (from) => {
      let html = '';
      for (let i = 0; i < 7; i++) {
        const day = addDays(start, from + i), next = addDays(day, 1);
        const evs = all.filter(e => overlapsDay(e, day, next));
        const key = ymdLocal(day), meal = Food.mealFor(key);
        const tag = sameDay(day, today) ? 'Today' : sameDay(day, addDays(today, 1)) ? 'Tomorrow' : '';
        const rows = evs.map(e => {
          const idx = state.rendered.push(e) - 1;
          const time = e.allDay ? 'All day' : e.start < day ? `until ${fmtTime(e.end)}` : fmtTime(e.start);
          const done = !e.allDay && e.end < now ? ' done' : '';
          return `<div class="ag-ev${done}" data-ev="${idx}" style="--c:${esc(e.color)}"><span class="ag-time">${time}</span>
            <span class="ag-bar"></span><span class="ag-title">${esc(e.title)}</span>${e.calName ? `<span class="ag-who">${esc(e.calName)}</span>` : ''}</div>`;
        }).join('');
        html += `<div class="ag-day${evs.length ? '' : ' empty'}${tag === 'Today' ? ' today' : ''}${day < today ? ' past' : ''}">
          <div class="ag-head" data-goday="${key}"><span class="ag-dow">${day.toLocaleDateString(undefined, { weekday: 'short' })}</span>
            <span class="ag-dnum">${day.getDate()}</span>${tag ? `<span class="ag-tag">${tag}</span>` : ''}
            ${evs.length ? '' : '<span class="ag-none">Nothing planned</span>'}
            ${meal ? `<span class="ag-meal">🍽️ ${esc(meal)}</span>` : ''}</div>
          ${rows}</div>`;
      }
      return html;
    };
    $('#cal').innerHTML = `<div class="agenda"><div class="ag-col">${col(0)}</div><div class="ag-col">${col(7)}</div></div>`;
  }

  /* ----- Birthday reminders ----- */

  const BDAY = /birthday|\bb-?day\b|anniversary/i;
  // "Mom's birthday 🎂" → "Mom", for the grocery-list card reminder.
  function bdayName(title) {
    const s = forSpeech(title).replace(/\bhappy\b/ig, '').replace(/(['’]s)?\s*\b(birthday|b-?day|anniversary)\b/ig, ' ')
      .replace(/[:\-–—!()]/g, ' ').replace(/\s+/g, ' ').trim();
    return s.length <= 30 ? s : '';
  }
  function upcomingBirthdays() {
    const ahead = Number(settings.birthdayDays ?? 7);
    if (!ahead) return [];
    const today = startOfDay(new Date()), seen = new Set();
    return eventsBetween(today, addDays(today, ahead + 1))
      .filter(e => BDAY.test(e.title) && e.start >= today)
      .sort((a, b) => a.start - b.start)
      .filter(e => { const k = e.title.toLowerCase() + startOfDay(e.start).toDateString(); return !seen.has(k) && seen.add(k); })
      .map(e => {
        const day = startOfDay(e.start), days = Math.round((day - today) / 86400000);
        const weekday = day.toLocaleDateString(undefined, { weekday: 'long' });
        const name = bdayName(e.title), anniv = /anniversary/i.test(e.title);
        return {
          title: e.title, days, color: e.color,
          whenShort: days === 0 ? 'today!' : days === 1 ? 'tomorrow' : days < 7 ? weekday : `in ${days} days`,
          whenLong: days === 0 ? 'is today!' : days === 1 ? 'is tomorrow' : days < 7 ? `is on ${weekday}` : `is in ${days} days`,
          card: `${anniv ? 'Anniversary' : 'Birthday'} card${name ? ' for ' + name : ''}`
        };
      });
  }
  function renderBirthdayChip() {
    const b = upcomingBirthdays();
    $('#bday-chip').innerHTML = b.length ? `${b[0].title.includes('🎂') ? '' : '🎂 '}${esc(b[0].title)} · ${esc(b[0].whenShort)}${b.length > 1 ? ` <b>+${b.length - 1}</b>` : ''}` : '';
  }
  function openBirthdays() {
    const list = upcomingBirthdays();
    const onList = (t) => Food.todo().some(i => i.text.toLowerCase() === t.toLowerCase());
    const draw = () => {
      $('#modal-body').innerHTML = `<h3>🎂 Coming up</h3>` + list.map((b, i) => `
        <div class="bd-row"><div><div class="bd-title">${esc(b.title)}</div><div class="bd-when">${esc(b.whenLong.replace(/^is /, ''))}</div></div>
          ${onList(b.card) ? '<span class="bd-done">✓ Card on the grocery list</span>'
            : `<button class="pill-btn" data-card="${i}">🛒 Add “${esc(b.card)}”</button>`}</div>`).join('');
      $$('#modal-body [data-card]').forEach(btn => btn.onclick = () => { Food.addItems(list[Number(btn.dataset.card)].card); draw(); renderChores(); });
    };
    draw();
    $('#modal').classList.remove('hidden');
  }

  /* ----- Seasonal look: colors and decorations that follow the calendar ----- */

  const SEASONS = {
    newyear: { name: 'New Year', icon: '🎉', deco: ['🎉', '✨', '🎊', '⭐'], color: '#b8902a' },
    winter: { name: 'Winter', icon: '❄️', deco: ['❄️', '❄️', '⛄️'], color: '#4a7fb5' },
    valentines: { name: 'Valentine’s Day', icon: '💕', deco: ['💕', '❤️', '💗'], color: '#d0517a' },
    stpatricks: { name: 'St. Patrick’s Day', icon: '☘️', deco: ['☘️', '🍀', '🌈'], color: '#3a9a5b' },
    easter: { name: 'Easter', icon: '🐣', deco: ['🐣', '🌷', '🥚', '🐰'], color: '#9b6fc6' },
    spring: { name: 'Spring', icon: '🌸', deco: ['🌸', '🌷', '🌼', '🦋'], color: '#c9608a' },
    summer: { name: 'Summer', icon: '☀️', deco: ['☀️', '🌊', '🍉', '🌴'], color: '#e0861b' },
    july4: { name: 'Fourth of July', icon: '🎆', deco: ['🎆', '⭐', '🎇', '🇺🇸'], color: '#2f5fae' },
    fall: { name: 'Fall', icon: '🍂', deco: ['🍂', '🍁', '🍃', '🍎'], color: '#c2621f' },
    halloween: { name: 'Halloween', icon: '🎃', deco: ['🎃', '🦇', '👻', '🍬'], color: '#e06b14' },
    thanksgiving: { name: 'Thanksgiving', icon: '🦃', deco: ['🍂', '🍁', '🦃', '🥧'], color: '#b05e27' },
    christmas: { name: 'Christmas', icon: '🎄', deco: ['❄️', '🎄', '⭐', '🎁'], color: '#c0392b' }
  };
  function easterDate(y) { // the usual "computus" formula
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    return new Date(y, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1);
  }
  const thanksgivingDate = (y) => new Date(y, 10, 1 + ((4 - new Date(y, 10, 1).getDay() + 7) % 7) + 21);
  function seasonFor(d) {
    const day = startOfDay(d), y = day.getFullYear(), m = day.getMonth() + 1, md = m * 100 + day.getDate();
    const easter = easterDate(y), tg = thanksgivingDate(y);
    if (md >= 1227 || md <= 102) return 'newyear';
    if (day >= addDays(easter, -7) && day <= addDays(easter, 1)) return 'easter';
    if (md >= 207 && md <= 214) return 'valentines';
    if (md >= 314 && md <= 317) return 'stpatricks';
    if (md >= 701 && md <= 705) return 'july4';
    if (m === 10) return 'halloween';
    if (m === 11 && day <= addDays(tg, 1)) return 'thanksgiving';
    if (m >= 11) return 'christmas';
    if (md >= 320 && md <= 531) return 'spring';
    if (m >= 6 && m <= 8) return 'summer';
    if (m === 9) return 'fall';
    return 'winter';
  }
  function applySeason() {
    const pick = settings.seasonal || 'auto';
    const key = pick === 'off' ? '' : SEASONS[pick] ? pick : seasonFor(new Date());
    if (key === state.season) return;
    state.season = key;
    const s = SEASONS[key];
    document.body.classList.toggle('season', !!s);
    document.body.style.setProperty('--season', s ? s.color : '');
    $('#today-label').dataset.icon = s ? ' ' + s.icon : '';
    // A few faint emoji tucked into the top bar…
    const spots = [[24, -22, 3.2, -14], [36, 52, 1.7, 12], [61, -14, 2.4, 18], [70, 48, 1.5, -8], [49, 62, 1.3, 25]];
    $('#season-deco').innerHTML = s ? spots.map(([l, t, z, r], i) =>
      `<span style="left:${l}%;top:${t}%;font-size:${z}rem;transform:rotate(${r}deg)">${s.deco[i % s.deco.length]}</span>`).join('') : '';
    // …and slowly falling ones on the wallpaper.
    $('#wp-season').innerHTML = s ? Array.from({ length: 14 }, (_, i) => {
      const dur = 18 + (i * 7) % 13;
      return `<span style="left:${(i * 7.1 + (i % 3) * 2.3) % 98}%;font-size:${1.3 + (i * 13 % 10) / 8}rem;animation-duration:${dur}s;` +
        `animation-delay:-${(i * 5.3) % dur}s;--sway:${(i % 2 ? 1 : -1) * (2 + i % 3)}rem">${s.deco[i % s.deco.length]}</span>`;
    }).join('') : '';
  }

  /* ----- Kitchen timers (kept on this iPad only) ----- */

  const TIMER_KEY = 'wallcal.timers.v1';
  // Wake the screen so everyone sees a timer or reminder.
  function wakeForAlert() {
    state.lastInteraction = Date.now(); state.preview = null;
    if (isNightTime()) state.wakeUntil = Date.now() + 5 * 60000;
    evaluateMode();
  }

  // Event reminders: checked every 15 seconds. Each one goes off once (remembered on this iPad).
  const REMINDED_KEY = 'wallcal.reminded.v1';
  const Reminders = {
    check(now) {
      let seen;
      try { seen = JSON.parse(localStorage.getItem(REMINDED_KEY) || '{}'); } catch (e) { seen = {}; }
      const t = now.getTime();
      for (const k in seen) if (t - seen[k] > 10 * 86400000) delete seen[k];
      const today = startOfDay(now);
      let fired = 0;
      for (const o of eventsBetween(addDays(today, -1), addDays(today, 9))) {
        const remind = o.added ? o.remind : Events.Google.remindFor(o.uid);
        if (remind == null) continue;
        const due = o.start.getTime() - remind * 60000;
        if (due > t || t - due > 30 * 60000) continue; // not yet, or missed by more than half an hour
        const key = `${o.google ? o.google.uid : o.uid}|${+o.start}|${remind}`;
        if (seen[key]) continue;
        seen[key] = t;
        if (fired++ < 3) Timers.remind(o, now);
      }
      localStorage.setItem(REMINDED_KEY, JSON.stringify(seen));
    }
  };

  const Timers = {
    list: [], audio: null, picker: null, pick: null, lastBeep: 0,
    load() { try { this.list = JSON.parse(localStorage.getItem(TIMER_KEY) || '[]'); } catch (e) { this.list = []; } this.render(); },
    save() { localStorage.setItem(TIMER_KEY, JSON.stringify(this.list)); },
    active() { return this.list.length > 0; },
    ringing() { return this.list.some(t => t.done); },
    unlockSound() {
      try {
        if (!this.audio) this.audio = new (window.AudioContext || window.webkitAudioContext)();
        if (this.audio.state === 'suspended') this.audio.resume();
      } catch (e) { /* no sound available */ }
    },
    beep() {
      const ctx = this.audio;
      if (!ctx || ctx.state !== 'running') return;
      const t0 = ctx.currentTime;
      [0, 0.22, 0.44].forEach((dt, i) => { // three friendly rising notes
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine'; o.frequency.value = [880, 1046, 1318][i];
        g.gain.setValueAtTime(0.0001, t0 + dt);
        g.gain.exponentialRampToValueAtTime(0.5, t0 + dt + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.2);
        o.connect(g).connect(ctx.destination);
        o.start(t0 + dt); o.stop(t0 + dt + 0.22);
      });
    },
    add(label, minutes) {
      const ms = Math.round(minutes * 60000);
      this.list.push({ id: newId(), label: label || 'Timer', total: ms, endsAt: Date.now() + ms, done: false });
      this.save(); this.render();
    },
    remove(id) { this.list = this.list.filter(t => t.id !== id); this.save(); this.render(); },
    plus(id, min) {
      const t = this.list.find(x => x.id === id);
      if (!t) return;
      const base = t.done ? Date.now() : t.endsAt;
      t.endsAt = base + min * 60000; t.total += min * 60000; t.done = false;
      this.save(); this.render();
    },
    left(t, now = Date.now()) { return Math.max(0, t.endsAt - now); },
    fmt(ms) {
      const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
      return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
    },
    // A reminder for an event: shows in the same corner as the timers, with an OK button.
    remind(o, now) {
      const mins = Math.round((o.start - now) / 60000);
      const dayName = (d) => d.toLocaleDateString(undefined, { weekday: 'long' });
      const when = o.allDay ? (sameDay(o.start, now) ? 'today' : sameDay(o.start, addDays(now, 1)) ? 'tomorrow' : dayName(o.start))
        : mins <= 0 ? 'now' : mins < 60 ? `in ${mins} min` : sameDay(o.start, now) ? `at ${fmtTime(o.start)}`
        : `${sameDay(o.start, addDays(now, 1)) ? 'tomorrow' : dayName(o.start)} ${fmtTime(o.start)}`;
      this.list.push({ id: newId(), label: '⏰ ' + o.title, when, reminder: true, total: 1, endsAt: now.getTime(), done: true, doneAt: now.getTime() });
      this.save(); this.render(now);
      wakeForAlert();
      if (Readout.supported && !Readout.speaking()) {
        const u = new SpeechSynthesisUtterance(`Reminder: ${forSpeech(o.title)}, ${when === 'now' ? 'starting now' : when.replace('min', 'minutes')}.`);
        const v = Readout.voice(); if (v) { u.voice = v; u.lang = v.lang; }
        setTimeout(() => speechSynthesis.speak(u), 1200);
      }
    },
    tick(now) {
      if (!this.list.length) return;
      let finished = false;
      for (const t of this.list) if (!t.done && t.endsAt <= now.getTime()) { t.done = true; t.doneAt = now.getTime(); finished = t; }
      if (finished) {
        this.save();
        wakeForAlert();
        if (Readout.supported && !Readout.speaking()) {
          const u = new SpeechSynthesisUtterance(`${forSpeech(finished.label)} timer is done.`);
          const v = Readout.voice(); if (v) { u.voice = v; u.lang = v.lang; }
          setTimeout(() => speechSynthesis.speak(u), 1200);
        }
      }
      // Chime every 3 seconds while a timer is done, for up to 3 minutes (reminders: just three chimes).
      const ring = this.list.find(t => t.done && now.getTime() - t.doneAt < (t.reminder ? 8000 : 180000));
      if (ring && now.getTime() - this.lastBeep >= 2900) { this.lastBeep = now.getTime(); this.beep(); }
      this.render(now);
    },
    render(now = new Date()) {
      const el = $('#timers');
      if (!el) return;
      // Only rebuild when timers are added, removed or finish, so a tap is never lost mid-redraw;
      // otherwise just update the numbers.
      const sig = this.list.map(t => t.id + (t.done ? '!' : '')).join(',');
      if (sig === this.sig) {
        for (const t of this.list) {
          const row = el.querySelector(`[data-tm="${t.id}"]`);
          if (!row || t.done) continue;
          const left = this.left(t, now.getTime());
          row.style.setProperty('--p', (100 * (1 - left / t.total)).toFixed(1) + '%');
          row.querySelector('.tm-time').textContent = this.fmt(left);
        }
        return;
      }
      this.sig = sig;
      el.innerHTML = this.list.map(t => {
        const left = this.left(t, now.getTime()), pct = t.done ? 100 : 100 * (1 - left / t.total);
        return `<div class="tm ${t.done ? 'done' : ''}" data-tm="${t.id}" style="--p:${pct.toFixed(1)}%">
          <span class="tm-label">${esc(t.label)}</span><span class="tm-time">${t.reminder ? esc(t.when) : t.done ? 'Done!' : this.fmt(left)}</span>
          ${t.reminder ? '<button class="tm-btn ok" data-tm-stop>OK</button>'
            : t.done ? `<button class="tm-btn" data-tm-plus="1">+1 min</button><button class="tm-btn ok" data-tm-stop>OK</button>`
            : `<button class="tm-btn" data-tm-plus="1">+1</button><button class="tm-btn" data-tm-stop aria-label="Stop timer">✕</button>`}</div>`;
      }).join('') + (this.list.some(t => !t.reminder) ? '<button class="tm-add" data-tm-new aria-label="New timer">＋ ⏲️</button>' : '');
    },
    click(e) {
      const row = e.target.closest('[data-tm]');
      if (e.target.closest('[data-tm-new]')) { this.openPicker(); return; }
      if (!row) return;
      if (e.target.closest('[data-tm-stop]')) this.remove(row.dataset.tm);
      else if (e.target.closest('[data-tm-plus]')) this.plus(row.dataset.tm, 1);
    },
    openPicker() {
      this.unlockSound();
      if (!this.picker) {
        this.picker = document.createElement('div');
        this.picker.className = 'ch-modal hidden timer-modal';
        document.body.appendChild(this.picker);
        this.picker.onclick = (e) => this.pickerClick(e);
      }
      this.pick = { label: '', min: 10 };
      this.picker.innerHTML = '';
      this.drawPicker();
      this.picker.classList.remove('hidden');
    },
    drawPicker() {
      const p = this.pick, labels = ['🍝 Pasta', '🔥 Oven', '🥚 Eggs', '🍪 Cookies', '🧺 Laundry', '📚 Homework', '📺 Screen time', '🦷 Brush teeth'];
      const mins = [1, 3, 5, 10, 15, 20, 25, 30, 45, 60];
      const typed = this.picker.querySelector('.tm-name');
      if (typed) p.label = typed.value;
      this.picker.innerHTML = `<div class="ch-card tm-card">
        <h2>⏲️ New timer</h2>
        <input class="ch-input tm-name" type="text" maxlength="30" placeholder="What’s it for? (optional)" value="${esc(p.label)}">
        <div class="ch-who tm-labels">${labels.map(l => `<button class="ch-chip ${p.label === l ? 'on' : ''}" data-tl="${esc(l)}">${l}</button>`).join('')}</div>
        <div class="tm-big">${p.min >= 60 ? `${Math.floor(p.min / 60)} hr ${p.min % 60 ? (p.min % 60) + ' min' : ''}` : `${p.min} min`}</div>
        <div class="tm-adjust"><button class="pill-btn" data-tadd="-5">−5</button><button class="pill-btn" data-tadd="-1">−1</button>
          <button class="pill-btn" data-tadd="1">+1</button><button class="pill-btn" data-tadd="5">+5</button></div>
        <div class="tm-presets">${mins.map(m => `<button class="ch-chip ${p.min === m ? 'on' : ''}" data-tmin="${m}">${m < 60 ? m + ' min' : '1 hr'}</button>`).join('')}</div>
        <div class="ne-actions"><span class="ne-spacer"></span><button class="pill-btn" data-tp="cancel">Cancel</button>
          <button class="pill-btn primary" data-tp="start">Start</button></div></div>`;
    },
    pickerClick(e) {
      const p = this.pick, q = (s) => e.target.closest(s);
      if (e.target === this.picker || q('[data-tp="cancel"]')) { this.picker.classList.add('hidden'); return; }
      if (q('[data-tl]')) { this.picker.querySelector('.tm-name').value = q('[data-tl]').dataset.tl; this.drawPicker(); return; }
      if (q('[data-tmin]')) { p.min = Number(q('[data-tmin]').dataset.tmin); this.drawPicker(); return; }
      if (q('[data-tadd]')) { p.min = Math.max(1, Math.min(600, p.min + Number(q('[data-tadd]').dataset.tadd))); this.drawPicker(); return; }
      if (q('[data-tp="start"]')) {
        const label = this.picker.querySelector('.tm-name').value.trim() || `${p.min} min timer`;
        this.add(label, p.min);
        this.picker.classList.add('hidden');
      }
    }
  };

  /* ----- The ☰ Menu: every feature in one place ----- */

  const Menu = {
    el: null,
    open() {
      if (!this.el) {
        this.el = document.createElement('div');
        this.el.className = 'ch-modal menu-modal hidden';
        document.body.appendChild(this.el);
        this.el.onclick = (e) => this.click(e);
      }
      this.render();
      this.el.classList.remove('hidden');
    },
    close() { this.el.classList.add('hidden'); },
    render() {
      const todayKey = ymdLocal(new Date()), meal = Food.mealFor(todayKey);
      const choresLeft = Chores.today().filter(c => !c.done).length, groceries = Food.todo().length;
      const bdays = upcomingBirthdays(), cds = upcomingCountdowns(), timers = Timers.list.length;
      const w = state.weather;
      const tile = (act, icon, name, sub = '') => `<button class="mn-tile" data-m="${act}"><span class="mn-icon">${icon}</span>
        <span class="mn-name">${name}</span>${sub ? `<span class="mn-sub">${esc(sub)}</span>` : ''}</button>`;
      const group = (title, tiles) => `<div class="mn-group"><div class="mn-gt">${title}</div><div class="mn-grid">${tiles.join('')}</div></div>`;
      this.el.innerHTML = `<div class="ch-card mn-card">
        <div class="mn-head"><h2>Menu</h2><button class="icon-btn" data-m="close" aria-label="Close">✕</button></div>
        <div class="mn-body">
        ${group('Add', [
          tile('add-event', '📅', 'Event'), tile('add-note', '📝', 'Sticky note'), tile('add-dinner', '🍽️', 'Tonight’s dinner', meal || ''),
          tile('add-grocery', '🛒', 'Grocery item'), tile('timer', '⏲️', 'Timer', timers ? `${timers} running` : ''), tile('add-countdown', '💍', 'Countdown')])}
        ${group('Look at', [
          tile('view-day', '☀️', 'Today'), tile('view-week', '🗓️', 'Week'), tile('view-month', '📆', 'Month'), tile('view-list', '📋', '2-week list'),
          tile('forecast', w ? weatherInfo(w.code, w.isDay).icon : '🌤️', 'Forecast', w ? `${w.temp}° now` : '')])}
        ${group('Family', [
          tile('chores', '✅', 'Chores', choresLeft ? `${choresLeft} left today` : ''), tile('groceries', '🛒', 'Grocery list', groceries ? `${groceries} items` : ''),
          tile('dinners', '🍽️', 'Dinners this week'), tile('birthdays', '🎂', 'Birthdays', bdays.length ? `${bdays.length} coming up` : ''),
          tile('countdowns', '🎉', 'Countdowns', cds.length ? `${cds[0].days} days to go` : ''), tile('readout', '🔊', 'Read today aloud')])}
        ${group('Photos, screens & settings', [
          tile('photos', '📸', 'All photos', `${Photos.list().length} from phones`), tile('wallpaper', '🖼️', 'Wallpaper'),
          tile('night', '🌙', 'Night screen'), tile('phones', '📱', 'Connect a phone'),
          tile('settings', '⚙︎', 'Settings'), tile('help', '❓', 'How to use')])}
        </div></div>`;
    },
    click(e) {
      if (e.target === this.el) { this.close(); return; }
      const b = e.target.closest('[data-m]');
      if (!b) return;
      const act = b.dataset.m;
      this.close();
      const now = new Date(), todayKey = ymdLocal(now);
      const view = (v) => { state.view = v; if (v === 'day' || v === 'list') state.anchor = startOfDay(now); render(); };
      const showPanel = (tab) => { if (!settings.choresPanel) { settings.choresPanel = true; saveSettings(); } state.panelTab = tab; renderChores(); };
      switch (act) {
        case 'add-event': Events.Editor.open(null, { date: ymdLocal(defaultEventDate()) }); break;
        case 'add-note': $('[data-action="add-note"]').click(); break;
        case 'add-dinner': Food.MealEditor.open(todayKey); break;
        case 'add-grocery': showPanel('groceries'); setTimeout(() => { const i = $('#panel-groceries .gr-input'); if (i) i.focus(); }, 50); break;
        case 'timer': Timers.openPicker(); break;
        case 'add-countdown': case 'countdowns': openSettings('countdowns'); break;
        case 'view-day': view('day'); break;
        case 'view-week': view('week'); break;
        case 'view-month': view('month'); break;
        case 'view-list': view('list'); break;
        case 'forecast': openForecast(); break;
        case 'wallpaper': $('#wallpaper-btn').click(); break;
        case 'night': state.preview = 'night'; evaluateMode(); break;
        case 'chores': showPanel('chores'); break;
        case 'groceries': showPanel('groceries'); break;
        case 'dinners': this.dinners(); break;
        case 'birthdays': this.birthdays(); break;
        case 'readout': Readout.start(); break;
        case 'photos': Gallery.open(); break;
        case 'phones': this.phones(); break;
        case 'settings': openSettings(); break;
        case 'help': this.help(); break;
      }
    },
    dinners() {
      $('#modal-body').innerHTML = '<h3>🍽️ Dinners this week</h3><div id="mn-meals" class="np-meals"></div>';
      const draw = () => Food.renderWeekMeals($('#mn-meals'));
      draw();
      $('#mn-meals').onclick = (e) => { const r = e.target.closest('[data-meal]'); if (r) { closeModal(); Food.MealEditor.open(r.dataset.meal); } };
      $('#modal').classList.remove('hidden');
    },
    birthdays() {
      if (upcomingBirthdays().length) { openBirthdays(); return; }
      $('#modal-body').innerHTML = `<h3>🎂 Birthdays</h3><p>No birthdays or anniversaries in the next ${settings.birthdayDays || 7} days.</p>
        <p class="hint">Add one with ＋ Event, choose <b>Every year</b>, and put “birthday” in the name.</p>`;
      $('#modal').classList.remove('hidden');
    },
    phones() {
      const base = location.href.replace(/[#?].*$/, '').replace(/index\.html$/, '').replace(/\/?$/, '/');
      const pages = [['📝', 'Notes', 'notes.html'], ['✅', 'Chores', 'chores.html'], ['📸', 'Photos', 'photos.html'], ['📅', 'Events', 'events.html'], ['🛒', 'Food', 'food.html']];
      const connect = settings.proxyUrl && settings.accessKey ? `
          <p>Open the phone’s <b>Camera</b>, point it at the code, and tap the link that pops up. That phone then syncs notes, chores, photos, events and food. No typing.</p>
          <div class="mn-pair"><button class="pill-btn primary" data-pair-show>Show connect code</button></div>
          <p class="hint">The code includes your access key, so only show it to family. It hides itself after 2 minutes.</p>`
        : '<p class="hint">Connect this iPad to your proxy first (☰ → ⚙︎ Settings → Calendars). Then the connect code appears here.</p>';
      $('#modal-body').innerHTML = `<h3>📱 Connect a phone</h3>${connect}
        <h3 class="mn-pair-h">Phone page addresses</h3>
        <p>You can also open one of these on a phone. Tap <b>Share → Add to Home Screen</b> to keep it handy. Each page has tabs to reach the others.</p>
        <div class="mn-phones">${pages.map(([i, n, f]) => `<div><span>${i} ${n}</span><code>${esc(base + f)}</code></div>`).join('')}</div>`;
      const btn = $('#modal-body [data-pair-show]');
      if (btn) btn.onclick = () => {
        const box = btn.parentElement;
        try {
          box.innerHTML = QR.svg(pairLink(base), { size: 300 });
        } catch (e) { box.textContent = 'Couldn’t make the code: ' + e.message; return; }
        clearTimeout(state.pairTimer);
        state.pairTimer = setTimeout(() => { if (box.isConnected) box.innerHTML = '<button class="pill-btn primary" data-pair-again>Show connect code again</button>'; const again = box.querySelector('[data-pair-again]'); if (again) again.onclick = () => this.phones(); }, 120000);
      };
      $('#modal').classList.remove('hidden');
    },
    help() {
      const tips = [
        ['📅', 'Tap an event for details. Swipe left or right to change the week.'],
        ['☀️', 'In the Day view, tap an empty hour to add an event at that time.'],
        ['📝', 'Sticky notes: draw with your finger or Apple Pencil, drag to move, tap to edit.'],
        ['✅', 'Chores: tap a chore to give a star. ✏️ in the panel edits chores and people.'],
        ['🛒', 'Groceries: add several at once with commas: “milk, eggs, bread”.'],
        ['🍽️', 'Tap ＋ Dinner at the bottom of a day to plan a meal.'],
        ['⏲️', 'Timers float at the bottom. Tap +1 to add a minute, ✕ to stop.'],
        ['🌤️', 'Tap the weather in the top bar for the hourly and 5-day forecast.'],
        ['🎂', 'Put “birthday” in an event’s name to get a reminder a week ahead.'],
        ['🔊', '🔊 reads today aloud. Set an automatic morning read-out in Settings.'],
        ['🖼️', '🖼️ shows the photo wallpaper now. A tap brings the calendar back.']
      ];
      $('#modal-body').innerHTML = `<h3>❓ How to use</h3><div class="mn-help">${tips.map(([i, t]) => `<div><span>${i}</span><p>${esc(t)}</p></div>`).join('')}</div>`;
      $('#modal').classList.remove('hidden');
    }
  };

  /* ----- Countdowns ----- */

  // Upcoming countdowns with whole days left (0 = today), nearest first.
  function upcomingCountdowns() {
    const today = startOfDay(new Date());
    return (settings.countdowns || [])
      .filter(c => /^\d{4}-\d{2}-\d{2}$/.test(c.date || ''))
      .map(c => {
        const [y, m, d] = c.date.split('-').map(Number);
        return { title: c.title || 'Countdown', days: Math.round((new Date(y, m - 1, d) - today) / 86400000) };
      })
      .filter(c => c.days >= 0)
      .sort((a, b) => a.days - b.days);
  }
  function countdownHTML(c) {
    const t = esc(c.title);
    if (c.days === 0) return `🎉 ${t} is today!`;
    if (c.days === 1) return `${t} is tomorrow!`;
    return `<b>${c.days}</b> days until ${t}`;
  }
  function renderCountdownChip() {
    const next = upcomingCountdowns()[0];
    $('#countdown-chip').innerHTML = next ? countdownHTML(next) : '';
  }

  /* ----- Chores panel ----- */

  function renderChores() {
    const panel = $('#chores-panel');
    panel.classList.toggle('hidden', !settings.choresPanel);
    if (!settings.choresPanel) return;
    const tab = state.panelTab || 'chores';
    panel.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    $('#panel-chores').classList.toggle('hidden', tab !== 'chores');
    $('#panel-groceries').classList.toggle('hidden', tab !== 'groceries');
    const n = Food.todo().length;
    $('#gr-count').textContent = n || '';
    if (tab === 'chores') Chores.renderBoard($('#panel-chores'));
    else Food.renderGroceries($('#panel-groceries'));
  }

  function mealWallpaperText() {
    const meal = Food.mealFor(new Date());
    return meal ? `🍽️ Tonight: ${meal}` : '';
  }

  function choresWallpaperText() {
    if (!Chores.today().length) return '';
    const left = Chores.leftToday();
    return left ? `✅ ${left} chore${left === 1 ? '' : 's'} left today` : '🎉 All chores done today!';
  }

  /* ----- Sticky notes on the calendar ----- */

  function renderNotes() {
    const layer = $('#notes-layer');
    layer.classList.toggle('hidden', !!state.notesHidden);
    if (state.notesHidden) return;
    const notes = Notes.Store.list();
    const keep = new Set(notes.map(n => n.id));
    layer.querySelectorAll('.sticky').forEach(el => { if (!keep.has(el.dataset.id)) el.remove(); });
    for (const n of notes) {
      let el = layer.querySelector(`.sticky[data-id="${n.id}"]`);
      if (!el) {
        el = document.createElement('div');
        el.className = 'sticky';
        el.dataset.id = n.id;
        el.innerHTML = '<canvas></canvas>';
        layer.appendChild(el);
        wireSticky(el);
      }
      el.style.background = n.color;
      el.style.setProperty('--rot', Notes.tilt(n.id) + 'deg');
      placeSticky(el, n.x, n.y);
      if (el.dataset.ver !== String(n.updatedAt) || el.dataset.size !== String(el.clientWidth)) {
        Notes.render(el.querySelector('canvas'), n, el.clientWidth);
        el.dataset.ver = String(n.updatedAt);
        el.dataset.size = String(el.clientWidth);
      }
    }
  }

  // Positions are fractions of the calendar area; keep notes fully on screen.
  function placeSticky(el, x, y) {
    const layer = $('#notes-layer');
    const maxX = Math.max(0, 1 - el.offsetWidth / Math.max(1, layer.clientWidth));
    const maxY = Math.max(0, 1 - el.offsetHeight / Math.max(1, layer.clientHeight));
    el.style.left = (Math.min(maxX, Math.max(0, x || 0)) * 100) + '%';
    el.style.top = (Math.min(maxY, Math.max(0, y || 0)) * 100) + '%';
  }

  // Drag to move; a tap (no real movement) opens the note.
  function wireSticky(el) {
    let start = null;
    el.addEventListener('pointerdown', (e) => {
      if (Date.now() < state.swallowClickUntil || state.mode !== 'active') return;
      const layer = $('#notes-layer').getBoundingClientRect();
      const box = el.getBoundingClientRect();
      start = { px: e.clientX, py: e.clientY, ox: box.left - layer.left, oy: box.top - layer.top, w: layer.width, h: layer.height, moved: false, id: e.pointerId };
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      e.preventDefault();
    });
    el.addEventListener('pointermove', (e) => {
      if (!start || e.pointerId !== start.id) return;
      const dx = e.clientX - start.px, dy = e.clientY - start.py;
      if (!start.moved && Math.hypot(dx, dy) < 10) return;
      if (!start.moved) { start.moved = true; el.classList.add('dragging'); }
      placeSticky(el, (start.ox + dx) / start.w, (start.oy + dy) / start.h);
    });
    const end = (e) => {
      if (!start || e.pointerId !== start.id) return;
      const s = start; start = null;
      el.classList.remove('dragging');
      const note = Notes.Store.notes[el.dataset.id];
      if (!note) return;
      if (s.moved) {
        const layer = $('#notes-layer').getBoundingClientRect(), box = el.getBoundingClientRect();
        Notes.Store.put(Object.assign({}, note, { x: (box.left - layer.left) / layer.width, y: (box.top - layer.top) / layer.height }));
      } else if (e.type === 'pointerup') {
        openNote(note, false);
      }
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  function openNote(note, isNew) {
    Notes.Editor.open(note, {
      isNew,
      onSave: (n) => Notes.Store.put(n),
      onDelete: (n) => Notes.Store.remove(n.id)
    });
  }

  function addNote() {
    state.notesHidden = false;
    const n = Notes.Store.newNote(0.3 + Math.random() * 0.25, 0.15 + Math.random() * 0.3);
    openNote(n, true);
  }

  function openEvent(e) {
    const p = { name: e.calName || '' };
    let when;
    if (e.allDay) {
      const lastDay = addDays(e.end, -1);
      when = sameDay(e.start, lastDay) ? `${fmtLongDate(e.start)} · All day` : `${fmtLongDate(e.start)} – ${fmtLongDate(lastDay)}`;
    } else {
      when = sameDay(e.start, e.end) || +e.start === +e.end
        ? `${fmtLongDate(e.start)} · ${fmtTime(e.start)}${+e.end > +e.start ? ' – ' + fmtTime(e.end) : ''}`
        : `${fmtLongDate(e.start)} ${fmtTime(e.start)} – ${fmtLongDate(e.end)} ${fmtTime(e.end)}`;
    }
    $('#modal-body').innerHTML = `
      <div class="m-person" style="--c:${esc(e.color)}"><span class="dot"></span>${esc(p.name || '')}</div>
      <h3>${esc(e.title)}</h3>
      <div class="m-when">${when}</div>
      ${e.location ? `<div class="m-where">📍 ${esc(e.location)}</div>` : ''}
      ${eventRemind(e) != null ? `<div class="m-where">⏰ ${esc(Events.remindText(eventRemind(e), e.allDay))}</div>` : ''}
      ${e.description ? `<div class="m-desc">${esc(e.description.slice(0, 1200))}</div>` : ''}
      ${e.added ? `<button class="pill-btn m-edit" data-edit-event="${esc(e.id)}">✏️ Edit event</button>`
        : canEditInGoogle(e) ? `<button class="pill-btn m-edit" data-edit-google>✏️ Edit or delete</button>`
        : e.slot && Events.Google.slots.includes(e.slot) && e.recurring ? '<p class="hint">This repeats, so change it in Google Calendar.</p>' : ''}`;
    const edit = $('#modal-body [data-edit-event]');
    if (edit) edit.onclick = () => { const rec = Events.get(edit.dataset.editEvent); closeModal(); if (rec) Events.Editor.open(rec); };
    const gEdit = $('#modal-body [data-edit-google]');
    if (gEdit) gEdit.onclick = () => {
      closeModal();
      const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
      Events.Editor.open({
        id: Events.Google.hashId(e.uid), type: 'event', title: e.title, date: ymdLocal(e.start), allDay: e.allDay,
        endDate: ymdLocal(e.allDay ? addDays(e.end, -1) : new Date(e.end - 1)),
        start: e.allDay ? '09:00' : hm(e.start), end: e.allDay ? '10:00' : hm(e.end), who: 'family', repeat: 'none', where: e.location || '',
        remind: Events.Google.remindFor(e.uid), createdAt: Date.now()
      }, { google: { slot: e.slot, uid: e.uid } });
    };
    $('#modal').classList.remove('hidden');
  }
  function closeModal() { $('#modal').classList.add('hidden'); }
  // Google events can be changed from here if that person's helper script is set up (one-off events, one day long).
  function canEditInGoogle(e) {
    return !!e.slot && Events.Google.slots.includes(e.slot) && !e.recurring && !!e.uid && e.end - e.start <= 91 * 86400000;
  }
  const eventRemind = (e) => (e.added ? e.remind : Events.Google.remindFor(e.uid));

  function navigate(dir) {
    if (state.view === 'month') state.anchor = new Date(state.anchor.getFullYear(), state.anchor.getMonth() + dir, 1);
    else if (state.view === 'day') state.anchor = addDays(startOfDay(state.anchor), dir);
    else if (state.view === 'list') state.anchor = addDays(startOfDay(state.anchor), 14 * dir);
    else state.anchor = addDays(state.anchor, 7 * dir);
    render();
  }
  function goToday() { state.anchor = startOfDay(new Date()); render(); }

  /* ================= 4. Screen modes ================= */

  function minutesOf(hhmm) { const [h, m] = (hhmm || '0:0').split(':').map(Number); return h * 60 + (m || 0); }
  function isNightTime(d = new Date()) {
    if (!settings.nightEnabled) return false;
    const now = d.getHours() * 60 + d.getMinutes();
    const s = minutesOf(settings.nightStart), e = minutesOf(settings.nightEnd);
    if (s === e) return false;
    return s < e ? (now >= s && now < e) : (now >= s || now < e);
  }

  function desiredMode() {
    if (state.preview) return state.preview;
    const now = Date.now();
    if (isNightTime() && now > state.wakeUntil) return 'night';
    if (settings.idleMinutes > 0 && now - state.lastInteraction > settings.idleMinutes * 60000) return 'wallpaper';
    return 'active';
  }

  function setMode(mode) {
    if (state.mode === mode) return;
    const prev = state.mode;
    state.mode = mode;
    $('#wallpaper').classList.toggle('hidden', mode !== 'wallpaper');
    $('#night').classList.toggle('hidden', mode !== 'night');
    if (mode === 'wallpaper') {
      closeModal();
      startSlideshow();
      renderWallpaperInfo();
    } else {
      stopSlideshow();
    }
    if (mode === 'night') { closeModal(); updateNightClock(); }
    if (prev !== 'active' && mode === 'active') {
      // Coming back from idle: jump back to this week.
      state.view = settings.defaultView;
      goToday();
    }
    updateMotionForMode();
  }

  function evaluateMode() { setMode(desiredMode()); }

  // Any touch counts as activity.
  function onUserActivity(ev) {
    const now = Date.now();
    const wasIdle = state.mode !== 'active';
    state.lastInteraction = now;
    state.preview = null;
    if (isNightTime()) state.wakeUntil = now + settings.nightWakeSeconds * 1000;
    if (wasIdle) {
      // Don't let the tap that wakes the screen also press a button underneath.
      ev.preventDefault();
      ev.stopPropagation();
      state.swallowClickUntil = now + 600;
    }
    evaluateMode();
    requestWakeLock();
    if (settings.motionEnabled && !Motion.running) updateMotionForMode();
  }

  // Wallpaper slideshow: photos from the photos folder and/or from your phones.
  // state.photos holds keys: 'f:<address>' for folder photos, 'p:<id>' for phone photos.
  async function loadPhotos() {
    try {
      const res = await fetch('photos/photos.json', { cache: 'no-store' });
      const data = await res.json();
      state.folderPhotos = (data.photos || []).filter(Boolean).map(name => /^https?:/.test(name) ? name : 'photos/' + name);
    } catch (e) {
      state.folderPhotos = [];
    }
    refreshPhotoList();
  }

  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }

  function refreshPhotoList() {
    const src = settings.photoSource || 'both';
    const want = [];
    if (src !== 'phones') want.push(...(state.folderPhotos || []).map(u => 'f:' + u));
    if (src !== 'folder') want.push(...Photos.list().map(p => 'p:' + p.id));
    if (!state.photos.length || state.photoSourceUsed !== src) {
      state.photos = shuffle(want); state.photoIndex = 0; state.photoSourceUsed = src;
      return;
    }
    const wanted = new Set(want), had = new Set(state.photos);
    const kept = state.photos.filter(k => wanted.has(k));
    const fresh = want.filter(k => !had.has(k));
    // Photos just added from a phone show up next.
    const at = Math.min(state.photoIndex, kept.length);
    kept.splice(at, 0, ...fresh);
    state.photos = kept;
    state.photoIndex = at;
  }

  let photoTries = 0;
  async function showNextPhoto() {
    const wp = $('#wallpaper');
    if (!state.photos.length) { wp.classList.add('no-photos'); return; }
    if (state.photoIndex >= state.photos.length) state.photoIndex = 0;
    const key = state.photos[state.photoIndex++];
    const fromPhone = key.startsWith('p:');
    let url = '';
    try {
      url = fromPhone ? await Photos.objectURL(key.slice(2)) : key.slice(2);
      await new Promise((ok, fail) => { const img = new Image(); img.onload = ok; img.onerror = fail; img.src = url; });
    } catch (e) {
      if (fromPhone && url) URL.revokeObjectURL(url);
      // Skip a photo that won't load; give up for now if none will.
      if (++photoTries < state.photos.length) setTimeout(showNextPhoto, 300);
      else { photoTries = 0; if (!wp.querySelector('.wp-img.show')) wp.classList.add('no-photos'); }
      return;
    }
    photoTries = 0;
    wp.classList.remove('no-photos');
    const a = $('#wp-a'), b = $('#wp-b');
    const [show, hide] = a.classList.contains('show') ? [b, a] : [a, b];
    if (show.dataset.temp) URL.revokeObjectURL(show.dataset.temp); // free the picture this layer showed before
    show.dataset.temp = fromPhone ? url : '';
    show.style.backgroundImage = `url("${url}")`;
    show.classList.add('show');
    hide.classList.remove('show');
  }

  function startSlideshow() {
    stopSlideshow();
    showNextPhoto();
    state.photoTimer = setInterval(showNextPhoto, Math.max(5, settings.photoSeconds) * 1000);
  }
  function stopSlideshow() { clearInterval(state.photoTimer); state.photoTimer = null; }

  function renderWallpaperNotes() {
    const box = $('#wp-notes');
    const recent = Notes.Store.list().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 3);
    box.innerHTML = recent.map(n => `<div class="wp-note" style="background:${esc(n.color)};--rot:${Notes.tilt(n.id)}deg"><canvas></canvas></div>`).join('');
    const size = box.querySelector('.wp-note') ? box.querySelector('.wp-note').clientWidth : 0;
    box.querySelectorAll('canvas').forEach((c, i) => Notes.render(c, recent[i], size));
  }

  function renderWallpaperInfo() {
    renderWallpaperNotes();
    const now = new Date();
    $('#wp-clock').innerHTML = clockHTML(now);
    $('#wp-date').textContent = fmtLongDate(now);
    $('#wp-weather').innerHTML = weatherText(true);
    $('#wp-countdown').innerHTML = upcomingBirthdays().slice(0, 2).map(b => `<div>${b.title.includes('🎂') ? '' : '🎂 '}${esc(b.title)} ${esc(b.whenLong)}</div>`).join('') +
      upcomingCountdowns().slice(0, 2).map(c => `<div>${countdownHTML(c)}</div>`).join('');
    $('#wp-chores').textContent = choresWallpaperText();
    $('#wp-meal').textContent = mealWallpaperText();

    const today = startOfDay(now);
    const upcoming = eventsBetween(today, addDays(today, 8))
      .filter(e => e.end > now)
      .sort((a, b) => a.start - b.start)
      .slice(0, 4);
    const dayName = (d) => {
      if (sameDay(d, now) || d < today) return 'Today';
      if (sameDay(d, addDays(today, 1))) return 'Tomorrow';
      return d.toLocaleDateString(undefined, { weekday: 'long' });
    };
    $('#wp-events').innerHTML = upcoming.length
      ? '<div class="wp-up-title">Coming up</div>' + upcoming.map(e => `
        <div class="wp-ev" style="--c:${esc(e.color)}"><div class="bar"></div><div>
          <div class="when">${dayName(e.start)}${e.allDay ? '' : ' · ' + fmtTime(e.start)}</div>
          <div class="what">${esc(e.title)}</div></div></div>`).join('')
      : '<div class="wp-up-title">Nothing coming up</div>';
  }

  function updateNightClock() {
    const el = $('#night-clock');
    el.innerHTML = clockHTML(new Date());
    // Drift slightly every minute so nothing sits in exactly the same spot all night.
    const m = new Date().getMinutes();
    el.style.transform = `translate(${((m * 37) % 21) - 10}vw, ${((m * 53) % 21) - 10}vh)`;
  }

  // Keep the screen on (iOS 16.4+). Also set Auto-Lock to "Never" on the iPad.
  async function requestWakeLock() {
    try {
      if ('wakeLock' in navigator && !state.wakeLock && document.visibilityState === 'visible') {
        state.wakeLock = await navigator.wakeLock.request('screen');
        state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
      }
    } catch (e) { /* not available: Auto-Lock "Never" covers it */ }
  }

  /* ================= 5. Weather (Open-Meteo, free, no account) ================= */

  const WEATHER = [
    [[0], '☀️', 'Clear', '🌙'], [[1], '🌤️', 'Mostly clear', '🌙'], [[2], '⛅', 'Partly cloudy', '☁️'],
    [[3], '☁️', 'Cloudy'], [[45, 48], '🌫️', 'Fog'], [[51, 53, 55, 56, 57], '🌦️', 'Drizzle'],
    [[61, 63, 65, 66, 67], '🌧️', 'Rain'], [[71, 73, 75, 77], '🌨️', 'Snow'], [[80, 81, 82], '🌦️', 'Showers'],
    [[85, 86], '🌨️', 'Snow showers'], [[95, 96, 99], '⛈️', 'Thunderstorms']
  ];
  function weatherInfo(code, isDay = 1) {
    const w = WEATHER.find(x => x[0].includes(code)) || [[], '🌡️', ''];
    return { icon: !isDay && w[3] ? w[3] : w[1], label: w[2] };
  }

  async function updateWeather() {
    if (settings.weatherLat == null) { state.weather = null; renderWeather(); return; }
    try {
      const u = `https://api.open-meteo.com/v1/forecast?latitude=${settings.weatherLat}&longitude=${settings.weatherLon}` +
        `&current=temperature_2m,weather_code,is_day&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset` +
        `&hourly=temperature_2m,weather_code,precipitation_probability,is_day&temperature_unit=${settings.units}&timezone=auto&forecast_days=6`;
      const d = await (await fetch(u)).json();
      state.weather = {
        temp: Math.round(d.current.temperature_2m),
        code: d.current.weather_code,
        isDay: d.current.is_day,
        hi: Math.round(d.daily.temperature_2m_max[0]),
        lo: Math.round(d.daily.temperature_2m_min[0]),
        rain: d.daily.precipitation_probability_max ? d.daily.precipitation_probability_max[0] : null
      };
      // Times come back as local "2026-12-14T07:00" text: read them as local times.
      const local = (s) => { const [dt, tm] = s.split('T'), [y, m, dd] = dt.split('-').map(Number), [h, mi] = (tm || '0:0').split(':').map(Number); return new Date(y, m - 1, dd, h, mi); };
      state.forecast = {
        days: d.daily.time.map((t, i) => ({
          date: local(t), code: d.daily.weather_code[i], hi: Math.round(d.daily.temperature_2m_max[i]), lo: Math.round(d.daily.temperature_2m_min[i]),
          rain: d.daily.precipitation_probability_max ? d.daily.precipitation_probability_max[i] : null,
          sunrise: d.daily.sunrise ? local(d.daily.sunrise[i]) : null, sunset: d.daily.sunset ? local(d.daily.sunset[i]) : null
        })),
        hours: d.hourly.time.map((t, i) => ({
          at: local(t), temp: Math.round(d.hourly.temperature_2m[i]), code: d.hourly.weather_code[i],
          rain: d.hourly.precipitation_probability ? d.hourly.precipitation_probability[i] : null, isDay: d.hourly.is_day ? d.hourly.is_day[i] : 1
        })),
        at: new Date()
      };
    } catch (e) {
      console.warn('Weather failed', e);
    }
    renderWeather();
  }

  function weatherText(long) {
    const w = state.weather;
    if (!w) return '';
    const { icon, label } = weatherInfo(w.code, w.isDay);
    if (!long) return `${icon} ${w.temp}° <small>${w.hi}° / ${w.lo}°</small>`;
    const rain = w.rain != null && w.rain >= 20 ? ` · ${w.rain}% chance of rain` : '';
    return `${icon} ${w.temp}° ${label} · H ${w.hi}° L ${w.lo}°${rain}`;
  }
  function openForecast() {
    const f = state.forecast;
    if (!f) {
      $('#modal-body').innerHTML = `<h3>🌤️ Forecast</h3><p>${settings.weatherLat == null ? 'Set your city in ⚙︎ → Weather first.' : 'The forecast hasn’t loaded yet. Try again in a minute.'}</p>`;
      $('#modal').classList.remove('hidden');
      return;
    }
    const now = new Date();
    const hours = f.hours.filter(h => h.at.getTime() > now.getTime() - 3600000).slice(0, 12);
    const hourLabel = (d, i) => i === 0 ? 'Now' : settings.use24h ? `${pad(d.getHours())}:00` : `${d.getHours() % 12 || 12}${d.getHours() < 12 ? 'am' : 'pm'}`;
    const dayName = (d, i) => i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : d.toLocaleDateString(undefined, { weekday: 'long' });
    const allLo = Math.min(...f.days.map(d => d.lo)), allHi = Math.max(...f.days.map(d => d.hi)), span = Math.max(1, allHi - allLo);
    const today = f.days[0];
    $('#modal-body').innerHTML = `<div class="fc">
      <h3>${weatherText(false).replace(/<small>.*<\/small>/, '')} <span class="fc-place">${esc(settings.weatherPlace || '')}</span></h3>
      <div class="fc-sun">${today.sunrise ? `🌅 Sunrise ${fmtTime(today.sunrise)}` : ''}${today.sunset ? ` · 🌇 Sunset ${fmtTime(today.sunset)}` : ''}</div>
      <div class="fc-hours">${hours.map((h, i) => `<div class="fc-h"><div class="fc-ht">${hourLabel(h.at, i)}</div>
        <div class="fc-hi">${weatherInfo(h.code, h.isDay).icon}</div><div class="fc-htemp">${h.temp}°</div>
        <div class="fc-hr">${h.rain != null && h.rain >= 20 ? `💧${h.rain}%` : ''}</div></div>`).join('')}</div>
      <div class="fc-days">${f.days.slice(0, 5).map((d, i) => `<div class="fc-d">
        <div class="fc-dn">${dayName(d.date, i)}</div><div class="fc-di">${weatherInfo(d.code).icon}</div>
        <div class="fc-dl">${weatherInfo(d.code).label}${d.rain != null && d.rain >= 20 ? ` · 💧${d.rain}%` : ''}</div>
        <div class="fc-lo">${d.lo}°</div>
        <div class="fc-bar"><span style="left:${(100 * (d.lo - allLo) / span).toFixed(1)}%;right:${(100 * (allHi - d.hi) / span).toFixed(1)}%"></span></div>
        <div class="fc-hi2">${d.hi}°</div></div>`).join('')}</div>
      <div class="fc-note">Updated ${fmtTime(f.at)} · from Open-Meteo</div></div>`;
    $('#modal').classList.remove('hidden');
  }

  function renderWeather() {
    $('#weather-mini').innerHTML = weatherText(false);
    if (state.mode === 'wallpaper') $('#wp-weather').innerHTML = weatherText(true);
  }

  /* ================= 5b. Morning read-out (spoken by the iPad's built-in voice) ================= */

  const Readout = {
    supported: 'speechSynthesis' in window,
    unlocked: false,
    // iPadOS only allows speech after a touch: say "nothing" on the first touch so later read-outs work.
    unlock() {
      if (this.unlocked || !this.supported) return;
      try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); this.unlocked = true; } catch (e) { /* ignore */ }
    },
    speaking() { return this.supported && (speechSynthesis.speaking || speechSynthesis.pending); },
    voice() {
      const vs = this.supported ? speechSynthesis.getVoices() : [];
      const lang = (navigator.language || 'en-US').toLowerCase();
      return vs.find(v => v.name === settings.readoutVoice)
        || vs.find(v => v.lang.toLowerCase() === lang && v.default)
        || vs.find(v => v.lang.toLowerCase() === lang)
        || vs.find(v => v.lang.toLowerCase().startsWith(lang.slice(0, 2))) || null;
    },
    fillVoices(selected) {
      const sel = $('#s-readout-voice');
      const lang = (navigator.language || 'en').slice(0, 2).toLowerCase();
      const vs = this.supported ? speechSynthesis.getVoices().filter(v => v.lang.toLowerCase().startsWith(lang)) : [];
      sel.innerHTML = '<option value="">Default</option>' + vs.map(v => `<option value="${esc(v.name)}">${esc(v.name)} (${esc(v.lang)})</option>`).join('');
      sel.value = vs.some(v => v.name === selected) ? selected : '';
    },
    toggle() { $('#readout').classList.contains('hidden') ? this.start() : this.stop(); },
    stop() {
      if (this.supported) speechSynthesis.cancel();
      $('#readout').classList.add('hidden');
    },
    start() {
      const parts = buildReadout();
      $('#readout-greet').textContent = parts[0];
      $('#readout-text').innerHTML = parts.slice(1).map(p => `<p>${esc(p)}</p>`).join('');
      $('#readout').classList.remove('hidden');
      if (!this.supported) { $('#readout-text').innerHTML += '<p><b>This browser can’t speak.</b></p>'; return; }
      speechSynthesis.cancel();
      const voice = this.voice();
      // One sentence group at a time: long speeches can get cut off on iPads.
      parts.forEach((p, i) => {
        const u = new SpeechSynthesisUtterance(forSpeech(p));
        if (voice) { u.voice = voice; u.lang = voice.lang; }
        u.rate = 0.95;
        if (i === parts.length - 1) u.onend = () => setTimeout(() => { if (!this.speaking()) $('#readout').classList.add('hidden'); }, 2500);
        u.onerror = () => { if (!this.speaking()) $('#readout').classList.add('hidden'); };
        speechSynthesis.speak(u);
      });
    }
  };
  if (Readout.supported) speechSynthesis.onvoiceschanged = () => { if (draft) Readout.fillVoices($('#s-readout-voice').value || draft.readoutVoice); };

  // Emoji read aloud sound odd ("taco emoji"), so leave them out of the spoken version.
  const forSpeech = (s) => s.replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, '').replace(/\s+/g, ' ').trim();

  function sayTime(d) {
    if (settings.use24h) return `${d.getHours()}:${pad(d.getMinutes())}`;
    const h = d.getHours(), m = d.getMinutes();
    if (h === 12 && m === 0) return 'noon';
    return `${h % 12 || 12}${m ? ':' + pad(m) : ''} ${h < 12 ? 'AM' : 'PM'}`;
  }
  const sayList = (xs) => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join('; ')}; and ${xs[xs.length - 1]}`;
  const plural = (n, one, many) => (n === 1 ? `one ${one}` : `${n} ${many}`);

  function buildReadout() {
    const now = new Date(), today = startOfDay(now), h = now.getHours();
    const parts = [`${h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'}! It’s ${fmtLongDate(now)}.`];

    const w = state.weather;
    if (w) {
      const { label } = weatherInfo(w.code, w.isDay);
      parts.push(`Right now it’s ${w.temp} degrees${label ? ' and ' + label.toLowerCase() : ''}, with a high of ${w.hi} and a low of ${w.lo}` +
        (w.rain != null && w.rain >= 30 ? `, and a ${w.rain} percent chance of rain.` : '.'));
    }

    const several = calendars().length > 1;
    const evs = eventsBetween(today, addDays(today, 1)).filter(e => e.allDay || e.end > now);
    const sayEvent = (e) => {
      const when = e.allDay ? '' : e.start < now ? ` until ${sayTime(e.end)}` : ` at ${sayTime(e.start)}`;
      const name = e.calName || '';
      if (!several || !name || name === 'Family') return `${e.title}${when}`;
      return /^me$/i.test(name) ? `you have ${e.title}${when}` : `${name} has ${e.title}${when}`;
    };
    parts.push(evs.length
      ? `${evs.length === 1 ? 'There’s one thing' : `There are ${evs.length} things`} on the calendar ${h < 12 ? 'today' : 'for the rest of today'}: ${sayList(evs.map(sayEvent))}.`
      : `There’s nothing ${h < 12 ? '' : 'else '}on the calendar today.`);

    const bdays = upcomingBirthdays();
    if (bdays.length) parts.push(`Don’t forget: ${sayList(bdays.map(b => `${b.title} ${b.whenLong}`))}.`);
    const meal = Food.mealFor(today);
    if (meal) parts.push(`Dinner tonight is ${meal}.`);
    const left = Chores.today().filter(x => !x.done).length;
    if (Chores.today().length) parts.push(left ? `There ${left === 1 ? 'is' : 'are'} ${plural(left, 'chore', 'chores')} left to do today.` : 'All of today’s chores are done. Nice work!');
    const groceries = Food.todo().length;
    if (groceries) parts.push(`The grocery list has ${plural(groceries, 'item', 'items')} on it.`);
    const cd = upcomingCountdowns()[0];
    if (cd) parts.push(cd.days === 0 ? `Today is the day: ${cd.title}!` : cd.days === 1 ? `${cd.title} is tomorrow!` : `${cd.days} days until ${cd.title}.`);
    parts.push('Have a great day!');
    return parts;
  }

  /* ================= 6. Motion wake (camera, processed on this iPad only) ================= */

  const SENS = { low: 0.12, medium: 0.05, high: 0.02 };
  const Motion = {
    running: false, stream: null, timer: null, prev: null, hits: 0, level: 0, error: '',
    async start() {
      if (this.running) return;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('This browser can’t use the camera');
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 10 } },
        audio: false
      });
      const v = $('#cam');
      v.srcObject = this.stream;
      try { await v.play(); } catch (e) { /* autoplay with muted+playsinline normally works */ }
      this.canvas = document.createElement('canvas');
      this.canvas.width = 48; this.canvas.height = 36;
      this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
      this.prev = null; this.hits = 0;
      this.running = true;
      this.error = '';
      this.timer = setInterval(() => this.check(), 500);
    },
    stop() {
      clearInterval(this.timer);
      if (this.stream) this.stream.getTracks().forEach(t => t.stop());
      this.stream = null; this.running = false; this.prev = null; this.level = 0;
      $('#cam').srcObject = null;
      updateMeter();
    },
    // Compare a tiny 48×36 grayscale snapshot with the previous one.
    check() {
      const v = $('#cam');
      if (v.readyState < 2) return;
      this.ctx.drawImage(v, 0, 0, 48, 36);
      const px = this.ctx.getImageData(0, 0, 48, 36).data;
      const gray = new Uint8Array(48 * 36);
      for (let i = 0; i < gray.length; i++) gray[i] = (px[i * 4] * 3 + px[i * 4 + 1] * 6 + px[i * 4 + 2]) / 10;
      if (this.prev) {
        let changed = 0;
        for (let i = 0; i < gray.length; i++) if (Math.abs(gray[i] - this.prev[i]) > 25) changed++;
        this.level = changed / gray.length;
        const threshold = SENS[settingsForMeter().motionSensitivity] || SENS.medium;
        if (this.level > threshold) {
          if (++this.hits >= 2) { this.hits = 0; onMotion(); }
        } else this.hits = 0;
      }
      this.prev = gray;
      updateMeter();
    }
  };

  function onMotion() {
    const now = Date.now();
    if (now < (state.motionQuietUntil || 0)) return; // just sent to wallpaper: give people time to walk away
    if (state.mode === 'wallpaper') {
      state.lastInteraction = now;
      state.preview = null;
      evaluateMode();
    } else if (state.mode === 'night' && settings.motionAtNight) {
      state.lastInteraction = now;
      state.wakeUntil = now + settings.nightWakeSeconds * 1000;
      state.preview = null;
      evaluateMode();
    } else if (state.mode === 'active') {
      state.lastInteraction = now; // someone's there: don't go idle yet
    }
    flashMeter();
  }

  async function updateMotionForMode() {
    const settingsOpen = !$('#settings').classList.contains('hidden');
    const s = settingsForMeter();
    const want = s.motionEnabled && (settingsOpen || state.mode !== 'night' || s.motionAtNight);
    if (want && !Motion.running) {
      try { await Motion.start(); }
      catch (e) { Motion.error = e.name === 'NotAllowedError' ? 'Camera permission was denied' : (e.message || 'Camera unavailable'); }
    } else if (!want && Motion.running) {
      Motion.stop();
    }
    updateMeter();
  }

  /* ================= 7. Settings screen ================= */

  let draft = null; // edited copy of settings while the screen is open
  const settingsForMeter = () => draft || settings;

  function openSettings(section) {
    draft = JSON.parse(JSON.stringify(settings));
    fillSettingsForm();
    $('#settings').classList.remove('hidden');
    $('#s-test-result').textContent = '';
    state.armedCal = null;
    renderAddedCals();
    $('#s-add-cal-form').classList.add('hidden');
    $('#s-ac-result').textContent = '';
    $('#s-city-result').textContent = settings.weatherPlace ? `Using: ${settings.weatherPlace}` : 'No city set yet.';
    updateMotionForMode();
    const body = $('.settings-body'), target = section && $('#sec-' + section);
    body.scrollTop = target ? secTop(target) : 0;
    markSettingsNav();
  }

  /* ----- Settings: a side list of sections ----- */

  const SECTION_ICONS = {
    calendars: '📅', display: '🎨', countdowns: '💍', chores: '✅', 'morning-read-out': '🔊', 'sticky-notes': '📝',
    'wallpaper-mode': '🖼️', 'night-mode': '🌙', 'motion-wake-camera': '📷', weather: '🌤️', app: '⚙︎'
  };
  function buildSettingsNav() {
    const secs = [...document.querySelectorAll('.s-main > section')];
    $('#s-nav').innerHTML = secs.map(sec => {
      const name = sec.querySelector('h2').textContent.trim();
      const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      sec.id = 'sec-' + id;
      return `<button data-sec="${id}"><span>${SECTION_ICONS[id] || '•'}</span>${esc(name.replace(/ \(camera\)$/, ''))}</button>`;
    }).join('');
    $('#s-nav').onclick = (e) => {
      const b = e.target.closest('[data-sec]');
      if (!b) return;
      $('.settings-body').scrollTo({ top: secTop($('#sec-' + b.dataset.sec)), behavior: 'smooth' });
      // Keep the tapped section lit while the page glides there.
      state.navLockUntil = Date.now() + 1500;
      $$('#s-nav [data-sec]').forEach(x => x.classList.toggle('on', x === b));
    };
    $('.settings-body').addEventListener('scroll', markSettingsNav, { passive: true });
  }
  // Where a section starts inside the scrolling settings page.
  function secTop(sec) {
    const body = $('.settings-body');
    return Math.max(0, sec.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 12);
  }
  function markSettingsNav() {
    if (Date.now() < (state.navLockUntil || 0)) return;
    const body = $('.settings-body'), y = body.scrollTop + 60;
    const secs = [...document.querySelectorAll('.s-main > section')];
    let cur = secs[0];
    for (const s of secs) if (secTop(s) <= y) cur = s;
    $$('#s-nav [data-sec]').forEach(b => b.classList.toggle('on', cur && 'sec-' + b.dataset.sec === cur.id));
  }

  function closeSettings() {
    draft = null;
    $('#settings').classList.add('hidden');
    updateMotionForMode();
  }

  function fillSettingsForm() {
    $('#s-proxy').value = draft.proxyUrl;
    $('#s-key').value = draft.accessKey;
    $('#s-theme').value = draft.theme;
    $('#s-scale').value = draft.scale;
    $('#s-view').value = draft.defaultView;
    $('#s-season-try').innerHTML = Object.entries(SEASONS).map(([k, v]) => `<option value="${k}">${v.icon} ${esc(v.name)}</option>`).join('');
    $('#s-season').value = draft.seasonal || 'auto';
    $('#s-bdays').value = String(draft.birthdayDays ?? 7);
    $('#s-weekstart').value = String(draft.weekStart);
    $('#s-24h').checked = draft.use24h;
    $('#s-idle').value = String(draft.idleMinutes);
    $('#s-photosec').value = String(draft.photoSeconds);
    $('#s-photosrc').value = draft.photoSource || 'both';
    $('#s-photos-status').textContent = photosStatusText();
    $('#s-photo-add-result').textContent = '';
    $('#s-night').checked = draft.nightEnabled;
    $('#s-night-start').value = draft.nightStart;
    $('#s-night-end').value = draft.nightEnd;
    $('#s-night-wake').value = String(draft.nightWakeSeconds);
    $('#s-motion').checked = draft.motionEnabled;
    $('#s-motion-sens').value = draft.motionSensitivity;
    $('#s-motion-night').checked = draft.motionAtNight;
    $('#s-city').value = draft.weatherPlace;
    $('#s-units').value = draft.units;
    $('#s-autoupdate').checked = draft.autoUpdate;
    $('#s-version').textContent = Updater.describe();
    $('#s-notes-status').textContent = Notes.Store.describe();
    $('#s-chores').checked = draft.choresPanel;
    $('#s-readout').checked = draft.readoutOn;
    $('#s-readout-time').value = draft.readoutTime;
    $('#s-readout-days').value = draft.readoutDays;
    Readout.fillVoices(draft.readoutVoice);
    $('#s-chores-status').textContent = Chores.Store.describe();
    renderPeopleEditor();
    renderCountdownEditor();
  }

  function renderCountdownEditor() {
    $('#s-countdowns').innerHTML = (draft.countdowns || []).map((c, i) => `
      <div class="cd-row">
        <input type="text" class="cd-title" value="${esc(c.title)}" placeholder="What’s happening? e.g. Beach trip 🏖️">
        <input type="date" class="cd-date" value="${esc(c.date)}">
        <button class="rm" data-rm-cd="${i}" aria-label="Remove">✕</button>
      </div>`).join('');
  }

  // New events start on today, or on the first day shown if you've moved to another week or month.
  function defaultEventDate() {
    const today = startOfDay(new Date());
    const first = state.view === 'month' ? new Date(state.anchor.getFullYear(), state.anchor.getMonth(), 1)
      : state.view === 'week' ? weekStartOf(state.anchor) : startOfDay(state.anchor);
    const last = state.view === 'month' ? new Date(first.getFullYear(), first.getMonth() + 1, 1)
      : addDays(first, state.view === 'day' ? 1 : state.view === 'list' ? 14 : 7);
    return today >= first && today < last ? today : first;
  }
  function ymdLocal(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  function parseYmd(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }

  function renderAddedCals() {
    const list = calendars().filter(c => c.linkId);
    $('#s-added-cals').innerHTML = list.length ? list.map(c => `
      <div class="person" data-cal="${c.linkId}">
        <span class="slot">🔗</span>
        <input type="text" class="ac-name" value="${esc(c.name)}" placeholder="Name">
        <input type="color" class="ac-color" value="${esc(c.color)}">
        <span class="hint">added here</span>
        <button class="rm" data-rm-cal="${c.linkId}" aria-label="Remove">${state.armedCal === c.linkId ? 'Remove?' : '✕'}</button>
      </div>`).join('') : '<p class="hint">None yet.</p>';
  }

  async function addLinkedCalendar() {
    const out = $('#s-ac-result');
    const name = $('#s-ac-name').value.trim();
    const link = $('#s-ac-link').value.trim();
    if (!name) { out.textContent = '⚠️ Give the calendar a name.'; return; }
    if (!/^(https?|webcals?):\/\/\S+\.\S+/i.test(link)) {
      out.textContent = '⚠️ That doesn’t look like a calendar link. It should start with https:// or webcal:// (look for “iCal”, “ICS” or “subscribe”).';
      return;
    }
    readSettingsForm();
    if (!draft.proxyUrl.trim()) { out.textContent = '⚠️ Enter your proxy address and access key above first.'; return; }
    const saved = settings;
    settings = draft; // use the proxy address and key typed on this screen
    const rec = { id: window.newId(), type: 'calendar', name, color: $('#s-ac-color').value, link, createdAt: Date.now() };
    out.textContent = 'Adding…';
    AddedCals.put(rec);
    await AddedCals.sync();
    if (AddedCals.status !== 'synced') {
      AddedCals.items = Object.fromEntries(Object.entries(AddedCals.items).filter(([id]) => id !== rec.id));
      AddedCals.dirty.delete(rec.id); AddedCals.persist();
      out.textContent = `⚠️ Couldn’t save it: ${AddedCals.status === 'nostorage' ? 'the database (DB) isn’t set up in Cloudflare' : AddedCals.lastError}.`;
      settings = saved;
      renderAddedCals();
      return;
    }
    try {
      const r = await fetchCalendar({ linkId: rec.id });
      out.textContent = `✅ Added “${name}” (${ICal.parse(r.text).length} events).`;
    } catch (e) {
      out.textContent = `⚠️ Added “${name}”, but it isn’t working yet: ${e.message === 'Failed to fetch' ? 'can’t reach the proxy' : e.message}. Check the link, or remove it and add it again.`;
    }
    settings = saved;
    $('#s-ac-name').value = ''; $('#s-ac-link').value = '';
    $('#s-add-cal-form').classList.add('hidden');
    renderAddedCals();
    syncCalendars();
  }

  function renderPeopleEditor() {
    $('#s-people').innerHTML = draft.people.map((p, i) => `
      <div class="person" data-i="${i}">
        <span class="slot">${i + 1}</span>
        <input type="text" class="p-name" value="${esc(p.name)}" placeholder="Name">
        <input type="color" class="p-color" value="${esc(p.color)}">
        <span class="hint">CAL_${i + 1}</span>
        ${draft.people.length > 1 ? `<button class="rm" data-rm="${i}" aria-label="Remove">✕</button>` : '<span></span>'}
      </div>`).join('');
  }

  function readSettingsForm() {
    draft.proxyUrl = $('#s-proxy').value.trim();
    draft.accessKey = $('#s-key').value.trim();
    $$('#s-people .person').forEach((row, i) => {
      draft.people[i].name = row.querySelector('.p-name').value.trim();
      draft.people[i].color = row.querySelector('.p-color').value;
    });
    draft.theme = $('#s-theme').value;
    draft.scale = $('#s-scale').value;
    draft.defaultView = $('#s-view').value;
    draft.seasonal = $('#s-season').value;
    draft.birthdayDays = Number($('#s-bdays').value);
    draft.weekStart = Number($('#s-weekstart').value);
    draft.use24h = $('#s-24h').checked;
    draft.idleMinutes = Number($('#s-idle').value);
    draft.photoSeconds = Number($('#s-photosec').value);
    draft.photoSource = $('#s-photosrc').value;
    draft.nightEnabled = $('#s-night').checked;
    draft.nightStart = $('#s-night-start').value || '22:00';
    draft.nightEnd = $('#s-night-end').value || '06:00';
    draft.nightWakeSeconds = Number($('#s-night-wake').value);
    draft.motionEnabled = $('#s-motion').checked;
    draft.motionSensitivity = $('#s-motion-sens').value;
    draft.motionAtNight = $('#s-motion-night').checked;
    draft.units = $('#s-units').value;
    draft.autoUpdate = $('#s-autoupdate').checked;
    draft.choresPanel = $('#s-chores').checked;
    draft.readoutOn = $('#s-readout').checked;
    draft.readoutTime = $('#s-readout-time').value || '07:00';
    draft.readoutDays = $('#s-readout-days').value;
    draft.readoutVoice = $('#s-readout-voice').value;
    draft.countdowns = $$('#s-countdowns .cd-row').map(row => ({
      title: row.querySelector('.cd-title').value.trim(),
      date: row.querySelector('.cd-date').value
    }));
  }

  /* ----- All photos, with delete (opened from ⚙︎ → Wallpaper) ----- */

  const Gallery = {
    el: null, armed: null, thumbs: new Map(),
    isOpen() { return !!this.el && !this.el.classList.contains('hidden'); },
    open() {
      if (!this.el) {
        this.el = document.createElement('div');
        this.el.className = 'ch-modal gallery-modal hidden';
        document.body.appendChild(this.el);
        this.el.onclick = (e) => this.click(e);
      }
      this.armed = null;
      this.render();
      this.el.classList.remove('hidden');
    },
    close() {
      this.el.classList.add('hidden');
      for (const url of this.thumbs.values()) URL.revokeObjectURL(url);
      this.thumbs.clear();
    },
    render() {
      const phone = Photos.list().slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      const folder = state.folderPhotos || [];
      const tile = (p) => `<div class="gl-tile" data-id="${esc(p.id)}"${this.thumbs.has(p.id) ? ` style="background-image:url('${this.thumbs.get(p.id)}')"` : ''}>
          <button class="gl-del ${this.armed === p.id ? 'armed' : ''}" data-del="${esc(p.id)}">${this.armed === p.id ? 'Delete?' : '🗑️'}</button></div>`;
      const scroll = this.el.querySelector('.gl-body') ? this.el.querySelector('.gl-body').scrollTop : 0;
      this.el.innerHTML = `<div class="ch-card gl-card">
        <div class="gl-head"><h2>All photos</h2><button class="pill-btn" data-gl="close">Done</button></div>
        <div class="gl-body">
          <div class="ch-label">From phones and this iPad (${phone.length})</div>
          ${phone.length ? `<p class="hint">Tap 🗑️, then tap again to delete. Deleted photos disappear from every device.</p><div class="gl-grid">${phone.map(tile).join('')}</div>`
            : '<p class="hint">None yet. Add some from a phone or with “＋ Add photos from this iPad”.</p>'}
          ${folder.length ? `<div class="ch-label">In the GitHub photos folder (${folder.length})</div>
            <p class="hint">These live in your GitHub repo. To remove one, delete it there and take its name out of <code>photos/photos.json</code>.</p>
            <div class="gl-grid">${folder.map(u => `<div class="gl-tile folder" style="background-image:url('${esc(u)}')"></div>`).join('')}</div>` : ''}
        </div></div>`;
      this.el.querySelector('.gl-body').scrollTop = scroll;
      this.loadThumbs(phone.filter(p => !this.thumbs.has(p.id)));
    },
    async loadThumbs(list) {
      for (const p of list) {
        try {
          const url = await Photos.objectURL(p.id, true);
          if (!this.isOpen()) { URL.revokeObjectURL(url); return; }
          this.thumbs.set(p.id, url);
          const t = this.el.querySelector(`.gl-tile[data-id="${CSS.escape(p.id)}"]`);
          if (t) t.style.backgroundImage = `url('${url}')`;
        } catch (e) { /* not uploaded yet, or offline: leave it blank */ }
      }
    },
    click(e) {
      if (e.target === this.el || e.target.closest('[data-gl="close"]')) { this.close(); return; }
      const del = e.target.closest('[data-del]');
      if (!del) { if (this.armed) { this.armed = null; this.render(); } return; }
      const id = del.dataset.del;
      if (this.armed !== id) { this.armed = id; this.render(); return; }
      this.armed = null;
      Photos.Store.remove(id);
      if (this.thumbs.has(id)) { URL.revokeObjectURL(this.thumbs.get(id)); this.thumbs.delete(id); }
      this.render();
      $('#s-photos-status').textContent = photosStatusText();
    }
  };

  function photosStatusText() {
    const n = Photos.list().length;
    const st = Photos.Store.status;
    const count = `${n} photo${n === 1 ? '' : 's'} from your phones`;
    if (st === 'synced') return `${count} ✅`;
    return `${count}. ${Photos.Store.describe()}`;
  }

  async function saveSettingsScreen() {
    readSettingsForm();
    draft.countdowns = draft.countdowns.filter(c => c.title || c.date); // drop empty rows
    const cityTyped = $('#s-city').value.trim();
    if (cityTyped && cityTyped !== draft.weatherPlace) await findCity(); // user typed but didn't press Find
    if (!cityTyped) { draft.weatherPlace = ''; draft.weatherLat = null; draft.weatherLon = null; }
    const calendarsChanged = draft.proxyUrl !== settings.proxyUrl || draft.accessKey !== settings.accessKey || draft.people.length !== settings.people.length;
    settings = draft;
    saveSettings();
    closeSettings();
    state.view = settings.defaultView;
    state.hidden.clear();
    renderLegend();
    render();
    refreshPhotoList();
    updateWeather();
    if (calendarsChanged) { localStorage.removeItem(CACHE_KEY); syncCalendars(); }
    refreshGoogle();
    restartRefreshTimer();
  }

  async function testConnection() {
    readSettingsForm();
    const out = $('#s-test-result');
    if (!draft.proxyUrl) { out.textContent = 'Enter your proxy address first (or leave it empty to use sample events).'; return; }
    out.textContent = 'Testing…';
    const saved = settings;
    settings = draft; // fetchCalendar reads from settings
    const lines = [];
    for (const cal of calendars(draft)) {
      const name = cal.name;
      try {
        const r = await fetchCalendar(cal);
        const n = ICal.parse(r.text).length;
        const [ok, total] = r.links.split('/');
        const linkInfo = total !== '1' ? `, ${ok} of ${total} links working` : '';
        lines.push(`${r.warning ? '⚠️' : '✅'} ${name}: connected (${n} events${linkInfo})${r.warning ? ' · ' + r.warning : ''}`);
      } catch (e) {
        lines.push(`❌ ${name}: ${e.message === 'Failed to fetch' ? 'can’t reach the proxy (check the address)' : e.message}`);
      }
    }
    // Two-way Google sync: ask each person's helper script to answer.
    const slots = await Events.Google.load();
    if (!Events.Google.workerKnows) lines.push('ℹ️ Two-way Google sync: not available yet (paste the newest worker.js into Cloudflare and Deploy).');
    else if (!slots.length) lines.push(Events.Google.keySet === false
      ? 'ℹ️ Two-way Google sync: GCAL_KEY is missing in Cloudflare.' : 'ℹ️ Two-way Google sync: not set up (no GCAL_1, GCAL_2 … secrets in Cloudflare).');
    for (const s of slots) {
      const who = (calendars(draft).find(c => c.slot === s) || {}).name || `Calendar ${s}`;
      try {
        const d = await Events.Google.send(s, { action: 'ping' });
        lines.push(`✅ Google · ${who}: can add events to “${d.calendar || 'your calendar'}”`);
      } catch (e) {
        lines.push(`❌ Google · ${who}: ${e.message}`);
      }
    }
    settings = saved;
    out.innerHTML = lines.map(esc).join('<br>');
  }

  async function findCity() {
    const q = $('#s-city').value.trim();
    const out = $('#s-city-result');
    if (!q) return;
    out.textContent = 'Searching…';
    try {
      const name = q.split(',')[0].trim();
      const d = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=5&language=en&format=json`)).json();
      const hits = d.results || [];
      if (!hits.length) { out.textContent = 'City not found. Try just the city name.'; return; }
      // If they typed "Portland, Maine", prefer the match whose region/country fits.
      const extra = q.split(',').slice(1).join(' ').trim().toLowerCase();
      const r = (extra && hits.find(h => `${h.admin1 || ''} ${h.country || ''} ${h.country_code || ''}`.toLowerCase().includes(extra))) || hits[0];
      const label = [r.name, r.admin1, r.country_code].filter(Boolean).join(', ');
      draft.weatherPlace = label;
      draft.weatherLat = r.latitude;
      draft.weatherLon = r.longitude;
      $('#s-city').value = label;
      out.textContent = `Found: ${label}`;
    } catch (e) {
      out.textContent = 'Couldn’t search right now. Check the internet connection.';
    }
  }

  function updateMeter() {
    const s = settingsForMeter();
    const fill = $('#s-meter-fill'), thr = $('#s-meter-thr'), status = $('#s-motion-status');
    if (!fill) return;
    // Show the level on a scale where 25% change fills the bar.
    fill.style.width = Math.min(100, (Motion.level / 0.25) * 100) + '%';
    thr.style.left = Math.min(100, ((SENS[s.motionSensitivity] || SENS.medium) / 0.25) * 100) + '%';
    if (Motion.error) status.textContent = '⚠︎ ' + Motion.error;
    else if (Motion.running) status.textContent = 'Camera on: wave your hand to test';
    else status.textContent = s.motionEnabled ? 'Starting camera…' : 'Off';
  }
  let flashTimer = null;
  function flashMeter() {
    const st = $('#s-motion-status');
    if ($('#settings').classList.contains('hidden')) return;
    st.textContent = '👋 Motion detected!';
    clearTimeout(flashTimer);
    flashTimer = setTimeout(updateMeter, 1200);
  }

  /* ================= 7b. Auto-update ================= */
  /*
   * Every 5 minutes, download the app's files fresh from GitHub and compare them with what was
   * there when the app started. If anything changed (code or photos list), wait until nobody is
   * using the screen, then reload. Before reloading, refresh the browser's saved copies so the
   * reload really gets the new version.
   */
  const RELOAD_GUARD_KEY = 'wallcal.lastAutoReload';
  const RESUME_KEY = 'wallcal.resumeMode';
  const Updater = {
    files: () => [location.href.split('#')[0], 'css/style.css', 'js/app.js', 'js/ical.js', 'js/demo.js', 'js/sync.js', 'js/notes.js', 'js/chores.js', 'js/photos.js', 'js/events.js', 'js/food.js', 'js/qr.js', 'photos/photos.json'],
    base: null,
    pending: false,
    lastCheck: null,
    applying: false,

    async fingerprint() {
      const texts = await Promise.all(this.files().map(async f => {
        const r = await fetch(f, { cache: 'no-store' });
        if (!r.ok) throw new Error(`${f}: ${r.status}`);
        return r.text();
      }));
      // Small, fast text hash (FNV-1a): same files → same number.
      let h = 2166136261;
      const all = texts.join('\u0000');
      for (let i = 0; i < all.length; i++) { h ^= all.charCodeAt(i); h = Math.imul(h, 16777619); }
      return (h >>> 0).toString(16).padStart(8, '0');
    },

    async start() {
      try { this.base = await this.fingerprint(); this.lastCheck = new Date(); } catch (e) { /* offline: try later */ }
      setInterval(() => this.check(), 5 * 60000);
    },

    async check(manual = false) {
      if ((!settings.autoUpdate && !manual) || this.pending) return this.pending;
      try {
        const now = await this.fingerprint();
        this.lastCheck = new Date();
        if (this.base == null) this.base = now;
        else if (now !== this.base) { this.pending = true; if (!manual) this.maybeApply(); }
      } catch (e) {
        if (manual) throw e; // offline or GitHub hiccup: automatic checks just try again later
      }
      return this.pending;
    },

    // Only reload when nobody's using it, and never more than once every 10 minutes.
    async maybeApply(now = false) {
      if (!this.pending || this.applying) return;
      if (!now) {
        if (!settings.autoUpdate) return;
        const settingsOpen = !$('#settings').classList.contains('hidden');
        const quiet = state.mode !== 'active' || Date.now() - state.lastInteraction > 60000;
        if (!quiet || settingsOpen || !$('#modal').classList.contains('hidden') || Notes.Editor.isOpen() || Chores.isModalOpen() || Readout.speaking() || Timers.active()) return;
        const last = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) || 0);
        if (Date.now() - last < 10 * 60000) return;
      }
      this.applying = true;
      sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
      await Promise.all(this.files().map(f => fetch(f, { cache: 'reload' }).catch(() => {})));
      sessionStorage.setItem(RESUME_KEY, state.preview ? 'active' : state.mode);
      location.reload();
    },

    describe() {
      if (this.base == null) return 'Version: not checked yet';
      const when = this.lastCheck ? ` · last checked ${fmtTime(this.lastCheck)}` : '';
      return `Version ${this.base}${when}${this.pending ? ' · update waiting to install' : ''}`;
    }
  };

  /* ================= 8. Start-up & wiring ================= */

  let refreshTimer = null;
  function restartRefreshTimer() {
    clearInterval(refreshTimer);
    refreshTimer = setInterval(syncCalendars, Math.max(2, settings.refreshMinutes) * 60000);
  }

  function tick() {
    const now = new Date();
    $('#clock').innerHTML = clockHTML(now);
    $('#today-label').textContent = fmtLongDate(now);
    if (now.getHours() === 0 && now.getMinutes() === 0 && now.getSeconds() === 0) applySeason();
    if (state.mode === 'wallpaper') { $('#wp-clock').innerHTML = clockHTML(now); }
    if (now.getSeconds() % 15 === 0) Reminders.check(now);
    Timers.tick(now);
    if (state.mode === 'night' && now.getSeconds() === 0) updateNightClock();
    if (state.mode === 'night') $('#night-clock').innerHTML = clockHTML(now);
    // Morning read-out at the chosen time.
    if (settings.readoutOn) {
      const hm = `${pad(now.getHours())}:${pad(now.getMinutes())}`, dow = now.getDay();
      const dayOk = settings.readoutDays === 'weekdays' ? dow >= 1 && dow <= 5 : settings.readoutDays === 'weekends' ? dow === 0 || dow === 6 : true;
      if (hm === settings.readoutTime && dayOk && state.lastReadout !== now.toDateString()) {
        state.lastReadout = now.toDateString();
        Readout.start();
      }
    }
    // Every minute, move the "now" line and the "in 20 min" labels.
    if (now.getSeconds() === 0 && state.mode === 'active' && state.view !== 'month') renderCal();
    // New day: redraw so "today" moves.
    if (now.toDateString() !== state.lastDay) {
      state.lastDay = now.toDateString();
      if (state.mode !== 'active') state.anchor = startOfDay(now);
      render();
    }
    if (now.getSeconds() % 5 === 0) evaluateMode();
    if (Updater.pending && now.getSeconds() % 15 === 0) Updater.maybeApply();
    if (now.getSeconds() === 0 && state.mode === 'wallpaper') renderWallpaperInfo();
  }

  function wire() {
    // Activity tracking runs first (capture phase) so it can catch taps on overlays.
    document.addEventListener('pointerdown', onUserActivity, true);
    document.addEventListener('click', (e) => {
      if (Date.now() < state.swallowClickUntil) { e.preventDefault(); e.stopPropagation(); }
    }, true);

    $('#prev').onclick = () => navigate(-1);
    $('#next').onclick = () => navigate(1);
    $('#today-btn').onclick = goToday;
    $$('.seg button').forEach(b => b.onclick = () => { state.view = b.dataset.view; render(); });
    $('#menu-btn').onclick = () => Menu.open();
    $('#weather-mini').onclick = () => openForecast();
    $('#timers').onclick = (e) => Timers.click(e);
    buildSettingsNav();
    $('#bday-chip').onclick = openBirthdays;
    $('#chores-panel .panel-tabs').onclick = (e) => {
      const b = e.target.closest('[data-tab]');
      if (b) { state.panelTab = b.dataset.tab; renderChores(); }
    };
    $('#readout-btn').onclick = () => Readout.toggle();
    $('#readout').onclick = () => Readout.stop();
    $('#s-readout-test').onclick = () => { readSettingsForm(); const saved = settings; settings = draft; Readout.start(); settings = saved; };
    document.addEventListener('pointerdown', () => { Readout.unlock(); Timers.unlockSound(); }, true);
    Timers.load();
    // Go to wallpaper now (or night mode, during night hours) instead of waiting. A tap brings it back.
    $('#wallpaper-btn').onclick = () => {
      state.preview = null;
      state.lastInteraction = 0;
      state.wakeUntil = 0;
      state.motionQuietUntil = Date.now() + 20000;
      evaluateMode();
    };

    $('#legend').onclick = (e) => {
      const act = e.target.closest('[data-action]');
      if (act && act.dataset.action === 'add-note') { addNote(); return; }
      if (act && act.dataset.action === 'add-event') { Events.Editor.open(null, { date: ymdLocal(defaultEventDate()) }); return; }
      if (act && act.dataset.action === 'toggle-notes') { state.notesHidden = !state.notesHidden; renderLegend(); renderNotes(); return; }
      const chip = e.target.closest('[data-person]');
      if (!chip) return;
      const k = chip.dataset.person;
      state.hidden.has(k) ? state.hidden.delete(k) : state.hidden.add(k);
      render();
    };

    $('#cal').onclick = (e) => {
      const meal = e.target.closest('[data-meal]');
      if (meal) { Food.MealEditor.open(meal.dataset.meal); return; }
      if (e.target.closest('[data-action="add-event-day"]')) { Events.Editor.open(null, { date: ymdLocal(state.anchor) }); return; }
      const card = e.target.closest('[data-ev]');
      if (card) { openEvent(state.rendered[Number(card.dataset.ev)]); return; }
      const cell = e.target.closest('[data-day]');
      if (cell) { state.anchor = new Date(Number(cell.dataset.day)); state.view = 'day'; render(); return; }
      const go = e.target.closest('[data-goday]');
      if (go) { state.anchor = parseYmd(go.dataset.goday); state.view = 'day'; render(); return; }
      const hour = e.target.closest('[data-hour]');
      if (hour) Events.Editor.open(null, { date: ymdLocal(state.anchor), start: `${pad(Number(hour.dataset.hour))}:00` });
    };

    // Swipe left/right to change week or month.
    let sx = null, sy = null;
    $('#cal').addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
    $('#cal').addEventListener('touchend', (e) => {
      if (sx == null) return;
      const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
      if (Math.abs(dx) > 80 && Math.abs(dx) > Math.abs(dy) * 1.5) navigate(dx < 0 ? 1 : -1);
      sx = null;
    }, { passive: true });

    $('#modal-close').onclick = closeModal;
    $('#modal').onclick = (e) => { if (e.target.id === 'modal') closeModal(); };

    // Settings screen
    $('#s-cancel').onclick = closeSettings;
    $('#s-save').onclick = saveSettingsScreen;
    $('#s-test').onclick = testConnection;
    $('#s-city-find').onclick = findCity;
    $('#s-add-cal').onclick = () => {
      $('#s-add-cal-form').classList.remove('hidden');
      $('#s-ac-result').textContent = '';
      $('#s-ac-color').value = DEFAULT_COLORS[(calendars().length + 2) % DEFAULT_COLORS.length];
      setTimeout(() => $('#s-ac-name').focus(), 50);
    };
    $('#s-ac-cancel').onclick = () => { $('#s-add-cal-form').classList.add('hidden'); $('#s-ac-result').textContent = ''; };
    $('#s-ac-save').onclick = addLinkedCalendar;
    $('#s-added-cals').onclick = (e) => {
      const rm = e.target.closest('[data-rm-cal]');
      if (!rm) return;
      if (state.armedCal !== rm.dataset.rmCal) { state.armedCal = rm.dataset.rmCal; renderAddedCals(); return; }
      state.armedCal = null;
      AddedCals.remove(rm.dataset.rmCal);
    };
    $('#s-added-cals').onchange = (e) => {
      const row = e.target.closest('[data-cal]');
      const c = row && AddedCals.get(row.dataset.cal);
      if (!c) return;
      AddedCals.put(Object.assign({}, c, { name: row.querySelector('.ac-name').value.trim() || c.name, color: row.querySelector('.ac-color').value }));
    };
    $('#s-add-person').onclick = () => {
      readSettingsForm();
      const n = draft.people.length;
      draft.people.push({ name: '', color: DEFAULT_COLORS[n % DEFAULT_COLORS.length] });
      renderPeopleEditor();
    };
    $('#s-people').onclick = (e) => {
      const rm = e.target.closest('[data-rm]');
      if (!rm) return;
      readSettingsForm();
      draft.people.splice(Number(rm.dataset.rm), 1);
      renderPeopleEditor();
    };
    $('#s-add-countdown').onclick = () => {
      readSettingsForm();
      draft.countdowns.push({ title: '', date: '' });
      renderCountdownEditor();
    };
    $('#s-countdowns').onclick = (e) => {
      const rm = e.target.closest('[data-rm-cd]');
      if (!rm) return;
      readSettingsForm();
      draft.countdowns.splice(Number(rm.dataset.rmCd), 1);
      renderCountdownEditor();
    };
    $('#s-motion').onchange = () => { readSettingsForm(); Motion.error = ''; updateMotionForMode(); };
    $('#s-motion-sens').onchange = () => { readSettingsForm(); updateMeter(); };
    $('#s-photo-add').onclick = () => $('#s-photo-file').click();
    $('#s-photo-gallery').onclick = () => Gallery.open();
    $('#s-photo-file').onchange = async (e) => {
      const files = [...e.target.files];
      e.target.value = '';
      const out = $('#s-photo-add-result');
      readSettingsForm();
      const saved = settings;
      settings = draft; // use the proxy address and key typed on this screen
      let added = 0;
      for (const [i, f] of files.entries()) {
        out.textContent = `Adding photo ${i + 1} of ${files.length}…`;
        try { await Photos.add(f); added++; } catch (err) { out.textContent = `⚠️ ${err.message}`; settings = saved; return; }
      }
      settings = saved;
      out.textContent = `✅ Added ${added} photo${added === 1 ? '' : 's'}.`;
    };
    $('#s-preview-wp').onclick = () => { closeSettings(); setTimeout(() => { state.preview = 'wallpaper'; evaluateMode(); }, 50); };
    $('#s-preview-night').onclick = () => { closeSettings(); setTimeout(() => { state.preview = 'night'; evaluateMode(); }, 50); };
    $('#s-reload').onclick = () => location.reload();
    $('#s-check-update').onclick = async () => {
      const out = $('#s-version');
      out.textContent = 'Checking…';
      try {
        if (await Updater.check(true)) {
          out.textContent = 'New version found: installing…';
          await Updater.maybeApply(true);
        } else {
          out.textContent = `You’re up to date. ${Updater.describe()}`;
        }
      } catch (e) {
        out.textContent = 'Couldn’t check right now (no internet?).';
      }
    };

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') { requestWakeLock(); syncCalendars(); updateWeather(); Notes.Store.sync(); Photos.Store.sync(); Events.Store.sync(); AddedCals.sync(); Food.Store.sync(); Chores.Store.sync(); }
    });
  }

  async function init() {
    Chores.Store.init(() => settings);
    Chores.configure({
      weekStart: () => settings.weekStart,
      seedPeople: () => settings.people,
      onChange: () => {
        renderChores();
        if (state.mode === 'wallpaper') $('#wp-chores').textContent = choresWallpaperText();
        if (!$('#settings').classList.contains('hidden')) $('#s-chores-status').textContent = Chores.Store.describe();
      }
    });
    Chores.wireBoard($('#panel-chores'));
    AddedCals.init(() => settings);
    let calIds = calendars().map(c => c.key).join();
    AddedCals.onChange(() => {
      const ids = calendars().map(c => c.key).join();
      renderLegend();
      if (!$('#settings').classList.contains('hidden')) {
        const a = document.activeElement;
        if (!(a && a.closest && a.closest('#s-added-cals'))) renderAddedCals();
      }
      // A calendar arrived from another device: load it. (One just added here loads once the Worker has it.)
      const grew = ids.split(',').some(k => !calIds.split(',').includes(k));
      const waiting = calendars().some(c => c.linkId && AddedCals.dirty.has(c.linkId));
      calIds = ids;
      if (grew && !waiting) syncCalendars(); else render();
    });
    Food.Store.init(() => settings);
    Food.Store.onChange(() => {
      renderChores();
      if (state.mode === 'active' && state.view !== 'month') renderCal();
      if (state.mode === 'wallpaper') $('#wp-meal').textContent = mealWallpaperText();
    });
    Food.wireGroceries($('#panel-groceries'));
    Events.Store.init(() => settings);
    Events.configure({
      use24h: () => settings.use24h, onChange: () => render(),
      // Google's feed (and Cloudflare's 2-minute cache) need a moment: refresh a couple of times.
      onGoogle: () => { setTimeout(syncCalendars, 30000); setTimeout(syncCalendars, 150000); }
    });
    refreshGoogle();
    Photos.Store.init(() => settings);
    Photos.Store.onChange(() => {
      refreshPhotoList();
      Photos.prefetchAll();
      if (!$('#settings').classList.contains('hidden')) $('#s-photos-status').textContent = photosStatusText();
      if (Gallery.isOpen()) Gallery.render();
    });
    Notes.Store.init(() => settings);
    Notes.Store.onChange(() => {
      renderLegend();
      renderNotes();
      if (state.mode === 'wallpaper') renderWallpaperNotes();
      if (!$('#settings').classList.contains('hidden')) $('#s-notes-status').textContent = Notes.Store.describe();
    });
    window.addEventListener('resize', () => { if (state.mode === 'active') renderNotes(); });
    // After an automatic update, go straight back to the wallpaper if that's what was showing.
    const resume = sessionStorage.getItem(RESUME_KEY);
    sessionStorage.removeItem(RESUME_KEY);
    if (resume === 'wallpaper' || resume === 'night') state.lastInteraction = 0;
    wire();
    render();
    tick();
    setInterval(tick, 1000);
    await loadPhotos();
    syncCalendars();
    Notes.Store.sync();
    Photos.Store.sync();
    Events.Store.sync();
    AddedCals.sync();
    Food.Store.sync().then(() => Food.tidy());
    Chores.Store.sync().then(() => Chores.seedPeopleIfEmpty());
    setInterval(() => { Notes.Store.sync(); Photos.Store.sync(); Events.Store.sync(); AddedCals.sync(); Food.Store.sync().then(() => Food.tidy()); Chores.Store.sync().then(() => Chores.seedPeopleIfEmpty()); }, 30000);
    updateWeather();
    setInterval(updateWeather, 30 * 60000);
    restartRefreshTimer();
    requestWakeLock();
    updateMotionForMode();
    Updater.start();
  }

  init();
})();

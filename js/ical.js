/*
 * ical.js — a small reader for calendar (.ics) files.
 *
 * Google and iCloud share calendars as .ics text. This file:
 *   1. parse(text)  -> turns that text into a list of event "templates"
 *   2. expand(...)  -> turns templates into real dated events for a date range,
 *                      including repeating events ("every Tuesday", "monthly on the 2nd Friday"),
 *                      skipped dates and one-off changes to a single repeat.
 */
(function (root) {
  'use strict';

  const DAY = 86400000;
  const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

  /* ---------- low-level text helpers ---------- */

  // Long lines in .ics files are "folded" onto several lines that start with a space.
  function unfold(text) {
    return text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '');
  }

  // "DTSTART;TZID=America/New_York:20261214T090000" -> {name, params, value}
  function parseLine(line) {
    let i = 0, inQuote = false;
    for (; i < line.length; i++) {
      const c = line[i];
      if (c === '"') inQuote = !inQuote;
      else if (c === ':' && !inQuote) break;
    }
    const head = line.slice(0, i);
    const value = line.slice(i + 1);
    const parts = head.split(';');
    const params = {};
    for (const p of parts.slice(1)) {
      const eq = p.indexOf('=');
      if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
    }
    return { name: parts[0].toUpperCase(), params, value };
  }

  function unescapeText(s) {
    return s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
  }

  /* ---------- dates & time zones ---------- */

  // A date value is kept as wall-clock parts plus how to read them:
  //   kind 'date'     — all-day (no time)
  //   kind 'utc'      — ends in Z
  //   kind 'tz'       — has a TZID like America/Chicago
  //   kind 'floating' — no zone: use the iPad's own time zone
  function parseDateValue(value, params) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec((value || '').trim());
    if (!m) return null;
    const t = { y: +m[1], m: +m[2] - 1, d: +m[3], h: 0, mi: 0, s: 0 };
    if (!m[4] || (params && params.VALUE === 'DATE')) { t.kind = 'date'; return t; }
    t.h = +m[4]; t.mi = +m[5]; t.s = +(m[6] || 0);
    if (m[7]) t.kind = 'utc';
    else if (params && params.TZID) { t.kind = 'tz'; t.tz = params.TZID.replace(/^\/+/, ''); }
    else t.kind = 'floating';
    return t;
  }

  const fmtCache = {};
  function tzOffsetMs(instantMs, tz) {
    let f = fmtCache[tz];
    if (!f) {
      f = fmtCache[tz] = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
      });
    }
    const p = {};
    for (const x of f.formatToParts(new Date(instantMs))) p[x.type] = x.value;
    const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, (+p.hour) % 24, +p.minute, +p.second);
    return asUTC - Math.floor(instantMs / 1000) * 1000;
  }

  // Wall-clock time in a named zone -> real moment in time.
  function zoned(y, m, d, h, mi, s, tz) {
    try {
      const guess = Date.UTC(y, m, d, h, mi, s);
      const off1 = tzOffsetMs(guess, tz);
      let t = guess - off1;
      const off2 = tzOffsetMs(t, tz);
      if (off2 !== off1) t = guess - off2;
      return t;
    } catch (e) {
      // Unknown zone name: fall back to the iPad's local time.
      return new Date(y, m, d, h, mi, s).getTime();
    }
  }

  // Milliseconds for a date value, optionally on a different day (used for repeats).
  function toMs(t, y = t.y, m = t.m, d = t.d) {
    switch (t.kind) {
      case 'utc': return Date.UTC(y, m, d, t.h, t.mi, t.s);
      case 'tz': return zoned(y, m, d, t.h, t.mi, t.s, t.tz);
      default: return new Date(y, m, d, t.h, t.mi, t.s).getTime();
    }
  }

  // "Day numbers" make date math easy: one whole number per calendar day.
  function dn(y, m, d) { return Math.round(Date.UTC(y, m, d) / DAY); }
  function fromDn(n) { const D = new Date(n * DAY); return [D.getUTCFullYear(), D.getUTCMonth(), D.getUTCDate()]; }
  function wdOf(n) { return (((n + 4) % 7) + 7) % 7; } // day 0 (1970-01-01) was a Thursday
  function daysInMonth(y, m) { return new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); }

  function parseDuration(v) {
    const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec((v || '').trim());
    if (!m) return null;
    const ms = (+m[2] || 0) * 7 * DAY + (+m[3] || 0) * DAY + (+m[4] || 0) * 3600000 + (+m[5] || 0) * 60000 + (+m[6] || 0) * 1000;
    return m[1] === '-' ? -ms : ms;
  }

  /* ---------- parsing ---------- */

  function parseRRule(v) {
    const r = { freq: null, interval: 1, count: null, until: null, byday: null, bymonthday: null, bymonth: null, bysetpos: null, wkst: 1 };
    for (const part of v.split(';')) {
      const [k, val] = part.split('=');
      if (!val) continue;
      switch (k.toUpperCase()) {
        case 'FREQ': r.freq = val.toUpperCase(); break;
        case 'INTERVAL': r.interval = Math.max(1, parseInt(val, 10) || 1); break;
        case 'COUNT': r.count = parseInt(val, 10); break;
        case 'UNTIL': r.until = parseDateValue(val, {}); break;
        case 'BYDAY':
          r.byday = val.split(',').map(s => {
            const m = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/i.exec(s.trim());
            return m ? { n: m[1] ? parseInt(m[1], 10) : 0, wd: WD.indexOf(m[2].toUpperCase()) } : null;
          }).filter(Boolean);
          break;
        case 'BYMONTHDAY': r.bymonthday = val.split(',').map(Number).filter(Boolean); break;
        case 'BYMONTH': r.bymonth = val.split(',').map(x => Number(x) - 1); break;
        case 'BYSETPOS': r.bysetpos = val.split(',').map(Number).filter(Boolean); break;
        case 'WKST': r.wkst = Math.max(0, WD.indexOf(val.toUpperCase())); break;
      }
    }
    return r;
  }

  function parse(text) {
    const lines = unfold(text || '').split('\n');
    const events = [];
    const stack = [];
    let cur = null;
    for (const raw of lines) {
      if (!raw.trim()) continue;
      const { name, params, value } = parseLine(raw);
      if (name === 'BEGIN') {
        stack.push(value.trim().toUpperCase());
        if (value.trim().toUpperCase() === 'VEVENT') cur = { exdates: [], rdates: [] };
        continue;
      }
      if (name === 'END') {
        const v = stack.pop();
        if (v === 'VEVENT' && cur) { if (cur.start) events.push(cur); cur = null; }
        continue;
      }
      // Only read lines that belong directly to the event (skip reminders/alarms inside it).
      if (!cur || stack[stack.length - 1] !== 'VEVENT') continue;
      switch (name) {
        case 'UID': cur.uid = value; break;
        case 'SUMMARY': cur.title = unescapeText(value); break;
        case 'LOCATION': cur.location = unescapeText(value); break;
        case 'DESCRIPTION': cur.description = unescapeText(value); break;
        case 'STATUS': cur.status = value.trim().toUpperCase(); break;
        case 'DTSTART': cur.start = parseDateValue(value, params); break;
        case 'DTEND': cur.end = parseDateValue(value, params); break;
        case 'DURATION': cur.duration = value; break;
        case 'RRULE': cur.rrule = parseRRule(value); break;
        case 'RECURRENCE-ID': cur.recurrenceId = parseDateValue(value, params); break;
        case 'EXDATE':
          for (const v of value.split(',')) { const t = parseDateValue(v, params); if (t) cur.exdates.push(t); }
          break;
        case 'RDATE':
          if (params.VALUE === 'PERIOD') break;
          for (const v of value.split(',')) { const t = parseDateValue(v, params); if (t) cur.rdates.push(t); }
          break;
      }
    }
    return events;
  }

  /* ---------- repeating events ---------- */

  function pickSetPos(list, setpos) {
    if (!setpos) return list;
    const out = [];
    for (const p of setpos) {
      const v = p > 0 ? list[p - 1] : list[list.length + p];
      if (v !== undefined) out.push(v);
    }
    return [...new Set(out)].sort((a, b) => a - b);
  }

  // Candidate days (as day numbers) inside one month.
  function monthDays(y, m, r, startDay) {
    const dim = daysInMonth(y, m);
    let days = [];
    if (r.byday) {
      for (const { n, wd } of r.byday) {
        const all = [];
        for (let d = 1; d <= dim; d++) if (wdOf(dn(y, m, d)) === wd) all.push(d);
        if (n === 0) days.push(...all);
        else { const pick = n > 0 ? all[n - 1] : all[all.length + n]; if (pick) days.push(pick); }
      }
      if (r.bymonthday) {
        const set = new Set(r.bymonthday.map(x => (x < 0 ? dim + 1 + x : x)));
        days = days.filter(d => set.has(d));
      }
    } else if (r.bymonthday) {
      days = r.bymonthday.map(x => (x < 0 ? dim + 1 + x : x)).filter(d => d >= 1 && d <= dim);
    } else if (startDay <= dim) {
      days = [startDay];
    }
    return [...new Set(days)].sort((a, b) => a - b).map(d => dn(y, m, d));
  }

  function untilMs(u) {
    if (!u) return Infinity;
    if (u.kind === 'date') return new Date(u.y, u.m, u.d, 23, 59, 59).getTime();
    return toMs(u);
  }

  // All start times (ms) of an event up to rangeEndMs.
  function occurrenceStarts(ev, rangeEndMs) {
    const s = ev.start;
    const startMs = toMs(s);
    const r = ev.rrule;
    const out = [];
    if (!r || !r.freq) {
      out.push(startMs);
    } else {
      const startDn = dn(s.y, s.m, s.d);
      const endDn = Math.ceil(rangeEndMs / DAY) + 2;
      const until = untilMs(r.until);
      const maxCount = r.count || Infinity;
      let count = 0;
      let done = false;

      const emit = dayNum => {
        if (dayNum < startDn) return;
        const [y, m, d] = fromDn(dayNum);
        const t = toMs(s, y, m, d);
        if (t < startMs) return;
        if (t > until || t > rangeEndMs || count >= maxCount) { done = true; return; }
        count++;
        out.push(t);
      };

      let guard = 0;
      if (r.freq === 'DAILY') {
        for (let p = startDn; p <= endDn && !done && guard++ < 40000; p += r.interval) {
          const [, m, d] = fromDn(p);
          if (r.bymonth && !r.bymonth.includes(m)) continue;
          if (r.bymonthday && !r.bymonthday.includes(d)) continue;
          if (r.byday && !r.byday.some(b => b.wd === wdOf(p))) continue;
          emit(p);
        }
      } else if (r.freq === 'WEEKLY') {
        const wk = r.wkst;
        const weekStart = startDn - ((wdOf(startDn) - wk + 7) % 7);
        const wds = r.byday ? r.byday.map(b => b.wd) : [wdOf(startDn)];
        for (let w = weekStart; w <= endDn && !done && guard++ < 10000; w += 7 * r.interval) {
          let cands = wds.map(wd => w + ((wd - wk + 7) % 7)).sort((a, b) => a - b);
          if (r.bymonth) cands = cands.filter(c => r.bymonth.includes(fromDn(c)[1]));
          for (const c of pickSetPos(cands, r.bysetpos)) { emit(c); if (done) break; }
        }
      } else if (r.freq === 'MONTHLY') {
        let y = s.y, m = s.m;
        while (dn(y, m, 1) <= endDn && !done && guard++ < 5000) {
          if (!r.bymonth || r.bymonth.includes(m)) {
            for (const c of pickSetPos(monthDays(y, m, r, s.d), r.bysetpos)) { emit(c); if (done) break; }
          }
          m += r.interval;
          y += Math.floor(m / 12); m %= 12;
        }
      } else if (r.freq === 'YEARLY') {
        for (let y = s.y; dn(y, 0, 1) <= endDn && !done && guard++ < 500; y += r.interval) {
          const months = r.bymonth || [s.m];
          let cands = [];
          for (const m of months) cands.push(...monthDays(y, m, r, s.d));
          cands.sort((a, b) => a - b);
          for (const c of pickSetPos(cands, r.bysetpos)) { emit(c); if (done) break; }
        }
      } else {
        out.push(startMs); // unsupported frequency: show the first one only
      }
    }
    for (const rd of ev.rdates || []) out.push(toMs(rd));
    return out;
  }

  /*
   * expand(templates, rangeStart, rangeEnd) -> [{title, start: Date, end: Date, allDay, location, description, uid}]
   * Returns every event that overlaps the range.
   */
  function expand(templates, rangeStart, rangeEnd) {
    const rs = rangeStart.getTime(), re = rangeEnd.getTime();
    const overrides = {}; // uid -> Set of replaced start times
    const result = [];

    for (const ev of templates) {
      if (ev.recurrenceId) {
        (overrides[ev.uid] = overrides[ev.uid] || new Set()).add(toMs(ev.recurrenceId));
      }
    }

    for (const ev of templates) {
      if (ev.status === 'CANCELLED') continue;
      const allDay = ev.start.kind === 'date';
      let durMs = 0, durDays = 1;
      if (allDay) {
        if (ev.end) durDays = Math.max(1, dn(ev.end.y, ev.end.m, ev.end.d) - dn(ev.start.y, ev.start.m, ev.start.d));
        else if (ev.duration) durDays = Math.max(1, Math.round((parseDuration(ev.duration) || DAY) / DAY));
      } else {
        if (ev.end) durMs = Math.max(0, toMs(ev.end) - toMs(ev.start));
        else if (ev.duration) durMs = Math.max(0, parseDuration(ev.duration) || 0);
      }

      const starts = ev.recurrenceId ? [toMs(ev.start)] : occurrenceStarts(ev, re);
      const ex = new Set(ev.exdates.map(e => toMs(e)));
      const exDays = new Set(ev.exdates.filter(e => e.kind === 'date').map(e => `${e.y}-${e.m}-${e.d}`));
      const replaced = (!ev.recurrenceId && overrides[ev.uid]) || null;

      for (const t of starts) {
        if (ex.has(t)) continue;
        const sd = new Date(t);
        if (exDays.size && exDays.has(`${sd.getFullYear()}-${sd.getMonth()}-${sd.getDate()}`)) continue;
        if (replaced && replaced.has(t)) continue;
        let end;
        if (allDay) end = new Date(sd.getFullYear(), sd.getMonth(), sd.getDate() + durDays);
        else end = new Date(t + durMs);
        if (t >= re || end.getTime() <= rs) {
          if (!(durMs === 0 && !allDay && t >= rs && t < re)) continue;
        }
        result.push({
          uid: ev.uid, recurring: !!(ev.rrule || ev.recurrenceId), title: ev.title || '(No title)', location: ev.location || '',
          description: ev.description || '', allDay, start: sd, end
        });
      }
    }
    return result;
  }

  root.ICal = { parse, expand };
})(window);

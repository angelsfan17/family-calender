/*
 * Wall calendar → Google Calendar helper (Google Apps Script)
 *
 * Lets the wall calendar add, change and delete events in YOUR Google Calendar.
 * Each person whose calendar should accept new events makes their own copy, in their own Google account.
 *
 * Setup (about 5 minutes, see "Two-way Google sync" in the README):
 *   1. Go to https://script.google.com → New project. Delete what's there and paste in this whole file.
 *   2. Change SECRET below to the same long password you put in Cloudflare as GCAL_KEY.
 *   3. Deploy → New deployment → type "Web app". Execute as: Me. Who has access: Anyone. Click Deploy,
 *      allow access to your calendar, and copy the Web app URL (ends in /exec).
 *   4. In Cloudflare, add that URL as a secret named GCAL_1 (for CAL_1's person), GCAL_2 (for CAL_2's), and so on.
 *
 * "Anyone" only means the Worker can reach it without signing in to Google. Nothing happens without
 * the SECRET, and the address itself is long and random. Never share the URL or the SECRET.
 */

const SECRET = 'PASTE-THE-SAME-PASSWORD-AS-GCAL_KEY-HERE';
// Leave empty to use your main calendar. To use another one of your calendars, paste its Calendar ID
// (Google Calendar → Settings → that calendar → "Integrate calendar" → Calendar ID).
const CALENDAR_ID = '';

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return reply({ ok: false, error: 'Bad request' }); }
  if (!SECRET || SECRET.indexOf('PASTE-') === 0) return reply({ ok: false, error: 'The helper script still has the example SECRET. Change it to your GCAL_KEY.' });
  if (body.key !== SECRET) return reply({ ok: false, error: 'Wrong key: GCAL_KEY in Cloudflare and SECRET in the script must match.' });

  const cal = CALENDAR_ID ? CalendarApp.getCalendarById(CALENDAR_ID) : CalendarApp.getDefaultCalendar();
  if (!cal) return reply({ ok: false, error: 'Calendar not found. Check CALENDAR_ID in the script.' });

  try {
    if (body.action === 'ping') return reply({ ok: true, calendar: cal.getName() });

    if (body.action === 'create') {
      const ev = create(cal, body.event || {});
      setReminder(ev, (body.event || {}).remind);
      return reply({ ok: true, uid: ev.getId() });
    }

    if (body.action === 'update' || body.action === 'delete') {
      const ev = findEvent(cal, String(body.uid || ''));
      // Already gone from all your calendars (deleted in Google, and the wall's feed hasn't caught up yet).
      if (!ev && body.action === 'delete' && CalendarApp.getEventById(String(body.uid || '')) === null) return reply({ ok: true });
      if (!ev) return reply({ ok: false, error: 'Google couldn’t find this event in any of your calendars. It may already be deleted (the wall catches up in a few minutes), or it’s on a calendar you can only view.' });
      if (ev.isRecurringEvent()) return reply({ ok: false, error: 'Repeating events can only be changed in Google Calendar.' });
      if (!ev.isOwnedByMe()) return reply({ ok: false, error: 'Someone else invited you to this event, so only they can change it. In Google Calendar you can tap it and choose “No” or remove it.' });
      if (body.action === 'delete') {
        try { ev.deleteEvent(); } catch (err) {
          // Google still hands out events that are in its trash. They're already deleted, which is what we want.
          if (!/does not exist|already been deleted/i.test(String(err && err.message || err))) throw err;
        }
        return reply({ ok: true });
      }
      change(ev, body.event || {});
      setReminder(ev, (body.event || {}).remind);
      return reply({ ok: true, uid: ev.getId() });
    }
    return reply({ ok: false, error: 'Unknown action' });
  } catch (err) {
    return reply({ ok: false, error: friendly(err) });
  }
}

// Look for the event in the main calendar first, then in every other calendar you can see
// (the wall may show several of your calendars together).
function findEvent(main, uid) {
  if (!uid) return null;
  // Best: ask Google which calendar the event really lives in, and open it from there.
  try {
    const any = CalendarApp.getEventById(uid);
    const home = any && CalendarApp.getCalendarById(any.getOriginalCalendarId());
    const ev = home && home.getEventById(uid);
    if (ev) { ev.getTitle(); return ev; }
  } catch (err) { /* fall back to checking each calendar */ }
  const cals = [main];
  CalendarApp.getAllCalendars().forEach(function (c) {
    if (!cals.some(function (x) { return x.getId() === c.getId(); })) cals.push(c);
  });
  for (let i = 0; i < cals.length; i++) {
    try {
      const ev = cals[i].getEventById(uid);
      // Google can hand back an event that isn't really in that calendar; reading it tells us.
      if (ev) { ev.getTitle(); return ev; }
    } catch (err) { /* not in this calendar */ }
  }
  return null;
}

function friendly(err) {
  const m = String(err && err.message || err);
  if (/does not exist|already been deleted/i.test(m)) return 'Google says this event is gone. It may already be deleted; the wall catches up in a few minutes.';
  if (/permission|not allowed|forbidden|access/i.test(m)) return 'This event is on a calendar you can only view, so it can’t be changed from the wall.';
  return m;
}

// A quick check you can open in a browser: it should say the helper is running.
function doGet() {
  return ContentService.createTextOutput('Wall calendar helper is running ✅');
}

function create(cal, ev) {
  const title = clean(ev.title, 200) || 'New event';
  const opts = { location: clean(ev.where, 200) };
  const lastDay = ev.endDate && ev.endDate > ev.date ? ev.endDate : '';
  const rule = lastDay ? null : ev.repeat === 'weekly' ? CalendarApp.newRecurrence().addWeeklyRule()
    : ev.repeat === 'yearly' ? CalendarApp.newRecurrence().addYearlyRule() : null;
  if (ev.allDay) {
    const day = dayOf(ev.date);
    if (lastDay) return cal.createAllDayEvent(title, day, dayAfter(lastDay), opts); // several days
    return rule ? cal.createAllDayEventSeries(title, day, rule, opts) : cal.createAllDayEvent(title, day, opts);
  }
  const start = new Date(ev.startISO), end = new Date(ev.endISO);
  if (isNaN(start) || isNaN(end)) throw new Error('Bad start or end time');
  return rule ? cal.createEventSeries(title, start, end, rule, opts) : cal.createEvent(title, start, end, opts);
}

function change(target, ev) {
  if (ev.title != null) target.setTitle(clean(ev.title, 200) || 'Event');
  if (ev.where != null) target.setLocation(clean(ev.where, 200));
  if (ev.allDay) {
    if (ev.endDate && ev.endDate > ev.date) target.setAllDayDates(dayOf(ev.date), dayAfter(ev.endDate));
    else target.setAllDayDate(dayOf(ev.date));
  }
  else if (ev.startISO && ev.endISO) target.setTime(new Date(ev.startISO), new Date(ev.endISO));
}

// A pop-up reminder on the phone (Google Calendar app). Minutes before the start; 'none' removes them.
function setReminder(target, remind) {
  if (remind == null) return;
  target.removeAllReminders();
  if (remind !== 'none') target.addPopupReminder(Math.min(40320, Math.max(0, Number(remind) || 0)));
}
function dayAfter(s) { const d = dayOf(s); d.setDate(d.getDate() + 1); return d; }

// "2026-12-18" → that day, in this script's time zone (your Google account's).
function dayOf(s) {
  const p = String(s || '').split('-').map(Number);
  if (p.length !== 3 || p.some(isNaN)) throw new Error('Bad date');
  return new Date(p[0], p[1] - 1, p[2]);
}
function clean(s, max) { return String(s == null ? '' : s).slice(0, max); }
function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

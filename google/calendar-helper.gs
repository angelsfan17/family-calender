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
      return reply({ ok: true, uid: ev.getId() });
    }

    if (body.action === 'update' || body.action === 'delete') {
      const ev = cal.getEventById(String(body.uid || ''));
      if (!ev) return reply({ ok: false, error: 'That event is no longer in Google Calendar.' });
      if (ev.isRecurringEvent()) return reply({ ok: false, error: 'Repeating events can only be changed in Google Calendar.' });
      if (body.action === 'delete') { ev.deleteEvent(); return reply({ ok: true }); }
      change(ev, body.event || {});
      return reply({ ok: true, uid: ev.getId() });
    }
    return reply({ ok: false, error: 'Unknown action' });
  } catch (err) {
    return reply({ ok: false, error: String(err && err.message || err) });
  }
}

// A quick check you can open in a browser: it should say the helper is running.
function doGet() {
  return ContentService.createTextOutput('Wall calendar helper is running ✅');
}

function create(cal, ev) {
  const title = clean(ev.title, 200) || 'New event';
  const opts = { location: clean(ev.where, 200) };
  const rule = ev.repeat === 'weekly' ? CalendarApp.newRecurrence().addWeeklyRule()
    : ev.repeat === 'yearly' ? CalendarApp.newRecurrence().addYearlyRule() : null;
  if (ev.allDay) {
    const day = dayOf(ev.date);
    return rule ? cal.createAllDayEventSeries(title, day, rule, opts) : cal.createAllDayEvent(title, day, opts);
  }
  const start = new Date(ev.startISO), end = new Date(ev.endISO);
  if (isNaN(start) || isNaN(end)) throw new Error('Bad start or end time');
  return rule ? cal.createEventSeries(title, start, end, rule, opts) : cal.createEvent(title, start, end, opts);
}

function change(target, ev) {
  if (ev.title != null) target.setTitle(clean(ev.title, 200) || 'Event');
  if (ev.where != null) target.setLocation(clean(ev.where, 200));
  if (ev.allDay) target.setAllDayDate(dayOf(ev.date));
  else if (ev.startISO && ev.endISO) target.setTime(new Date(ev.startISO), new Date(ev.endISO));
}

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

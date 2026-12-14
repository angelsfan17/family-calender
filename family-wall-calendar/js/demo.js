/*
 * demo.js — sample calendars shown until you connect your real ones in Settings.
 * They're written as real .ics text so the sample uses the same code path as your real calendars.
 */
(function (root) {
  'use strict';

  function pad(n) { return String(n).padStart(2, '0'); }
  function day(offset) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + offset);
    return d;
  }
  function ymd(d) { return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`; }
  function at(offset, hh, mm) { return `${ymd(day(offset))}T${pad(hh)}${pad(mm)}00`; }

  function ev(uid, lines) {
    return ['BEGIN:VEVENT', `UID:${uid}@demo`, ...lines, 'END:VEVENT'].join('\r\n');
  }

  function wrap(events) {
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Wall Calendar//Demo//EN', ...events, 'END:VCALENDAR'].join('\r\n');
  }

  function person1() {
    const dow = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][day(1).getDay()];
    return wrap([
      ev('gym', [`DTSTART:${at(-14, 6, 30)}`, `DTEND:${at(-14, 7, 30)}`, 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR', 'SUMMARY:Gym']),
      ev('standup', [`DTSTART:${at(-30, 9, 0)}`, `DTEND:${at(-30, 9, 30)}`, 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', `EXDATE:${at(2, 9, 0)}`, 'SUMMARY:Team stand-up']),
      ev('dentist', [`DTSTART:${at(1, 15, 30)}`, `DTEND:${at(1, 16, 30)}`, 'SUMMARY:Dentist', 'LOCATION:Main St Dental']),
      ev('lunch', [`DTSTART:${at(0, 12, 0)}`, `DTEND:${at(0, 13, 0)}`, 'SUMMARY:Lunch with Sam', 'LOCATION:Corner Café']),
      ev('trip', [`DTSTART;VALUE=DATE:${ymd(day(4))}`, `DTEND;VALUE=DATE:${ymd(day(7))}`, 'SUMMARY:Weekend trip ✈️']),
      ev('book', [`DTSTART:${at(-7, 19, 0)}`, `DTEND:${at(-7, 20, 30)}`, `RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=${dow}`, 'SUMMARY:Book club']),
      ev('payday', [`DTSTART;VALUE=DATE:${ymd(day(-60))}`, `DTEND;VALUE=DATE:${ymd(day(-59))}`, 'RRULE:FREQ=MONTHLY;BYMONTHDAY=1,15', 'SUMMARY:Payday 💵'])
    ]);
  }

  function person2() {
    return wrap([
      ev('run', [`DTSTART:${at(-21, 7, 0)}`, `DTEND:${at(-21, 8, 0)}`, 'RRULE:FREQ=WEEKLY;BYDAY=TU,TH,SA', 'SUMMARY:Morning run']),
      ev('yoga', [`DTSTART:${at(0, 18, 0)}`, `DTEND:${at(0, 19, 0)}`, 'SUMMARY:Yoga']),
      ev('venue', [`DTSTART:${at(2, 16, 0)}`, `DTEND:${at(2, 17, 0)}`, 'SUMMARY:Wedding venue tour', 'LOCATION:Lakeside Gardens', 'DESCRIPTION:Bring the checklist!']),
      ev('mom', [`DTSTART:${at(3, 11, 0)}`, `DTEND:${at(3, 12, 0)}`, 'SUMMARY:Call Mom']),
      ev('dinner', [`DTSTART:${at(5, 19, 30)}`, `DTEND:${at(5, 21, 30)}`, 'SUMMARY:Dinner party at Alex & Jo’s']),
      ev('vet', [`DTSTART:${at(8, 10, 0)}`, `DTEND:${at(8, 10, 45)}`, 'SUMMARY:Vet – Biscuit']),
      ev('bday', [`DTSTART;VALUE=DATE:${ymd(day(9))}`, `DTEND;VALUE=DATE:${ymd(day(10))}`, 'RRULE:FREQ=YEARLY', 'SUMMARY:Grandma’s birthday 🎂'])
    ]);
  }

  root.DemoCalendars = [person1, person2];
})(window);

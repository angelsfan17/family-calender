/*
 * Cloudflare Worker: a tiny private "middleman" for your calendars.
 *
 * Why it's needed:
 *   - Browsers block a web page from reading Google Calendar feeds directly (a rule called CORS).
 *     This Worker fetches the feed for the page and adds the headers browsers need.
 *   - Your private calendar links are stored as secrets in Cloudflare, not in your public website code.
 *
 * Secrets / variables to add in Cloudflare (Worker → Settings → Variables and Secrets):
 *   CAL_1            (Secret) private iCal link(s) for person 1 (you)
 *   CAL_2            (Secret) private iCal link(s) for person 2 (your fiancé)
 *   CAL_3 …          (Secret, optional) more people or a shared "Family" calendar
 *   ACCESS_KEY       (Secret) any long random password; type the same thing into the app's Settings
 *   ALLOWED_ORIGINS  (Text, optional) your site address, e.g. https://yourname.github.io
 *
 * Optional, for two-way Google sync (adding/changing events in Google Calendar from the wall):
 *   GCAL_KEY         (Secret) a long random password, also pasted into each Google helper script
 *   GCAL_1, GCAL_2 … (Secret) the Web app URL of the helper script for CAL_1's person, CAL_2's, …
 *                    (see google/calendar-helper.gs)
 *
 * Binding for sticky notes, chores and photos (Worker → Settings → Bindings → Add → D1 database):
 *   DB               a free D1 database; its tables are created automatically
 *
 * Several calendars for one person? Put all their links in the same secret, separated by commas:
 *   https://calendar.google.com/…/basic.ics, https://calendar.google.com/…/basic.ics
 * They're combined into one calendar and shown in that person's color.
 *
 * The app asks for:  GET https://<your-worker>.workers.dev/cal/1   (with the access key)
 *                    GET /notes,  PUT /notes/<id>                   (sticky notes)
 *                    GET /chores, PUT /chores/<id>                  (chores, people, check-offs)
 *                    GET /photos, PUT /photos/<id>                  (list of photos from your phones)
 *                    GET /photo-data/<id>, PUT /photo-data/<id>     (the pictures themselves)
 *                    GET /calendars, PUT /calendars/<id>            (calendar links added in the app)
 *                    GET /cal/link/<id>                             (fetch one of those calendars)
 *                    GET /events, PUT /events/<id>                  (events added on the wall or a phone)
 *                    GET /food, PUT /food/<id>                      (grocery list and dinner plan)
 *                    GET /gcal                                       (which calendars accept new events)
 *                    POST /gcal/<n>                                  (add / change / delete in that Google Calendar)
 */

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
    const cors = {
      'Access-Control-Allow-Origin': allowed.includes('*') ? '*' : (allowed.includes(origin) ? origin : allowed[0]),
      'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Expose-Headers': 'X-Cal-Links, X-Cal-Errors',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin'
    };
    const reply = (body, status, extra = {}) =>
      new Response(body, { status, headers: { ...cors, 'Cache-Control': 'no-store', ...extra } });

    // Browsers send this "may I?" check before the real request.
    if (request.method === 'OPTIONS') return reply(null, 204);
    const url = new URL(request.url);
    const storeMatch = url.pathname.match(/^\/(notes|chores|photos|calendars|events|food)(\/|$)/);
    const store = storeMatch && storeMatch[1];
    const photoMatch = url.pathname.match(/^\/photo-data\/([A-Za-z0-9_-]{1,60})$/);
    const gcalMatch = url.pathname.match(/^\/gcal\/(\d{1,2})$/);
    if (request.method !== 'GET' && !((store || photoMatch) && request.method === 'PUT') && !(gcalMatch && request.method === 'POST')) {
      return reply('Method not allowed', 405);
    }

    if (url.pathname === '/' || url.pathname === '') {
      return reply('Wall calendar proxy is running ✅', 200, { 'Content-Type': 'text/plain; charset=utf-8' });
    }

    // Check the access key so strangers can't read your calendars through this Worker.
    if (!env.ACCESS_KEY) return reply('ACCESS_KEY is not set in Cloudflare', 500);
    const auth = request.headers.get('Authorization') || '';
    if (!safeEqual(auth, `Bearer ${env.ACCESS_KEY}`)) return reply('Unauthorized', 401);

    if (store) return handleStore(store, request, env, url, reply);
    if (url.pathname === '/gcal' && request.method === 'GET') {
      const slots = Object.keys(env).map(k => (k.match(/^GCAL_(\d{1,2})$/) || [])[1]).filter(Boolean).map(Number).sort((a, b) => a - b);
      return reply(JSON.stringify({ slots: env.GCAL_KEY ? slots : [], keySet: !!env.GCAL_KEY }), 200, { 'Content-Type': 'application/json; charset=utf-8' });
    }
    if (gcalMatch) return handleGcal(gcalMatch[1], request, env, reply);
    if (photoMatch) return handlePhotoData(photoMatch[1], request, env, reply);

    // A calendar link that was added in the app (stored in the database, never in the code).
    const lm = url.pathname.match(/^\/cal\/link\/([A-Za-z0-9_-]{1,60})$/);
    if (lm) {
      if (!env.DB) return reply('The database (DB) is not set up', 501);
      let row = null;
      try { row = await env.DB.prepare('SELECT data FROM calendars WHERE id = ? AND deleted = 0').bind(lm[1]).first(); }
      catch (e) { /* table not created yet */ }
      if (!row) return reply('No added calendar with that id', 404);
      const links = String(JSON.parse(row.data).link || '').split(/[\s,]+/).map(cleanLink).filter(Boolean);
      if (!links.length) return reply('That calendar has no link', 404);
      return serveCalendars(links, reply);
    }

    const m = url.pathname.match(/^\/cal\/(\d{1,2})$/);
    if (!m) return reply('Not found', 404);
    const secret = env[`CAL_${m[1]}`];
    if (!secret) return reply(`No CAL_${m[1]} secret set`, 404);

    // One or more links, separated by commas, spaces or new lines.
    const links = secret.split(/[\s,]+/).map(cleanLink).filter(Boolean);
    if (!links.length) return reply(`CAL_${m[1]} is empty`, 404);
    return serveCalendars(links, reply);
  }
};

// Pass an add / change / delete on to that person's Google helper script, adding the secret key.
async function handleGcal(n, request, env, reply) {
  const json = { 'Content-Type': 'application/json; charset=utf-8' };
  const fail = (error, status = 200) => reply(JSON.stringify({ ok: false, error }), status, json);
  const target = String(env[`GCAL_${n}`] || '').trim();
  if (!env.GCAL_KEY) return fail('GCAL_KEY is not set in Cloudflare', 501);
  if (!target) return fail(`No GCAL_${n} secret set`, 404);
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(target)) {
    return fail(`GCAL_${n} should be the helper's Web app URL (https://script.google.com/macros/s/…/exec)`, 500);
  }
  const text = await request.text();
  if (text.length > 20000) return fail('Too big', 413);
  let body;
  try { body = JSON.parse(text); } catch (e) { return fail('Bad request', 400); }
  if (!['ping', 'create', 'update', 'delete'].includes(body.action)) return fail('Unknown action', 400);
  const out = { action: body.action, key: env.GCAL_KEY };
  if (body.uid != null) out.uid = String(body.uid).slice(0, 300);
  if (body.event && typeof body.event === 'object') {
    const e = body.event;
    out.event = {
      title: String(e.title || '').slice(0, 200), where: String(e.where || '').slice(0, 200), allDay: !!e.allDay,
      date: String(e.date || '').slice(0, 10), endDate: String(e.endDate || e.date || '').slice(0, 10),
      startISO: String(e.startISO || '').slice(0, 40), endISO: String(e.endISO || '').slice(0, 40),
      repeat: ['weekly', 'yearly'].includes(e.repeat) ? e.repeat : 'none'
    };
    // Reminder: minutes before (Google allows up to 4 weeks), or 'none' to clear. Left out = don't touch.
    if (e.remind === 'none') out.event.remind = 'none';
    else if (e.remind != null && Number.isFinite(+e.remind)) out.event.remind = Math.min(40320, Math.max(0, Math.round(+e.remind)));
  }
  let res, where = target;
  try {
    // Apps Script answers a POST with a redirect to where the result waits; fetch that with GET.
    res = await fetch(target, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(out), redirect: 'manual' });
    for (let hops = 0; hops < 4 && res.status >= 300 && res.status < 400 && res.headers.get('Location'); hops++) {
      where = new URL(res.headers.get('Location'), where).toString();
      if (/^https:\/\/accounts\.google\.com\//.test(where)) return fail(GCAL_HELP.signIn);
      res = await fetch(where, { method: 'GET', redirect: 'manual' });
    }
  } catch (e) {
    return fail('Could not reach the Google helper script');
  }
  const answer = await res.text();
  try {
    const data = JSON.parse(answer);
    return reply(JSON.stringify({ ok: !!data.ok, error: data.error || '', uid: data.uid || '', calendar: data.calendar || '' }), 200, json);
  } catch (e) {
    return fail(explainGooglePage(res.status, answer));
  }
}

// Google sent a web page instead of an answer: say what it most likely means.
const GCAL_HELP = {
  signIn: 'Google wants a sign-in, so the helper isn’t open to the Worker. In script.google.com: Deploy → Manage deployments → ✏️ → set “Who has access” to “Anyone” (not “Anyone with a Google account”) → Version: New version → Deploy.',
  authorize: 'The helper hasn’t been given permission yet. In script.google.com, pick doGet in the function menu, click ▶ Run, and allow access. Then try again.',
  notFound: 'Google can’t find the helper. Check that GCAL_ is the Web app URL from Deploy → Manage deployments (it ends in /exec), and that the deployment wasn’t archived.',
  noPost: 'The helper is missing part of its code. Paste the whole google/calendar-helper.gs again, then Deploy → Manage deployments → ✏️ → Version: New version → Deploy.'
};
function explainGooglePage(status, html) {
  const text = String(html || '');
  if (/Script function not found: doPost/i.test(text)) return GCAL_HELP.noPost;
  if (/Authorization is required|needs your permission|authorization required/i.test(text)) return GCAL_HELP.authorize;
  if (/accounts\.google\.com|ServiceLogin|Sign in/i.test(text)) return GCAL_HELP.signIn;
  if (status === 404 || /not found|unable to open the file/i.test(text)) return GCAL_HELP.notFound;
  const title = (text.match(/<title>([^<]{0,80})<\/title>/i) || [])[1];
  return `The Google helper answered with a web page${title ? ` (“${title.trim()}”)` : ''} (status ${status}). ` +
    'Check the deployment: Web app, Execute as: Me, Who has access: Anyone.';
}

// Fetch one or more calendar links and send them back as one calendar.
async function serveCalendars(links, reply) {
  const results = await Promise.all(links.map(fetchCalendar));
  const good = results.filter(r => r.ok);
  const errors = results.map((r, i) => (r.ok ? null : `link ${i + 1}: ${r.error}`)).filter(Boolean);

  if (!good.length) return reply(`Calendar returned ${results[0].status || 'an error'} (${errors.join('; ')})`, 502);

  const headers = {
    'Content-Type': 'text/calendar; charset=utf-8',
    'X-Cal-Links': `${good.length}/${links.length}`
  };
  if (errors.length) headers['X-Cal-Errors'] = errors.join('; ');
  return reply(combine(good.map(r => r.text)), 200, headers);
}

// Tidy up common paste mistakes: quotes, <brackets>, webcal://, a missing https://
function cleanLink(raw) {
  let s = raw.trim().replace(/^["'<(]+|["'>),;]+$/g, '');
  if (!s) return '';
  s = s.replace(/^webcals?:\/\//i, 'https://');
  if (!/^https?:\/\//i.test(s) && /^[\w.-]+\.[a-z]{2,}\//i.test(s)) s = 'https://' + s;
  return s;
}

async function fetchCalendar(link) {
  let url;
  try { url = new URL(link); } catch (e) { url = null; }
  if (!url || !/^https?:$/.test(url.protocol)) {
    return { ok: false, status: 0, error: /@/.test(link) && !/\//.test(link)
      ? 'that’s a Calendar ID, not the secret link'
      : 'not a web address (it should start with https://)' };
  }
  try {
    const res = await fetch(link, {
      headers: { 'User-Agent': 'wall-calendar-proxy/1.1', 'Accept': 'text/calendar' },
      cf: { cacheTtl: 120 }
    });
    if (!res.ok) return { ok: false, status: res.status, error: `Google returned ${res.status}` };
    const text = await res.text();
    if (!/BEGIN:VCALENDAR/.test(text)) return { ok: false, status: 0, error: 'not a calendar link' };
    return { ok: true, text };
  } catch (e) {
    return { ok: false, status: 0, error: 'could not reach it' };
  }
}

// Merge several calendars into one: keep everything between BEGIN:VCALENDAR and END:VCALENDAR.
function combine(texts) {
  if (texts.length === 1) return texts[0];
  const inner = texts.map(t => {
    const start = t.indexOf('BEGIN:VCALENDAR');
    const end = t.lastIndexOf('END:VCALENDAR');
    return t.slice(start + 'BEGIN:VCALENDAR'.length, end).trim();
  });
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Wall Calendar//Combined//EN', ...inner, 'END:VCALENDAR', ''].join('\r\n');
}

/* ---------- Synced records: sticky notes and chores (free Cloudflare D1 database bound as DB) ---------- */

const tablesReady = new Set();

// table is always one of the fixed names checked by the caller, never user text.
async function handleStore(table, request, env, url, reply) {
  const json = { 'Content-Type': 'application/json; charset=utf-8' };
  if (!env.DB) return reply(JSON.stringify({ error: 'The database (DB) is not set up' }), 501, json);

  if (!tablesReady.has(table)) {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0)`
    ).run();
    tablesReady.add(table);
  }

  // List everything (plus recent deletions, so other devices hear about them).
  if (request.method === 'GET' && url.pathname === `/${table}`) {
    const since = Date.now() - 60 * 86400000;
    const { results } = await env.DB.prepare(`SELECT data FROM ${table} WHERE deleted = 0 OR updated_at > ?`).bind(since).all();
    return reply(JSON.stringify({ notes: results.map(r => JSON.parse(r.data)) }), 200, json);
  }

  // Save one record. The newest version wins if two devices change the same one.
  const m = url.pathname.match(/^\/[a-z]+\/([A-Za-z0-9_-]{1,60})$/);
  if (request.method === 'PUT' && m) {
    const body = await request.text();
    if (body.length > 1000000) return reply('Too big', 413);
    let item;
    try { item = JSON.parse(body); } catch (e) { return reply('Not valid', 400); }
    if (!item || item.id !== m[1]) return reply('Id doesn’t match', 400);
    item.updatedAt = Number(item.updatedAt) || Date.now();
    await env.DB.prepare(
      `INSERT INTO ${table} (id, data, updated_at, deleted) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, deleted = excluded.deleted
       WHERE excluded.updated_at >= ${table}.updated_at`
    ).bind(item.id, JSON.stringify(item), item.updatedAt, item.deleted ? 1 : 0).run();
    // A deleted photo: remove the picture and its thumbnail too.
    if (table === 'photos' && item.deleted) {
      await photoTable(env);
      await env.DB.prepare('DELETE FROM photo_data WHERE id = ?1 OR id = ?2').bind(item.id, `${item.id}-t`).run();
    }
    // Tidy up deletions older than 60 days.
    await env.DB.prepare(`DELETE FROM ${table} WHERE deleted = 1 AND updated_at < ?`).bind(Date.now() - 60 * 86400000).run();
    return reply(JSON.stringify({ ok: true }), 200, json);
  }

  return reply('Not found', 404);
}

/* ---------- Photo pictures (stored in the same D1 database) ---------- */

async function photoTable(env) {
  if (tablesReady.has('photo_data')) return;
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS photo_data (id TEXT PRIMARY KEY, data TEXT NOT NULL, type TEXT NOT NULL, created_at INTEGER NOT NULL)'
  ).run();
  tablesReady.add('photo_data');
}

async function handlePhotoData(id, request, env, reply) {
  if (!env.DB) return reply('The database (DB) is not set up', 501);
  await photoTable(env);

  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT data, type FROM photo_data WHERE id = ?').bind(id).first();
    if (!row) return reply('Not found', 404);
    const bin = atob(row.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    // A photo never changes once uploaded, so the device may keep its copy.
    return reply(bytes, 200, { 'Content-Type': row.type, 'Cache-Control': 'private, max-age=31536000, immutable' });
  }

  // PUT: save a picture (the app shrinks photos before sending them).
  const type = (request.headers.get('Content-Type') || '').split(';')[0].trim();
  if (!/^image\/(jpeg|png|webp)$/.test(type)) return reply('Photos must be JPEG, PNG or WebP', 415);
  const buf = new Uint8Array(await request.arrayBuffer());
  if (!buf.length) return reply('Empty photo', 400);
  if (buf.length > 1400000) return reply('Photo too big', 413); // the database holds up to 2 MB per row
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  await env.DB.prepare(
    'INSERT INTO photo_data (id, data, type, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO UPDATE SET data = excluded.data, type = excluded.type'
  ).bind(id, btoa(bin), type, Date.now()).run();
  return reply(JSON.stringify({ ok: true }), 200, { 'Content-Type': 'application/json; charset=utf-8' });
}

// Compare two strings without leaking how many characters matched.
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

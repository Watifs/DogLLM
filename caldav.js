// CalDAV sync: pull remote events into the local calendar and push local events
// to the server. Works with Radicale, Nextcloud, Apple iCloud, Fastmail, etc.
// Uses tsdav for the DAV protocol and a small inline ICS parser/builder.
const { createDAVClient } = require('tsdav');

async function makeClient(cfg) {
  if (!cfg.caldavUrl || !cfg.caldavUser) throw new Error('CalDAV not configured (URL + username).');
  return createDAVClient({
    serverUrl: cfg.caldavUrl,
    credentials: { username: cfg.caldavUser, password: cfg.caldavPass },
    authMethod: 'Basic',
    defaultAccountType: 'caldav',
  });
}

// ---- minimal ICS helpers ----
function parseIcsDate(val) {
  // Forms: 20260615 (date) or 20260615T143000Z / 20260615T143000 (datetime)
  const m = val.match(/(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?/);
  if (!m) return null;
  const [, y, mo, d, hh, mm, ss, z] = m;
  if (hh == null) return { ts: new Date(+y, +mo - 1, +d, 12).getTime(), time: '' };
  const ts = z
    ? Date.UTC(+y, +mo - 1, +d, +hh, +mm, +ss || 0)
    : new Date(+y, +mo - 1, +d, +hh, +mm, +ss || 0).getTime();
  const dt = new Date(ts);
  const time = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
  return { ts, time };
}

function unfoldIcs(ics) {
  // RFC5545 line folding: continuation lines begin with a space/tab.
  return ics.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '');
}

function parseVEvents(ics) {
  const out = [];
  const text = unfoldIcs(ics);
  const blocks = text.split('BEGIN:VEVENT').slice(1);
  for (const b of blocks) {
    const body = b.split('END:VEVENT')[0];
    const get = (key) => {
      const m = body.match(new RegExp(`(?:^|\\n)${key}(?:;[^:]*)?:(.*)`));
      return m ? m[1].trim() : '';
    };
    const summary = get('SUMMARY').replace(/\\([,;\\nN])/g, (_, ch) => (ch === 'n' || ch === 'N') ? ' ' : ch);
    const dtRaw = (body.match(/(?:^|\n)DTSTART(?:;[^:]*)?:(.*)/) || [])[1];
    const uid = get('UID');
    if (!dtRaw) continue;
    const parsed = parseIcsDate(dtRaw.trim());
    if (!parsed) continue;
    out.push({ uid, title: summary || '(untitled)', date: parsed.ts, time: parsed.time });
  }
  return out;
}

function buildIcs(ev) {
  const uid = ev.uid || `dogllm-${Date.now()}-${Math.random().toString(36).slice(2)}@dogllm`;
  const d = new Date(ev.date);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = (dt) => `${dt.getUTCFullYear()}${pad(dt.getUTCMonth() + 1)}${pad(dt.getUTCDate())}T${pad(dt.getUTCHours())}${pad(dt.getUTCMinutes())}${pad(dt.getUTCSeconds())}Z`;
  const dtstart = stamp(d);
  const dtend = stamp(new Date(ev.date + 60 * 60 * 1000));
  const esc = (s) => String(s).replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n');
  return {
    uid,
    ics: [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Dog LLM//EN', 'BEGIN:VEVENT',
      `UID:${uid}`, `DTSTAMP:${stamp(new Date())}`, `DTSTART:${dtstart}`, `DTEND:${dtend}`,
      `SUMMARY:${esc(ev.title)}`, 'END:VEVENT', 'END:VCALENDAR',
    ].join('\r\n'),
  };
}

async function firstCalendar(cfg) {
  const client = await makeClient(cfg);
  const calendars = await client.fetchCalendars();
  const writable = calendars.find((c) => !c.readOnly) || calendars[0];
  if (!writable) throw new Error('No calendars found on the server.');
  return { client, calendar: writable, count: calendars.length };
}

async function testConnection(cfg) {
  const { count } = await firstCalendar(cfg);
  return { ok: true, calendars: count };
}

async function pull(cfg) {
  const { client, calendar } = await firstCalendar(cfg);
  const objects = await client.fetchCalendarObjects({ calendar });
  const events = [];
  for (const o of objects) {
    if (!o.data) continue;
    for (const ev of parseVEvents(o.data)) events.push(ev);
  }
  return events;
}

async function push(cfg, ev) {
  const { client, calendar } = await firstCalendar(cfg);
  const { uid, ics } = buildIcs(ev);
  await client.createCalendarObject({
    calendar,
    filename: `${uid}.ics`,
    iCalString: ics,
  });
  return { ok: true, uid };
}

module.exports = { testConnection, pull, push };

// Today page (relay 0.10.0): the real relay as a child process, with stand-ins
// for Google Calendar and ClickUp. Made-up meetings and tasks only.
//   node test/today.test.js      must end with "0 failed"
'use strict';
const http = require('http');
const path = require('path');
const {spawn} = require('child_process');

const P = {stub: 18961};
const SECRET = 'relay-secret-test';
// Wed Dec 2 2026, 10:30 AM in Los Angeles.
const NOW = '2026-12-02T18:30:00.000Z';
const at = (day, hm) => {
  // Pacific time in December is UTC-8.
  const [h, m] = hm.split(':').map(Number);
  return new Date(Date.UTC(2026, 11, day, h + 8, m)).toISOString();
};
const dueAt = (day, month = 11) => String(Date.UTC(2026, month, day, 20, 0)); // noon Pacific

const state = {calFail: false, clickFail: false, clickSlow: 0, events: [], tasks: [], briefs: [], calls: {cal: [], tasks: []}};

function ev(id, title, day, from, to, extra = {}) {
  return {
    id, summary: title, status: 'confirmed',
    start: {dateTime: at(day, from)}, end: {dateTime: at(day, to)},
    attendees: [{email: 'me@example.test', self: true, responseStatus: 'accepted'}, {email: 'alex@customer.test', displayName: 'Alex', responseStatus: 'accepted'}],
    ...extra,
  };
}
let nextId = 1;
function task(name, {due = null, status = 'to do', type = 'open', created = 0} = {}) {
  return {id: `t${nextId++}`, name, status: {status, type}, due_date: due, date_created: String(created || 1700000000000 + nextId)};
}

const normalDay = () => {
  state.events = [
    ev('e1', 'Onboarding with Coral Cove Pools (made up)', 2, '9:00', '10:00'),
    ev('e2', 'Team sync', 2, '11:30', '12:00'),
    ev('e3', 'A very long meeting title that goes on and on and on past the limit', 2, '14:00', '15:00'),
    ev('e4', 'Tomorrow meeting', 3, '9:00', '10:00'),
    ev('e5', 'Yesterday meeting', 1, '9:00', '10:00'),
  ];
  state.briefs = [
    {id: 'b1', name: 'Onboarding with Coral Cove Pools (made up)', text_content: `event=e1\nstart=${at(2, '9:00')}\nCoral Cove Pools. 1-100 pools, moving from another app\nDemo with Sam Nov 17, showed. Verbal yes and a line that is much too long to fit\nThird line`},
  ];
};

const stub = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (code, o) => {
    res.writeHead(code, {'content-type': 'application/json'});
    res.end(JSON.stringify(o));
  };
  if (url.pathname === '/token') return json(200, {access_token: 'g1', expires_in: 3600});
  if (url.pathname.endsWith('/events')) {
    state.calls.cal.push(Object.fromEntries(url.searchParams));
    if (state.calFail) return json(500, {error: 'down'});
    const min = Date.parse(url.searchParams.get('timeMin'));
    const max = Date.parse(url.searchParams.get('timeMax'));
    const items = state.events.filter(e => Date.parse(e.end.dateTime) > min && Date.parse(e.start.dateTime) < max);
    return json(200, {items});
  }
  if (url.pathname === '/cu/list/BRIEFS/task') return json(200, {tasks: state.briefs});
  if (url.pathname === '/cu/list/TODO/task') {
    state.calls.tasks.push({statuses: url.searchParams.getAll('statuses[]'), page: url.searchParams.get('page'), closed: url.searchParams.get('include_closed'), auth: req.headers.authorization, method: req.method});
    const reply = () => {
      if (state.clickFail) return json(500, {err: 'down'});
      const page = Number(url.searchParams.get('page'));
      const slice = state.tasks.slice(page * 100, page * 100 + 100);
      return json(200, {tasks: slice, last_page: (page + 1) * 100 >= state.tasks.length});
    };
    return state.clickSlow ? setTimeout(reply, state.clickSlow) : reply();
  }
  json(404, {});
});

const logs = [];
let port = 18962;
function startRelay(extra = {}) {
  const p = port++;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      PATH: process.env.PATH, PORT: String(p), HOST: '127.0.0.1', RELAY_SECRET: SECRET,
      TIMEZONE: 'America/Los_Angeles', FAKE_NOW: NOW,
      GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REFRESH_TOKEN: 'r',
      GOOGLE_TOKEN_URL: `http://127.0.0.1:${P.stub}/token`, GOOGLE_API_BASE: `http://127.0.0.1:${P.stub}/cal`,
      CLICKUP_TOKEN: 'pk_test', CLICKUP_LIST_ID: 'TODO', CLICKUP_BRIEF_LIST_ID: 'BRIEFS',
      CLICKUP_API_BASE: `http://127.0.0.1:${P.stub}/cu`,
      ...extra,
    },
  });
  child.stdout.on('data', d => logs.push(String(d)));
  child.stderr.on('data', d => logs.push(String(d)));
  child.port = p;
  return child;
}

let passed = 0;
let failed = 0;
const check = (name, ok, detail) => {
  ok ? passed++ : failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : `  -> ${JSON.stringify(detail)}`}`);
};
async function req(p, pathname, secret = SECRET) {
  const res = await fetch(`http://127.0.0.1:${p}${pathname}`, {headers: {'x-relay-secret': secret}});
  return {status: res.status, json: await res.json().catch(() => null)};
}
const waitUp = async p => {
  for (let i = 0; i < 50; i++) {
    try {
      return await fetch(`http://127.0.0.1:${p}/health`);
    } catch (e) {
      await new Promise(r => setTimeout(r, 100));
    }
  }
  throw new Error('relay did not start');
};
// A fresh relay per scenario, so the 60-second cache never mixes them.
async function fresh(extra) {
  const child = startRelay(extra);
  await waitUp(child.port);
  children.push(child);
  return child.port;
}
const children = [];

(async () => {
  stub.listen(P.stub, '127.0.0.1');
  normalDay();
  state.tasks = [
    task('Coral Cove: no due date, older', {created: 1000}),
    task('Coral Cove: no due date, newer', {created: 2000}),
    task('Reef Pools: due Dec 20', {due: dueAt(20)}),
    task('Reef Pools: due Fri', {due: dueAt(4)}),
    task('Reef Pools: due today', {due: dueAt(2)}),
    task('Lagoon: overdue Nov 28', {due: dueAt(28, 10)}),
    task('Lagoon: overdue Nov 20', {due: dueAt(20, 10)}),
    task('In progress, not shown', {status: 'in progress'}),
    task('Closed, not shown', {status: 'complete', type: 'closed'}),
    task('A to-do whose name is far too long to fit on one line of the page'),
  ];

  let p = await fresh();
  let r = await req(p, '/health');
  check('health says the package version 0.10.0', r.json.version === '0.10.0' && require('../package.json').version === '0.10.0');
  r = await req(p, '/status');
  check('/status todayPage true', r.json.todayPage === true);
  check('/status still has today (date and timezone)', r.json.today && /^\d{4}-\d{2}-\d{2}$/.test(r.json.today.date) && r.json.today.tz === 'America/Los_Angeles');
  check('wrong relay secret 401', (await req(p, '/today', 'nope')).status === 401);

  // --- A normal day -------------------------------------------------------
  r = await req(p, '/today');
  const t = r.json;
  check('normal day 200', r.status === 200 && t.ok === true, r);
  check('dateLabel Wed, Dec 2', t.dateLabel === 'Wed, Dec 2', t.dateLabel);
  check('only today\'s 3 meetings', t.meetings.length === 3, t.meetings.map(m => m.time));
  check('meetings in order', t.meetings[0].time.startsWith('9:00') && t.meetings[1].time.startsWith('11:30'), t.meetings.map(m => m.time));
  check('time label', t.meetings[0].time === '9:00-10:00 AM', t.meetings[0].time);
  check('meeting already over is done', t.meetings[0].done === true && t.meetings[1].done === false);
  check('brief: 2 lines max', t.meetings[0].brief.length === 2, t.meetings[0].brief);
  check('brief lines cut to 56', t.meetings[0].brief.every(l => l.length <= 56) && t.meetings[0].brief[1].endsWith('…'), t.meetings[0].brief);
  check('meeting with no brief has empty brief', Array.isArray(t.meetings[1].brief) && t.meetings[1].brief.length === 0);
  check('title cut to 44', t.meetings[2].title.length <= 44 && t.meetings[2].title.endsWith('…'), t.meetings[2].title);
  check('todoTotal counts only "to do"', t.todoTotal === 8, t.todoTotal);
  const names = t.todos.map(x => x.name);
  check('order: overdue oldest first, today, later soonest, no date newest', JSON.stringify(names.slice(0, 7)) === JSON.stringify([
    'Lagoon: overdue Nov 20', 'Lagoon: overdue Nov 28', 'Reef Pools: due today', 'Reef Pools: due Fri', 'Reef Pools: due Dec 20',
    // no due date: newest first (created later = newer)
    'A to-do whose name is far too long to fit on on…', 'Coral Cove: no due date, newer',
  ]), names);
  const dues = Object.fromEntries(t.todos.map(x => [x.name, x.due]));
  check('due label overdue', dues['Lagoon: overdue Nov 28'] === 'overdue Nov 28', dues);
  check('due label today', dues['Reef Pools: due today'] === 'due today');
  check('due label weekday', dues['Reef Pools: due Fri'] === 'due Fri', dues['Reef Pools: due Fri']);
  check('due label far date', dues['Reef Pools: due Dec 20'] === 'due Dec 20');
  check('no due date has empty label', dues['Coral Cove: no due date, newer'] === '');
  check('todo names cut to 48', t.todos.every(x => x.name.length <= 48));
  check('no warnings', t.warnings.length === 0 && t.meetingsOk && t.todosOk, t.warnings);
  const call = state.calls.tasks[state.calls.tasks.length - 1];
  check('ClickUp asked for status "to do", open tasks, with the token', call.statuses.includes('to do') && call.closed === 'false' && call.auth === 'pk_test' && call.method === 'GET');
  check('calendar asked for the whole local day', state.calls.cal.some(c => c.timeMin === at(2, '0:00') && c.timeMax === at(3, '0:00')), state.calls.cal.slice(-2));
  check('nothing written to ClickUp or the calendar', state.calls.tasks.every(c => c.method === 'GET'));

  // --- Cache: a second call within 60 s does not ask again -----------------
  const before = state.calls.tasks.length;
  await req(p, '/today');
  check('cached for 60 seconds', state.calls.tasks.length === before);

  // --- ?date= -------------------------------------------------------------
  r = await req(p, '/today?date=2026-12-03');
  check('?date=2026-12-03 gives that day', r.json.dateLabel.endsWith('Dec 3') && r.json.meetings.length === 1 && r.json.meetings[0].done === false, r.json.meetings);
  check('?date shifts due labels', r.json.todos.find(x => x.name === 'Reef Pools: due today').due === 'overdue Dec 2');
  check('bad date 400', (await req(p, '/today?date=2026-02-30')).status === 400 && (await req(p, '/today?date=tomorrow')).status === 400);

  // --- More than 12 to-dos ------------------------------------------------
  const saved = state.tasks;
  state.tasks = Array.from({length: 130}, (_, i) => task(`Made-up task ${i}`));
  p = await fresh();
  r = await req(p, '/today');
  check('more than 12: at most 12 returned', r.json.todos.length === 12, r.json.todos.length);
  check('more than 12: todoTotal counts all (two ClickUp pages)', r.json.todoTotal === 130, r.json.todoTotal);
  state.tasks = saved;

  // --- No meetings --------------------------------------------------------
  const savedEvents = state.events;
  state.events = [];
  p = await fresh();
  r = await req(p, '/today');
  check('no meetings: empty list, no warning', r.json.meetings.length === 0 && r.json.warnings.length === 0 && r.json.meetingsOk === true);
  state.events = savedEvents;

  // --- Meeting that crosses midnight ----------------------------------------
  state.events = [ev('late', 'Late call', 2, '23:00', '23:59'), {...ev('cross', 'Night shift handover', 2, '23:30', '23:30'), end: {dateTime: at(3, '1:00')}}];
  p = await fresh();
  r = await req(p, '/today');
  const cross = r.json.meetings.find(m => m.title === 'Night shift handover');
  check('meeting crossing midnight is listed on its first day', Boolean(cross) && cross.time === '11:30 PM-1:00 AM', r.json.meetings);
  r = await req(p, '/today?date=2026-12-03');
  check('...and on the day it ends', r.json.meetings.some(m => m.title === 'Night shift handover'));
  state.events = savedEvents;

  // --- ClickUp failing ----------------------------------------------------
  state.clickFail = true;
  p = await fresh();
  r = await req(p, '/today');
  check('ClickUp down: 200 with meetings', r.status === 200 && r.json.meetings.length === 3);
  check('ClickUp down: one plain warning', JSON.stringify(r.json.warnings) === JSON.stringify(["Couldn't reach ClickUp."]) && r.json.todosOk === false && r.json.todoTotal === 0, r.json.warnings);
  const n = state.calls.tasks.length;
  state.clickFail = false;
  r = await req(p, '/today');
  check('a failed answer is not cached', state.calls.tasks.length > n && r.json.todosOk === true);

  // --- Calendar failing ---------------------------------------------------
  state.calFail = true;
  p = await fresh();
  r = await req(p, '/today');
  check('calendar down: 200 with to-dos', r.status === 200 && r.json.todos.length > 0 && r.json.meetings.length === 0);
  check('calendar down: one plain warning', JSON.stringify(r.json.warnings) === JSON.stringify(["Couldn't reach the calendar."]) && r.json.meetingsOk === false);

  // --- Both failing -------------------------------------------------------
  state.clickFail = true;
  p = await fresh();
  r = await req(p, '/today');
  check('both down: 200, both flags false, two warnings', r.status === 200 && !r.json.meetingsOk && !r.json.todosOk && r.json.warnings.length === 2, r.json);
  state.calFail = false;
  state.clickFail = false;

  // --- Slow ClickUp is cut off, meetings still come back ---------------------
  state.clickSlow = 19500;
  p = await fresh();
  const t0 = Date.now();
  r = await req(p, '/today');
  const took = Date.now() - t0;
  check('slow ClickUp: answer within 20 s with a warning', took < 20000 && r.json.meetings.length === 3 && r.json.warnings.includes("Couldn't reach ClickUp."), {took, w: r.json.warnings});
  state.clickSlow = 0;

  // --- No calendar connected (e.g. a relay with only ClickUp) ----------------
  p = await fresh({GOOGLE_REFRESH_TOKEN: ''});
  r = await req(p, '/today');
  check('no calendar connected: to-dos and a calendar warning', r.status === 200 && r.json.todos.length > 0 && r.json.meetingsOk === false);

  // --- Meeting Start is unchanged -------------------------------------------
  r = await req(p - 1, '/meeting/upcoming');
  check('/meeting/upcoming still works', r.status === 200 && Array.isArray(r.json.events) && r.json.today, r.json);

  const leaked = logs.join('').match(/Coral Cove|Lagoon|Reef Pools/g);
  check('no meeting or task names in the relay log', !leaked, leaked);

  console.log(`\n${passed} passed, ${failed} failed`);
  children.forEach(c => c.kill());
  stub.close();
  process.exit(failed ? 1 : 0);
})().catch(e => {
  console.error(e);
  children.forEach(c => c.kill());
  process.exit(1);
});

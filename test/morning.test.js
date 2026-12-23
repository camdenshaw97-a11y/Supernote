// Morning page (relay 0.11.0): the real relay as a child process, with a
// stand-in for ClickUp. Made-up customers only.
//   node test/morning.test.js      must end with "0 failed"
'use strict';
const http = require('http');
const path = require('path');
const {spawn} = require('child_process');

const STUB = 18981;
const SECRET = 'relay-secret-test';
// Mon Dec 21 2026, 7:30 AM in Los Angeles.
const NOW = '2026-12-21T15:30:00.000Z';

const state = {fail: false, tasks: [], calls: [], board: null, boardFail: false, boardKeys: [], loose: null};

const page = (date, body, extra = {}) => ({
  id: `m-${date}-${Math.random()}`,
  name: `Morning page ${date}`,
  date_updated: String(extra.updated || 1),
  markdown_description: body,
  ...extra,
});

const todayBody = [
  '- page=`morning`',
  '- date=`2026-12-21`',
  '- summary=2 onboardings today. 3 Nuvei apps waiting',
  '- [Plan for today]',
  '- Answer Coral Cove\'s 4 underwriting items before Dec 23',
  '- Call Reef Pools about the voided check',
  '- **[Onboardings today]**',
  '- 9:00 AM Lagoon Pools (Sam). Paid, hub link sent',
  '- [Nuvei applications]',
  '- Coral Cove: pended Dec 17. Needs prior processors, 6 months of statements',
  `- ${'A point that is much too long '.repeat(8)}`,
  '- [Empty section]',
].join('\n');

const stub = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (code, o) => {
    res.writeHead(code, {'content-type': 'application/json'});
    res.end(JSON.stringify(o));
  };
  if (url.pathname === '/board/api/v1/morning') {
    state.boardKeys.push(req.headers['x-tracker-key']);
    if (req.headers['x-tracker-key'] !== 'board-key') return json(401, {error: 'key'});
    if (state.boardFail) return json(500, {error: 'down'});
    return json(200, state.board || {generated_at: NOW, camden_todos: [], customers: []});
  }
  if (url.pathname === '/board/api/v1/loose-ends') {
    if (req.headers['x-tracker-key'] !== 'board-key') return json(401, {error: 'key'});
    if (state.boardFail) return json(500, {error: 'down'});
    return json(200, state.loose || {day: '2026-12-21', daily: [], weekly: []});
  }
  if (url.pathname === '/cu/list/BRIEFS/task') {
    state.calls.push({method: req.method, closed: url.searchParams.get('include_closed'), md: url.searchParams.get('include_markdown_description'), auth: req.headers.authorization});
    if (state.fail) return json(500, {err: 'down'});
    return json(200, {tasks: state.tasks});
  }
  json(404, {});
});

const logs = [];
const children = [];
let port = 18982;
function startRelay(extra = {}) {
  const p = port++;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      PATH: process.env.PATH, PORT: String(p), HOST: '127.0.0.1', RELAY_SECRET: SECRET,
      TIMEZONE: 'America/Los_Angeles', FAKE_NOW: NOW,
      CLICKUP_TOKEN: 'pk_test', CLICKUP_LIST_ID: 'TODO', CLICKUP_BRIEF_LIST_ID: 'BRIEFS',
      CLICKUP_API_BASE: `http://127.0.0.1:${STUB}/cu`,
      ...extra,
    },
  });
  child.stdout.on('data', d => logs.push(String(d)));
  child.stderr.on('data', d => logs.push(String(d)));
  child.port = p;
  children.push(child);
  return child;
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
async function fresh(extra) {
  const child = startRelay(extra);
  await waitUp(child.port);
  return child.port;
}
async function req(p, pathname, secret = SECRET) {
  const res = await fetch(`http://127.0.0.1:${p}${pathname}`, {headers: {'x-relay-secret': secret}});
  return {status: res.status, json: await res.json().catch(() => null)};
}

let passed = 0;
let failed = 0;
const check = (name, ok, detail) => {
  ok ? passed++ : failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : `  -> ${JSON.stringify(detail)}`}`);
};

(async () => {
  stub.listen(STUB, '127.0.0.1');
  state.tasks = [
    {id: 'b1', name: '2026-12-21 09:00 Onboarding', text_content: 'event=e1\nstart=2026-12-21T09:00:00-08:00\nA meeting brief'},
    page('2026-12-18', '- page=`morning`\n- date=`2026-12-18`\n- [Plan for today]\n- Friday plan', {updated: 5}),
    page('2026-12-21', todayBody, {updated: 10}),
  ];

  let p = await fresh();
  let r = await req(p, '/health');
  check('health version matches package.json', r.json.version === require('../package.json').version, r.json);
  r = await req(p, '/status');
  check('/status morningPage true', r.json.morningPage === true, r.json);
  check('wrong secret 401', (await req(p, '/morning', 'nope')).status === 401);

  r = await req(p, '/morning');
  const m = r.json;
  check('today 200 ok', r.status === 200 && m.ok === true, r);
  check('date and label', m.date === '2026-12-21' && m.dateLabel === 'Mon, Dec 21', m);
  check('not stale', m.stale === false);
  check('summary read', m.summary === '2 onboardings today. 3 Nuvei apps waiting', m.summary);
  check('sections in order, empty one dropped', JSON.stringify(m.sections.map(s => s.title)) === JSON.stringify(['Plan for today', 'Onboardings today', 'Nuvei applications']), m.sections.map(s => s.title));
  check('bold marks dropped from a heading', m.sections[1].title === 'Onboardings today');
  check('plan points', m.sections[0].points.length === 2 && m.sections[0].points[0].startsWith("Answer Coral Cove's"), m.sections[0].points);
  check('long point cut to 120', m.sections[2].points[1].length <= 120 && m.sections[2].points[1].endsWith('…'), m.sections[2].points[1]);
  check('meeting briefs are not taken for a morning page', !JSON.stringify(m).includes('A meeting brief'));
  const call = state.calls[state.calls.length - 1];
  check('ClickUp read only, open tasks, markdown asked for, token sent', call.method === 'GET' && call.closed === 'false' && call.md === 'true' && call.auth === 'pk_test', call);

  const before = state.calls.length;
  await req(p, '/morning');
  check('cached for 60 seconds', state.calls.length === before);

  r = await req(p, '/morning?date=2026-12-18');
  check('?date gives that day', r.json.ok && r.json.date === '2026-12-18' && r.json.stale === false && r.json.sections[0].points[0] === 'Friday plan', r.json);
  check('bad date 400', (await req(p, '/morning?date=2026-02-30')).status === 400);

  // Today's not written yet: Friday's comes back marked stale.
  state.tasks = state.tasks.filter(t => !t.name.endsWith('2026-12-21'));
  p = await fresh();
  r = await req(p, '/morning');
  check('not written yet: newest earlier page, stale', r.json.ok && r.json.date === '2026-12-18' && r.json.stale === true && r.json.dateLabel === 'Fri, Dec 18', r.json);

  // Nothing at all: 200 with notReady, so the tablet doesn't try the backup.
  state.tasks = [state.tasks[0]];
  p = await fresh();
  r = await req(p, '/morning');
  check('nothing written: 200, notReady, plain message', r.status === 200 && r.json.ok === false && r.json.notReady === true && /isn't ready yet/.test(r.json.error), r);

  // Two pages for one day: the one changed last wins.
  state.tasks = [
    page('2026-12-21', '- page=morning\n- date=2026-12-21\n- [Plan for today]\n- old', {updated: 1}),
    page('2026-12-21', '- page=morning\n- date=2026-12-21\n- [Plan for today]\n- new', {updated: 9}),
  ];
  p = await fresh();
  r = await req(p, '/morning');
  check('two pages for a day: newest wins', r.json.sections[0].points[0] === 'new', r.json);

  // Plain text (no markdown description) also works.
  state.tasks = [{id: 'x', name: 'Morning page', date_updated: '1', text_content: 'page: morning\ndate: 2026-12-21\n[Waiting on customers]\nReef Pools: voided check'}];
  p = await fresh();
  r = await req(p, '/morning');
  check('plain text description works', r.json.ok && r.json.sections[0].title === 'Waiting on customers', r.json);

  // ClickUp down: plain error, not a crash.
  state.fail = true;
  p = await fresh();
  r = await req(p, '/morning');
  check('ClickUp down: 502 with a plain message', r.status === 502 && /Couldn't reach ClickUp/.test(r.json.error), r);
  state.fail = false;

  // Board items (relay 0.12.0): their own section before the waiting-on-others part.
  state.tasks = [page('2026-12-21', [
    '- page=`morning`', '- date=`2026-12-21`', '- summary=s',
    '- [Plan for today]', '- Approve the welcome email for Reef Pools',
    '- [To-dos due]', '- Call Shell Bay (today)',
    '- [Nuvei: waiting on us]', '- Coral Cove: statements',
  ].join('\n'))];
  const boardEnv = {TRACKER_URL: `http://127.0.0.1:${STUB}/board/`, TRACKER_KEY: 'board-key'};
  state.board = {generated_at: NOW, customers: [{company: 'Reef Pools'}], camden_todos: [
    'Approve the welcome email for Reef Pools',
    'Paste the onboarding form link for Kelp Co',
    '  Paste   the onboarding form link for Kelp Co ',
    ...Array.from({length: 14}, (_, i) => `Board item ${i + 1}`),
  ]};
  p = await fresh(boardEnv);
  r = await req(p, '/morning');
  const titles = r.json.sections.map(x => x.title);
  check('board section after the items on Camden, before Nuvei', JSON.stringify(titles) === JSON.stringify(['Plan for today', 'To-dos due', 'On you (board)', 'Nuvei: waiting on us']), titles);
  const boardPoints = (r.json.sections.find(x => x.title === 'On you (board)') || {points: []}).points;
  check('board: item already on the page and repeats skipped', boardPoints[0] === 'Paste the onboarding form link for Kelp Co' && !boardPoints.some(x => /welcome email/.test(x)) && boardPoints.filter(x => /Kelp/.test(x)).length === 1, boardPoints);
  check('board: at most 12 points, the rest counted', boardPoints.length === 12 && boardPoints[11] === '+4 more on the board', boardPoints);
  check('board: key sent', state.boardKeys[state.boardKeys.length - 1] === 'board-key');
  check('board: state ok', r.json.board === 'ok', r.json.board);

  state.board = {camden_todos: ['Only board item']};
  state.tasks = [page('2026-12-21', '- page=`morning`\n- date=`2026-12-21`\n- [Plan for today]\n- One')];
  p = await fresh(boardEnv);
  r = await req(p, '/morning');
  check('board: no waiting-on-others section, goes last', JSON.stringify(r.json.sections.map(x => x.title)) === JSON.stringify(['Plan for today', 'On you (board)']), r.json.sections);

  // The page itself can turn the board list off (the short page counts that work in one line).
  const callsBefore = state.boardKeys.length;
  state.tasks = [page('2026-12-21', '- page=`morning`\n- date=`2026-12-21`\n- summary=Short day\n- board=`off`\n- [Must do today]\n- One\n- [Everything else]\n- On the board: 3 waiting on customers')];
  p = await fresh(boardEnv);
  r = await req(p, '/morning');
  check('board=off on the page: no board section, board not asked', r.json.ok && r.json.board === 'off' && state.boardKeys.length === callsBefore && JSON.stringify(r.json.sections.map(x => x.title)) === JSON.stringify(['Must do today', 'Everything else']), r.json);
  check('board=off line is not shown as a point or the summary', r.json.summary === 'Short day' && !JSON.stringify(r.json.sections).includes('board='), r.json);
  state.tasks = [page('2026-12-21', '- page=`morning`\n- date=`2026-12-21`\n- [Plan for today]\n- One')];

  state.boardFail = true;
  p = await fresh(boardEnv);
  r = await req(p, '/morning');
  check('board down: page still served, no board section', r.json.ok && r.json.board === 'unreachable' && !r.json.sections.some(x => x.title === 'On you (board)'), r.json);
  state.boardFail = false;

  p = await fresh({TRACKER_URL: `http://127.0.0.1:${STUB}/board`, TRACKER_KEY: 'wrong'});
  r = await req(p, '/morning');
  check('board wrong key: page still served', r.json.ok && r.json.board === 'unreachable', r.json);

  p = await fresh();
  r = await req(p, '/morning');
  check('board not set up (Render): off', r.json.ok && r.json.board === 'off' && r.json.sections.length === 1, r.json);

  // Loose ends pages (relay 0.13.0).
  const sec = (title, points) => ({title, points});
  state.loose = {day: '2026-12-21', pages: {
    evening: {title: 'Loose ends', summary: '2 slipped · 1 waiting on your reply', clear: false, sections: [
      sec('Slipped (past due)', ['Send the W-9 (Ana)', 'Renew domain']), sec('Waiting on your reply', ['Jake (WhatsApp, 1h)']), sec('Empty', []),
      sec('Also', ['25 on you on the board · 3 new today'])]},
    weekly: {title: 'Weekly review', summary: 'Nothing went quiet this week.', clear: true, sections: []},
  }};
  p = await fresh(boardEnv);
  r = await req(p, '/evening');
  check('/evening: morning shape, title, date label', r.status === 200 && r.json.ok && r.json.page === 'evening' && r.json.title === 'Loose ends' && r.json.dateLabel === 'Mon, Dec 21' && r.json.stale === false, r.json);
  check('/evening: sections in board order, empty dropped', JSON.stringify(r.json.sections.map(x => x.title)) === JSON.stringify(['Slipped (past due)', 'Waiting on your reply', 'Also']), r.json.sections);
  check('/evening: summary', r.json.summary === '2 slipped · 1 waiting on your reply', r.json.summary);
  r = await req(p, '/weekly');
  check('/weekly: all clear page', r.json.ok && r.json.clear === true && r.json.sections.length === 0 && r.json.title === 'Weekly review', r.json);
  check('/status loosePages true on the Pi', (await req(p, '/status')).json.loosePages === true);
  check('/evening needs the secret', (await req(p, '/evening', 'nope')).status === 401);
  state.loose = {day: '2026-12-21', daily: []};
  p = await fresh(boardEnv);
  r = await req(p, '/evening');
  check('/evening: old board says so', r.json.ok === false && r.json.notReady && /0\.8\.2/.test(r.json.error), r.json);
  state.boardFail = true;
  p = await fresh(boardEnv);
  r = await req(p, '/weekly');
  check('/weekly: board down, 200 notReady', r.status === 200 && r.json.ok === false && r.json.notReady === true, r);
  state.boardFail = false;
  p = await fresh();
  r = await req(p, '/evening');
  check('/evening on Render: notReady, Pi only', r.json.ok === false && /only works on the Pi/.test(r.json.error), r.json);
  check('/status loosePages false on Render', (await req(p, '/status')).json.loosePages === false);

  // Not set up.
  p = await fresh({CLICKUP_BRIEF_LIST_ID: ''});
  r = await req(p, '/morning');
  check('no briefs list: 503', r.status === 503, r);
  check('/status morningPage false', (await req(p, '/status')).json.morningPage === false);

  console.log(`\n${passed} passed, ${failed} failed`);
  for (const c of children) c.kill();
  stub.close();
  if (failed) {
    console.log(logs.join('').slice(-2000));
  }
  process.exit(failed ? 1 : 0);
})().catch(e => {
  console.error(e);
  for (const c of children) c.kill();
  process.exit(1);
});

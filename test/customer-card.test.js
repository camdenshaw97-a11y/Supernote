// Customer card (relay 0.7.0): the real relay as a child process, with stand-ins
// for the customer-lookup service, Claude and Google Calendar. Made-up data only.
//   node test/customer-card.test.js      must end with "0 failed"
'use strict';
const http = require('http');
const path = require('path');
const {spawn} = require('child_process');

const P = {stub: 18931, relay: 18932, render: 18933};
const SECRET = 'relay-secret-test';
const LOOKUP_KEY = 'lookup-key-test';
const state = {lookups: [], claude: [], lookupSlow: 0, lookupStatus: 200, claudeFail: false, readReply: 'Blue Lagoon Pools', empty: false};

const lookupAnswer = () =>
  state.empty
    ? {ok: true, highlevel: {status: 'ok', contacts: []}, podium: {status: 'ok', conversations: []}, whatsapp: {status: 'ok', chats: []}, notes: {status: 'ok', notes: []}}
    : {
        ok: true,
        highlevel: {status: 'ok', contacts: [{id: 'hl1', name: 'Dana Whitfield', company: 'Blue Lagoon Pools', email: 'dana@bluelagoon.test', phone: '+16195550142', pools: '140',
          appointments: [{date: '2026-11-20 10:00', calendar: 'Triton Demo (Gianluca)', status: 'showed'}], notes: []}]},
        podium: {status: 'ok', conversations: [{uid: 'u1', customer: 'Dana Whitfield', lastActivity: '2026-12-06 09:12', channel: 'phone +16195550142', status: 'open'}]},
        whatsapp: {status: 'ok', chats: [], mentions: {count: 7, chats: 2, newest: [{at: '2026-12-04 10:00', chat: 'Triton Sales', from: 'Gianluca', text: 'Blue Lagoon wants the demo again, call +1 619 555 0142'}]}},
        notes: {status: 'ok', notes: [{id: 'n1', date: '2026-12-03', kind: 'meeting', title: 'Demo with Blue Lagoon', snippet: 'routing'}]},
      };

const stub = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    const json = (code, o) => {
      res.writeHead(code, {'content-type': 'application/json'});
      res.end(JSON.stringify(o));
    };
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/card') {
      state.lookups.push({key: req.headers['x-lookup-key'], body: JSON.parse(body)});
      if (req.headers['x-lookup-key'] !== LOOKUP_KEY) return json(401, {ok: false});
      const reply = () => (state.lookupStatus === 200 ? json(200, lookupAnswer()) : json(state.lookupStatus, {ok: false, error: 'Give at least three letters or digits to look for.'}));
      return state.lookupSlow ? setTimeout(reply, state.lookupSlow) : reply();
    }
    if (url.pathname === '/v1/messages') {
      const b = JSON.parse(body);
      state.claude.push(b);
      if (state.claudeFail) return json(529, {error: 'overloaded'});
      const hasImage = JSON.stringify(b.messages).includes('"type":"image"');
      const text = hasImage
        ? JSON.stringify({query: state.readReply})
        : JSON.stringify({title: 'Blue Lagoon Pools', stage: 'Demo showed', subtitle: 'Dana Whitfield, demo Nov 20 (Gianluca)', sections: {business: '140 pools', goals: '', status: 'Demo showed Nov 20', latest: 'Dec 6: asked for a call at +1 619 555 0142 or dana@bluelagoon.test', open: 'Send pricing', podium: 'old key, ignored'}, extra: 'ignored'});
      return json(200, {content: [{type: 'text', text}]});
    }
    if (url.pathname === '/token') return json(200, {access_token: 'g1', expires_in: 3600});
    if (url.pathname.endsWith('/events')) {
      const now = Date.now();
      return json(200, {items: [{
        id: 'ev1', summary: 'Triton demo with Blue Lagoon', status: 'confirmed',
        start: {dateTime: new Date(now + 3600000).toISOString()}, end: {dateTime: new Date(now + 5400000).toISOString()},
        attendees: [
          {email: 'camden@splash.app', self: true, responseStatus: 'accepted'},
          {email: 'gianluca@triton.co', responseStatus: 'accepted'},
          {email: 'Dana@BlueLagoon.test', displayName: 'Dana', responseStatus: 'needsAction'},
          {email: 'room-1@resource.calendar.google.com', resource: true},
        ],
      }]});
    }
    json(404, {});
  });
});

const logs = [];
function startRelay(port, extra) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      PATH: process.env.PATH, PORT: String(port), HOST: '127.0.0.1', RELAY_SECRET: SECRET,
      ANTHROPIC_API_KEY: 'test', ANTHROPIC_BASE_URL: `http://127.0.0.1:${P.stub}`,
      GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REFRESH_TOKEN: 'r',
      GOOGLE_TOKEN_URL: `http://127.0.0.1:${P.stub}/token`, GOOGLE_API_BASE: `http://127.0.0.1:${P.stub}/cal`,
      ...extra,
    },
  });
  child.stdout.on('data', d => logs.push(String(d)));
  child.stderr.on('data', d => logs.push(String(d)));
  return child;
}

let passed = 0;
let failed = 0;
const check = (name, ok) => {
  ok ? passed++ : failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}`);
};
async function req(port, method, p, body, secret = SECRET) {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {method, headers: {'content-type': 'application/json', 'x-relay-secret': secret}, body: body ? JSON.stringify(body) : undefined});
  return {status: res.status, json: await res.json().catch(() => null)};
}
const card = (port, body) => req(port, 'POST', '/customer/card', body);
const waitUp = async port => {
  for (let i = 0; i < 50; i++) {
    try {
      return await fetch(`http://127.0.0.1:${port}/health`);
    } catch (e) {
      await new Promise(r => setTimeout(r, 100));
    }
  }
  throw new Error('relay did not start');
};

(async () => {
  stub.listen(P.stub, '127.0.0.1');
  const pi = startRelay(P.relay, {LOOKUP_URL: `http://127.0.0.1:${P.stub}`, LOOKUP_KEY});
  const render = startRelay(P.render, {});
  await Promise.all([waitUp(P.relay), waitUp(P.render)]);

  let r = await req(P.relay, 'GET', '/health');
  check('health says the package version', r.json.version === require('../package.json').version);
  r = await req(P.relay, 'GET', '/status');
  check('/status customerCard true on the Pi', r.json.customerCard === true);
  r = await req(P.render, 'GET', '/status');
  check('/status customerCard false without LOOKUP_URL', r.json.customerCard === false);
  check('wrong relay secret 401', (await req(P.relay, 'POST', '/customer/card', {query: 'x'}, 'nope')).status === 401);
  r = await card(P.render, {query: 'Blue Lagoon'});
  check('Render: 503 with the Pi message', r.status === 503 && /needs the Pi/.test(r.json.error));

  // Query request
  state.lookups = [];
  state.claude = [];
  r = await card(P.relay, {requestId: 'q1', query: 'Blue Lagoon'});
  check('query: 200 with title and lines', r.status === 200 && r.json.title === 'Blue Lagoon Pools' && r.json.lines.length > 0 && r.json.lines.length <= 12);
  check('query: lookup called with its key and the query', state.lookups.length === 1 && state.lookups[0].key === LOOKUP_KEY && state.lookups[0].body.query === 'Blue Lagoon');
  check('query: one Claude call (card only)', state.claude.length === 1);
  check('query: no phone or email on the card', !JSON.stringify(r.json.lines).match(/619|bluelagoon\.test|@/));
  check('query: lines at most 60 characters', r.json.lines.every(l => l.length <= 60));
  const sent = JSON.stringify(state.claude[state.claude.length - 1]);
  check('query: WhatsApp mentions reach the card writer', sent.includes('mentionCount') && sent.includes('Triton Sales'));
  check('query: stage and subtitle', r.json.stage === 'Demo showed' && /Dana Whitfield/.test(r.json.subtitle));
  check('query: sections in order, empty ones dropped', JSON.stringify(r.json.sections.map(x => x.label)) === JSON.stringify(['Business', 'Status', 'Latest', 'Open']));
  check('query: no phone or email in sections', !JSON.stringify(r.json.sections).match(/619|bluelagoon\.test|@/));
  check('query: Claude never saw phone numbers or emails', !JSON.stringify(state.claude[0]).match(/6195550142|dana@bluelagoon/));
  check('query: source statuses reported', r.json.sources.whatsapp === 'ok' && r.json.sources.notes === 'ok' && r.json.sources.highlevel === 'ok');

  // Cache
  state.lookups = [];
  r = await card(P.relay, {requestId: 'q1', query: 'Blue Lagoon'});
  check('same requestId: cached answer, no second lookup', r.json.repeat === true && state.lookups.length === 0);

  // Picture-only request
  state.lookups = [];
  state.claude = [];
  r = await card(P.relay, {requestId: 'p1', imageBase64: 'iVBORw0KGgo=', deviceText: 'Blue Lagon'});
  check('picture: read then looked up', r.status === 200 && state.lookups[0].body.query === 'Blue Lagoon Pools' && state.claude.length === 2);
  check('picture: device text passed as a hint', JSON.stringify(state.claude[0]).includes('Blue Lagon'));
  state.readReply = '';
  r = await card(P.relay, {requestId: 'p2', imageBase64: 'iVBORw0KGgo=', deviceText: ''});
  check('picture: unreadable gives 422', r.status === 422 && /Couldn't read a name/.test(r.json.error));
  state.readReply = 'Blue Lagoon Pools';

  // Emails from a meeting
  r = await req(P.relay, 'GET', '/meeting/upcoming');
  const ev = r.json.events && r.json.events[0];
  check('meeting/upcoming: external emails only', ev && JSON.stringify(ev.emails) === JSON.stringify(['dana@bluelagoon.test']));
  state.lookups = [];
  r = await card(P.relay, {requestId: 'm1', query: ev.title, emails: ev.emails});
  check('meeting card: emails passed to the lookup', r.status === 200 && JSON.stringify(state.lookups[0].body.emails) === '["dana@bluelagoon.test"]');

  // Nothing found
  state.empty = true;
  state.claude = [];
  r = await card(P.relay, {requestId: 'e1', query: 'Nobody Atall'});
  check('nothing found: still a card, no Claude call', r.status === 200 && /Nothing found for Nobody Atall/.test(r.json.lines[0]) && state.claude.length === 0);
  state.empty = false;

  // Claude down: plain card
  state.claudeFail = true;
  r = await card(P.relay, {requestId: 'c1', query: 'Blue Lagoon'});
  check('Claude down: plain card without phone or email', r.status === 200 && r.json.written === 'plain' && !JSON.stringify(r.json).match(/619|@/));
  check('Claude down: plain card has sections', Array.isArray(r.json.sections) && r.json.sections.some(x => x.label === 'Latest'));
  state.claudeFail = false;

  // Lookup refuses the query
  state.lookupStatus = 400;
  r = await card(P.relay, {requestId: 'b1', query: 'Bl'});
  check('lookup 400 passed on', r.status === 400);
  state.lookupStatus = 200;

  // Lookup timeout (relay waits 30 s; the stand-in waits 31 s)
  state.lookupSlow = 31000;
  const t0 = Date.now();
  r = await card(P.relay, {requestId: 't1', query: 'Blue Lagoon'});
  check(`lookup timeout: 504 "didn't answer" (${Date.now() - t0} ms)`, r.status === 504 && /didn't answer in time/.test(r.json.error));
  state.lookupSlow = 0;

  check('no customer data in the relay log', !/whitfield|blue lagoon|bluelagoon|6195550142/i.test(logs.join('')));

  pi.kill();
  render.kill();
  stub.close();
  stub.closeAllConnections();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => {
  console.error(e);
  process.exit(1);
});

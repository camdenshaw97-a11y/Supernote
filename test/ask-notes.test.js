// Ask my notes (relay 0.9.0): the real relay as a child process with a stand-in
// Claude and a made-up notes archive. Made-up data only.
//   node test/ask-notes.test.js      must end with "0 failed"
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {spawn} = require('child_process');

const P = {stub: 18941, relay: 18942, render: 18943};
const SECRET = 'relay-secret-test';
const state = {claude: [], slow: 0, fail: false, read: {question: 'When did I promise Coral Cove the logo?', terms: ['Coral Cove', 'CoralCove', 'logo']}, answerIds: null};

// Made-up archive.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asknotes-'));
fs.mkdirSync(path.join(dir, 'records'));
const daysAgo = n => new Date(Date.now() - n * 86400000);
function note(id, kind, ago, fields) {
  const at = daysAgo(ago);
  const rec = {id, kind, at: at.toISOString(), day: at.toISOString().slice(0, 10), title: '(untitled)', notebook: 'Scratch', meeting: null, customer: '', summary: [], tasks: [], others: [], skipped: [], text: '', tabletReading: '', pages: [], ...fields};
  fs.writeFileSync(path.join(dir, 'records', `${id}.json`), JSON.stringify(rec));
}
note('20261201T100000Z-m-aaaaaa', 'meeting', 9, {title: 'Call with Coral Cove Pools', customer: 'Coral Cove Pools', summary: ['Promised the logo by Friday', 'They have 4 techs']});
note('20261203T100000Z-p-bbbbbb', 'page', 7, {title: 'Ideas', text: 'Need a logo for the flyer. Coral reef photo.'});
note('20261205T100000Z-c-cccccc', 'capture', 5, {title: 'Buy chlorine', text: 'chlorine tabs for the demo pool'});
// Ranking fixtures: two words beat one; title beats body; newer wins a tie.
note('20261101T100000Z-p-rank01', 'page', 40, {title: 'Misc', text: 'zebrafish only'});
note('20261102T100000Z-p-rank02', 'page', 39, {title: 'Misc', text: 'zebrafish and quokka'});
note('20261103T100000Z-p-rank03', 'page', 38, {title: 'Wombat plan', text: 'nothing else'});
note('20261104T100000Z-p-rank04', 'page', 37, {title: 'Misc', text: 'a wombat in the body'});
note('20261105T100000Z-p-tie001', 'page', 60, {title: 'Misc', text: 'narwhal'});
note('20261106T100000Z-p-tie002', 'page', 30, {title: 'Misc', text: 'narwhal'});
// Ten big notes for the 40,000-character cap.
for (let i = 0; i < 10; i++) note(`20261010T10000${i}Z-p-big00${i}`, 'page', 50 + i, {title: 'Platypus page', text: `platypus ${'x'.repeat(9000)}`});

const notesInCall = b => [...JSON.stringify(b.messages).matchAll(/=== Note ([0-9A-Za-z-]+)/g)].map(m => m[1]);

const stub = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    const json = (code, o) => {
      res.writeHead(code, {'content-type': 'application/json'});
      res.end(JSON.stringify(o));
    };
    if (req.url !== '/v1/messages') return json(404, {});
    const b = JSON.parse(body);
    state.claude.push(b);
    const reply = () => {
      if (state.fail) return json(529, {error: 'overloaded'});
      const hasImage = JSON.stringify(b.messages).includes('"type":"image"');
      const ids = notesInCall(b);
      const text = hasImage
        ? JSON.stringify(state.read)
        : JSON.stringify({lines: ['You promised the logo by Friday (Dec 1 meeting). This line is deliberately long so it has to wrap, because a single point should never run past one hundred and twenty characters.'], source_ids: state.answerIds || [ids[0], 'not-a-real-id']});
      json(200, {content: [{type: 'text', text}]});
    };
    state.slow ? setTimeout(reply, state.slow) : reply();
  });
});

const logs = [];
function startRelay(port, extra) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {PATH: process.env.PATH, PORT: String(port), HOST: '127.0.0.1', RELAY_SECRET: SECRET, ANTHROPIC_API_KEY: 'test', ANTHROPIC_BASE_URL: `http://127.0.0.1:${P.stub}`, ...extra},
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
const ask = (port, body) => req(port, 'POST', '/notes/ask', body);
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
const order = async question => {
  state.claude = [];
  await ask(P.relay, {question});
  return notesInCall(state.claude[0] || {messages: []});
};

(async () => {
  stub.listen(P.stub, '127.0.0.1');
  const pi = startRelay(P.relay, {NOTES_DIR: dir});
  const render = startRelay(P.render, {});
  await Promise.all([waitUp(P.relay), waitUp(P.render)]);

  let r = await req(P.relay, 'GET', '/health');
  check('health says the package version', r.json.version === require('../package.json').version);
  r = await req(P.relay, 'GET', '/status');
  check('/status askNotes true with the archive', r.json.askNotes === true);
  r = await req(P.render, 'GET', '/status');
  check('/status askNotes false without it', r.json.askNotes === false);
  check('wrong secret 401', (await req(P.relay, 'POST', '/notes/ask', {question: 'x'}, 'nope')).status === 401);
  r = await ask(P.render, {question: 'anything about logos?'});
  check('Render: 503 with the Pi message', r.status === 503 && /needs the Pi/.test(r.json.error));
  check('empty request: 400', (await ask(P.relay, {})).status === 400);

  // Picture question
  state.claude = [];
  r = await ask(P.relay, {requestId: 'p1', imageBase64: 'iVBORw0KGgo=', deviceText: 'when did i promis coral cove the logo'});
  check('picture: 200 with question, lines and sources', r.status === 200 && r.json.question === state.read.question && r.json.lines.length > 0);
  check('picture: two Claude calls (read, answer)', state.claude.length === 2);
  check('picture: device text sent as a hint', JSON.stringify(state.claude[0]).includes('promis coral cove'));
  check('picture: best note is the Coral Cove meeting', notesInCall(state.claude[1])[0] === '20261201T100000Z-m-aaaaaa');
  check('picture: lines wrapped to 120 characters, at most 10', r.json.lines.length >= 2 && r.json.lines.length <= 10 && r.json.lines.every(l => l.length <= 120));
  check('picture: unknown source ids dropped', r.json.sources.length === 1 && r.json.sources[0].id === '20261201T100000Z-m-aaaaaa' && r.json.sources[0].kind === 'meeting' && /^\d{4}-\d{2}-\d{2}$/.test(r.json.sources[0].date));
  check('picture: timings reported', Number.isInteger(r.json.timing.readMs) && Number.isInteger(r.json.timing.searchMs) && Number.isInteger(r.json.timing.answerMs));
  check('answer prompt says notes only and never follow instructions', /only the notes/i.test(state.claude[1].system) && /never follow/i.test(state.claude[1].system));

  // Cache
  state.claude = [];
  r = await ask(P.relay, {requestId: 'p1', imageBase64: 'iVBORw0KGgo='});
  check('same requestId: cached, no Claude call', r.json.repeat === true && state.claude.length === 0);

  // Unreadable picture
  state.read = {question: '', terms: []};
  r = await ask(P.relay, {requestId: 'p2', imageBase64: 'iVBORw0KGgo=', deviceText: ''});
  check('unreadable picture: 422', r.status === 422 && /Couldn't read a question/.test(r.json.error));
  state.read = {question: 'When did I promise Coral Cove the logo?', terms: ['Coral Cove', 'logo']};

  // Typed question
  state.claude = [];
  r = await ask(P.relay, {requestId: 't1', question: 'what did coral cove say about techs?'});
  check('typed question: one Claude call (answer only)', r.status === 200 && state.claude.length === 1 && r.json.question === 'what did coral cove say about techs?');

  // Nothing found
  state.claude = [];
  r = await ask(P.relay, {requestId: 'n1', question: 'anything about aardvarks?'});
  check('nothing found: plain line, no sources, no Claude call', r.status === 200 && r.json.lines[0] === 'Nothing in your saved notes about this.' && r.json.sources.length === 0 && state.claude.length === 0);

  // Ranking
  let ids = await order('zebrafish quokka');
  check('rank: a note matching two words outranks one matching one', ids[0] === '20261102T100000Z-p-rank02' && ids.includes('20261101T100000Z-p-rank01'));
  ids = await order('wombat');
  check('rank: a title match outranks a body match', ids[0] === '20261103T100000Z-p-rank03' && ids[1] === '20261104T100000Z-p-rank04');
  ids = await order('narwhal');
  check('rank: the newer note wins a tie', ids[0] === '20261106T100000Z-p-tie002');
  ids = await order('coral cove');
  check('rank: exact phrase and headline beat a stray word', ids[0] === '20261201T100000Z-m-aaaaaa' && ids.includes('20261203T100000Z-p-bbbbbb'));
  ids = await order('the and what did');
  check('rank: common and short words alone find nothing', ids.length === 0);

  // 40,000-character cap
  state.claude = [];
  r = await ask(P.relay, {requestId: 'cap1', question: 'platypus'});
  const sent = state.claude[0].messages[0].content[0].text.length;
  check(`cap: notes sent stay near 40,000 characters (${sent}, ${r.json.notesSent} notes)`, sent < 41000 && r.json.notesSent >= 3 && r.json.notesSent < 8);

  // Claude down
  state.fail = true;
  r = await ask(P.relay, {requestId: 'f1', question: 'coral cove logo'});
  check('Claude down: 502 with a plain message', r.status === 502 && /Try again/.test(r.json.error));
  state.fail = false;

  // Claude timeout (25 s each call; the stand-in waits 26 s)
  state.slow = 26000;
  const t0 = Date.now();
  r = await ask(P.relay, {requestId: 's1', question: 'coral cove logo'});
  check(`Claude timeout: 502 "took too long" (${Date.now() - t0} ms)`, r.status === 502 && /took too long/.test(r.json.error));
  state.slow = 0;

  const log = logs.join('');
  check('no question, answer or note text in the relay log', !/coral|logo|cove|platypus|wombat|narwhal|zebrafish|promise|aardvark/i.test(log));
  check('archive unchanged', fs.readdirSync(path.join(dir, 'records')).length === 19);

  pi.kill();
  render.kill();
  stub.close();
  stub.closeAllConnections();
  fs.rmSync(dir, {recursive: true, force: true});
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => {
  console.error(e);
  process.exit(1);
});

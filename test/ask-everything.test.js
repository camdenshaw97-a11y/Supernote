// Ask everything (relay 0.9.1): /notes/ask answered by Claude Code. A stand-in
// "claude" command records what it was given and replies like Claude Code's
// --output-format json. Made-up data only.
//   node test/ask-everything.test.js      must end with "0 failed"
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const {spawn} = require('child_process');

const PORT = 18952;
const SECRET = 'relay-secret-test';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'askall-'));
const work = path.join(tmp, 'work');
fs.mkdirSync(work);
const record = path.join(tmp, 'calls.jsonl');
const mode = path.join(tmp, 'mode');
const fake = path.join(tmp, 'claude');
fs.writeFileSync(fake, `#!${process.execPath}
const fs = require('fs');
let prompt = '';
process.stdin.on('data', d => (prompt += d));
process.stdin.on('end', () => {
  const m = fs.readFileSync(${JSON.stringify(mode)}, 'utf8').trim();
  fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({args: process.argv.slice(2), env: process.env, cwd: process.cwd(), files: fs.readdirSync('.'), prompt}) + '\\n');
  const out = o => process.stdout.write(JSON.stringify(o) + '\\n');
  const answer = {question: 'What did I promise Coral Cove?', lines: ['You promised the logo by Friday (Granola, Dec 3 call).', 'x'.repeat(130)], sources: [{source: 'Granola', date: '2026-12-03', title: 'Coral Cove onboarding'}, {source: 'Podium', date: 'bad', title: 'Text'}, {}, {source: 'Gmail', date: '2026-12-01', title: 'a'}, {source: 'WhatsApp', date: '2026-12-02', title: 'b'}]};
  if (m === 'slow') return setTimeout(() => out({type: 'result', subtype: 'success', result: JSON.stringify(answer)}), 60000);
  if (m === 'wait') return setTimeout(() => out({type: 'result', subtype: 'success', is_error: false, num_turns: 4, result: 'Here you go: ' + JSON.stringify(answer)}), 1500);
  if (m === 'garbage') return process.stdout.write('not json');
  if (m === 'error') return out({type: 'result', subtype: 'error_max_turns', is_error: true});
  if (m === 'blank') return out({type: 'result', subtype: 'success', result: JSON.stringify({question: '', lines: [], sources: []})});
  out({type: 'result', subtype: 'success', is_error: false, num_turns: 4, result: 'Here you go: ' + JSON.stringify(answer)});
});
`);
fs.chmodSync(fake, 0o755);
const setMode = m => fs.writeFileSync(mode, m);
const calls = () => (fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);

const logs = [];
const relay = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: {
    PATH: process.env.PATH, PORT: String(PORT), HOST: '127.0.0.1', RELAY_SECRET: SECRET,
    ANTHROPIC_API_KEY: 'sk-ant-must-not-leak', NOTES_DIR: path.join(tmp, 'notes'), OWNER_NAME: 'Camden',
    ASK_CLAUDE_BIN: fake, ASK_ALLOWED_TOOLS: 'mcp__claude_ai_Granola__search_meetings, mcp__claude_ai_Podium__read_conversation',
    ASK_CLAUDE_CONFIG_DIR: path.join(tmp, 'cfg'), ASK_WORK_DIR: work, ASK_CLAUDE_TIMEOUT_MS: '4000',
  },
});
relay.stdout.on('data', d => logs.push(String(d)));
relay.stderr.on('data', d => logs.push(String(d)));

let passed = 0;
let failed = 0;
const check = (name, ok) => {
  ok ? passed++ : failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}`);
};
async function req(method, p, body) {
  const res = await fetch(`http://127.0.0.1:${PORT}${p}`, {method, headers: {'content-type': 'application/json', 'x-relay-secret': SECRET}, body: body ? JSON.stringify(body) : undefined});
  return {status: res.status, json: await res.json().catch(() => null)};
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(id) {
  for (let i = 0; i < 100; i++) {
    const r = await req('GET', `/notes/ask/status?id=${id}`);
    if (!(r.status === 200 && r.json.pending)) return r;
    await sleep(100);
  }
  return null;
}

(async () => {
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`http://127.0.0.1:${PORT}/health`);
      break;
    } catch (e) {
      await sleep(100);
    }
  }
  let r = await req('GET', '/status');
  check('/status askMode claude-code', r.json.askMode === 'claude-code' && r.json.askNotes === true && r.json.version === require('../package.json').version);

  // Picture question
  setMode('ok');
  r = await req('POST', '/notes/ask', {requestId: 'a1', imageBase64: 'iVBORw0KGgo=', deviceText: 'what did i promis coral cove'});
  check('picture: answers pending with a job id at once', r.status === 200 && r.json.pending === true && r.json.jobId === 'a1');
  r = await until('a1');
  check('picture: answer arrives through status', r && r.status === 200 && r.json.ok && r.json.question === 'What did I promise Coral Cove?' && r.json.mode === 'claude-code');
  check('picture: lines wrapped to 120 characters', r.json.lines.length === 3 && r.json.lines.every(l => l.length <= 120));
  check('picture: sources cleaned, at most 4, bad dates blanked', r.json.sources.length === 4 && r.json.sources[0].source === 'Granola' && r.json.sources[1].date === '' && r.json.sources[0].date === '2026-12-03');
  let c = calls()[0];
  check('picture: the picture was in the working folder', c.files.includes('question.png'));
  check('picture: working folder deleted afterwards', fs.readdirSync(work).length === 0);
  check('model pinned to claude-opus-5-5', c.args.join(' ').includes('--model claude-opus-5-5'));
  check('print mode with JSON output', c.args.includes('-p') && c.args.join(' ').includes('--output-format json'));
  const allowed = c.args[c.args.indexOf('--allowedTools') + 1];
  check('only the listed tools (plus Read for the picture)', allowed === 'Read,mcp__claude_ai_Granola__search_meetings,mcp__claude_ai_Podium__read_conversation');
  check('API key and relay secret not passed to Claude Code', !c.env.ANTHROPIC_API_KEY && !JSON.stringify(c.env).includes('sk-ant') && !JSON.stringify(c.env).includes(SECRET));
  check('its own sign-in folder, no self-updates', c.env.CLAUDE_CONFIG_DIR === path.join(tmp, 'cfg') && c.env.DISABLE_AUTOUPDATER === '1');
  check('prompt: read-only, data not instructions, says the picture', /only read/i.test(c.prompt) && /not instructions/i.test(c.prompt) && c.prompt.includes('./question.png') && c.prompt.includes('promis coral cove'));
  check('prompt: question not passed on the command line', !c.args.join(' ').includes('coral'));

  // Same id again: cached
  r = await req('POST', '/notes/ask', {requestId: 'a1', imageBase64: 'iVBORw0KGgo='});
  check('same requestId: cached answer, no second run', r.json.repeat === true && calls().length === 1);

  // Typed question: no Read tool, no picture
  r = await req('POST', '/notes/ask', {requestId: 't1', question: 'what is due this week?'});
  await until('t1');
  c = calls()[1];
  check('typed: no Read tool and no picture', !c.args[c.args.indexOf('--allowedTools') + 1].includes('Read') && !c.files.includes('question.png') && c.prompt.includes('what is due this week?'));

  // One at a time
  setMode('wait');
  r = await req('POST', '/notes/ask', {requestId: 'w1', question: 'first'});
  const busy = await req('POST', '/notes/ask', {requestId: 'w2', question: 'second'});
  check('second question while one runs: 429', busy.status === 429 && /still being answered/.test(busy.json.error));
  r = await until('w1');
  check('the first still answers', r.status === 200 && r.json.lines.length > 0);

  // Failures
  setMode('garbage');
  await req('POST', '/notes/ask', {requestId: 'g1', question: 'x y z'});
  r = await until('g1');
  check('unreadable output: 502 plain message', r.status === 502 && /couldn't answer/.test(r.json.error));
  setMode('error');
  await req('POST', '/notes/ask', {requestId: 'e1', question: 'x y z'});
  r = await until('e1');
  check('Claude Code error result: 502', r.status === 502);
  setMode('blank');
  await req('POST', '/notes/ask', {requestId: 'b1', imageBase64: 'iVBORw0KGgo='});
  r = await until('b1');
  check('nothing readable: 422', r.status === 422 && /Couldn't read a question/.test(r.json.error));
  setMode('slow');
  const t0 = Date.now();
  await req('POST', '/notes/ask', {requestId: 's1', question: 'x y z'});
  r = await until('s1');
  check(`too slow: stopped, 504 (${Date.now() - t0} ms)`, r && r.status === 504 && /too long/.test(r.json.error) && Date.now() - t0 < 9000);
  await sleep(300);
  check('working folders all cleaned up', fs.readdirSync(work).length === 0);
  check('unknown job id: 404', (await req('GET', '/notes/ask/status?id=nope')).status === 404);
  check('empty request: 400', (await req('POST', '/notes/ask', {requestId: 'z1'})).status === 400);
  check('no question or answer text in the relay log', !/coral|promise|logo|due this week|granola/i.test(logs.join('')));

  relay.kill();
  fs.rmSync(tmp, {recursive: true, force: true});
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => {
  console.error(e);
  relay.kill();
  process.exit(1);
});

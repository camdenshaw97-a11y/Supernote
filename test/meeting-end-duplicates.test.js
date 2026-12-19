const http = require('http');
const {spawn} = require('child_process');
const assert = require('assert');
// Meeting End duplicate check (relay 0.7.2): the real relay as a child process,
// with stand-ins for Claude and ClickUp. Made-up data only.
//   node test/meeting-end-duplicates.test.js      must end with "ALL PASS"
const zlib = require('zlib');
function blankPng() {
  const w = 20, h = 20;
  const raw = Buffer.concat(Array.from({length: h}, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(w, 255)])));
  const crcTable = Array.from({length: 256}, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}
const png = blankPng();
let created = [], claudeBody = null, clickupReads = [], failRead = false, claudeReply;
const stub = http.createServer((req, res) => {
  let b = ''; req.on('data', c => b += c); req.on('end', () => {
    if (req.url.startsWith('/v1/messages')) {
      claudeBody = JSON.parse(b);
      res.end(JSON.stringify({content: [{type: 'text', text: JSON.stringify(claudeReply)}]}));
    } else if (req.method === 'GET' && req.url.startsWith('/list/L1/task')) {
      clickupReads.push(req.url);
      if (failRead) { res.statusCode = 500; return res.end('{}'); }
      const closed = req.url.includes('include_closed=true');
      const tasks = closed
        ? [{id: 'c1', name: 'Acme: send logo', status: {type: 'closed'}, date_closed: '1', date_updated: '5'}]
        : [{id: 'o1', name: 'Cal Valley Pool & Spa: get Brandon on billing', status: {type: 'open'}, date_updated: '9'},
           {id: 'o2', name: 'Brandon (Cal Valley): submit his Nuvei billing application', status: {type: 'open'}, date_updated: '8'}];
      res.end(JSON.stringify({tasks, last_page: true}));
    } else if (req.method === 'POST' && req.url === '/list/L1/task') {
      created.push(JSON.parse(b).name); res.end(JSON.stringify({id: 'n' + created.length, url: 'u'}));
    } else { res.statusCode = 404; res.end(); }
  });
});
stub.listen(0, async () => {
  const sp = stub.address().port;
  const relay = spawn(process.execPath, [require('path').join(__dirname, '..', 'server.js')], {env: {...process.env, PORT: '18770', RELAY_SECRET: 's',
    ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: `http://127.0.0.1:${sp}`, CLICKUP_TOKEN: 't', CLICKUP_LIST_ID: 'L1',
    CLICKUP_API_BASE: `http://127.0.0.1:${sp}`, MEETING_END_CLICKUP: '1'}, stdio: ['ignore', 'inherit', 'inherit']});
  // Relay 0.11.0 default: filing off, the action items only come back to the tablet.
  const quiet = spawn(process.execPath, [require('path').join(__dirname, '..', 'server.js')], {env: {...process.env, PORT: '18771', RELAY_SECRET: 's',
    ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: `http://127.0.0.1:${sp}`, CLICKUP_TOKEN: 't', CLICKUP_LIST_ID: 'L1',
    CLICKUP_API_BASE: `http://127.0.0.1:${sp}`, MEETING_END_CLICKUP: ''}, stdio: ['ignore', 'inherit', 'inherit']});
  await new Promise(r => setTimeout(r, 800));
  const end = async (id) => (await fetch('http://127.0.0.1:18770/meeting/end', {method: 'POST',
    headers: {'content-type': 'application/json', 'x-relay-secret': 's'},
    body: JSON.stringify({requestId: id, event: {title: 'Brandon Ockerman and Camden Shaw'}, pages: [{page: 0, imageBase64: png}]})})).json();
  try {
    // 1. Claude flags one done, one duplicate; a third is an exact-name duplicate Claude missed; a fourth is new.
    claudeReply = {transcript: ['x'], summary: ['s'], customer: 'Cal Valley Pool & Spa', others: [],
      my_tasks: [{title: 'Cal Valley Pool & Spa: get Brandon on billing!', details: '', due_date: null},
                 {title: 'Cal Valley Pool & Spa: send the hub link', details: '', due_date: null}],
      not_filed: [{item: 'get Brandon on message center', reason: 'done_in_meeting', existing: null},
                  {item: 'submit billing app', reason: 'already_in_clickup', existing: 'T2'}]};
    let r = await end('a');
    const prompt = claudeBody.messages[0].content[0].text;
    assert(prompt.includes('T1 [open] Cal Valley Pool & Spa: get Brandon on billing'), prompt);
    assert(prompt.includes('[completed] Acme: send logo'), prompt);
    assert(claudeBody.system.includes('done_in_meeting'));
    assert.deepStrictEqual(created, ['Cal Valley Pool & Spa: send the hub link']);
    assert.strictEqual(r.tasks.length, 1);
    assert.strictEqual(r.skipped.length, 3);
    assert.strictEqual(r.skipped[1].existing.id, 'o2');
    assert.strictEqual(r.skipped[2].existing.id, 'o1');
    assert.strictEqual(r.duplicateCheck, true);
    console.log('skipped lines:', r.skipped.map(s => s.line));
    // 2. ClickUp read fails: tasks still filed, duplicateCheck false.
    created = []; failRead = true;
    claudeReply.not_filed = [];
    r = await end('b');
    assert.strictEqual(r.duplicateCheck, false);
    assert.strictEqual(created.length, 2);
    assert(!claudeBody.messages[0].content[0].text.includes('Already in ClickUp'));
    // 3. Bad existing label is tolerated.
    failRead = false; created = [];
    claudeReply.my_tasks = []; claudeReply.not_filed = [{item: 'x', reason: 'already_in_clickup', existing: 'T99'}];
    r = await end('c');
    assert.strictEqual(r.skipped[0].existing, null);
    // 4. Filing off (default): nothing created, action items returned, tasksFiled false.
    created = [];
    claudeReply.my_tasks = [{title: 'Acme: send the hub link', details: '', due_date: '2026-12-22'}];
    claudeReply.not_filed = [];
    r = await (await fetch('http://127.0.0.1:18771/meeting/end', {method: 'POST',
      headers: {'content-type': 'application/json', 'x-relay-secret': 's'},
      body: JSON.stringify({requestId: 'd', event: {title: 'Acme call'}, pages: [{page: 0, imageBase64: png}]})})).json();
    assert.deepStrictEqual(created, []);
    assert.strictEqual(r.tasksFiled, false);
    assert.strictEqual(r.tasks.length, 0);
    assert.deepStrictEqual(r.actionItems, [{title: 'Acme: send the hub link', dueDate: '2026-12-22'}]);
    console.log('ALL PASS');
  } catch (e) { console.error('FAIL', e); process.exitCode = 1; }
  relay.kill(); quiet.kill(); stub.close();
});

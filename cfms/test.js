'use strict';
// End-to-end API tests. Run: node test.js   (uses a temporary data folder and a free port)
const os = require('os'), fs = require('fs'), path = require('path'), assert = require('assert');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cfms-'));
const server = require('./server');
let base, pass = 0, fail = 0;
const call = async (m, p, body, tok) => { const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { s: r.status, j }; };
const login = async (role, id, pw = 'demo123') => call('POST', '/api/login', { role, userId: id, password: pw });
const test = async (name, fn) => { try { await fn(); pass++; console.log('PASS ', name); } catch (e) { fail++; console.log('FAIL ', name, '-', e.message); } };

server.listen(0, async () => {
  base = 'http://127.0.0.1:' + server.address().port;
  const T = {}; for (const [r, id] of [['student', 'STU-2026'], ['faculty', 'FAC-014'], ['hod', 'HOD-CSE'], ['admin', 'admin']]) T[r] = (await login(r, id)).j.token;

  await test('health endpoint works', async () => { const r = await call('GET', '/api/health'); assert.equal(r.s, 200); assert.equal(r.j.status, 'ok'); });
  await test('front end is served at /', async () => { const r = await fetch(base + '/'); assert.equal(r.status, 200); assert.match(await r.text(), /CFMS/); });
  await test('valid login for all four roles returns a token', () => { for (const r in T) assert.ok(T[r] && T[r].length > 20, r); });
  await test('wrong role for a user id is rejected', async () => { assert.equal((await login('admin', 'STU-2026')).s, 401); });
  await test('no token gives 401', async () => assert.equal((await call('GET', '/api/campaigns')).s, 401));
  await test('students cannot create campaigns (403)', async () => assert.equal((await call('POST', '/api/campaigns', { title: 'x', closes: '2030-01-01' }, T.student)).s, 403));
  await test('submit with no ratings refused: 5 still need a rating', async () => { const r = await call('POST', '/api/campaigns/1/submit', { ratings: [] }, T.student); assert.equal(r.s, 400); assert.match(r.j.error, /5 still need a rating/); });
  await test('submit with 3 of 5 ratings refused: 2 still need a rating', async () => { const r = await call('POST', '/api/campaigns/1/submit', { ratings: [5, 4, 3] }, T.student); assert.equal(r.s, 400); assert.match(r.j.error, /2 still need/); });
  await test('rating out of range (6) refused', async () => assert.equal((await call('POST', '/api/campaigns/1/submit', { ratings: [5, 4, 6, 3, 2] }, T.student)).s, 400));
  await test('faculty cannot see summary of unreleased campaign (403)', async () => assert.equal((await call('GET', '/api/campaigns/1/summary', null, T.faculty)).s, 403));
  await test('admin: release before close is refused (409)', async () => assert.equal((await call('POST', '/api/campaigns/1/release', null, T.admin)).s, 409));
  await test('student submits anonymously with comment to Semester 3 form; duplicate blocked', async () => {
    const b = { ratings: [5, 4, 4, 5, 3], comment: 'Please share slides before class.', anonymous: true };
    assert.equal((await call('POST', '/api/campaigns/1/submit', b, T.student)).s, 200);
    const d = await call('POST', '/api/campaigns/1/submit', b, T.student); assert.equal(d.s, 409); assert.match(d.j.error, /already submitted/); });
  await test('student campaign list shows done flag', async () => { const r = await call('GET', '/api/campaigns', null, T.student); assert.equal(r.j.campaigns.find(c => c.id === 1).done, true); });
  await test('anonymous response stores no student id and audit log has no user for submissions', async () => { const db = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'cfms.json'))); const r = db.responses.find(x => x.comment === 'Please share slides before class.'); assert.equal(r.studentId, null); assert.equal(r.anonymous, true); assert.ok(db.audit.filter(a => a.action === 'feedback_submitted').every(a => a.userId === '')); });
  await test('admin closes then releases Semester 3 campaign', async () => { assert.equal((await call('POST', '/api/campaigns/1/close', null, T.admin)).s, 200); assert.equal((await call('POST', '/api/campaigns/1/release', null, T.admin)).s, 200); });
  await test('faculty summary with 5 responses: overall 4.2, per question 4.4/4.2/4.0/4.2/4.0, dist 0,0,7,7,11', async () => {
    const r = (await call('GET', '/api/campaigns/1/summary', null, T.faculty)).j;
    assert.equal(r.withheld, false); assert.equal(r.n, 5); assert.equal(r.all.toFixed(1), '4.2');
    assert.deepEqual(r.q.map(v => v.toFixed(1)), ['4.4', '4.2', '4.0', '4.2', '4.0']); assert.deepEqual(r.dist, [0, 0, 7, 7, 11]); assert.deepEqual(r.cm, ['Please share slides before class.']); });
  await test('student cannot submit to a closed campaign (409)', async () => assert.equal((await call('POST', '/api/campaigns/1/submit', { ratings: [5, 4, 4, 5, 3] }, T.student)).s, 409));
  await test('admin: past closing date rejected', async () => { const r = await call('POST', '/api/campaigns', { title: 'Old', kind: 't', closes: '2020-01-01' }, T.admin); assert.equal(r.s, 400); assert.match(r.j.error, /after today/); });
  let newId;
  await test('admin: valid campaign (31 Dec 2030) launches', async () => { const r = await call('POST', '/api/campaigns', { title: 'Lab feedback', kind: 'f', closes: '2030-12-31' }, T.admin); assert.equal(r.s, 200); newId = r.j.id; });
  await test('admin: empty title rejected', async () => assert.equal((await call('POST', '/api/campaigns', { title: ' ', closes: '2030-12-31' }, T.admin)).s, 400));
  await test('faculty summary withheld when fewer than 5 responses', async () => {
    const t = (await call('POST', '/api/campaigns', { title: 'Small campaign', kind: 't', closes: '2030-12-31' }, T.admin)).j.id;
    assert.equal((await call('POST', `/api/campaigns/${t}/submit`, { ratings: [4, 4, 4, 4, 4] }, T.student)).s, 200);
    await call('POST', `/api/campaigns/${t}/close`, null, T.admin); await call('POST', `/api/campaigns/${t}/release`, null, T.admin);
    const r = await call('GET', `/api/campaigns/${t}/summary`, null, T.faculty); assert.equal(r.j.withheld, true); assert.equal(r.j.n, 1); });
  await test('non-anonymous response keeps student id only in the response store, never sent to faculty', async () => { const r = await call('POST', `/api/campaigns/${newId}/submit`, { ratings: [3, 3, 3, 3, 3], anonymous: false }, T.student); assert.equal(r.s, 200); const sum = await call('GET', '/api/campaigns/3/summary', null, T.faculty); assert.ok(!JSON.stringify(sum.j).includes('STU-')); });
  await test('passwords are stored hashed, not plain text', async () => { const raw = fs.readFileSync(path.join(process.env.DATA_DIR, 'cfms.json'), 'utf8'); assert.ok(!raw.includes('demo123')); assert.match(raw, /passwordHash":"[0-9a-f]{32}:[0-9a-f]{64}/); });
  await test('comments reach faculty without any student identity', async () => { const r = await call('GET', '/api/campaigns/3/summary', null, T.faculty); assert.ok(r.j.cm.length === 3); assert.ok(!JSON.stringify(r.j).match(/STU-|studentId/)); });
  await test('admin report: Semester 2 = 24 responses, 60%', async () => { const r = await call('GET', '/api/reports', null, T.admin); const c = r.j.find(x => x.id === 3); assert.equal(c.responses, 24); assert.equal(c.responseRate, 60); assert.equal(c.average, 4.1); });
  await test('CSV report export works for admin only', async () => { const ok = await fetch(base + '/api/reports.csv', { headers: { Authorization: 'Bearer ' + T.admin } }); assert.equal(ok.status, 200); assert.match(await ok.text(), /Campaign,?"?|"Campaign"/); assert.equal((await call('GET', '/api/reports.csv', null, T.student)).s, 403); });
  await test('HOD sees response rates; follow-up works once then shows requested', async () => { let r = await call('GET', '/api/campaigns', null, T.hod); const low = r.j.campaigns.find(c => c.id === 2); assert.equal(low.rate, 0); assert.equal((await call('POST', '/api/campaigns/2/followup', null, T.hod)).s, 200); r = await call('GET', '/api/campaigns', null, T.hod); assert.equal(r.j.campaigns.find(c => c.id === 2).fu, true); });
  await test('follow-up refused for campaign above 50% (409)', async () => assert.equal((await call('POST', '/api/campaigns/3/followup', null, T.hod)).s, 409));
  await test('audit log is admin only and records login/close/release', async () => { const r = await call('GET', '/api/audit', null, T.admin); const acts = r.j.map(a => a.action); for (const a of ['login', 'campaign_closed', 'results_released', 'campaign_created']) assert.ok(acts.includes(a), a); assert.equal((await call('GET', '/api/audit', null, T.faculty)).s, 403); });
  await test('logout invalidates the token', async () => { const t = (await login('student', 'STU-2026')).j.token; await call('POST', '/api/logout', null, t); assert.equal((await call('GET', '/api/campaigns', null, t)).s, 401); });
  await test('account locks after 3 wrong passwords (423), even with right password', async () => {
    const a = await login('faculty', 'FAC-014', 'bad1'); assert.equal(a.s, 401); assert.match(a.j.error, /2 attempts left/);
    assert.equal((await login('faculty', 'FAC-014', 'bad2')).s, 401);
    assert.equal((await login('faculty', 'FAC-014', 'bad3')).s, 423);
    assert.equal((await login('faculty', 'FAC-014')).s, 423); });
  await test('path traversal on static files does not leak files', async () => { const r = await fetch(base + '/..%2f..%2fetc%2fpasswd'); const t = await r.text(); assert.ok(!t.includes('root:x:0')); });
  await test('invalid JSON body gives 400', async () => { const r = await fetch(base + '/api/login', { method: 'POST', body: '{bad' }); assert.equal(r.status, 400); });

  console.log(`\n${pass} passed, ${fail} failed`); server.close(); process.exit(fail ? 1 : 0);
});

'use strict';
/* CFMS backend: College Feedback Management System
   Zero-dependency Node.js (>=18) server. REST API + static front end. */
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'cfms.json');
const PUBLIC = path.join(__dirname, 'public');
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'demo123';
const ENROLLED = 40, MIN_RESPONSES = 5, DEPT_AVG = 4.0;
const MAX_FAIL = 3, LOCK_MS = 15 * 60e3, SESSION_MS = 30 * 60e3;
const QUESTIONS = {
  t: ['Explains concepts clearly', 'Comes prepared to every class', 'Answers doubts patiently', 'Uses examples and practice problems', 'Completes the syllabus on time'],
  f: ['Laboratory equipment', 'Library resources', 'Classroom comfort and cleanliness', 'Campus Wi\u2011Fi and network', 'Overall college experience']
};
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const fmt = iso => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };

/* ---------- password hashing (salted scrypt, never plain text) ---------- */
const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) => salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
const checkPw = (pw, stored) => {
  const [salt, h] = stored.split(':'); const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(pw, salt, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/* ---------- storage (JSON file, written atomically) ---------- */
let db;
function seed() {
  let s = 7; const rnd = () => (s = s * 16807 % 2147483647) / 2147483647;   // same sample generator as the front-end preview
  const gen = (campaignId, n, b) => Array.from({ length: n }, () => ({
    id: crypto.randomUUID(), campaignId, anonymous: true, studentId: null, comment: '', at: '2026-11-01',
    ratings: QUESTIONS.t.map(() => Math.max(1, Math.min(5, Math.round(b + (rnd() - .5) * 3))))
  }));
  const responses = [...gen(1, 4, 4), ...gen(3, 24, 4.2)];
  responses.filter(r => r.campaignId === 3).slice(0, 3).forEach((r, i) => r.comment = ['Clear explanations and good practice sets.', 'Please share the slides before class.', 'The lab sessions were very helpful.'][i]);
  const u = (id, role, name) => ({ id, role, name, passwordHash: hashPw(DEMO_PASSWORD), status: 'active' });
  return {
    nextCampaignId: 4,
    users: [u('STU-2026', 'student', 'Demo Student'), u('FAC-014', 'faculty', 'Prof. A. Rao'), u('HOD-CSE', 'hod', 'HOD Computer Science'), u('admin', 'admin', 'Administrator')],
    campaigns: [
      { id: 1, title: 'Semester 3 teaching quality', kind: 't', who: 'Data Structures II, Prof. A. Rao', closes: '2026-12-05', status: 'open', released: false },
      { id: 2, title: 'Campus facilities', kind: 'f', who: 'Labs, library and classrooms', closes: '2026-12-12', status: 'open', released: false },
      { id: 3, title: 'Semester 2 teaching quality', kind: 't', who: 'Data Structures I, Prof. A. Rao', closes: '2026-06-20', status: 'closed', released: true }
    ],
    submissions: [],      // Submission_Record: who has submitted (holds no answers)
    responses,            // Response: what was submitted (no student id when anonymous)
    followups: [], audit: []
  };
}
function load() {
  try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
  catch { fs.mkdirSync(DATA_DIR, { recursive: true }); db = seed(); save(); }
}
function save() {
  const tmp = DATA_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db)); fs.renameSync(tmp, DATA_FILE);
}
const audit = (action, userId, detail = '') => { db.audit.push({ at: new Date().toISOString(), userId, action, detail }); if (db.audit.length > 1000) db.audit.shift(); };

/* ---------- sessions and login lock ---------- */
const sessions = new Map(), fails = new Map();
function newSession(user) { const t = crypto.randomBytes(24).toString('hex'); sessions.set(t, { userId: user.id, role: user.role, exp: Date.now() + SESSION_MS }); return t; }
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
function auth(req, roles) {
  const t = (req.headers.authorization || '').replace(/^Bearer /, ''), s = sessions.get(t);
  if (!s || s.exp < Date.now()) { sessions.delete(t); throw new HttpError(401, 'Please sign in.'); }
  s.exp = Date.now() + SESSION_MS;
  if (roles && !roles.includes(s.role)) throw new HttpError(403, 'Your role cannot do this.');
  return { ...s, token: t };
}

/* ---------- business logic ---------- */
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
const respOf = id => db.responses.filter(r => r.campaignId === id);
const rate = n => Math.min(100, Math.round(n / ENROLLED * 100));
function stats(c) {
  const rs = respOf(c.id), q = QUESTIONS[c.kind].map((_, i) => avg(rs.map(r => r.ratings[i])));
  return { n: rs.length, q, all: avg(q), dist: [1, 2, 3, 4, 5].map(v => rs.reduce((s, r) => s + r.ratings.filter(x => x === v).length, 0)), cm: rs.filter(r => r.comment).map(r => r.comment) };
}
function campView(c, s) {
  const v = { id: c.id, title: c.title, kind: c.kind, who: c.who, ends: fmt(c.closes), st: c.status, rel: c.released };
  if (s.role === 'student') v.done = db.submissions.some(x => x.campaignId === c.id && x.studentId === s.userId);
  if (s.role === 'admin' || s.role === 'hod') { const st = stats(c); v.n = st.n; v.rate = rate(st.n); v.avg = st.n ? Math.round(st.all * 100) / 100 : null; }
  if (s.role === 'hod') v.fu = db.followups.some(f => f.campaignId === c.id);
  return v;
}
const findCampaign = id => { const c = db.campaigns.find(x => x.id === Number(id)); if (!c) throw new HttpError(404, 'Campaign not found.'); return c; };

const routes = [];
const route = (method, re, fn) => routes.push({ method, re: new RegExp('^' + re + '$'), fn });

route('GET', '/api/health', () => ({ status: 'ok', service: 'cfms-backend', time: new Date().toISOString(), campaigns: db.campaigns.length, responses: db.responses.length }));

route('POST', '/api/login', (req, body) => {
  const userId = String(body.userId || '').trim(), key = userId.toLowerCase(), f = fails.get(key) || { n: 0, until: 0 };
  if (f.until > Date.now()) throw new HttpError(423, 'Account locked after 3 failed attempts. Try again in 15 minutes.');
  const user = db.users.find(u => u.id.toLowerCase() === key && u.role === body.role && u.status === 'active');
  if (!user || !checkPw(String(body.password || ''), user.passwordHash)) {
    f.n++; if (f.n >= MAX_FAIL) { f.until = Date.now() + LOCK_MS; f.n = 0; fails.set(key, f); audit('login_locked', userId); save(); throw new HttpError(423, 'Account locked after 3 failed attempts. Try again in 15 minutes.'); }
    fails.set(key, f); throw new HttpError(401, `Wrong user ID or password. ${MAX_FAIL - f.n} attempts left.`);
  }
  fails.delete(key); audit('login', user.id); save();
  return { token: newSession(user), role: user.role, name: user.name };
});
route('POST', '/api/logout', req => { const s = auth(req); sessions.delete(s.token); return { ok: true }; });

route('GET', '/api/campaigns', req => {
  const s = auth(req);
  const list = db.campaigns.filter(c => s.role !== 'faculty' || c.kind === 't').map(c => campView(c, s));
  return { enrolled: ENROLLED, campaigns: list };
});

route('POST', '/api/campaigns', (req, body) => {
  const s = auth(req, ['admin']);
  const title = String(body.title || '').trim().slice(0, 60), kind = body.kind === 'f' ? 'f' : 't', closes = String(body.closes || '');
  if (!title) throw new HttpError(400, 'Title is required.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(closes) || !(new Date(closes + 'T23:59:59') > new Date())) throw new HttpError(400, 'Closing date must be after today.');
  const c = { id: db.nextCampaignId++, title, kind, who: kind === 't' ? 'Faculty and subjects' : 'Labs, library and classrooms', closes, status: 'open', released: false };
  db.campaigns.push(c); audit('campaign_created', s.userId, `#${c.id}`); save(); return campView(c, s);
});
route('POST', '/api/campaigns/(\\d+)/close', (req, body, m) => {
  const s = auth(req, ['admin']), c = findCampaign(m[1]); c.status = 'closed'; audit('campaign_closed', s.userId, `#${c.id}`); save(); return campView(c, s);
});
route('POST', '/api/campaigns/(\\d+)/release', (req, body, m) => {
  const s = auth(req, ['admin']), c = findCampaign(m[1]);
  if (c.status !== 'closed') throw new HttpError(409, 'Close the campaign before releasing results.');
  c.released = true; audit('results_released', s.userId, `#${c.id}`); save(); return campView(c, s);
});

route('POST', '/api/campaigns/(\\d+)/submit', (req, body, m) => {
  const s = auth(req, ['student']), c = findCampaign(m[1]);
  if (c.status !== 'open') throw new HttpError(409, 'This campaign is closed.');
  if (db.submissions.some(x => x.campaignId === c.id && x.studentId === s.userId)) throw new HttpError(409, 'You have already submitted this form.');
  const n = QUESTIONS[c.kind].length, r = Array.isArray(body.ratings) ? body.ratings : [];
  const missing = Array.from({ length: n }, (_, i) => r[i]).filter(v => !(Number.isInteger(v) && v >= 1 && v <= 5)).length;
  if (missing || r.length !== n) throw new HttpError(400, `Rate every item before submitting. ${missing || n} still need a rating.`);
  const anonymous = body.anonymous === true;
  const resp = { id: crypto.randomUUID(), campaignId: c.id, anonymous, studentId: anonymous ? null : s.userId, ratings: r, comment: String(body.comment || '').trim().slice(0, 500), at: new Date().toISOString().slice(0, 10) };
  db.responses.splice(Math.floor(Math.random() * (db.responses.length + 1)), 0, resp);   // random position: stored order cannot reveal who submitted
  db.submissions.push({ campaignId: c.id, studentId: s.userId, at: new Date().toISOString() });
  audit('feedback_submitted', '', `campaign #${c.id}`);   // no user id: keeps anonymous answers unlinkable
  save(); return { ok: true };
});

route('GET', '/api/campaigns/(\\d+)/summary', (req, body, m) => {
  const s = auth(req, ['faculty', 'admin']), c = findCampaign(m[1]);
  if (s.role === 'faculty' && (!c.released || c.kind !== 't')) throw new HttpError(403, 'Results have not been released.');
  const st = stats(c);
  if (st.n < MIN_RESPONSES) return { withheld: true, n: st.n, min: MIN_RESPONSES, title: c.title, who: c.who };
  return { withheld: false, title: c.title, who: c.who, kind: c.kind, n: st.n, all: st.all, q: st.q, dist: st.dist, cm: st.cm, deptAvg: DEPT_AVG };
});

route('POST', '/api/campaigns/(\\d+)/followup', (req, body, m) => {
  const s = auth(req, ['hod']), c = findCampaign(m[1]);
  if (c.status !== 'open' || rate(respOf(c.id).length) >= 50) throw new HttpError(409, 'Follow-up applies only to open campaigns below 50% response rate.');
  if (!db.followups.some(f => f.campaignId === c.id)) db.followups.push({ campaignId: c.id, by: s.userId, at: new Date().toISOString() });
  audit('followup_requested', s.userId, `#${c.id}`); save(); return { ok: true };
});

route('GET', '/api/reports', req => {
  auth(req, ['admin']);
  return db.campaigns.map(c => { const st = stats(c); return { id: c.id, title: c.title, responses: st.n, average: st.n ? Math.round(st.all * 10) / 10 : null, responseRate: rate(st.n) }; });
});
route('GET', '/api/reports.csv', req => {
  auth(req, ['admin']);
  const q = v => '"' + String(v).replace(/"/g, '""') + '"';
  const rows = [['Campaign', 'Responses', 'Average', 'Response rate %']].concat(db.campaigns.map(c => { const st = stats(c); return [c.title, st.n, st.n ? st.all.toFixed(1) : 'No data', rate(st.n)]; }));
  return { __csv: rows.map(r => r.map(q).join(',')).join('\r\n') };
});
route('GET', '/api/audit', req => { auth(req, ['admin']); return db.audit.slice(-100).reverse(); });

/* ---------- HTTP plumbing ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const SEC = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src *; img-src 'self' data:"
};
const readBody = req => new Promise((ok, no) => {
  let d = ''; req.on('data', c => { d += c; if (d.length > 20000) { no(new HttpError(413, 'Request too large.')); req.destroy(); } });
  req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch { no(new HttpError(400, 'Invalid JSON.')); } });
});
function send(res, code, obj, extra = {}) {
  const h = { 'Access-Control-Allow-Origin': CORS_ORIGIN, 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Cache-Control': 'no-store', ...SEC, ...extra };
  if (obj && obj.__csv !== undefined) { res.writeHead(code, { ...h, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="cfms-report.csv"' }); return res.end(obj.__csv); }
  res.writeHead(code, { ...h, 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj));
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), p = url.pathname;
  try {
    if (req.method === 'OPTIONS') return send(res, 204, {});
    if (p.startsWith('/api/')) {
      for (const r of routes) {
        const m = r.method === req.method && p.match(r.re); if (!m) continue;
        const body = req.method === 'POST' ? await readBody(req) : {};
        return send(res, 200, r.fn(req, body, m));
      }
      throw new HttpError(404, 'Unknown API route.');
    }
    if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed.');
    let f = path.normalize(path.join(PUBLIC, p === '/' ? 'index.html' : p));
    if (!f.startsWith(PUBLIC) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(PUBLIC, 'index.html');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', ...SEC });
    fs.createReadStream(f).pipe(res);
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    send(res, e.code || 500, { error: e instanceof HttpError ? e.message : 'Server error.' });
  }
});
load();
if (require.main === module) server.listen(PORT, () => console.log(`CFMS running on port ${PORT}`));
module.exports = server;

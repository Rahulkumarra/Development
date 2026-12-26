import { Database } from 'bun:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { addMonths, daysBetween, isDate } from './dates.js';

const PORT = Number(Bun.env.PORT || 3000);
const TIMEZONE = Bun.env.GYM_TIMEZONE || 'Asia/Kolkata';
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE }).format(new Date());

const db = new Database(Bun.env.DB_FILE || `${import.meta.dir}/flexdue.db`, { create: true });
db.exec(`
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, role TEXT NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE,
  pass TEXT NOT NULL, join_date TEXT, first_due TEXT, due_day INTEGER, fee INTEGER, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, member_id INTEGER NOT NULL REFERENCES users(id), due_date TEXT NOT NULL,
  amount INTEGER NOT NULL, method TEXT NOT NULL, paid_on TEXT NOT NULL, advances INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS complaints (
  id INTEGER PRIMARY KEY, member_id INTEGER NOT NULL REFERENCES users(id), text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Open', reply TEXT NOT NULL DEFAULT '', created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

const DEFAULT_GYM = { name: 'FlexDue Gym', timing: 'Morning: 6 AM to 10 AM\nEvening: 5 PM to 10 PM\nSunday: Closed',
  fees: 'Monthly: ₹800', rules: 'Pay your fees by the due date\nPut weights back in place\nBring a towel and clean shoes',
  address: '', phone: '', currency: '₹', countryCode: '91' };
const gym = () => {
  const row = db.query("SELECT value FROM settings WHERE key='gym'").get();
  return { ...DEFAULT_GYM, ...(row ? JSON.parse(row.value) : {}) };
};

const hasAdmin = () => !!db.query("SELECT 1 FROM users WHERE role='admin'").get();
const SETUP_CODE = Bun.env.SETUP_CODE || randomBytes(4).toString('hex');

class Fail extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const text = (v, label, max = 100, required = true) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw new Fail(`${label} is required.`);
  if (s.length > max) throw new Fail(`${label} is too long.`);
  return s;
};
const phoneOf = (v) => {
  const p = String(v ?? '').replace(/[\s()+-]/g, '').replace(/^(?:91|0)(?=\d{10}$)/, '');
  if (!/^\d{7,15}$/.test(p)) throw new Fail('Enter a valid phone number (digits only).');
  return p;
};
const passwordOf = (v) => {
  if (typeof v !== 'string' || v.length < 6 || v.length > 100) throw new Fail('Password must have at least 6 characters.');
  return v;
};
const money = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 1000000) throw new Fail('Enter a valid fee amount.');
  return n;
};
const dateOf = (v, label) => { if (!isDate(v)) throw new Fail(`${label} is not a valid date.`); return v; };

/* ---------- Fee calculation ---------- */
function feeState(m) {
  const paid = db.query('SELECT COUNT(*) n FROM payments WHERE member_id=? AND advances=1').get(m.id).n;
  const nextDue = addMonths(m.first_due, paid, m.due_day);
  const now = today();
  const days = daysBetween(now, nextDue);
  let pending = 0;
  while (pending < 600 && addMonths(m.first_due, paid + pending, m.due_day) <= now) pending++;
  const status = days < 0 ? 'overdue' : days === 0 ? 'today' : days <= 3 ? 'soon' : 'ok';
  return { nextDue, days, status, pending, owed: pending * m.fee };
}
const publicMember = (m) => ({ id: m.id, name: m.name, phone: m.phone, joinDate: m.join_date, fee: m.fee, active: !!m.active, ...feeState(m) });
const paymentsOf = (id) => db.query('SELECT id, due_date dueDate, amount, method, paid_on paidOn, advances FROM payments WHERE member_id=? ORDER BY id DESC').all(id);
const findMember = (id) => {
  const m = db.query("SELECT * FROM users WHERE id=? AND role='member'").get(Number(id));
  if (!m) throw new Fail('Member not found.', 404);
  return m;
};

/* ---------- Sessions and login ---------- */
const hash = (t) => createHash('sha256').update(t).digest('hex');
const MONTH = 30 * 86400;
const cookie = (req, value, age) => {
  const secure = req.url.startsWith('https:') || req.headers.get('x-forwarded-proto') === 'https';
  return `session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${secure ? '; Secure' : ''}`;
};
function startSession(req, userId) {
  const token = randomBytes(32).toString('hex');
  db.run('DELETE FROM sessions WHERE expires < ?', [Date.now()]);
  db.run('INSERT INTO sessions VALUES (?,?,?)', [hash(token), userId, Date.now() + MONTH * 1000]);
  return { 'Set-Cookie': cookie(req, token, MONTH) };
}
const tokenOf = (req) => /(?:^|;\s*)session=([a-f0-9]{64})/.exec(req.headers.get('cookie') || '')?.[1];
function userOf(req) {
  const t = tokenOf(req);
  return t ? db.query('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.active=1').get(hash(t), Date.now()) : null;
}
const failures = new Map(); // key -> { count, until }
function checkLimit(key) {
  const f = failures.get(key);
  if (f && f.until > Date.now() && f.count >= 5) throw new Fail('Too many wrong tries. Wait 15 minutes.', 429);
}
function addFailure(key) {
  const f = failures.get(key);
  failures.set(key, { count: f && f.until > Date.now() ? f.count + 1 : 1, until: Date.now() + 15 * 60000 });
}

/* ---------- API ---------- */
const routes = [];
const route = (method, pattern, role, handler) => routes.push({ method, re: new RegExp(`^/api/${pattern}$`), role, handler });

route('GET', 'start', null, ({ user }) => ({ gym: gym(), needsSetup: !hasAdmin(), today: today(), user: user && { name: user.name, role: user.role } }));

route('POST', 'setup', null, async ({ req, body }) => {
  checkLimit('setup');
  if (hasAdmin()) throw new Fail('Setup is already done.', 403);
  if (body.code !== SETUP_CODE) { addFailure('setup'); throw new Fail('Wrong setup code. Look in the server terminal.', 403); }
  const name = text(body.name, 'Name'), phone = phoneOf(body.phone);
  const pass = await Bun.password.hash(passwordOf(body.password));
  if (hasAdmin()) throw new Fail('Setup is already done.', 403);
  const { lastInsertRowid } = db.run("INSERT INTO users (role,name,phone,pass) VALUES ('admin',?,?,?)", [name, phone, pass]);
  return { headers: startSession(req, Number(lastInsertRowid)), data: { ok: true } };
});

route('POST', 'login', null, async ({ req, body }) => {
  const phone = phoneOf(body.phone);
  checkLimit(phone);
  const u = db.query('SELECT * FROM users WHERE phone=? AND active=1').get(phone);
  if (!u || !(await Bun.password.verify(String(body.password || 'x'), u.pass))) {
    addFailure(phone);
    throw new Fail('Wrong phone number or password.', 401);
  }
  failures.delete(phone);
  return { headers: startSession(req, u.id), data: { role: u.role } };
});

route('POST', 'logout', null, ({ req }) => {
  const t = tokenOf(req);
  if (t) db.run('DELETE FROM sessions WHERE token=?', [hash(t)]);
  return { headers: { 'Set-Cookie': cookie(req, '', 0) }, data: { ok: true } };
});

route('POST', 'password', 'any', async ({ req, body, user }) => {
  if (!(await Bun.password.verify(String(body.current || 'x'), user.pass))) throw new Fail('Current password is wrong.');
  db.run('UPDATE users SET pass=? WHERE id=?', [await Bun.password.hash(passwordOf(body.password)), user.id]);
  db.run('DELETE FROM sessions WHERE user_id=?', [user.id]);
  return { headers: startSession(req, user.id), data: { ok: true } };
});

// Member: only ever sees their own data
route('GET', 'me', 'member', ({ user }) => ({
  member: publicMember(user), payments: paymentsOf(user.id),
  complaints: db.query('SELECT id,text,status,reply,created FROM complaints WHERE member_id=? ORDER BY id DESC').all(user.id),
}));
route('POST', 'me/complaints', 'member', ({ body, user }) => {
  const open = db.query("SELECT COUNT(*) n FROM complaints WHERE member_id=? AND status!='Solved'").get(user.id).n;
  if (open >= 10) throw new Fail('You already have 10 open complaints.');
  db.run('INSERT INTO complaints (member_id,text,created) VALUES (?,?,?)', [user.id, text(body.text, 'Complaint', 1000), today()]);
  return { ok: true };
});

// Trainer (admin)
route('GET', 'admin', 'admin', () => {
  const now = today();
  return {
    today: now,
    members: db.query("SELECT * FROM users WHERE role='member' ORDER BY name").all().map(publicMember),
    collectedToday: db.query('SELECT COALESCE(SUM(amount),0) n FROM payments WHERE paid_on=?').get(now).n,
    collectedMonth: db.query('SELECT COALESCE(SUM(amount),0) n FROM payments WHERE substr(paid_on,1,7)=?').get(now.slice(0, 7)).n,
    complaints: db.query("SELECT c.id,c.text,c.status,c.reply,c.created,u.name FROM complaints c JOIN users u ON u.id=c.member_id ORDER BY c.status='Solved', c.id DESC").all(),
  };
});

route('POST', 'admin/members', 'admin', async ({ body }) => {
  const name = text(body.name, 'Name'), phone = phoneOf(body.phone), fee = money(body.fee);
  const join = dateOf(body.joinDate, 'Join date'), firstDue = dateOf(body.nextDue, 'Next due date');
  if (firstDue < join) throw new Fail('Next due date cannot be before the join date.');
  // keep the joining day (31 stays 31) when the due date is one month after joining
  const dueDay = Number((firstDue === addMonths(join, 1) ? join : firstDue).slice(8));
  const pass = await Bun.password.hash(passwordOf(body.password));
  if (db.query('SELECT 1 FROM users WHERE phone=?').get(phone)) throw new Fail('This phone number is already used.');
  db.transaction(() => {
    const { lastInsertRowid } = db.run("INSERT INTO users (role,name,phone,pass,join_date,first_due,due_day,fee) VALUES ('member',?,?,?,?,?,?,?)",
      [name, phone, pass, join, firstDue, dueDay, fee]);
    if (body.firstPaid) db.run('INSERT INTO payments (member_id,due_date,amount,method,paid_on,advances) VALUES (?,?,?,?,?,0)',
      [lastInsertRowid, join, fee, body.method === 'UPI' ? 'UPI' : 'Cash', today()]);
  })();
  return { ok: true };
});

route('GET', 'admin/members/(\\d+)', 'admin', ({ params }) => {
  const m = findMember(params[0]);
  return { member: publicMember(m), payments: paymentsOf(m.id) };
});

route('PUT', 'admin/members/(\\d+)', 'admin', async ({ params, body }) => {
  const m = findMember(params[0]);
  const name = text(body.name, 'Name'), phone = phoneOf(body.phone), fee = money(body.fee), active = body.active ? 1 : 0;
  const pass = body.password ? await Bun.password.hash(passwordOf(body.password)) : m.pass;
  if (db.query('SELECT 1 FROM users WHERE phone=? AND id!=?').get(phone, m.id)) throw new Fail('This phone number is already used.');
  db.run('UPDATE users SET name=?, phone=?, fee=?, active=?, pass=? WHERE id=?', [name, phone, fee, active, pass, m.id]);
  if (body.password || !active) db.run('DELETE FROM sessions WHERE user_id=?', [m.id]);
  return { ok: true };
});

route('POST', 'admin/members/(\\d+)/pay', 'admin', ({ params, body }) => {
  const m = findMember(params[0]);
  if (!m.active) throw new Fail('This member is removed.');
  const { nextDue } = feeState(m);
  // stops a double tap from recording two months
  if (body.dueDate !== nextDue) throw new Fail('This fee was already updated. Check the list again.', 409);
  db.run('INSERT INTO payments (member_id,due_date,amount,method,paid_on) VALUES (?,?,?,?,?)',
    [m.id, nextDue, money(body.amount), body.method === 'UPI' ? 'UPI' : 'Cash', today()]);
  return { ok: true };
});

route('DELETE', 'admin/payments/(\\d+)', 'admin', ({ params }) => {
  const p = db.query('SELECT * FROM payments WHERE id=?').get(Number(params[0]));
  if (!p) throw new Fail('Payment not found.', 404);
  const last = db.query('SELECT MAX(id) id FROM payments WHERE member_id=?').get(p.member_id);
  if (last.id !== p.id) throw new Fail('Only the latest payment can be undone.');
  db.run('DELETE FROM payments WHERE id=?', [p.id]);
  return { ok: true };
});

route('PUT', 'admin/complaints/(\\d+)', 'admin', ({ params, body }) => {
  if (!['Open', 'In progress', 'Solved'].includes(body.status)) throw new Fail('Choose a status.');
  const r = db.run('UPDATE complaints SET status=?, reply=? WHERE id=?', [body.status, text(body.reply, 'Reply', 1000, false), Number(params[0])]);
  if (!r.changes) throw new Fail('Complaint not found.', 404);
  return { ok: true };
});

route('PUT', 'admin/gym', 'admin', ({ body }) => {
  const g = {};
  for (const key of Object.keys(DEFAULT_GYM)) g[key] = text(body[key], key, 2000, key === 'name');
  g.countryCode = g.countryCode.replace(/\D/g, '');
  db.run("INSERT INTO settings VALUES ('gym', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [JSON.stringify(g)]);
  return { ok: true };
});

/* ---------- Server ---------- */
const FILES = { '/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css' };
const SECURITY = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' };
const json = (data, status = 200, headers = {}) => Response.json(data, { status, headers: { ...SECURITY, ...headers } });

export const server = Bun.serve({
  port: PORT,
  hostname: Bun.env.HOST || '0.0.0.0',
  maxRequestBodySize: 100_000,
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (!pathname.startsWith('/api/')) {
      if (!Object.hasOwn(FILES, pathname)) return new Response('Not found', { status: 404 });
      return new Response(Bun.file(`${import.meta.dir}/public/${FILES[pathname]}`), { headers: SECURITY });
    }
    try {
      for (const r of routes) {
        const match = req.method === r.method && r.re.exec(pathname);
        if (!match) continue;
        const user = userOf(req);
        if (r.role && !user) throw new Fail('Please log in.', 401);
        if (r.role && r.role !== 'any' && user.role !== r.role) throw new Fail('Not allowed.', 403);
        let body = {};
        if (req.method !== 'GET') {
          // blocks forms sent from other websites
          if (!req.headers.get('content-type')?.startsWith('application/json')) throw new Fail('JSON required.', 415);
          body = (await req.json().catch(() => null)) || {};
        }
        const out = await r.handler({ req, body, user, params: match.slice(1) });
        return out.headers ? json(out.data, 200, out.headers) : json(out);
      }
      throw new Fail('Not found.', 404);
    } catch (err) {
      if (err instanceof Fail) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: 'Something went wrong.' }, 500);
    }
  },
});

console.log(`FlexDue is running: http://localhost:${server.port}`);
if (!hasAdmin()) console.log(`\n  First time setup code: ${SETUP_CODE}\n`);

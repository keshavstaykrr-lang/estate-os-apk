'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const ai = require('./ai');
const PORT = process.env.PORT || 3000, DB_FILE = process.env.DB_FILE || path.join(__dirname, 'estate.db');
const db = new DatabaseSync(DB_FILE);
db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT, business TEXT, salt TEXT, hash TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER);
CREATE TABLE IF NOT EXISTS properties(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL, bhk TEXT NOT NULL, purpose TEXT DEFAULT 'Sale', location TEXT, city TEXT, price REAL, area_sqft REAL, furnishing TEXT, status TEXT DEFAULT 'Available', owner_name TEXT, owner_phone TEXT, description TEXT, demo INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS clients(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, phone TEXT, email TEXT, type TEXT DEFAULT 'Buyer', stage TEXT DEFAULT 'New Lead', source TEXT, pref_location TEXT, pref_bhk TEXT, budget_max REAL, purpose TEXT DEFAULT 'Sale', notes TEXT, last_contact TEXT, demo INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS followups(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, client_id INTEGER REFERENCES clients(id) ON DELETE CASCADE, due_date TEXT NOT NULL, kind TEXT DEFAULT 'Call', note TEXT, done INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS outreach(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, client_id INTEGER REFERENCES clients(id) ON DELETE CASCADE, property_id INTEGER REFERENCES properties(id) ON DELETE SET NULL, channel TEXT NOT NULL, body TEXT, status TEXT DEFAULT 'Drafted', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS deals(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL, property_id INTEGER REFERENCES properties(id) ON DELETE SET NULL, stage TEXT DEFAULT 'Initial Discussion', value REAL DEFAULT 0, commission_pct REAL DEFAULT 1, payment_status TEXT DEFAULT 'Pending', deal_date TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS activities(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, client_id INTEGER, text TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS i_p ON properties(user_id); CREATE INDEX IF NOT EXISTS i_c ON clients(user_id,stage); CREATE INDEX IF NOT EXISTS i_f ON followups(user_id,due_date); CREATE INDEX IF NOT EXISTS i_o ON outreach(user_id,status); CREATE INDEX IF NOT EXISTS i_d ON deals(user_id,stage);`);

db.exec(`CREATE TABLE IF NOT EXISTS property_images(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE, data TEXT NOT NULL, position INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS campaigns(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, platform TEXT, budget REAL DEFAULT 0, spent REAL DEFAULT 0, status TEXT DEFAULT 'Planned', start_date TEXT, end_date TEXT, property_id INTEGER REFERENCES properties(id) ON DELETE SET NULL, notes TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS content(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL, kind TEXT NOT NULL, title TEXT, body TEXT, scheduled_date TEXT, status TEXT DEFAULT 'Draft', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS i_pi ON property_images(property_id); CREATE INDEX IF NOT EXISTS i_ca ON campaigns(user_id); CREATE INDEX IF NOT EXISTS i_ct ON content(user_id,scheduled_date);`);
for (const a of ['ALTER TABLE clients ADD COLUMN campaign_id INTEGER', 'ALTER TABLE properties ADD COLUMN amenities TEXT', 'ALTER TABLE properties ADD COLUMN project_name TEXT', 'ALTER TABLE properties ADD COLUMN builder TEXT']) try { db.exec(a); } catch {}
db.exec(`CREATE TABLE IF NOT EXISTS expenses(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, category TEXT, amount REAL NOT NULL, expense_date TEXT, note TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS visits(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, client_id INTEGER REFERENCES clients(id) ON DELETE CASCADE, property_id INTEGER REFERENCES properties(id) ON DELETE SET NULL, visit_at TEXT NOT NULL, agent TEXT, status TEXT DEFAULT 'Scheduled', feedback TEXT, next_action TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS memory(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, client_id INTEGER REFERENCES clients(id) ON DELETE CASCADE, note TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS ai_settings(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, api_key TEXT, model TEXT DEFAULT 'gemini-3.5-flash-lite', enabled INTEGER DEFAULT 0, tone TEXT DEFAULT 'Professional');
CREATE INDEX IF NOT EXISTS i_ex ON expenses(user_id,expense_date); CREATE INDEX IF NOT EXISTS i_vi ON visits(user_id,visit_at); CREATE INDEX IF NOT EXISTS i_me ON memory(user_id);`);
for (const a of ["ALTER TABLE users ADD COLUMN role TEXT DEFAULT 'owner'", "ALTER TABLE users ADD COLUMN plan TEXT DEFAULT 'free'", 'ALTER TABLE deals ADD COLUMN agent_pct REAL DEFAULT 0']) try { db.exec(a); } catch {}
db.exec('DELETE FROM sessions WHERE expires<' + Date.now());
const PLANS = { free: { properties: 50, clients: 200, ai: 'optional (your own key)' }, pro: { properties: 500, clients: 2000, ai: 'optional' }, business: { properties: 'unlimited', clients: 'unlimited', ai: 'optional', team: true } };
const VERSION = '2.2', ERRLOG = [];
const ROLES = ['owner', 'agent', 'viewer']; // architecture only: v2 has a single owner per workspace
// Whitelisted columns per resource (also guards against SQL injection via keys)
const R = {
  properties: ['title','bhk','purpose','location','city','price','area_sqft','furnishing','status','owner_name','owner_phone','description','amenities','project_name','builder'],
  clients: ['name','phone','email','type','stage','source','pref_location','pref_bhk','budget_max','purpose','notes','last_contact','campaign_id'],
  followups: ['client_id','due_date','kind','note','done'],
  outreach: ['client_id','property_id','channel','body','status'],
  deals: ['client_id','property_id','stage','value','commission_pct','payment_status','deal_date','agent_pct'],
  campaigns: ['name','platform','budget','spent','status','start_date','end_date','property_id','notes'],
  content: ['campaign_id','kind','title','body','scheduled_date','status'],
  expenses: ['category','amount','expense_date','note'],
  visits: ['client_id','property_id','visit_at','agent','status','feedback','next_action'],
  memory: ['client_id','note'],
};
const EXTRA = {
  properties: ',(SELECT id FROM property_images WHERE property_id=x.id ORDER BY position,id LIMIT 1) cover_id,(SELECT COUNT(*) FROM property_images WHERE property_id=x.id) img_count',
  campaigns: ',(SELECT COUNT(*) FROM clients WHERE campaign_id=x.id) leads,(SELECT COUNT(*) FROM clients WHERE campaign_id=x.id AND stage=\'Converted\') converted',
  content: ',(SELECT name FROM campaigns WHERE id=x.campaign_id) campaign_name',
  visits: ',(SELECT name FROM clients WHERE id=x.client_id) client_name,(SELECT phone FROM clients WHERE id=x.client_id) client_phone,(SELECT title FROM properties WHERE id=x.property_id) property_title',
  memory: ',(SELECT name FROM clients WHERE id=x.client_id) client_name',
  followups: ',(SELECT phone FROM clients WHERE id=x.client_id) client_phone',
};
const ENUM = { bhk: ['2BHK','3BHK','4BHK'], stage: null, channel: ['WhatsApp','Email'], purpose: ['Sale','Rent'] };
const STAGES = ['New Lead','Contacted','Interested','Site Visit Scheduled','Negotiation','Converted','Lost'];
const DEAL_STAGES = ['Initial Discussion','Property Shortlisted','Site Visit','Negotiation','Token Received','Agreement','Registration','Deal Closed','Cancelled'];
const OUT_STATUS = ['Drafted','Sent manually','Response received','Interested','Meeting scheduled','No response'];
const REQ = { properties: ['title','bhk'], clients: ['name'], followups: ['due_date'], outreach: ['channel'], deals: [], campaigns: ['name'], content: ['kind'], expenses: ['amount'], visits: ['visit_at'], memory: ['note'] };

const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
const q = (sql, ...a) => db.prepare(sql).all(...a), one = (sql, ...a) => db.prepare(sql).get(...a), run = (sql, ...a) => db.prepare(sql).run(...a);
const today = () => { const d = new Date(), z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; }; // local date (India users: not UTC)
const send = (res, code, obj, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(obj)); };
class HttpErr extends Error { constructor(c, m) { super(m); this.code = c; } }

function validate(table, body, partial) {
  const out = {};
  for (const k of R[table]) if (body[k] !== undefined) out[k] = body[k] === '' ? null : body[k];
  if (!partial) for (const k of REQ[table]) if (out[k] == null) throw new HttpErr(400, `${k} is required`);
  for (const k of ['price','area_sqft','budget_max','value','commission_pct','budget','spent','amount','agent_pct']) if (out[k] != null && (isNaN(+out[k]) || +out[k] < 0)) throw new HttpErr(400, `${k} must be a positive number`);
  if (out.bhk && !ENUM.bhk.includes(out.bhk)) throw new HttpErr(400, 'bhk must be 2BHK, 3BHK or 4BHK');
  if (out.stage && table === 'clients' && !STAGES.includes(out.stage)) throw new HttpErr(400, 'invalid stage');
  if (out.stage && table === 'deals' && !DEAL_STAGES.includes(out.stage)) throw new HttpErr(400, 'invalid deal stage');
  if (out.status && table === 'outreach' && !OUT_STATUS.includes(out.status)) throw new HttpErr(400, 'invalid status');
  if (out.status && table === 'campaigns' && !['Planned','Running','Paused','Completed'].includes(out.status)) throw new HttpErr(400, 'invalid campaign status');
  if (out.status && table === 'content' && !['Draft','Scheduled','Posted manually'].includes(out.status)) throw new HttpErr(400, 'invalid content status');
  if (out.kind && table === 'content' && !['Instagram','Facebook','WhatsApp','Email','Other'].includes(out.kind)) throw new HttpErr(400, 'invalid content kind');
  if (out.channel && !ENUM.channel.includes(out.channel)) throw new HttpErr(400, 'channel must be WhatsApp or Email');
  if (out.email && !/^\S+@\S+\.\S+$/.test(out.email)) throw new HttpErr(400, 'invalid email');
  if (out.phone && !/^[+\d][\d\s-]{6,16}$/.test(out.phone)) throw new HttpErr(400, 'invalid phone');
  for (const k of ['due_date', 'visit_at', 'expense_date', 'scheduled_date']) if (out[k] && !/^\d{4}-\d{2}-\d{2}/.test(out[k])) throw new HttpErr(400, 'invalid date');
  if (out.status && table === 'visits' && !['Scheduled','Confirmed','Completed','Cancelled','Rescheduled'].includes(out.status)) throw new HttpErr(400, 'invalid visit status');
  if (out.agent_pct != null && +out.agent_pct > 100) throw new HttpErr(400, 'agent_pct must be 0-100');
  for (const k of ['client_id','property_id','campaign_id']) if (out[k] != null) { out[k] = +out[k]; const t = k === 'client_id' ? 'clients' : k === 'property_id' ? 'properties' : 'campaigns'; if (!one(`SELECT id FROM ${t} WHERE id=? AND user_id=?`, out[k], body._uid)) throw new HttpErr(400, `unknown ${k}`); }
  return out;
}
const act = (uid, cid, text) => { if (cid) run('INSERT INTO activities(user_id,client_id,text) VALUES(?,?,?)', uid, cid, text); };

function score(c, p) {
  let s = 0, why = [];
  if (c.budget_max) { if (p.price <= c.budget_max) { s += 40; why.push('within budget'); } else if (p.price <= c.budget_max * 1.1) { s += 15; why.push('up to 10% over budget'); } }
  if (c.pref_bhk && p.bhk === c.pref_bhk) { s += 30; why.push(`${p.bhk} matches`); }
  if (c.pref_location && p.location && (p.location + ' ' + (p.city || '')).toLowerCase().includes(c.pref_location.toLowerCase())) { s += 20; why.push('preferred location'); }
  if ((p.purpose || 'Sale') === (c.purpose || 'Sale')) { s += 10; why.push(`${p.purpose} listing`); } else s -= 30;
  return { score: Math.max(0, s), why };
}
function match(uid, c) {
  return q("SELECT * FROM properties WHERE user_id=? AND status='Available'", uid).map(p => ({ ...p, ...score(c, p) })).filter(p => p.score >= 40).sort((a, b) => b.score - a.score).slice(0, 10);
}
function matchClients(uid, p) {
  return q("SELECT * FROM clients WHERE user_id=? AND stage NOT IN ('Converted','Lost')", uid).map(c => ({ id: c.id, name: c.name, phone: c.phone, stage: c.stage, ...score(c, p) })).filter(x => x.score >= 40).sort((a, b) => b.score - a.score).slice(0, 10);
}

function reports(uid, from, to) {
  from = from || '0000-01-01'; to = (to || '9999-12-31') + 'T99';
  const cl = q('SELECT * FROM clients WHERE user_id=? AND created_at>=? AND created_at<=?', uid, from, to);
  const o = q('SELECT * FROM outreach WHERE user_id=? AND created_at>=? AND created_at<=?', uid, from, to);
  const pct = (a, b) => b ? Math.round(a * 1000 / b) / 10 : 0;
  const responded = o.filter(x => ['Response received','Interested','Meeting scheduled'].includes(x.status)).length;
  const sent = o.filter(x => x.status !== 'Drafted').length, converted = cl.filter(c => c.stage === 'Converted').length;
  const bySource = {}; cl.forEach(c => { const s = c.source || 'Unknown'; bySource[s] = bySource[s] || { leads: 0, converted: 0 }; bySource[s].leads++; if (c.stage === 'Converted') bySource[s].converted++; });
  const byStage = Object.fromEntries(STAGES.map(s => [s, cl.filter(c => c.stage === s).length]));
  const deals = q("SELECT * FROM deals WHERE user_id=? AND stage='Deal Closed' AND created_at>=? AND created_at<=?", uid, from, to);
  const revenue = deals.reduce((s, d) => s + d.value, 0), commission = deals.reduce((s, d) => s + d.value * d.commission_pct / 100, 0);
  return { leads: cl.length, byStage, bySource, outreach: { prepared: o.length, sent, responded, interested: o.filter(x => ['Interested','Meeting scheduled'].includes(x.status)).length, meetings: o.filter(x => x.status === 'Meeting scheduled').length, response_rate: pct(responded, sent) },
    conversion: { converted, rate: pct(converted, cl.length) }, deals_closed: deals.length, revenue, commission,
    visits: visitStats(uid, from, to), calls: callStats(uid, from, to), properties_perf: propPerf(uid), finance: finance(uid, from, to),
    campaigns: q("SELECT name,platform,budget,spent,status,(SELECT COUNT(*) FROM clients WHERE campaign_id=c.id) leads,(SELECT COUNT(*) FROM clients WHERE campaign_id=c.id AND stage='Converted') converted FROM campaigns c WHERE user_id=?", uid) };
}
function dashboard(uid) {
  const n = (sql, ...a) => one(sql, uid, ...a).n, t = today();
  const dealsOpen = q("SELECT * FROM deals WHERE user_id=? AND stage NOT IN ('Deal Closed','Cancelled')", uid), closed = q("SELECT * FROM deals WHERE user_id=? AND stage='Deal Closed'", uid);
  return { properties: n('SELECT COUNT(*) n FROM properties WHERE user_id=?'), available: n("SELECT COUNT(*) n FROM properties WHERE user_id=? AND status='Available'"), leads: n('SELECT COUNT(*) n FROM clients WHERE user_id=?'),
    new_today: n("SELECT COUNT(*) n FROM clients WHERE user_id=? AND date(created_at)=?", t), interested: n("SELECT COUNT(*) n FROM clients WHERE user_id=? AND stage IN ('Interested','Site Visit Scheduled','Negotiation')"),
    due_today: n('SELECT COUNT(*) n FROM followups WHERE user_id=? AND done=0 AND due_date=?', t), overdue: n('SELECT COUNT(*) n FROM followups WHERE user_id=? AND done=0 AND due_date<?', t),
    deals_open: dealsOpen.length, deals_closed: closed.length, revenue: closed.reduce((s, d) => s + d.value, 0), commission: closed.reduce((s, d) => s + d.value * d.commission_pct / 100, 0),
    pipeline_commission: dealsOpen.reduce((s, d) => s + d.value * d.commission_pct / 100, 0) };
}

function analytics(uid) {
  const days = [...Array(14)].map((_, i) => new Date(Date.now() - (13 - i) * 864e5).toISOString().slice(0, 10));
  const per = Object.fromEntries(q('SELECT date(created_at) d,COUNT(*) n FROM clients WHERE user_id=? GROUP BY d', uid).map(r => [r.d, r.n]));
  const months = [...Array(6)].map((_, i) => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - (5 - i)); return d.toISOString().slice(0, 7); });
  const rev = Object.fromEntries(months.map(m => [m, 0]));
  q("SELECT strftime('%Y-%m',COALESCE(deal_date,created_at)) m,SUM(value) v FROM deals WHERE user_id=? AND stage='Deal Closed' GROUP BY m", uid).forEach(r => { if (r.m in rev) rev[r.m] = r.v; });
  const funnel = Object.fromEntries(STAGES.map(st => [st, one('SELECT COUNT(*) n FROM clients WHERE user_id=? AND stage=?', uid, st).n]));
  const sources = {}; q("SELECT COALESCE(source,'Unknown') s,COUNT(*) n FROM clients WHERE user_id=? GROUP BY s", uid).forEach(r => sources[r.s] = r.n);
  const activity = q('SELECT a.text,a.created_at,(SELECT name FROM clients WHERE id=a.client_id) name FROM activities a WHERE a.user_id=? ORDER BY a.id DESC LIMIT 8', uid);
  const n = (sql, ...a) => one(sql, uid, ...a).n, t = today(), insights = [];
  const od = n('SELECT COUNT(*) n FROM followups WHERE user_id=? AND done=0 AND due_date<?', t); if (od) insights.push({ text: `${od} overdue follow-up${od > 1 ? 's' : ''}`, level: 'bad', link: 'followups' });
  const stale = n("SELECT COUNT(*) n FROM clients WHERE user_id=? AND stage NOT IN ('Converted','Lost') AND COALESCE(last_contact,date(created_at))<date('now','-7 day')"); if (stale) insights.push({ text: `${stale} lead${stale > 1 ? 's' : ''} not contacted in 7+ days`, level: 'warn', link: 'leads' });
  const ng = n("SELECT COUNT(*) n FROM deals WHERE user_id=? AND stage='Negotiation'"); if (ng) insights.push({ text: `${ng} deal${ng > 1 ? 's' : ''} in negotiation`, level: 'info', link: 'deals' });
  const vt = n("SELECT COUNT(*) n FROM visits WHERE user_id=? AND status IN ('Scheduled','Confirmed','Rescheduled') AND substr(visit_at,1,10)=?", t); if (vt) insights.push({ text: `${vt} site visit${vt > 1 ? 's' : ''} today`, level: 'info', link: 'visits' });
  const dr = n("SELECT COUNT(*) n FROM outreach WHERE user_id=? AND status='Drafted'"); if (dr) insights.push({ text: `${dr} message draft${dr > 1 ? 's' : ''} waiting to be sent`, level: 'info', link: 'outreach' });
  const c = one("SELECT * FROM clients WHERE user_id=? AND stage IN ('Interested','Site Visit Scheduled','Negotiation') ORDER BY COALESCE(last_contact,date(created_at)) ASC LIMIT 1", uid);
  const next = c ? { id: c.id, name: c.name, reason: `${c.stage} · last contact ${c.last_contact || 'never'} · ${match(uid, c).length} matching propert${match(uid, c).length === 1 ? 'y' : 'ies'}` } : null;
  return { leads_by_day: days.map(d => ({ d, n: per[d] || 0 })), revenue_by_month: months.map(m => ({ m, v: rev[m] })), funnel, sources, activity, insights, next };
}

const BK = ['properties', 'property_images', 'campaigns', 'content', 'clients', 'followups', 'outreach', 'deals', 'activities', 'expenses', 'visits', 'memory']; // AI key is never exported
function backup(uid) { const d = {}; for (const t of BK) d[t] = q(`SELECT * FROM ${t} WHERE user_id=?`, uid); return { app: 'estate-os', version: 2, exported_at: new Date().toISOString(), data: d }; }
function restore(uid, b) {
  if (!b || b.app !== 'estate-os' || !b.data) throw new HttpErr(400, 'Not an ESTATE OS backup file');
  const map = { properties: {}, clients: {}, campaigns: {} }, d = b.data;
  db.exec('BEGIN');
  try {
    for (const t of ['visits', 'expenses', 'memory', 'deals', 'outreach', 'followups', 'activities', 'content', 'clients', 'campaigns', 'property_images', 'properties']) run(`DELETE FROM ${t} WHERE user_id=?`, uid);
    const ins = (t, row, extra = {}) => { const cols = [...R[t] || ['client_id', 'text'], 'created_at'].filter(c => c in { ...row, ...extra }); const r = run(`INSERT INTO ${t}(user_id,${cols.join(',')}) VALUES(?${cols.map(() => ',?').join('')})`, uid, ...cols.map(c => (c in extra ? extra[c] : row[c]) ?? null)); return Number(r.lastInsertRowid); };
    for (const r of d.properties || []) map.properties[r.id] = ins('properties', r);
    for (const r of d.property_images || []) if (map.properties[r.property_id]) run('INSERT INTO property_images(user_id,property_id,data,position) VALUES(?,?,?,?)', uid, map.properties[r.property_id], r.data, r.position);
    const cm = id => map.clients[id] ?? null, pm = id => map.properties[id] ?? null, am = id => map.campaigns[id] ?? null;
    for (const r of d.campaigns || []) map.campaigns[r.id] = ins('campaigns', r, { property_id: pm(r.property_id) });
    for (const r of d.clients || []) map.clients[r.id] = ins('clients', r, { campaign_id: am(r.campaign_id) });
    for (const r of d.content || []) ins('content', r, { campaign_id: am(r.campaign_id) });
    for (const r of d.followups || []) ins('followups', r, { client_id: cm(r.client_id) });
    for (const r of d.outreach || []) ins('outreach', r, { client_id: cm(r.client_id), property_id: pm(r.property_id) });
    for (const r of d.deals || []) ins('deals', r, { client_id: cm(r.client_id), property_id: pm(r.property_id) });
    for (const r of d.activities || []) ins('activities', r, { client_id: cm(r.client_id) });
    for (const r of d.visits || []) ins('visits', r, { client_id: cm(r.client_id), property_id: pm(r.property_id) });
    for (const r of d.expenses || []) ins('expenses', r);
    for (const r of d.memory || []) ins('memory', r, { client_id: cm(r.client_id) });
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e instanceof HttpErr ? e : new HttpErr(400, 'Restore failed: ' + e.message); }
  return Object.fromEntries(BK.map(t => [t, (d[t] || []).length]));
}

// ---------- Excel/CSV import (Housing.com-style columns, tolerant header names) ----------
const nk = x => String(x ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const ALIAS = {
  clients: { name: ['name','fullname','customername','clientname','leadname','buyername','username'], phone: ['phone','mobile','mobileno','mobilenumber','phonenumber','contact','contactno','contactnumber','whatsapp','whatsappnumber'], email: ['email','emailid','emailaddress'], source: ['source','leadsource','portal','platform'], pref_location: ['locality','location','preferredlocation','area','sector','address'], pref_bhk: ['bhk','configuration','unittype','requirement','propertytype','bedrooms'], budget_max: ['budget','maxbudget','budgetmax','price','rent','expectedprice'], purpose: ['purpose','leadtype','intent','for','transactiontype','action','enquirytype'], notes: ['notes','note','message','remarks','comment','comments','propertyname','listing','project'] },
  properties: { title: ['title','propertytitle','listingtitle','name','headline'], project_name: ['project','projectname','society','societyname'], builder: ['builder','buildername','developer'], bhk: ['bhk','configuration','unittype','bedrooms','propertytype','type'], purpose: ['purpose','for','listingtype','transactiontype','availablefor'], location: ['locality','location','sector','area','address'], city: ['city'], price: ['price','rent','expectedprice','totalprice','amount','askingprice'], area_sqft: ['area','areasqft','carpetarea','superbuiltuparea','builtuparea','size','sqft'], furnishing: ['furnishing','furnished','furnishingstatus'], status: ['status','availability'], owner_name: ['owner','ownername'], owner_phone: ['ownerphone','ownermobile','ownercontact'], amenities: ['amenities','features'], description: ['description','details','about'] },
};
function mapRow(row, kind) { const out = {}, keys = Object.keys(row); for (const [f, al] of Object.entries(ALIAS[kind])) { const k = keys.find(k => al.includes(nk(k)) && String(row[k]).trim() !== ''); if (k) out[f] = String(row[k]).trim(); } return out; }
function parseMoney(v) { if (v == null || v === '') return null; const m = /([\d,]*\.?\d+)\s*(cr|crore|crores|l|lac|lacs|lakh|lakhs|k)?/i.exec(String(v).replace(/[₹\s]|rs\.?|inr/gi, '')); if (!m) return null; const n = parseFloat(m[1].replace(/,/g, '')), u = (m[2] || '').toLowerCase(); return Math.round(n * (/^cr/.test(u) ? 1e7 : /^l/.test(u) ? 1e5 : u === 'k' ? 1e3 : 1)); }
function parseBhk(v) { const m = /(\d+(?:\.\d+)?)\s*(?:bhk|bed|bedroom|rk)?/i.exec(String(v || '')); if (!m) return { bhk: null, raw: '' }; const n = Math.floor(parseFloat(m[1])); return { bhk: [2, 3, 4].includes(n) ? n + 'BHK' : null, raw: m[1] + ' BHK' }; }
const parsePurpose = v => /rent|lease|tenant/i.test(v || '') ? 'Rent' : 'Sale';
function normPhone(v) { let d = String(v || '').replace(/\D/g, ''); if (d.length === 12 && d.startsWith('91')) return '+' + d; if (d.length === 11 && d[0] === '0') d = d.slice(1); if (d.length === 10) return d; return d.length >= 11 && d.length <= 15 ? '+' + d : null; }
const last10 = p => String(p || '').replace(/\D/g, '').slice(-10);
function importClients(uid, rows, defSource) {
  const res = { added: 0, duplicates: 0, skipped: 0, errors: [] }; const seen = new Set(q('SELECT phone FROM clients WHERE user_id=? AND phone IS NOT NULL', uid).map(r => last10(r.phone)));
  rows.slice(0, 2000).forEach((row, i) => {
    try {
      const m = mapRow(row, 'clients'), phone = normPhone(m.phone), bh = parseBhk(m.pref_bhk), purpose = parsePurpose(m.purpose || m.notes);
      if (!m.name && !phone) { res.skipped++; return; }
      if (phone && seen.has(last10(phone))) { res.duplicates++; return; }
      const notes = [m.notes, bh.raw && !bh.bhk ? `Requirement: ${bh.raw}` : ''].filter(Boolean).join(' | ') || null;
      const d = validate('clients', { name: m.name || 'Lead ' + phone, phone, email: m.email, type: purpose === 'Rent' ? 'Tenant' : 'Buyer', source: m.source || defSource || 'Import', pref_location: m.pref_location, pref_bhk: bh.bhk, budget_max: parseMoney(m.budget_max), purpose, notes, _uid: uid }, false);
      const ks = Object.keys(d), r = run(`INSERT INTO clients(user_id${ks.map(k => ',' + k).join('')}) VALUES(?${ks.map(() => ',?').join('')})`, uid, ...ks.map(k => d[k]));
      act(uid, Number(r.lastInsertRowid), 'Imported lead' + (defSource ? ' from ' + defSource : '')); if (phone) seen.add(last10(phone)); res.added++;
    } catch (e) { res.skipped++; if (res.errors.length < 20) res.errors.push({ row: i + 2, reason: e.message }); }
  });
  return res;
}
function importProperties(uid, rows) {
  const res = { added: 0, duplicates: 0, skipped: 0, errors: [] }; const seen = new Set(q('SELECT title,location FROM properties WHERE user_id=?', uid).map(r => nk(r.title + r.location)));
  rows.slice(0, 2000).forEach((row, i) => {
    try {
      const m = mapRow(row, 'properties'), bh = parseBhk(m.bhk); if (!bh.bhk) throw new HttpErr(400, `BHK must be 2, 3 or 4 (got "${m.bhk || ''}")`);
      const title = m.title || [bh.bhk, m.project_name, m.location].filter(Boolean).join(' · '), key = nk(title + (m.location || ''));
      if (seen.has(key)) { res.duplicates++; return; }
      const f = m.furnishing ? (/^un|not/i.test(m.furnishing) ? 'Unfurnished' : /semi/i.test(m.furnishing) ? 'Semi-furnished' : /furnish/i.test(m.furnishing) ? 'Furnished' : null) : null;
      const st = /sold/i.test(m.status || '') ? 'Sold' : /rented/i.test(m.status || '') ? 'Rented' : /hold/i.test(m.status || '') ? 'On Hold' : 'Available';
      const d = validate('properties', { title, bhk: bh.bhk, purpose: parsePurpose(m.purpose), location: m.location, city: m.city, price: parseMoney(m.price), area_sqft: m.area_sqft ? parseFloat(String(m.area_sqft).replace(/[^\d.]/g, '')) || null : null, furnishing: f, status: st, owner_name: m.owner_name, owner_phone: m.owner_phone, project_name: m.project_name, builder: m.builder, amenities: m.amenities, description: m.description, _uid: uid }, false);
      const ks = Object.keys(d); run(`INSERT INTO properties(user_id${ks.map(k => ',' + k).join('')}) VALUES(?${ks.map(() => ',?').join('')})`, uid, ...ks.map(k => d[k])); seen.add(key); res.added++;
    } catch (e) { res.skipped++; if (res.errors.length < 20) res.errors.push({ row: i + 2, reason: e.message }); }
  });
  return res;
}
// Parses pasted Housing.com-style WhatsApp enquiry alerts: "Great news! NAME (PHONE) is interested in renting your 2.5 BHK Apartment located in LOCATION"
function parseLeadMessages(text) {
  const out = []; for (const b of String(text || '').split(/(?=Great news!)/i)) {
    const np = /Great news!\s*([^()\n]+?)\s*\(\s*\+?([\d\s-]{10,16})\s*\)/i.exec(b); if (!np || !/interested/i.test(b)) continue;
    const bh = /([\d.]+)\s*BHK/i.exec(b), loc = /located in\s+([\s\S]+?)(?:\n\s*\n|\s*Ready to|$)/i.exec(b), pt = /BHK\s+([A-Za-z ]+?)\s+located in/i.exec(b);
    out.push({ name: np[1].trim(), phone: np[2].replace(/\s|-/g, ''), purpose: /interested in\s+(renting|leasing)/i.test(b) || /\brent/i.test(b) ? 'Rent' : 'Sale', bhk: bh ? bh[1] + ' BHK' : '', property_type: pt ? pt[1].trim() : '', location: loc ? loc[1].replace(/\s+/g, ' ').replace(/[.!\s]+$/, '') : '' });
  } return out;
}
function finance(uid, from = '0000-01-01', to = '9999-12-31T99') {
  const dt = "COALESCE(deal_date,created_at)", deals = q(`SELECT * FROM deals WHERE user_id=? AND stage='Deal Closed' AND ${dt}>=? AND ${dt}<=?`, uid, from, to), cm = d => d.value * d.commission_pct / 100;
  const earned = deals.reduce((s, d) => s + cm(d), 0), agent = deals.reduce((s, d) => s + cm(d) * (d.agent_pct || 0) / 100, 0), pendingDeals = deals.filter(d => d.payment_status !== 'Received');
  const expenses = one('SELECT COALESCE(SUM(amount),0) n FROM expenses WHERE user_id=? AND COALESCE(expense_date,created_at)>=? AND COALESCE(expense_date,created_at)<=?', uid, from, to).n;
  const campaign = one('SELECT COALESCE(SUM(spent),0) n FROM campaigns WHERE user_id=? AND created_at>=? AND created_at<=?', uid, from, to).n;
  const months = [...Array(6)].map((_, i) => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - (5 - i)); return d.toISOString().slice(0, 7); });
  const all = q("SELECT * FROM deals WHERE user_id=? AND stage='Deal Closed'", uid), ex = q('SELECT amount,COALESCE(expense_date,created_at) d FROM expenses WHERE user_id=?', uid);
  return { deals_closed: deals.length, transaction_value: deals.reduce((s, d) => s + d.value, 0), commission_earned: earned, agent_commission: agent, pending_commission: pendingDeals.reduce((s, d) => s + cm(d), 0), expenses, campaign_spend: campaign, net_profit: earned - agent - expenses - campaign,
    pending_deals: pendingDeals.map(d => ({ id: d.id, value: d.value, commission: cm(d), payment_status: d.payment_status })),
    monthly: months.map(m => ({ m, commission: all.filter(d => (d.deal_date || d.created_at).slice(0, 7) === m).reduce((s, d) => s + cm(d) * (1 - (d.agent_pct || 0) / 100), 0), expenses: ex.filter(e => e.d.slice(0, 7) === m).reduce((s, e) => s + e.amount, 0) })) };
}
const visitStats = (uid, from, to) => q('SELECT status,COUNT(*) n FROM visits WHERE user_id=? AND visit_at>=? AND visit_at<=? GROUP BY status', uid, from, to);
const propPerf = uid => ({ by_status: q('SELECT status,COUNT(*) n FROM properties WHERE user_id=? GROUP BY status', uid), top: q("SELECT p.title,COUNT(d.id) deals,SUM(CASE WHEN d.stage='Deal Closed' THEN 1 ELSE 0 END) closed,(SELECT COUNT(*) FROM visits v WHERE v.property_id=p.id) visits FROM properties p LEFT JOIN deals d ON d.property_id=p.id WHERE p.user_id=? GROUP BY p.id ORDER BY deals DESC,visits DESC LIMIT 5", uid) });
// ---------- AI (optional, Gemini) ----------
const aiSettings = uid => one('SELECT * FROM ai_settings WHERE user_id=?', uid) || { enabled: 0, api_key: null, model: 'gemini-3.5-flash-lite', tone: 'Professional' };
const aiCtx = uid => ({ memory: q('SELECT note FROM memory WHERE user_id=? ORDER BY id DESC LIMIT 20', uid).map(r => r.note) });
async function viaAI(uid, method, ...args) {
  const prov = ai.get(aiSettings(uid), aiCtx(uid));
  try { return { body: await prov[method](...args), provider: prov.name }; } catch (e) { return { body: await ai.providers.manual[method](...args), provider: 'manual', ai_error: e.message }; }
}
async function aiAsk(uid, body) {
  const s = aiSettings(uid); if (!s.enabled || !s.api_key) throw new HttpErr(400, 'AI is not configured. Add your Gemini key in Settings → AI.');
  const prov = ai.get(s, aiCtx(uid)), t = String(body.task || ''), clip = x => String(x || '').slice(0, 4000);
  const cl = id => one('SELECT * FROM clients WHERE id=? AND user_id=?', +id, uid), pr = id => one('SELECT * FROM properties WHERE id=? AND user_id=?', +id, uid);
  try {
    if (t === 'requirement') { const j = await prov.ask(`Extract a real-estate buyer/tenant requirement from this text. Reply as JSON with keys: name, phone, budget_max (number in rupees or null), pref_bhk ("2BHK","3BHK","4BHK" or null), pref_location, purpose ("Sale" or "Rent"), notes. Use null when unknown, never guess.\nTEXT: ${clip(body.text)}`, { json: true }); let o; try { o = JSON.parse(j.replace(/```json|```/g, '')); } catch { throw new Error('AI returned an unreadable answer, try again'); }
      return { result: { name: o.name || null, phone: o.phone ? normPhone(o.phone) : null, budget_max: Number(o.budget_max) > 0 ? Number(o.budget_max) : null, pref_bhk: ['2BHK','3BHK','4BHK'].includes(o.pref_bhk) ? o.pref_bhk : null, pref_location: o.pref_location || null, purpose: o.purpose === 'Rent' ? 'Rent' : 'Sale', notes: o.notes || null } }; }
    if (t === 'strategy') { const p = body.property_id ? pr(body.property_id) : null; return { text: await prov.ask(`Create a practical 7-day marketing plan for an Indian real-estate agent${p ? ' to sell/rent this listing' : ''}. Channels: Instagram, Facebook, WhatsApp, email. Give day-by-day actions, 2 sample captions and a small budget split. ${p ? 'Listing: ' + JSON.stringify({ title: p.title, bhk: p.bhk, purpose: p.purpose, location: p.location, city: p.city, price: p.price, area_sqft: p.area_sqft, amenities: p.amenities }) : 'Listing data: ' + JSON.stringify(q("SELECT bhk,purpose,location,price FROM properties WHERE user_id=? AND status='Available' LIMIT 10", uid))}`) }; }
    if (t === 'followup') { const c = cl(body.client_id); if (!c) throw new HttpErr(400, 'unknown client'); const p = body.property_id ? pr(body.property_id) : null; return { text: await prov.ask(`Write a friendly WhatsApp follow-up (max 60 words) from the agent to this client. Client: ${JSON.stringify({ name: c.name, stage: c.stage, wants: c.pref_bhk, location: c.pref_location, budget: c.budget_max, last_contact: c.last_contact, notes: c.notes })}. Recent activity: ${JSON.stringify(q('SELECT text FROM activities WHERE client_id=? ORDER BY id DESC LIMIT 5', c.id).map(r => r.text))}. ${p ? 'Property to mention: ' + JSON.stringify({ title: p.title, price: p.price, location: p.location }) : ''} End with one clear next step.`) }; }
    if (t === 'explain') { const c = cl(body.client_id), p = pr(body.property_id); if (!c || !p) throw new HttpErr(400, 'unknown client/property'); return { text: await prov.ask(`In 3 short bullet points explain why this property does or does not suit this client. Use only these facts. Client: ${JSON.stringify({ wants: c.pref_bhk, location: c.pref_location, budget: c.budget_max, purpose: c.purpose })}. Property: ${JSON.stringify({ bhk: p.bhk, location: p.location, price: p.price, purpose: p.purpose, area: p.area_sqft })}`) }; }
    if (t === 'analyze') { const r = reports(uid, body.from, body.to); delete r.byStage.Lost; return { text: await prov.ask(`You are a business analyst for a real-estate agent. Analyse these verified numbers (no personal data), highlight 3 wins, 3 problems and 5 concrete next actions. Do not invent numbers. DATA: ${JSON.stringify(r)}`) }; }
    throw new HttpErr(400, 'unknown AI task');
  } catch (e) { if (e instanceof HttpErr) throw e; throw new HttpErr(502, String(e.message).split(s.api_key).join('***')); }
}

// ---------- call outcomes (after a phone call: log result, auto follow-up) ----------
const CALL_OUT = { no_answer: ['No answer', 1], interested: ['Interested', 2], call_later: ['Call later', 1], site_visit: ['Site visit fixed', 0], not_interested: ['Not interested', 0], wrong_number: ['Wrong number', 0] };
const CALL_LABELS = ['No answer', 'Interested', 'Call later', 'Site visit fixed', 'Not interested', 'Wrong number'];
function logCall(uid, c, body) {
  const o = CALL_OUT[body.outcome]; if (!o) throw new HttpErr(400, 'invalid outcome');
  const note = String(body.note || '').trim().slice(0, 300), reason = String(body.reason || '').trim().slice(0, 60);
  let fdate = body.followup_date || null; if (fdate && !/^\d{4}-\d{2}-\d{2}$/.test(fdate)) throw new HttpErr(400, 'invalid date');
  if (!fdate && o[1]) fdate = new Date(Date.now() + o[1] * 864e5).toISOString().slice(0, 10);
  const t = today(); let stage = c.stage;
  const closed = run("UPDATE followups SET done=1 WHERE user_id=? AND client_id=? AND done=0 AND kind='Call' AND due_date<=?", uid, c.id, t).changes; // this call fulfils due/overdue call follow-ups
  act(uid, c.id, `Call: ${o[0]}${reason ? ' (' + reason + ')' : ''}${note ? ' — ' + note : ''}`);
  if (!['no_answer', 'wrong_number'].includes(body.outcome)) run('UPDATE clients SET last_contact=? WHERE id=? AND user_id=?', t, c.id, uid);
  const setStage = x => { if (x !== stage) { act(uid, c.id, `Lead stage: ${stage} → ${x}`); run('UPDATE clients SET stage=? WHERE id=? AND user_id=?', x, c.id, uid); stage = x; } };
  if (body.outcome === 'interested' && ['New Lead', 'Contacted'].includes(stage)) setStage('Interested');
  if (['call_later', 'site_visit'].includes(body.outcome) && stage === 'New Lead') setStage('Contacted');
  if (body.outcome === 'not_interested') { setStage('Lost'); run('UPDATE clients SET notes=? WHERE id=? AND user_id=?', ((c.notes ? c.notes + ' | ' : '') + 'Lost' + (reason ? ': ' + reason : '')).slice(0, 1000), c.id, uid); fdate = null; }
  if (fdate) { run('INSERT INTO followups(user_id,client_id,due_date,kind,note) VALUES(?,?,?,?,?)', uid, c.id, fdate, 'Call', note || o[0]); act(uid, c.id, `Follow-up scheduled for ${fdate}`); }
  let attempts = 0; for (const r of q("SELECT text FROM activities WHERE user_id=? AND client_id=? AND text LIKE 'Call:%' ORDER BY id DESC LIMIT 6", uid, c.id)) { if (r.text.startsWith('Call: No answer')) attempts++; else break; }
  return { ok: 1, outcome: body.outcome, stage, followup_date: fdate, closed, attempts };
}
function callStats(uid, from, to) { const r = { total: 0 }; CALL_LABELS.forEach(l => r[l] = 0); q("SELECT text FROM activities WHERE user_id=? AND text LIKE 'Call:%' AND created_at>=? AND created_at<=?", uid, from, to).forEach(a => { const l = CALL_LABELS.find(x => a.text.startsWith('Call: ' + x)); if (l) { r[l]++; r.total++; } }); return r; }
function seedDemo(uid) {
  if (one('SELECT id FROM clients WHERE user_id=? AND demo=1', uid)) return false;
  const P = [['Sunrise Heights 2BHK','2BHK','Sale','Sector 62','Noida',6500000,1050],['Green Valley 3BHK','3BHK','Sale','Sector 137','Noida',9800000,1550],['Palm Residency 4BHK','4BHK','Sale','Sector 50','Gurgaon',21000000,2600],['City Nest 2BHK Rental','2BHK','Rent','Sector 62','Noida',22000,980]];
  P.forEach(p => run('INSERT INTO properties(user_id,title,bhk,purpose,location,city,price,area_sqft,demo) VALUES(?,?,?,?,?,?,?,?,1)', uid, ...p));
  [['Demo Amit Sharma','Buyer','Interested','Referral','Sector 62','2BHK',7000000,'Sale'],['Demo Priya Verma','Buyer','New Lead','Facebook','Sector 137','3BHK',10000000,'Sale'],['Demo Rahul Singh','Tenant','Contacted','99acres','Sector 62','2BHK',25000,'Rent']].forEach(c => run('INSERT INTO clients(user_id,name,type,stage,source,pref_location,pref_bhk,budget_max,purpose,demo) VALUES(?,?,?,?,?,?,?,?,?,1)', uid, ...c));
  return true;
}
const clearDemo = uid => { run('DELETE FROM clients WHERE user_id=? AND demo=1', uid); run('DELETE FROM properties WHERE user_id=? AND demo=1', uid); };

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.css': 'text/css' };
const cookie = (req, n) => (req.headers.cookie || '').split(';').map(s => s.trim().split('=')).find(x => x[0] === n)?.[1];
const attempts = {};

async function api(req, res, url) {
  const body = await new Promise((ok, no) => { let d = ''; req.on('data', c => { d += c; if (d.length > 2e7) { no(new HttpErr(413, 'too large')); req.destroy(); } }); req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch { no(new HttpErr(400, 'bad json')); } }); });
  const p = url.pathname.replace(/^\/api\//, '').split('/'), m = req.method, sec = { 'Set-Cookie': '' };
  if (p[0] === 'register' && m === 'POST') {
    if (!/^\S+@\S+\.\S+$/.test(body.email || '') || (body.password || '').length < 8) throw new HttpErr(400, 'Valid email and password (8+ chars) required');
    if (one('SELECT id FROM users WHERE email=?', body.email.toLowerCase())) throw new HttpErr(409, 'Email already registered');
    const salt = crypto.randomBytes(16).toString('hex'), r = run('INSERT INTO users(email,name,business,salt,hash) VALUES(?,?,?,?,?)', body.email.toLowerCase(), body.name || '', body.business || '', salt, hashPw(body.password, salt));
    return login(res, Number(r.lastInsertRowid));
  }
  if (p[0] === 'login' && m === 'POST') {
    const k = req.socket.remoteAddress + (body.email || ''); attempts[k] = (attempts[k] || []).filter(t => Date.now() - t < 6e5);
    if (attempts[k].length >= 8) throw new HttpErr(429, 'Too many attempts, try later');
    const u = one('SELECT * FROM users WHERE email=?', (body.email || '').toLowerCase());
    if (!u || !crypto.timingSafeEqual(Buffer.from(hashPw(body.password || '', u.salt), 'hex'), Buffer.from(u.hash, 'hex'))) { attempts[k].push(Date.now()); throw new HttpErr(401, 'Wrong email or password'); }
    return login(res, u.id);
  }
  if (p[0] === 'logout') { run('DELETE FROM sessions WHERE token=?', cookie(req, 'sid') || ''); return send(res, 200, { ok: 1 }, { 'Set-Cookie': 'sid=; Max-Age=0; Path=/' }); }
  const s = one('SELECT user_id FROM sessions WHERE token=? AND expires>?', cookie(req, 'sid') || '', Date.now());
  if (!s) throw new HttpErr(401, 'Not logged in');
  const uid = s.user_id; body._uid = uid;
  if (p[0] === 'me') { const u = one('SELECT id,email,name,business,role,plan FROM users WHERE id=?', uid); return send(res, 200, { ...u, limits: PLANS[u.plan] || PLANS.free, plans: PLANS, roles: ROLES }); }
  if (p[0] === 'meta') return send(res, 200, { STAGES, DEAL_STAGES, OUT_STATUS });
  if (p[0] === 'backup' && m === 'GET') return send(res, 200, backup(uid), { 'Content-Disposition': 'attachment; filename=estate-os-backup.json' });
  if (p[0] === 'restore' && m === 'POST') { if (body.confirm !== true) throw new HttpErr(400, 'confirm required'); return send(res, 200, { restored: restore(uid, body.backup) }); }
  if (p[0] === 'analytics') return send(res, 200, analytics(uid));
  if (p[0] === 'dashboard') return send(res, 200, dashboard(uid));
  if (p[0] === 'reports') return send(res, 200, reports(uid, url.searchParams.get('from'), url.searchParams.get('to')));
  if (p[0] === 'demo') { if (m === 'POST') return send(res, 200, { seeded: seedDemo(uid) }); if (m === 'DELETE') { clearDemo(uid); return send(res, 200, { ok: 1 }); } }
  if (p[0] === 'draft' && m === 'POST') {
    const c = one('SELECT * FROM clients WHERE id=? AND user_id=?', +body.client_id, uid); if (!c) throw new HttpErr(400, 'unknown client');
    const pr = body.property_id ? one('SELECT * FROM properties WHERE id=? AND user_id=?', +body.property_id, uid) : null;
    return send(res, 200, await viaAI(uid, 'draft', body.channel === 'Email' ? 'email' : 'whatsapp', c, pr));
  }
  if (p[0] === 'clients' && p[2] === 'call' && m === 'POST') { const c = one('SELECT * FROM clients WHERE id=? AND user_id=?', +p[1], uid); if (!c) throw new HttpErr(404, 'not found'); return send(res, 200, logCall(uid, c, body)); }
  if (p[0] === 'clients' && p[2] === 'matches') { const c = one('SELECT * FROM clients WHERE id=? AND user_id=?', +p[1], uid); if (!c) throw new HttpErr(404, 'not found'); return send(res, 200, match(uid, c)); }
  if (p[0] === 'clients' && p[2] === 'activities') return send(res, 200, q('SELECT * FROM activities WHERE user_id=? AND client_id=? ORDER BY id DESC', uid, +p[1]));
  if (p[0] === 'ai' && p[1] === 'settings') {
    if (m === 'PUT') {
      const cur = aiSettings(uid), key = body.api_key === undefined ? cur.api_key : (String(body.api_key).trim() || null), model = body.model === undefined ? cur.model : String(body.model).trim(), tone = body.tone === undefined ? cur.tone : body.tone;
      if (key && !/^[A-Za-z0-9_\-]{20,200}$/.test(key)) throw new HttpErr(400, 'That does not look like a valid API key');
      if (!/^[\w.\-]{3,60}$/.test(model)) throw new HttpErr(400, 'Invalid model name'); if (!['Professional', 'Friendly', 'Hinglish'].includes(tone)) throw new HttpErr(400, 'invalid tone');
      run('INSERT INTO ai_settings(user_id,api_key,model,enabled,tone) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET api_key=excluded.api_key,model=excluded.model,enabled=excluded.enabled,tone=excluded.tone', uid, key, model, body.enabled === undefined ? cur.enabled : (body.enabled ? 1 : 0), tone);
    }
    const a = aiSettings(uid); return send(res, 200, { enabled: !!a.enabled && !!a.api_key, wants_enabled: !!a.enabled, model: a.model, tone: a.tone, has_key: !!a.api_key, key_hint: a.api_key ? '…' + a.api_key.slice(-4) : '' });
  }
  if (p[0] === 'ai' && p[1] === 'test' && m === 'POST') {
    const a = aiSettings(uid); if (!a.api_key) throw new HttpErr(400, 'Add your Gemini API key first');
    try { const r = await ai.get({ ...a, enabled: 1 }, {}).ask('Reply with exactly the word: OK'); return send(res, 200, { ok: true, model: a.model, reply: String(r).slice(0, 40) }); } catch (e) { throw new HttpErr(502, String(e.message).split(a.api_key).join('***')); }
  }
  if (p[0] === 'ai' && p[1] === 'ask' && m === 'POST') return send(res, 200, await aiAsk(uid, body));
  if (p[0] === 'import' && p[1] === 'whatsapp' && m === 'POST') {
    const leads = parseLeadMessages(body.text); if (!leads.length) throw new HttpErr(400, 'No Housing.com-style enquiry found in that text');
    const r = importClients(uid, leads.map(l => ({ Name: l.name, Mobile: l.phone, Locality: l.location, BHK: l.bhk, Purpose: l.purpose, Notes: `Enquiry: ${[l.bhk, l.property_type].filter(Boolean).join(' ')} for ${l.purpose === 'Rent' ? 'rent' : 'sale'}${l.location ? ' in ' + l.location : ''}` })), 'Housing.com'); return send(res, 200, { found: leads.length, ...r });
  }
  if (p[0] === 'import' && m === 'POST') {
    if (!Array.isArray(body.rows) || !body.rows.length) throw new HttpErr(400, 'No rows to import');
    if (p[1] === 'clients') return send(res, 200, importClients(uid, body.rows, body.source));
    if (p[1] === 'properties') return send(res, 200, importProperties(uid, body.rows));
  }
  if (p[0] === 'search') {
    const qs = (url.searchParams.get('q') || '').replace(/[%_]/g, '').trim().slice(0, 60); if (qs.length < 2) return send(res, 200, { total: 0 });
    const L = `%${qs.replace(/[%_]/g, '')}%`, dg = qs.replace(/\D/g, ''), D = dg.length >= 4 ? `%${dg}%` : null, ph = "REPLACE(REPLACE(REPLACE(COALESCE(phone,''),'+',''),' ',''),'-','')", cn = 'EXISTS(SELECT 1 FROM clients c WHERE c.id=x.client_id AND c.name LIKE ?)', pt = 'EXISTS(SELECT 1 FROM properties p WHERE p.id=x.property_id AND p.title LIKE ?)';
    const out = {
      clients: q(`SELECT id,name,phone,stage,pref_location FROM clients x WHERE user_id=? AND (name LIKE ? OR email LIKE ? OR pref_location LIKE ? OR notes LIKE ? OR source LIKE ? OR (? IS NOT NULL AND ${ph} LIKE ?)) ORDER BY id DESC LIMIT 8`, uid, L, L, L, L, L, D, D),
      properties: q('SELECT id,title,bhk,price,purpose,location,city,status FROM properties WHERE user_id=? AND (title LIKE ? OR location LIKE ? OR city LIKE ? OR project_name LIKE ? OR builder LIKE ? OR owner_name LIKE ? OR owner_phone LIKE ? OR amenities LIKE ?) ORDER BY id DESC LIMIT 8', uid, L, L, L, L, L, L, L, L),
      deals: q(`SELECT x.id,x.stage,x.value,(SELECT name FROM clients WHERE id=x.client_id) client_name,(SELECT title FROM properties WHERE id=x.property_id) property_title FROM deals x WHERE x.user_id=? AND (${cn} OR ${pt}) ORDER BY x.id DESC LIMIT 8`, uid, L, L),
      followups: q(`SELECT x.id,x.due_date,x.note,x.done,(SELECT name FROM clients WHERE id=x.client_id) client_name FROM followups x WHERE x.user_id=? AND (x.note LIKE ? OR ${cn}) ORDER BY x.due_date DESC LIMIT 8`, uid, L, L),
      visits: q(`SELECT x.id,x.visit_at,x.status,(SELECT name FROM clients WHERE id=x.client_id) client_name,(SELECT title FROM properties WHERE id=x.property_id) property_title FROM visits x WHERE x.user_id=? AND (x.feedback LIKE ? OR x.next_action LIKE ? OR ${cn} OR ${pt}) ORDER BY x.visit_at DESC LIMIT 8`, uid, L, L, L, L),
      campaigns: q('SELECT id,name,platform,status FROM campaigns WHERE user_id=? AND (name LIKE ? OR platform LIKE ? OR notes LIKE ?) ORDER BY id DESC LIMIT 8', uid, L, L, L),
      content: q('SELECT id,kind,title,scheduled_date FROM content WHERE user_id=? AND (title LIKE ? OR body LIKE ?) ORDER BY id DESC LIMIT 8', uid, L, L),
      memory: q('SELECT id,note FROM memory WHERE user_id=? AND note LIKE ? ORDER BY id DESC LIMIT 8', uid, L),
    };
    out.total = Object.values(out).reduce((n, a) => n + a.length, 0); return send(res, 200, out);
  }
  if (p[0] === 'diag') return send(res, 200, { server_version: VERSION, counts: Object.fromEntries(['properties', 'clients', 'followups', 'visits', 'deals', 'campaigns', 'content', 'expenses', 'memory', 'outreach'].map(t => [t, one(`SELECT COUNT(*) n FROM ${t} WHERE user_id=?`, uid).n])), server_errors: ERRLOG.filter(e => e.uid === uid).slice(0, 10).map(({ t, path, msg }) => ({ t, path, msg })) });
  if (p[0] === 'finance') return send(res, 200, finance(uid, url.searchParams.get('from') || undefined, url.searchParams.get('to') ? url.searchParams.get('to') + 'T99' : undefined));
  if (p[0] === 'images') {
    const im = one('SELECT * FROM property_images WHERE id=? AND user_id=?', +p[1], uid); if (!im) throw new HttpErr(404, 'not found');
    if (m === 'DELETE') { run('DELETE FROM property_images WHERE id=?', im.id); return send(res, 200, { ok: 1 }); }
    const mt = /^data:(image\/\w+);base64,(.*)$/s.exec(im.data); res.writeHead(200, { 'Content-Type': mt[1], 'Cache-Control': 'private, max-age=86400' }); return res.end(Buffer.from(mt[2], 'base64'));
  }
  if (p[0] === 'properties' && p[2]) {
    const pr = one('SELECT * FROM properties WHERE id=? AND user_id=?', +p[1], uid); if (!pr) throw new HttpErr(404, 'not found');
    if (p[2] === 'matches') return send(res, 200, matchClients(uid, pr));
    if (p[2] === 'images' && m === 'GET') return send(res, 200, q('SELECT id FROM property_images WHERE property_id=? ORDER BY position,id', pr.id));
    if (p[2] === 'images' && m === 'POST') {
      if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(body.data || '') || body.data.length > 9e5) throw new HttpErr(400, 'Invalid or too large image');
      if (one('SELECT COUNT(*) n FROM property_images WHERE property_id=?', pr.id).n >= 10) throw new HttpErr(400, 'Max 10 photos per property');
      return send(res, 201, { id: Number(run('INSERT INTO property_images(user_id,property_id,data,position) VALUES(?,?,?,?)', uid, pr.id, body.data, Date.now()).lastInsertRowid) });
    }
  }
  if (p[0] === 'content-draft' && m === 'POST') {
    const pr = one('SELECT * FROM properties WHERE id=? AND user_id=?', +body.property_id, uid); if (!pr) throw new HttpErr(400, 'unknown property');
    return send(res, 200, await viaAI(uid, 'content', body.kind || 'Instagram', pr));
  }
  if (!R[p[0]]) throw new HttpErr(404, 'not found');
  const t = p[0], id = p[1] && +p[1];
  if (m === 'GET' && !id) {
    let sql = `SELECT x.*${t === 'followups' || t === 'outreach' || t === 'deals' ? ',(SELECT name FROM clients WHERE id=x.client_id) client_name' : ''}${t === 'deals' || t === 'outreach' ? ',(SELECT title FROM properties WHERE id=x.property_id) property_title' : ''}${EXTRA[t] || ''} FROM ${t} x WHERE x.user_id=?`; const a = [uid];
    for (const [k, v] of url.searchParams) if (k === 'search') { const f = t === 'properties' ? ['title','location','city','project_name'] : t === 'clients' ? ['name','phone','pref_location'] : null; if (f) { sql += ' AND (' + f.map(c => `x.${c} LIKE ?`).join(' OR ') + ')'; f.forEach(() => a.push(`%${v}%`)); } } else if (R[t].includes(k)) { sql += ` AND x.${k}=?`; a.push(v); }
    return send(res, 200, q(sql + ' ORDER BY x.id DESC LIMIT 500', ...a));
  }
  if (m === 'POST' && !id) {
    const d = validate(t, body, false), ks = Object.keys(d);
    const r = run(`INSERT INTO ${t}(user_id${ks.map(k => ',' + k).join('')}) VALUES(?${ks.map(() => ',?').join('')})`, uid, ...ks.map(k => d[k]));
    if (t === 'clients') act(uid, r.lastInsertRowid, 'Client added'); if (t === 'outreach') act(uid, d.client_id, `${d.channel} draft prepared`);
    if (t === 'followups') act(uid, d.client_id, `Follow-up scheduled for ${d.due_date}`); if (t === 'deals') act(uid, d.client_id, 'Deal created');
    if (t === 'visits') { act(uid, d.client_id, `Site visit scheduled for ${d.visit_at}`); if (d.client_id) run("UPDATE clients SET stage='Site Visit Scheduled' WHERE id=? AND user_id=? AND stage IN ('New Lead','Contacted','Interested')", d.client_id, uid); }
    return send(res, 201, { id: Number(r.lastInsertRowid) });
  }
  const row = one(`SELECT * FROM ${t} WHERE id=? AND user_id=?`, id, uid); if (!row) throw new HttpErr(404, 'not found');
  if (m === 'PUT') {
    const d = validate(t, body, true), ks = Object.keys(d); if (!ks.length) throw new HttpErr(400, 'nothing to update');
    run(`UPDATE ${t} SET ${ks.map(k => k + '=?').join(',')} WHERE id=? AND user_id=?`, ...ks.map(k => d[k]), id, uid);
    const cid = t === 'clients' ? id : row.client_id;
    if (d.stage && d.stage !== row.stage) act(uid, cid, `${t === 'deals' ? 'Deal' : 'Lead'} stage: ${row.stage} → ${d.stage}`);
    if (d.status && t === 'outreach' && d.status !== row.status) { act(uid, cid, `Message marked "${d.status}"`); if (d.status !== 'Drafted') run("UPDATE clients SET last_contact=? WHERE id=? AND user_id=?", today(), cid, uid); // automation: first manual send promotes New Lead -> Contacted
      if (d.status === 'Interested') run("UPDATE clients SET stage='Interested' WHERE id=? AND user_id=? AND stage IN ('New Lead','Contacted')", cid, uid); else if (d.status !== 'No response') run("UPDATE clients SET stage='Contacted' WHERE id=? AND user_id=? AND stage='New Lead'", cid, uid); }
    if (t === 'visits' && d.status && d.status !== row.status) act(uid, row.client_id, `Site visit ${d.status}`);
    if (t === 'followups' && d.done) act(uid, row.client_id, 'Follow-up completed');
    if (t === 'deals' && d.stage === 'Deal Closed') { run("UPDATE clients SET stage='Converted' WHERE id=? AND user_id=?", row.client_id, uid); if (row.property_id) run("UPDATE properties SET status='Sold' WHERE id=? AND user_id=?", row.property_id, uid); run('UPDATE deals SET deal_date=COALESCE(deal_date,?) WHERE id=?', today(), id); }
    return send(res, 200, { ok: 1 });
  }
  if (m === 'DELETE') { run(`DELETE FROM ${t} WHERE id=? AND user_id=?`, id, uid); return send(res, 200, { ok: 1 }); }
  throw new HttpErr(405, 'method not allowed');
}
function login(res, uid) {
  const tok = crypto.randomBytes(32).toString('hex'); run('INSERT INTO sessions VALUES(?,?,?)', tok, uid, Date.now() + 30 * 864e5);
  send(res, 200, { ok: 1 }, { 'Set-Cookie': `sid=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${30 * 86400}` });
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const f = path.join(__dirname, 'public', url.pathname === '/' ? 'index.html' : path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, ''));
    if (!f.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' }); fs.createReadStream(f).pipe(res);
  } catch (e) { if (!(e instanceof HttpErr)) { console.error(e); try { const sess = one('SELECT user_id FROM sessions WHERE token=?', cookie(req, 'sid') || ''); ERRLOG.unshift({ t: new Date().toISOString(), path: url.pathname.replace(/\d+/g, '#'), msg: String(e.message).slice(0, 200), uid: sess && sess.user_id }); ERRLOG.length = Math.min(ERRLOG.length, 50); } catch {} } send(res, e.code || 500, { error: e instanceof HttpErr ? e.message : 'Server error' }); }
});
if (require.main === module) server.listen(PORT, '0.0.0.0', () => console.log(`ESTATE OS running → http://localhost:${PORT}`));
module.exports = { server };

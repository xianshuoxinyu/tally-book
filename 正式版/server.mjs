import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import QRCode from 'qrcode';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const DB_PATH = process.env.DB_PATH || path.join(ROOT, 'data', 'tally.db');
const PUBLIC_DIR = path.join(ROOT, 'public');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'dev-admin-token';
const JWT_SECRET = process.env.JWT_SECRET || 'dev-jwt-secret-change-me';
const JWT_TTL_MS = 30 * 24 * 3600 * 1000;
const USE_HTTPS = process.env.HTTPS === '1';
const SSL_KEY = process.env.SSL_KEY || path.join(ROOT, 'data', 'ssl.key');
const SSL_CERT = process.env.SSL_CERT || path.join(ROOT, 'data', 'ssl.crt');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');

// ---------- schema（对应设计文档 §5.2；SQLite 用于本地测试运行） ----------
db.exec(`
CREATE TABLE IF NOT EXISTS sync_seq (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  next_rev INTEGER NOT NULL
);
INSERT OR IGNORE INTO sync_seq (id, next_rev) VALUES (1, 1);

CREATE TABLE IF NOT EXISTS user (
  id TEXT PRIMARY KEY,
  phone TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  display_name TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS invite (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('register','ledger')),
  ledger_id TEXT,
  role TEXT,
  expires_at INTEGER NOT NULL,
  used_by TEXT,
  used_at INTEGER,
  note TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_invite_hash ON invite(code_hash, type);

CREATE TABLE IF NOT EXISTS ledger (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('group','stall')),
  parent_id TEXT,
  owner_id TEXT NOT NULL,
  operator_user_id TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ledger_parent ON ledger(parent_id);

CREATE TABLE IF NOT EXISTS ledger_member (
  ledger_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','member')),
  joined_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ledger_id, user_id)
);

CREATE TABLE IF NOT EXISTS product (
  id TEXT PRIMARY KEY, ledger_id TEXT NOT NULL, name TEXT NOT NULL, unit TEXT NOT NULL,
  pack_type TEXT NOT NULL DEFAULT 'none', tare_per_scaled INTEGER NOT NULL DEFAULT 0,
  created_by TEXT, updated_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS market (
  id TEXT PRIMARY KEY, ledger_id TEXT NOT NULL, name TEXT NOT NULL,
  created_by TEXT, updated_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS day_close (
  id TEXT PRIMARY KEY, ledger_id TEXT NOT NULL, date TEXT NOT NULL, market_id TEXT,
  online_cents INTEGER NOT NULL DEFAULT 0, opening_cash_cents INTEGER NOT NULL DEFAULT 0,
  closing_cash_cents INTEGER NOT NULL DEFAULT 0, cash_add_cents INTEGER NOT NULL DEFAULT 0,
  cash_take_cents INTEGER NOT NULL DEFAULT 0, cash_sales_cents INTEGER NOT NULL DEFAULT 0,
  revenue_cents INTEGER NOT NULL DEFAULT 0, stock_counted INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'closed', closed_by TEXT, closed_at INTEGER, note TEXT,
  created_by TEXT, updated_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS day_leftover (
  id TEXT PRIMARY KEY, ledger_id TEXT NOT NULL, day_close_id TEXT NOT NULL, product_id TEXT NOT NULL,
  leftover_qty_scaled INTEGER NOT NULL DEFAULT 0, packs REAL,
  created_by TEXT, updated_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS purchase (
  id TEXT PRIMARY KEY, ledger_id TEXT NOT NULL, date TEXT NOT NULL, note TEXT,
  created_by TEXT, updated_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS purchase_expense (
  id TEXT PRIMARY KEY, ledger_id TEXT NOT NULL, purchase_id TEXT NOT NULL, date TEXT,
  category TEXT NOT NULL, amount_cents INTEGER NOT NULL DEFAULT 0, pay_method TEXT NOT NULL DEFAULT 'cash',
  note TEXT, created_by TEXT, updated_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS purchase_item (
  id TEXT PRIMARY KEY, ledger_id TEXT NOT NULL, purchase_id TEXT NOT NULL, product_id TEXT NOT NULL,
  pack_type TEXT NOT NULL DEFAULT 'none', pack_count REAL NOT NULL DEFAULT 0,
  gross_qty_scaled INTEGER NOT NULL DEFAULT 0, tare_qty_scaled INTEGER NOT NULL DEFAULT 0,
  qty_scaled INTEGER NOT NULL DEFAULT 0, input_price_cents INTEGER NOT NULL DEFAULT 0,
  amount_cents INTEGER NOT NULL DEFAULT 0, fee_share_cents INTEGER NOT NULL DEFAULT 0,
  unit_cost_cents INTEGER NOT NULL DEFAULT 0,
  created_by TEXT, updated_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS transfer (
  id TEXT PRIMARY KEY, ledger_id TEXT NOT NULL, stall_id TEXT NOT NULL, date TEXT NOT NULL, note TEXT,
  created_by TEXT, updated_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS transfer_item (
  id TEXT PRIMARY KEY, ledger_id TEXT NOT NULL, transfer_id TEXT NOT NULL, product_id TEXT NOT NULL,
  qty_scaled INTEGER NOT NULL DEFAULT 0, packs REAL, pack_type TEXT,
  created_by TEXT, updated_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS stall_price (
  id TEXT PRIMARY KEY, ledger_id TEXT NOT NULL, product_id TEXT NOT NULL, price_cents INTEGER NOT NULL DEFAULT 0,
  created_by TEXT, updated_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS loss (
  id TEXT PRIMARY KEY, ledger_id TEXT NOT NULL, bill_id TEXT, stall_id TEXT,
  date TEXT NOT NULL, product_id TEXT NOT NULL, qty_scaled INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '其他', note TEXT,
  created_by TEXT, updated_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS expense (
  id TEXT PRIMARY KEY, ledger_id TEXT NOT NULL, bill_id TEXT NOT NULL, date TEXT,
  category TEXT NOT NULL, amount_cents INTEGER NOT NULL DEFAULT 0, pay_method TEXT NOT NULL DEFAULT 'cash',
  note TEXT, created_by TEXT, updated_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_day_close_ledger ON day_close(ledger_id, date);
CREATE INDEX IF NOT EXISTS idx_leftover_bill ON day_leftover(day_close_id);
CREATE INDEX IF NOT EXISTS idx_purchase_ledger ON purchase(ledger_id, date);
CREATE INDEX IF NOT EXISTS idx_purchase_item_purchase ON purchase_item(purchase_id);
CREATE INDEX IF NOT EXISTS idx_purchase_exp_purchase ON purchase_expense(purchase_id);
CREATE INDEX IF NOT EXISTS idx_transfer_ledger ON transfer(ledger_id, stall_id, date);
CREATE INDEX IF NOT EXISTS idx_transfer_item_transfer ON transfer_item(transfer_id);
CREATE INDEX IF NOT EXISTS idx_expense_bill ON expense(bill_id);
CREATE INDEX IF NOT EXISTS idx_loss_ledger ON loss(ledger_id, date);
`);

const PRESET_PRODUCTS = [
  { name: '砂糖橘', pack_type: '筐', tare: 4.5 },
  { name: '苹果', pack_type: '纸箱', tare: 2.0 },
  { name: '香蕉', pack_type: '纸箱', tare: 2.0 },
  { name: '草莓', pack_type: '筐', tare: 4.5 },
  { name: '车厘子', pack_type: '纸箱', tare: 2.0 },
  { name: '柚子', pack_type: 'none', tare: 0 },
  { name: '甘蔗', pack_type: 'none', tare: 0 },
  { name: '猕猴桃', pack_type: '纸箱', tare: 2.0 }
];
const PRESET_MARKETS = ['开阳', '马场', '冯三', '羊昌'];

class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code || 'error'; }
}

const now = () => Date.now();
const uidv7 = () => {
  // 时间有序 UUIDv7（简化：毫秒时间戳 + 随机）
  const ms = Date.now();
  const bytes = crypto.randomBytes(16);
  const ts = Buffer.alloc(6);
  ts.writeUIntBE(ms, 0, 6);
  bytes[0] = ts[0]; bytes[1] = ts[1]; bytes[2] = ts[2];
  bytes[3] = ts[3]; bytes[4] = ts[4]; bytes[5] = ts[5];
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const normalizeCode = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const randomInviteCode = () => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  let s = '';
  for (let i = 0; i < 8; i++) {
    if (i === 4) s += '-';
    s += alphabet[bytes[i] % alphabet.length];
  }
  return s;
};
const b64url = (buf) => Buffer.from(buf).toString('base64url');
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 32).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function verifyPassword(pw, stored) {
  try {
    const parts = String(stored).split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const calc = crypto.scryptSync(pw, parts[1], 32);
    const target = Buffer.from(parts[2], 'hex');
    return calc.length === target.length && crypto.timingSafeEqual(calc, target);
  } catch { return false; }
}
function signJwt(payload) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}
function verifyJwt(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const expect = crypto.createHmac('sha256', JWT_SECRET).update(`${parts[0]}.${parts[1]}`).digest('base64url');
    const a = Buffer.from(parts[2]); const b = Buffer.from(expect);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < now()) return null;
    return payload;
  } catch { return null; }
}

function get(sql, ...params) { return db.prepare(sql).get(...params); }
function all(sql, ...params) { return db.prepare(sql).all(...params); }
function run(sql, ...params) { return db.prepare(sql).run(...params); }

function currentRev() {
  return get('SELECT next_rev FROM sync_seq WHERE id = 1').next_rev - 1;
}
function nextRev() {
  const r = get('SELECT next_rev FROM sync_seq WHERE id = 1').next_rev;
  run('UPDATE sync_seq SET next_rev = ? WHERE id = 1', r + 1);
  return r;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS'
  });
  res.end(body);
}
function sendError(res, status, message, code) {
  sendJson(res, status, { error: message, code: code || 'error' });
}
function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, '请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new HttpError(400, '请求 JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}
function authUser(req) {
  const hdr = req.headers['authorization'] || '';
  const m = /^Bearer\s+(.+)$/i.exec(hdr);
  if (!m) throw new HttpError(401, '未登录', 'unauthorized');
  const payload = verifyJwt(m[1]);
  if (!payload) throw new HttpError(401, '登录已过期，请重新登录', 'unauthorized');
  const u = get('SELECT id, phone, display_name, status FROM user WHERE id = ?', payload.sub);
  if (!u || u.status !== 'active') throw new HttpError(401, '账号不可用', 'unauthorized');
  return u;
}
function requireAdmin(req) {
  const hdr = req.headers['authorization'] || '';
  if (!hdr.startsWith('Bearer ') || hdr.slice(7) !== ADMIN_TOKEN) {
    throw new HttpError(401, '管理员 token 无效', 'admin_unauthorized');
  }
}
function publicUser(u) {
  return { id: u.id, phone: u.phone, display_name: u.display_name || '' };
}
function memberRole(groupId, userId) {
  const m = get('SELECT role FROM ledger_member WHERE ledger_id = ? AND user_id = ? AND deleted = 0', groupId, userId);
  return m ? m.role : null;
}
function requireGroupMember(userId, groupId) {
  const g = get("SELECT * FROM ledger WHERE id = ? AND type = 'group' AND deleted = 0", groupId);
  if (!g) throw new HttpError(404, '账本不存在');
  const role = memberRole(groupId, userId);
  if (!role) throw new HttpError(403, '不是该账本成员');
  return { group: g, role };
}
function requireGroupOwner(userId, groupId) {
  const r = requireGroupMember(userId, groupId);
  if (r.role !== 'owner') throw new HttpError(403, '仅总账 owner 可以操作');
  return r;
}
function ledgerWithGroup(userId, ledgerId) {
  const l = get('SELECT * FROM ledger WHERE id = ? AND deleted = 0', ledgerId);
  if (!l) throw new HttpError(404, '账本/分账不存在');
  const groupId = l.type === 'group' ? l.id : l.parent_id;
  const { group, role } = requireGroupMember(userId, groupId);
  return { ledger: l, group, role };
}
function groupsForUser(userId) {
  const groups = all("SELECT l.id, l.name, l.owner_id, l.created_at, lm.role FROM ledger_member lm JOIN ledger l ON l.id = lm.ledger_id WHERE lm.user_id = ? AND lm.deleted = 0 AND l.type = 'group' AND l.deleted = 0 ORDER BY l.created_at ASC", userId);
  return groups.map((g) => ({
    id: g.id, name: g.name, owner_id: g.owner_id, role: g.role,
    stalls: all("SELECT id, name, owner_id, operator_user_id FROM ledger WHERE parent_id = ? AND type = 'stall' AND deleted = 0 ORDER BY created_at ASC", g.id),
    members: all("SELECT lm.user_id, lm.role, lm.joined_at, u.phone, u.display_name FROM ledger_member lm JOIN user u ON u.id = lm.user_id WHERE lm.ledger_id = ? AND lm.deleted = 0 ORDER BY lm.joined_at ASC", g.id)
      .map((m) => ({ user_id: m.user_id, role: m.role, joined_at: m.joined_at, phone: m.phone, display_name: m.display_name }))
  }));
}
function createDefaultLedgerData(userId, groupId, groupName) {
  const t = now();
  const gid = uidv7();
  run('INSERT INTO ledger (id, name, type, parent_id, owner_id, operator_user_id, created_by, created_at, updated_at, rev, deleted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)',
    gid, groupName || '我的总账', 'group', null, userId, userId, userId, t, t, nextRev());
  run('INSERT INTO ledger_member (ledger_id, user_id, role, joined_at, deleted) VALUES (?, ?, ?, ?, 0)', gid, userId, 'owner', t);
  const sid = uidv7();
  run('INSERT INTO ledger (id, name, type, parent_id, owner_id, operator_user_id, created_by, created_at, updated_at, rev, deleted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)',
    sid, '默认分账', 'stall', gid, userId, userId, userId, t + 1, t + 1, nextRev());
  PRESET_PRODUCTS.forEach((p, i) => {
    run('INSERT INTO product (id, ledger_id, name, unit, pack_type, tare_per_scaled, created_by, updated_by, created_at, updated_at, rev, deleted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)',
      uidv7(), gid, p.name, '斤', p.pack_type, Math.round(p.tare * 100), userId, userId, t + 2 + i, t + 2 + i, nextRev());
  });
  PRESET_MARKETS.forEach((n, i) => {
    run('INSERT INTO market (id, ledger_id, name, created_by, updated_by, created_at, updated_at, rev, deleted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)',
      uidv7(), gid, n, userId, userId, t + 20 + i, t + 20 + i, nextRev());
  });
  return gid;
}

// ---------- 同步表白名单 ----------
const SYNC_TABLES = {
  product: ['id', 'ledger_id', 'name', 'unit', 'pack_type', 'tare_per_scaled', 'created_by', 'updated_by'],
  market: ['id', 'ledger_id', 'name', 'created_by', 'updated_by'],
  day_close: ['id', 'ledger_id', 'date', 'market_id', 'online_cents', 'opening_cash_cents', 'closing_cash_cents', 'cash_add_cents', 'cash_take_cents', 'cash_sales_cents', 'revenue_cents', 'stock_counted', 'status', 'closed_by', 'closed_at', 'note', 'created_by', 'updated_by'],
  day_leftover: ['id', 'ledger_id', 'day_close_id', 'product_id', 'leftover_qty_scaled', 'packs', 'created_by', 'updated_by'],
  purchase: ['id', 'ledger_id', 'date', 'note', 'created_by', 'updated_by'],
  purchase_item: ['id', 'ledger_id', 'purchase_id', 'product_id', 'pack_type', 'pack_count', 'gross_qty_scaled', 'tare_qty_scaled', 'qty_scaled', 'input_price_cents', 'amount_cents', 'fee_share_cents', 'unit_cost_cents', 'created_by', 'updated_by'],
  purchase_expense: ['id', 'ledger_id', 'purchase_id', 'date', 'category', 'amount_cents', 'pay_method', 'note', 'created_by', 'updated_by'],
  transfer: ['id', 'ledger_id', 'stall_id', 'date', 'note', 'created_by', 'updated_by'],
  transfer_item: ['id', 'ledger_id', 'transfer_id', 'product_id', 'qty_scaled', 'packs', 'pack_type', 'created_by', 'updated_by'],
  stall_price: ['id', 'ledger_id', 'product_id', 'price_cents', 'created_by', 'updated_by'],
  loss: ['id', 'ledger_id', 'bill_id', 'stall_id', 'date', 'product_id', 'qty_scaled', 'reason', 'note', 'created_by', 'updated_by'],
  expense: ['id', 'ledger_id', 'bill_id', 'date', 'category', 'amount_cents', 'pay_method', 'note', 'created_by', 'updated_by']
};
const GROUP_LEVEL_TABLES = new Set(['product', 'market', 'purchase', 'purchase_item', 'purchase_expense', 'transfer', 'transfer_item']);
const PULL_KEYS = {
  product: 'products', market: 'markets', day_close: 'day_close', day_leftover: 'day_leftover',
  purchase: 'purchase', purchase_item: 'purchase_item', purchase_expense: 'purchase_expense',
  transfer: 'transfer', transfer_item: 'transfer_item', stall_price: 'stall_price', loss: 'loss', expense: 'expense'
};
function allowedLedgerIds(groupId, stallIds, table) {
  if (GROUP_LEVEL_TABLES.has(table)) return [groupId];
  if (table === 'loss') return [groupId, ...stallIds];
  return stallIds;
}
function canUseLedgerId(groupId, stallIds, table, ledgerId) {
  if (typeof ledgerId !== 'string' || !ledgerId) return false;
  if (GROUP_LEVEL_TABLES.has(table)) return ledgerId === groupId;
  if (table === 'loss') return ledgerId === groupId || stallIds.includes(ledgerId);
  return stallIds.includes(ledgerId);
}

function handlePush(user, groupId, body) {
  const { group } = requireGroupMember(user.id, groupId);
  const stalls = all("SELECT id FROM ledger WHERE parent_id = ? AND type = 'stall' AND deleted = 0", groupId).map((s) => s.id);
  const ops = Array.isArray(body.ops) ? body.ops : [];
  if (ops.length > 1000) throw new HttpError(400, '单次同步操作过多（最多 1000 条）');
  const accepted = [];
  const t = now();
  db.exec('BEGIN');
  try {
    for (const op of ops) {
      const table = op && op.table;
      const cols = SYNC_TABLES[table];
      const id = op && op.id;
      if (!cols || !id || typeof id !== 'string') throw new HttpError(400, '同步操作格式错误');
      const opType = op.op === 'delete' ? 'delete' : 'upsert';
      if (opType === 'delete') {
        const row = get(`SELECT id, ledger_id FROM ${table} WHERE id = ?`, id);
        if (row) {
          if (!canUseLedgerId(groupId, stalls, table, row.ledger_id)) throw new HttpError(403, '无权操作该记录');
          const rev = nextRev();
          run(`UPDATE ${table} SET deleted = 1, updated_by = ?, updated_at = ?, rev = ? WHERE id = ?`, user.id, t, rev, id);
          accepted.push({ table, id, rev });
        } else {
          const rev = nextRev();
          accepted.push({ table, id, rev });
        }
      } else {
        const data = op.data || {};
        if (!canUseLedgerId(groupId, stalls, table, data.ledger_id)) throw new HttpError(400, '记录归属账本不匹配');
        const rev = nextRev();
        const insertCols = [...cols, 'created_at', 'updated_at', 'rev', 'deleted'];
        const vals = cols.map((c) => (data[c] === undefined ? null : data[c]));
        vals.push(data.created_at || t, t, rev, 0);
        const placeholders = insertCols.map(() => '?').join(', ');
        const updates = [...cols.filter((c) => c !== 'id'), 'updated_at', 'rev', 'deleted'].map((c) => `${c} = excluded.${c}`).join(', ');
        run(`INSERT INTO ${table} (${insertCols.join(', ')}) VALUES (${placeholders}) ON CONFLICT(id) DO UPDATE SET ${updates}`, ...vals);
        accepted.push({ table, id, rev });
      }
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { accepted, conflicts: [], cursor: currentRev() };
}

function handlePull(user, groupId, since) {
  const { group } = requireGroupMember(user.id, groupId);
  const stalls = all("SELECT id FROM ledger WHERE parent_id = ? AND type = 'stall' AND deleted = 0", groupId).map((s) => s.id);
  const changes = {};
  for (const [table, key] of Object.entries(PULL_KEYS)) {
    const allowed = allowedLedgerIds(groupId, stalls, table);
    if (!allowed.length) { changes[key] = []; continue; }
    const ph = allowed.map(() => '?').join(',');
    changes[key] = all(`SELECT * FROM ${table} WHERE ledger_id IN (${ph}) AND rev > ? ORDER BY rev ASC`, ...allowed, since);
  }
  const ledgers = all("SELECT id, name, type, parent_id, owner_id, operator_user_id, created_at, updated_at, rev, deleted FROM ledger WHERE (id = ? OR parent_id = ?) AND deleted = 0 ORDER BY created_at ASC", groupId, groupId)
    .filter((l) => l.id === groupId || l.type === 'stall');
  const members = all("SELECT lm.user_id, lm.role, lm.joined_at, u.phone, u.display_name FROM ledger_member lm JOIN user u ON u.id = lm.user_id WHERE lm.ledger_id = ? AND lm.deleted = 0 ORDER BY lm.joined_at ASC", groupId)
    .map((m) => ({ user_id: m.user_id, role: m.role, joined_at: m.joined_at, phone: m.phone, display_name: m.display_name }));
  return { cursor: currentRev(), changes, ledgers, members, group: { id: group.id, name: group.name, owner_id: group.owner_id } };
}

// ---------- 路由处理 ----------
const loginAttempts = new Map();
function checkLoginRate(phone) {
  const rec = loginAttempts.get(phone);
  if (!rec) return;
  if (rec.until && rec.until > now()) throw new HttpError(429, '登录失败次数过多，请稍后再试', 'rate_limited');
  if (rec.until && rec.until <= now()) loginAttempts.delete(phone);
}
function recordLoginFail(phone) {
  const rec = loginAttempts.get(phone) || { count: 0 };
  rec.count += 1;
  if (rec.count >= 10) { rec.until = now() + 10 * 60 * 1000; rec.count = 0; }
  loginAttempts.set(phone, rec);
}

async function handleApi(req, res, url) {
  const method = req.method;
  const p = url.pathname;
  if (method === 'OPTIONS') return sendJson(res, 200, {});

  if (method === 'GET' && p === '/health') return sendJson(res, 200, { ok: true, time: now() });

  // ---- admin invitations ----
  if (p === '/admin/invites') {
    requireAdmin(req);
    if (method === 'POST') {
      const body = await readBody(req);
      const count = Math.max(1, Math.min(50, Number(body.count) || 1));
      const days = Math.max(1, Math.min(365, Number(body.expires_in_days) || 30));
      const note = String(body.note || '').slice(0, 120);
      const t = now();
      const codes = [];
      const ids = [];
      db.exec('BEGIN');
      try {
        for (let i = 0; i < count; i++) {
          let code, hash;
          do { code = randomInviteCode(); hash = sha256(normalizeCode(code)); } while (get('SELECT id FROM invite WHERE code_hash = ?', hash));
          const id = uidv7();
          run("INSERT INTO invite (id, code_hash, type, ledger_id, role, expires_at, note, created_by, created_at, deleted) VALUES (?, ?, 'register', NULL, NULL, ?, ?, 'admin', ?, 0)",
            id, hash, t + days * 86400000, note, t);
          codes.push(code); ids.push(id);
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      return sendJson(res, 200, { codes, ids, expires_in_days: days });
    }
    if (method === 'GET') {
      const status = url.searchParams.get('status') || '';
      const t = now();
      let rows = all('SELECT id, type, ledger_id, expires_at, used_by, used_at, note, created_at, deleted FROM invite WHERE type = \'register\' ORDER BY created_at DESC');
      rows = rows.map((r) => ({
        id: r.id,
        status: r.deleted ? 'deleted' : (r.used_by ? 'used' : (r.expires_at <= t ? 'expired' : 'unused')),
        expires_at: r.expires_at, used_by: r.used_by, used_at: r.used_at,
        note: r.note, created_at: r.created_at
      }));
      if (status) rows = rows.filter((r) => r.status === status);
      return sendJson(res, 200, { invites: rows });
    }
  }
  let m = /^\/admin\/invites\/([^/]+)$/.exec(p);
  if (m && method === 'DELETE') {
    requireAdmin(req);
    const inv = get('SELECT * FROM invite WHERE id = ?', m[1]);
    if (!inv) throw new HttpError(404, '邀请码不存在');
    if (inv.used_by) throw new HttpError(400, '已使用的邀请码不能作废');
    run('UPDATE invite SET deleted = 1 WHERE id = ?', m[1]);
    return sendJson(res, 200, { ok: true });
  }

  // ---- auth ----
  if (method === 'POST' && p === '/auth/register') {
    const body = await readBody(req);
    const phone = String(body.phone || '').trim();
    const pw = String(body.password || '');
    const inviteInput = normalizeCode(body.invite_code);
    const displayName = String(body.display_name || '').trim().slice(0, 20);
    if (!/^1[3-9]\d{9}$/.test(phone)) throw new HttpError(400, '请输入正确的 11 位手机号');
    if (pw.length < 6 || pw.length > 72) throw new HttpError(400, '密码长度需为 6～72 位');
    if (!inviteInput) throw new HttpError(400, '请填写注册邀请码');
    if (get('SELECT id FROM user WHERE phone = ?', phone)) throw new HttpError(409, '该手机号已注册，请直接登录');
    const hash = sha256(inviteInput);
    const inv = get("SELECT * FROM invite WHERE code_hash = ? AND type = 'register' AND deleted = 0", hash);
    if (!inv || inv.used_by || inv.expires_at <= now()) throw new HttpError(400, '注册邀请码无效、已使用或已过期');
    const t = now();
    const uid = uidv7();
    db.exec('BEGIN');
    try {
      run('INSERT INTO user (id, phone, password_hash, status, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        uid, phone, hashPassword(pw), 'active', displayName || ('用户' + phone.slice(-4)), t, t);
      run('UPDATE invite SET used_by = ?, used_at = ? WHERE id = ?', uid, t, inv.id);
      createDefaultLedgerData(uid, null, '我的总账');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    const user = get('SELECT * FROM user WHERE id = ?', uid);
    const token = signJwt({ sub: uid, iat: now(), exp: now() + JWT_TTL_MS });
    return sendJson(res, 200, { token, user: publicUser(user), groups: groupsForUser(uid) });
  }
  if (method === 'POST' && p === '/auth/login') {
    const body = await readBody(req);
    const phone = String(body.phone || '').trim();
    const pw = String(body.password || '');
    if (!/^1[3-9]\d{9}$/.test(phone) || !pw) throw new HttpError(400, '请输入手机号和密码');
    checkLoginRate(phone);
    const u = get('SELECT * FROM user WHERE phone = ?', phone);
    if (!u || u.status !== 'active' || !verifyPassword(pw, u.password_hash)) {
      recordLoginFail(phone);
      throw new HttpError(400, '手机号或密码错误');
    }
    loginAttempts.delete(phone);
    const token = signJwt({ sub: u.id, iat: now(), exp: now() + JWT_TTL_MS });
    return sendJson(res, 200, { token, user: publicUser(u), groups: groupsForUser(u.id) });
  }
  if (method === 'GET' && p === '/me') {
    const u = authUser(req);
    return sendJson(res, 200, { user: publicUser(u), groups: groupsForUser(u.id) });
  }

  // ---- ledgers ----
  if (p === '/ledgers' && method === 'GET') {
    const u = authUser(req);
    return sendJson(res, 200, { groups: groupsForUser(u.id) });
  }
  if (p === '/ledgers' && method === 'POST') {
    const u = authUser(req);
    const body = await readBody(req);
    const name = String(body.name || '').trim().slice(0, 30);
    if (!name) throw new HttpError(400, '请填写名称');
    const type = body.type === 'group' ? 'group' : 'stall';
    if (type === 'group') {
      let gid;
      db.exec('BEGIN');
      try { gid = createDefaultLedgerData(u.id, null, name); db.exec('COMMIT'); }
      catch (e) { db.exec('ROLLBACK'); throw e; }
      const g = get('SELECT * FROM ledger WHERE id = ?', gid);
      return sendJson(res, 200, { ledger: g });
    }
    const parentId = String(body.parent_id || '');
    requireGroupOwner(u.id, parentId);
    let operator = body.operator_user_id || u.id;
    if (!memberRole(parentId, operator)) throw new HttpError(400, '负责人必须是该总账成员');
    const t = now();
    const sid = uidv7();
    run("INSERT INTO ledger (id, name, type, parent_id, owner_id, operator_user_id, created_by, created_at, updated_at, rev, deleted) VALUES (?, ?, 'stall', ?, ?, ?, ?, ?, ?, ?, 0)",
      sid, name, parentId, u.id, operator, u.id, t, t, nextRev());
    return sendJson(res, 200, { ledger: get('SELECT * FROM ledger WHERE id = ?', sid) });
  }
  if (p === '/ledgers' && method !== 'GET' && method !== 'POST') throw new HttpError(405, '方法不支持');

  m = /^\/ledgers\/([^/]+)$/.exec(p);
  if (m && (method === 'PATCH' || method === 'DELETE')) {
    const u = authUser(req);
    const lid = m[1];
    const { ledger, group } = ledgerWithGroup(u.id, lid);
    requireGroupOwner(u.id, group.id);
    if (ledger.type === 'group' && method === 'DELETE') throw new HttpError(400, '总账暂不支持删除');
    if (method === 'PATCH') {
      const body = await readBody(req);
      const t = now();
      if (body.name !== undefined) {
        const name = String(body.name || '').trim().slice(0, 30);
        if (!name) throw new HttpError(400, '名称不能为空');
        run('UPDATE ledger SET name = ?, updated_at = ?, rev = ? WHERE id = ?', name, t, nextRev(), lid);
      }
      if (body.operator_user_id !== undefined && ledger.type === 'stall') {
        const op = String(body.operator_user_id || '');
        if (!memberRole(group.id, op)) throw new HttpError(400, '负责人必须是该总账成员');
        run('UPDATE ledger SET operator_user_id = ?, updated_at = ?, rev = ? WHERE id = ?', op, t, nextRev(), lid);
      }
      return sendJson(res, 200, { ledger: get('SELECT * FROM ledger WHERE id = ?', lid) });
    }
    // DELETE stall only when empty
    if (ledger.type !== 'stall') throw new HttpError(400, '只能删除分账');
    const hasBills = get('SELECT id FROM day_close WHERE ledger_id = ? AND deleted = 0 LIMIT 1', lid);
    const hasLoss = get('SELECT id FROM loss WHERE ledger_id = ? AND deleted = 0 LIMIT 1', lid);
    const hasTransfers = get('SELECT id FROM transfer WHERE stall_id = ? AND deleted = 0 LIMIT 1', lid);
    if (hasBills || hasLoss || hasTransfers) throw new HttpError(400, '该分账已有记录，不能删除');
    run('UPDATE ledger SET deleted = 1, updated_at = ?, rev = ? WHERE id = ?', now(), nextRev(), lid);
    return sendJson(res, 200, { ok: true });
  }

  // members
  m = /^\/ledgers\/([^/]+)\/members$/.exec(p);
  if (m && method === 'GET') {
    const u = authUser(req);
    const lid = m[1];
    const { group } = ledgerWithGroup(u.id, lid);
    requireGroupMember(u.id, group.id);
    const members = all("SELECT lm.user_id, lm.role, lm.joined_at, u.phone, u.display_name FROM ledger_member lm JOIN user u ON u.id = lm.user_id WHERE lm.ledger_id = ? AND lm.deleted = 0 ORDER BY lm.joined_at ASC", group.id)
      .map((x) => ({ ...x }));
    return sendJson(res, 200, { members });
  }
  m = /^\/ledgers\/([^/]+)\/members\/([^/]+)$/.exec(p);
  if (m && method === 'DELETE') {
    const u = authUser(req);
    const lid = m[1]; const target = m[2];
    const { group } = ledgerWithGroup(u.id, lid);
    requireGroupOwner(u.id, group.id);
    const g = get('SELECT owner_id FROM ledger WHERE id = ?', group.id);
    if (target === g.owner_id) throw new HttpError(400, '不能移除总账 owner');
    const mem = get('SELECT * FROM ledger_member WHERE ledger_id = ? AND user_id = ? AND deleted = 0', group.id, target);
    if (!mem) throw new HttpError(404, '成员不存在');
    run('UPDATE ledger_member SET deleted = 1 WHERE ledger_id = ? AND user_id = ?', group.id, target);
    return sendJson(res, 200, { ok: true });
  }

  // ledger invites
  m = /^\/ledgers\/([^/]+)\/invites$/.exec(p);
  if (m && method === 'POST') {
    const u = authUser(req);
    const lid = m[1];
    const { ledger, group } = ledgerWithGroup(u.id, lid);
    if (ledger.type !== 'group') throw new HttpError(400, '请在总账上生成账本邀请码');
    requireGroupOwner(u.id, group.id);
    const body = await readBody(req);
    const days = Math.max(1, Math.min(30, Number(body.expires_in_days) || 7));
    const t = now();
    const code = randomInviteCode();
    const hash = sha256(normalizeCode(code));
    const id = uidv7();
    run("INSERT INTO invite (id, code_hash, type, ledger_id, role, expires_at, note, created_by, created_at, deleted) VALUES (?, ?, 'ledger', ?, 'member', ?, ?, ?, ?, 0)",
      id, hash, group.id, t + days * 86400000, '账本邀请', u.id, t);
    return sendJson(res, 200, { id, code, expires_at: t + days * 86400000 });
  }
  m = /^\/invites\/([^/]+)\/accept$/.exec(p);
  if (m && method === 'POST') {
    const u = authUser(req);
    const ic = normalizeCode(decodeURIComponent(m[1]));
    const hash = sha256(ic);
    const inv = get("SELECT * FROM invite WHERE code_hash = ? AND type = 'ledger' AND deleted = 0", hash);
    if (!inv || inv.used_by || inv.expires_at <= now()) throw new HttpError(400, '账本邀请码无效、已使用或已过期');
    const group = get("SELECT * FROM ledger WHERE id = ? AND type = 'group' AND deleted = 0", inv.ledger_id);
    if (!group) throw new HttpError(400, '该总账不存在');
    if (memberRole(group.id, u.id)) throw new HttpError(400, '你已经是该总账成员');
    const t = now();
    db.exec('BEGIN');
    try {
      run('INSERT INTO ledger_member (ledger_id, user_id, role, joined_at, deleted) VALUES (?, ?, ?, ?, 0) ON CONFLICT(ledger_id, user_id) DO UPDATE SET role = excluded.role, joined_at = excluded.joined_at, deleted = 0',
        group.id, u.id, inv.role || 'member', t);
      run('UPDATE invite SET used_by = ?, used_at = ? WHERE id = ?', u.id, t, inv.id);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return sendJson(res, 200, { group: groupsForUser(u.id).find((g) => g.id === group.id) });
  }

  // sync
  m = /^\/ledgers\/([^/]+)\/sync\/push$/.exec(p);
  if (m && method === 'POST') {
    const u = authUser(req);
    const body = await readBody(req);
    const out = handlePush(u, m[1], body);
    return sendJson(res, 200, out);
  }
  m = /^\/ledgers\/([^/]+)\/sync\/pull$/.exec(p);
  if (m && method === 'GET') {
    const u = authUser(req);
    const since = Number(url.searchParams.get('since') || 0);
    const out = handlePull(u, m[1], Number.isFinite(since) ? since : 0);
    return sendJson(res, 200, out);
  }

  throw new HttpError(404, '接口不存在');
}

function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: '方法不支持' });
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end('Forbidden'); return; }
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not Found'); return; }
    const ext = path.extname(filePath).toLowerCase();
    const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' }[ext] || 'application/octet-stream';
    const headers = { 'Content-Type': mime, 'Content-Length': st.size, 'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=300' };
    if (ext === '.js') headers['Service-Worker-Allowed'] = '/';
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end();
    else fs.createReadStream(filePath).pipe(res);
  });
}

function lanIPv4s() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const it of ifs[name] || []) {
      if (it.family === 'IPv4' && !it.internal) out.push(it.address);
    }
  }
  return out;
}

function ensureSelfSignedCert() {
  if (fs.existsSync(SSL_KEY) && fs.existsSync(SSL_CERT)) return;
  fs.mkdirSync(path.dirname(SSL_KEY), { recursive: true });
  const ips = ['IP:127.0.0.1', 'DNS:localhost', ...lanIPv4s().map((ip) => 'IP:' + ip)];
  const args = [
    'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-days', '3650', '-nodes',
    '-keyout', SSL_KEY, '-out', SSL_CERT,
    '-subj', '/CN=fruit-truck-ledger',
    '-addext', 'subjectAltName=' + ips.join(',')
  ];
  const r = spawnSync('openssl', args, { stdio: 'pipe' });
  if (r.status !== 0 || !fs.existsSync(SSL_KEY) || !fs.existsSync(SSL_CERT)) {
    throw new Error('生成自签证书失败（需要 openssl，或手动放置 ' + SSL_KEY + ' / ' + SSL_CERT + '）：' + (r.stderr || r.stdout || '').toString().slice(0, 300));
  }
}

let sslOpts = null;
if (USE_HTTPS) {
  ensureSelfSignedCert();
  sslOpts = { key: fs.readFileSync(SSL_KEY), cert: fs.readFileSync(SSL_CERT) };
}

const requestHandler = async (req, res) => {
  try {
    const proto = USE_HTTPS ? 'https' : 'http';
    const url = new URL(req.url, `${proto}://${req.headers.host || 'localhost'}`);
    const isApi = url.pathname === '/health' || url.pathname.startsWith('/auth/') || url.pathname.startsWith('/admin/') || url.pathname === '/me' || url.pathname.startsWith('/ledgers') || url.pathname.startsWith('/invites');
    if (isApi) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url);
    }
  } catch (e) {
    if (e instanceof HttpError) {
      sendError(res, e.status, e.message, e.code);
    } else {
      console.error('[error]', e);
      sendError(res, 500, '服务器内部错误');
    }
  }
};

const server = USE_HTTPS ? https.createServer(sslOpts, requestHandler) : http.createServer(requestHandler);

server.listen(PORT, HOST, async () => {
  const proto = USE_HTTPS ? 'https' : 'http';
  const localUrl = `${proto}://127.0.0.1:${PORT}`;
  const ips = lanIPv4s();
  const lanUrls = ips.map((ip) => `${proto}://${ip}:${PORT}`);
  console.log(`水果车小账本 · 正式测试版服务已启动${USE_HTTPS ? '（HTTPS，自签证书）' : ''}`);
  console.log(`  本机: ${localUrl}`);
  if (lanUrls.length) console.log(`  手机（同一 Wi-Fi）: ${lanUrls[0]}${lanUrls.length > 1 ? '（其他网卡：' + lanUrls.slice(1).join(' / ') + '）' : ''}`);
  console.log(`  数据库: ${DB_PATH}`);
  console.log(`  ADMIN_TOKEN: ${process.env.ADMIN_TOKEN ? '(已通过环境变量配置)' : ADMIN_TOKEN + '（默认开发用，请部署时修改）'}`);
  if (lanUrls.length) {
    try {
      const qr = await QRCode.toString(lanUrls[0], { type: 'terminal', small: true });
      console.log('  手机扫码访问：');
      console.log(qr);
    } catch (e) { /* 二维码生成失败不影响服务 */ }
  }
});

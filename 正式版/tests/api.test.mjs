import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const DB_PATH = path.join(os.tmpdir(), `tally-formal-test-${Date.now()}.db`);
const ADMIN_TOKEN = 'test-admin-token';

const server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
  env: { ...process.env, PORT: String(PORT), DB_PATH, ADMIN_TOKEN, JWT_SECRET: 'test-secret' },
  stdio: ['ignore', 'pipe', 'pipe']
});

async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('server did not start: ' + (server.stdout.read() || ''));
}

async function api(method, p, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

test.after(async () => {
  server.kill();
  await new Promise((r) => setTimeout(r, 150));
  try { fs.rmSync(DB_PATH, { force: true }); fs.rmSync(DB_PATH + '-wal', { force: true }); fs.rmSync(DB_PATH + '-shm', { force: true }); } catch {}
});

test('health', async () => {
  await waitHealth();
  const r = await api('GET', '/health');
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
});

test('admin invites require token and can be created', async () => {
  const bad = await api('POST', '/admin/invites', { count: 1 });
  assert.equal(bad.status, 401);
  const r = await api('POST', '/admin/invites', { count: 2, expires_in_days: 30, note: '测试' }, ADMIN_TOKEN);
  assert.equal(r.status, 200);
  assert.equal(r.data.codes.length, 2);
  globalThis.__inviteA = r.data.codes[0];
  globalThis.__inviteB = r.data.codes[1];
  const list = await api('GET', '/admin/invites?status=unused', undefined, ADMIN_TOKEN);
  assert.equal(list.status, 200);
  assert.ok(list.data.invites.length >= 2);
});

test('register with invite creates default ledger/stall/products/markets', async () => {
  const r = await api('POST', '/auth/register', {
    phone: '13800000001',
    password: 'secret123',
    invite_code: globalThis.__inviteA,
    display_name: '老板'
  });
  assert.equal(r.status, 200);
  assert.ok(r.data.token);
  assert.equal(r.data.groups.length, 1);
  const g = r.data.groups[0];
  assert.equal(g.role, 'owner');
  assert.equal(g.stalls.length, 1);
  assert.equal(g.members.length, 1);
  globalThis.__ownerToken = r.data.token;
  globalThis.__ownerUserId = r.data.user.id;
  globalThis.__groupId = g.id;
  globalThis.__stallId = g.stalls[0].id;
  // 二次使用同一邀请码应失败
  const again = await api('POST', '/auth/register', { phone: '13800000003', password: 'secret123', invite_code: globalThis.__inviteA });
  assert.equal(again.status, 400);
});

test('login works and wrong password fails', async () => {
  const bad = await api('POST', '/auth/login', { phone: '13800000001', password: 'wrong' });
  assert.equal(bad.status, 400);
  const ok = await api('POST', '/auth/login', { phone: '13800000001', password: 'secret123' });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.token);
});

test('ledger invite flow: member registers and joins the group', async () => {
  const inv = await api('POST', `/ledgers/${globalThis.__groupId}/invites`, { expires_in_days: 7 }, globalThis.__ownerToken);
  assert.equal(inv.status, 200);
  assert.ok(inv.data.code);
  const reg = await api('POST', '/auth/register', { phone: '13800000002', password: 'secret123', invite_code: globalThis.__inviteB, display_name: '老板娘' });
  assert.equal(reg.status, 200);
  globalThis.__memberToken = reg.data.token;
  const join = await api('POST', `/invites/${encodeURIComponent(inv.data.code)}/accept`, {}, globalThis.__memberToken);
  assert.equal(join.status, 200);
  assert.equal(join.data.group.role, 'member');
  const members = await api('GET', `/ledgers/${globalThis.__groupId}/members`, undefined, globalThis.__memberToken);
  assert.equal(members.status, 200);
  assert.equal(members.data.members.length, 2);
  // member 不能生成邀请码 / 移除成员
  const noInvite = await api('POST', `/ledgers/${globalThis.__groupId}/invites`, {}, globalThis.__memberToken);
  assert.equal(noInvite.status, 403);
  const other = members.data.members.find((m) => m.role === 'owner');
  const noRemove = await api('DELETE', `/ledgers/${globalThis.__groupId}/members/${other.user_id}`, undefined, globalThis.__memberToken);
  assert.equal(noRemove.status, 403);
});

test('sync push and pull between two devices', async () => {
  const gid = globalThis.__groupId;
  const sid = globalThis.__stallId;
  const t = Date.now();
  const ops = [
    { table: 'purchase', id: 'pu-1', op: 'upsert', data: { id: 'pu-1', ledger_id: gid, date: '2026-12-23', note: '早市', created_by: 'owner', created_at: t } },
    { table: 'purchase_item', id: 'pu-1-i0', op: 'upsert', data: { id: 'pu-1-i0', ledger_id: gid, purchase_id: 'pu-1', product_id: 'p-1', pack_type: '筐', pack_count: 2, gross_qty_scaled: 4300, tare_qty_scaled: 900, qty_scaled: 3400, input_price_cents: 230, amount_cents: 78200, fee_share_cents: 499, unit_cost_cents: 303, created_by: 'owner' } },
    { table: 'purchase_expense', id: 'pu-1-e0', op: 'upsert', data: { id: 'pu-1-e0', ledger_id: gid, purchase_id: 'pu-1', date: '2026-12-23', category: '油钱', amount_cents: 1500, pay_method: 'cash', note: '', created_by: 'owner' } },
    { table: 'day_close', id: 'bill-1', op: 'upsert', data: { id: 'bill-1', ledger_id: sid, date: '2026-12-23', market_id: 'mk-1', online_cents: 32000, opening_cash_cents: 20000, closing_cash_cents: 78000, cash_add_cents: 0, cash_take_cents: 0, cash_sales_cents: 58000, revenue_cents: 90000, stock_counted: 1, status: 'closed', closed_by: 'owner', closed_at: t, note: '', created_by: 'owner', created_at: t } },
    { table: 'day_leftover', id: 'bill-1-l0', op: 'upsert', data: { id: 'bill-1-l0', ledger_id: sid, day_close_id: 'bill-1', product_id: 'p-1', leftover_qty_scaled: 1500, packs: 0.5, created_by: 'owner' } },
    { table: 'expense', id: 'bill-1-e0', op: 'upsert', data: { id: 'bill-1-e0', ledger_id: sid, bill_id: 'bill-1', date: '2026-12-23', category: '摊位费', amount_cents: 1500, pay_method: 'cash', note: '', created_by: 'owner' } },
    { table: 'loss', id: 'loss-1', op: 'upsert', data: { id: 'loss-1', ledger_id: sid, bill_id: 'bill-1', stall_id: sid, date: '2026-12-23', product_id: 'p-1', qty_scaled: 300, reason: '烂掉', note: '', created_by: 'owner' } }
  ];
  const push = await api('POST', `/ledgers/${gid}/sync/push`, { device_id: 'dev-test', ops }, globalThis.__ownerToken);
  assert.equal(push.status, 200);
  assert.equal(push.data.accepted.length, ops.length);
  assert.ok(push.data.cursor > 0);
  const pull = await api('GET', `/ledgers/${gid}/sync/pull?since=0`, undefined, globalThis.__memberToken);
  assert.equal(pull.status, 200);
  assert.equal(pull.data.changes.purchase.length, 1);
  assert.equal(pull.data.changes.day_close.length, 1);
  assert.equal(pull.data.changes.day_leftover.length, 1);
  assert.equal(pull.data.changes.expense.length, 1);
  assert.equal(pull.data.changes.loss.length, 1);
  assert.ok(Array.isArray(pull.data.ledgers));
  assert.ok(Array.isArray(pull.data.members));
  // member 也可以 push
  const memberOps = [
    { table: 'day_close', id: 'bill-2', op: 'upsert', data: { id: 'bill-2', ledger_id: sid, date: '2026-12-23', market_id: 'mk-1', online_cents: 10000, opening_cash_cents: 20000, closing_cash_cents: 50000, cash_add_cents: 0, cash_take_cents: 0, cash_sales_cents: 30000, revenue_cents: 40000, stock_counted: 1, status: 'closed', closed_by: 'member', closed_at: t + 1, note: '', created_by: 'member', created_at: t + 1 } }
  ];
  const push2 = await api('POST', `/ledgers/${gid}/sync/push`, { device_id: 'dev-member', ops: memberOps }, globalThis.__memberToken);
  assert.equal(push2.status, 200);
  const pull2 = await api('GET', `/ledgers/${gid}/sync/pull?since=0`, undefined, globalThis.__ownerToken);
  assert.equal(pull2.status, 200);
  const dayClose = pull2.data.changes.day_close.map((r) => r.id);
  assert.ok(dayClose.includes('bill-1') && dayClose.includes('bill-2'));
  // 非成员无权访问
  const otherToken = (await api('POST', '/auth/login', { phone: '13800000002', password: 'secret123' })).data.token;
  const badPull = await api('GET', `/ledgers/${gid}/sync/pull?since=0`, undefined, otherToken.replace(/./g, 'x') + 'x');
  assert.equal(badPull.status, 401);
});

test('ledger management: owner rename works, member rename rejected, stall with records cannot be deleted', async () => {
  const gid = globalThis.__groupId;
  const sid = globalThis.__stallId;
  const rename = await api('PATCH', `/ledgers/${gid}`, { name: '老王水果摊' }, globalThis.__ownerToken);
  assert.equal(rename.status, 200);
  assert.equal(rename.data.ledger.name, '老王水果摊');
  const memberRename = await api('PATCH', `/ledgers/${sid}`, { name: '偷改' }, globalThis.__memberToken);
  assert.equal(memberRename.status, 403);
  const del = await api('DELETE', `/ledgers/${sid}`, undefined, globalThis.__ownerToken);
  assert.equal(del.status, 400);
  // 新建空分账可以删除
  const add = await api('POST', '/ledgers', { type: 'stall', parent_id: gid, name: '临时摊', operator_user_id: globalThis.__ownerUserId }, globalThis.__ownerToken);
  assert.equal(add.status, 200);
  const del2 = await api('DELETE', `/ledgers/${add.data.ledger.id}`, undefined, globalThis.__ownerToken);
  assert.equal(del2.status, 200);
});

test('admin invite status and delete unused', async () => {
  const created = await api('POST', '/admin/invites', { count: 1 }, ADMIN_TOKEN);
  const id = created.data.ids[0];
  const del = await api('DELETE', `/admin/invites/${id}`, undefined, ADMIN_TOKEN);
  assert.equal(del.status, 200);
  const list = await api('GET', '/admin/invites?status=deleted', undefined, ADMIN_TOKEN);
  assert.equal(list.status, 200);
  assert.ok(list.data.invites.some((x) => x.id === id));
});

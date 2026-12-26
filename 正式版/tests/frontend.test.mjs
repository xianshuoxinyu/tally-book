import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = 8798;
const BASE = `http://127.0.0.1:${PORT}`;
const DB_PATH = path.join(os.tmpdir(), `tally-formal-fe-${Date.now()}.db`);
const ADMIN_TOKEN = 'test-admin-token';

const server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
  env: { ...process.env, PORT: String(PORT), DB_PATH, ADMIN_TOKEN, JWT_SECRET: 'test-secret' },
  stdio: ['ignore', 'pipe', 'pipe']
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`${BASE}/health`); if (r.ok) return; } catch {}
    await sleep(120);
  }
  throw new Error('server did not start');
}

async function api(method, p, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map
  };
}
function makeDomStub() {
  const els = new Map();
  const makeEl = (id) => ({
    id, innerHTML: '', textContent: '', value: '', className: '', style: {},
    classList: { add(){}, remove(){}, contains(){ return false; } },
    setAttribute(){}, appendChild(){}, querySelectorAll(){ return []; }
  });
  return {
    getElementById(id){ if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); },
    createElement(tag){ return { tag, type: '', className: '', textContent: '', title: '', onclick: null, style: {} }; },
    addEventListener(){},
    visibilityState: 'visible'
  };
}

test.after(async () => {
  server.kill();
  await sleep(150);
  try { fs.rmSync(DB_PATH, { force: true }); fs.rmSync(DB_PATH + '-wal', { force: true }); fs.rmSync(DB_PATH + '-shm', { force: true }); } catch {}
});

test('frontend boot, sync, purchase, delete tombstone, stall management, bill sync', async () => {
  await waitHealth();
  const admin = await api('POST', '/admin/invites', { count: 2 }, ADMIN_TOKEN);
  assert.equal(admin.status, 200);
  const reg = await api('POST', '/auth/register', {
    phone: '13900000001', password: 'secret123', invite_code: admin.data.codes[0], display_name: '测试老板'
  });
  assert.equal(reg.status, 200);

  const storage = makeStorage();
  storage.setItem('ft_token_v1', reg.data.token);
  storage.setItem('ft_user_v1', JSON.stringify(reg.data.user));

  const dom = makeDomStub();
  const alerts = [];
  const origFetch = globalThis.fetch;
  // 在主 realm 直接挂全局（vm 独立 realm 的 Promise 与宿主 fetch 混用会挂起，测试环境用同 realm 运行）
  const saved = {};
  const overrides = {
    window: globalThis,
    localStorage: storage,
    document: dom,
    confirm: () => true,
    alert: (m) => alerts.push(m),
    scrollTo(){},
    addEventListener(){},
    removeEventListener(){},
    setInterval: () => 0,
    clearInterval(){},
    // 前端使用相对路径；测试环境补全为服务端地址
    fetch: (url, opts) => origFetch(String(url).startsWith('http') ? url : BASE + url, opts)
  };
  for (const [k, v] of Object.entries(overrides)) { saved[k] = globalThis[k]; globalThis[k] = v; }
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const code = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  vm.runInThisContext(code, { filename: 'index.html' });
  try {
    for (let i = 0; i < 60; i++) {
      if (globalThis.FT_DEBUG && globalThis.FT_DEBUG.auth().ready) break;
      await sleep(100);
    }
    const ft = globalThis.FT_DEBUG;
    assert.ok(ft && ft.auth().ready, 'frontend should become ready after boot');

    assert.equal(ft.S().products.length, 8);
    assert.equal(ft.S().stalls.length, 1);
    assert.equal(ft.S().groupName, '我的总账');
    assert.equal(ft.diffOps().length, 0);

    // 1) 商品改名 -> 自动同步
    ft.S().products[0].name = '砂糖橘X';
    ft.save();
    await ft.syncNow({});
    assert.equal(ft.diffOps().length, 0);
    const pull = await api('GET', `/ledgers/${ft.auth().activeGroupId}/sync/pull?since=0`, undefined, reg.data.token);
    assert.ok(pull.data.changes.products.some((p) => p.name === '砂糖橘X'), 'renamed product should be on server');

    // 2) 模拟一笔进货保存并同步
    const gid = ft.auth().activeGroupId;
    const pid = ft.S().products[0].id;
    ft.S().purchases.push({
      id: 'pu-fe-1', date: '2026-12-23', note: '早市',
      items: [{ productId: pid, packType: '筐', packCount: 2, grossQty: 43, tareQty: 9, qty: 34, inputPrice: 2.3, amountCents: 7820, feeShareCents: 499, unitCost: 2.3 }],
      expenses: [{ category: '油钱', amountCents: 1500, payMethod: 'cash', note: '' }],
      ts: Date.now(), createdBy: reg.data.user.id
    });
    ft.save();
    await ft.syncNow({});
    assert.equal(ft.diffOps().length, 0);
    const pull2 = await api('GET', `/ledgers/${gid}/sync/pull?since=0`, undefined, reg.data.token);
    assert.equal(pull2.data.changes.purchase.filter((r) => r.id === 'pu-fe-1').length, 1);
    assert.equal(pull2.data.changes.purchase_item.filter((r) => r.purchase_id === 'pu-fe-1').length, 1);
    assert.equal(pull2.data.changes.purchase_expense.filter((r) => r.purchase_id === 'pu-fe-1').length, 1);

    // 3) 删除该笔进货 -> 服务端软删墓碑
    ft.S().purchases = ft.S().purchases.filter((p) => p.id !== 'pu-fe-1');
    ft.save();
    await ft.syncNow({});
    const pull3 = await api('GET', `/ledgers/${gid}/sync/pull?since=0`, undefined, reg.data.token);
    const deletedRow = pull3.data.changes.purchase.find((r) => r.id === 'pu-fe-1');
    assert.ok(deletedRow, 'tombstone should exist');
    assert.equal(deletedRow.deleted, 1);

    // 4) 分账管理走 REST 接口
    dom.getElementById('newStallName').value = 'B 摊';
    await ft.addStall();
    assert.equal(ft.S().stalls.length, 2);

    // 5) 构造账单并同步（等价于收摊提交结果）
    const sid = ft.S().stalls[0].id;
    ft.S().bills.push({
      id: 'bill-fe-1', stallId: sid, date: '2026-12-23', marketId: ft.S().markets[0].id,
      onlineCents: 32000, openingCashCents: 20000, closingCashCents: 78000,
      cashAddCents: 0, cashTakeCents: 0, counted: true, status: 'closed',
      leftovers: [{ productId: pid, qty: 10, packs: 0.5 }],
      expenses: [{ category: '摊位费', amountCents: 1500, payMethod: 'cash', note: '' }],
      note: '', createdBy: reg.data.user.id, ts: Date.now()
    });
    ft.save();
    await ft.syncNow({});
    const pull4 = await api('GET', `/ledgers/${gid}/sync/pull?since=0`, undefined, reg.data.token);
    assert.equal(pull4.data.changes.day_close.filter((r) => r.id === 'bill-fe-1').length, 1);
    assert.equal(pull4.data.changes.day_leftover.filter((r) => r.day_close_id === 'bill-fe-1').length, 1);
    assert.equal(pull4.data.changes.expense.filter((r) => r.bill_id === 'bill-fe-1').length, 1);

    // 6) 第二个用户加入同一总账后可拉到同一批数据
    const inv = await api('POST', `/ledgers/${gid}/invites`, {}, reg.data.token);
    assert.equal(inv.status, 200);
    const reg2 = await api('POST', '/auth/register', {
      phone: '13900000002', password: 'secret123', invite_code: admin.data.codes[1], display_name: '测试老板娘'
    });
    assert.equal(reg2.status, 200);
    const join = await api('POST', `/invites/${encodeURIComponent(inv.data.code)}/accept`, {}, reg2.data.token);
    assert.equal(join.status, 200);
    const pull5 = await api('GET', `/ledgers/${gid}/sync/pull?since=0`, undefined, reg2.data.token);
    assert.equal(pull5.status, 200);
    assert.equal(pull5.data.changes.day_close.filter((r) => r.id === 'bill-fe-1').length, 1);
    assert.equal(pull5.data.changes.products.some((p) => p.name === '砂糖橘X'), true);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});

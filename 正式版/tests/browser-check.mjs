import puppeteer from 'puppeteer-core';
import crypto from 'node:crypto';

const PORT = process.env.PORT || '8787';
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'dev-admin-token';
const errors = [];
const phone = '139' + String(Math.floor(10000000 + Math.random() * 89999999));

// 先生成一个注册邀请码
const invRes = await fetch(BASE + '/admin/invites', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN_TOKEN },
  body: JSON.stringify({ count: 1, expires_in_days: 30, note: 'browser-check' })
});
const inv = await invRes.json();
if (!inv.codes || !inv.codes[0]) { console.error('生成邀请码失败', inv); process.exit(1); }
const inviteCode = inv.codes[0];

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu']
});
const page = await browser.newPage();
page.on('pageerror', (e) => errors.push({ type: 'pageerror', msg: e.message, stack: (e.stack || '').slice(0, 400) }));
page.on('console', (m) => { if (m.type() === 'error') errors.push({ type: 'console', msg: m.text() }); });
page.on('requestfailed', (r) => errors.push({ type: 'requestfailed', msg: r.url() + ' ' + (r.failure() && r.failure().errorText) }));

await page.setViewport({ width: 390, height: 844 });
await page.goto(BASE + '/', { waitUntil: 'networkidle2' });

// 切到注册并填写
await page.evaluate(() => { window.formalSetAuthMode('register'); });
await page.waitForSelector('#authPhone', { visible: true });
await page.type('#authPhone', phone);
await page.type('#authPassword', 'secret123');
await page.type('#authDisplayName', '浏览器测试');
await page.type('#authInvite', inviteCode);
await Promise.all([
  page.evaluate(() => { window.formalSubmitAuth(); }),
  new Promise((r) => setTimeout(r, 300))
]);
await page.waitForFunction(() => window.FT_DEBUG && window.FT_DEBUG.auth().ready, { timeout: 15000 });
console.log('registered & ready, group:', await page.evaluate(() => window.FT_DEBUG.S().groupName));

// localhost 属于安全上下文：Service Worker 应注册成功（手机上需 HTTPS=1）
const swState = await page.evaluate(async () => {
  if (!('serviceWorker' in navigator)) return 'unsupported';
  const reg = await navigator.serviceWorker.ready.catch(() => null);
  return reg ? 'registered' : 'failed';
});
console.log('service worker:', swState);

// 首页（新账号可能没有可提示的卡片）点击第一个提示图标 -> 弹窗 -> 关闭
const homeIcons = await page.evaluate(() => document.querySelectorAll('#view .hint-ic').length);
console.log('home hint icons:', homeIcons);
if (homeIcons > 0) {
  await page.click('#view .hint-ic');
  await page.waitForSelector('#hintModal .modal', { visible: true, timeout: 5000 });
  console.log('hint modal opened:', await page.evaluate(() => document.querySelector('#hintModal h3').textContent));
  await page.click('#hintModal .btn-primary');
  await new Promise((r) => setTimeout(r, 200));
}

// 日结页：图标位置与点击
await page.evaluate(() => { window.goTab('close'); });
await new Promise((r) => setTimeout(r, 300));
const closeIcons = await page.evaluate(() => Array.from(document.querySelectorAll('#view .hint-ic')).map((el) => ({
  text: el.textContent,
  prev: el.previousSibling && el.previousSibling.textContent ? el.previousSibling.textContent.trim().slice(0, 12) : '',
  inTitle: !!el.closest('h3') || !!el.closest('.draft-head') || !!el.closest('label')
})));
console.log('close page icons:', JSON.stringify(closeIcons));
if (closeIcons.length) {
  await page.click('#view .hint-ic');
  await page.waitForSelector('#hintModal .modal', { visible: true, timeout: 5000 });
  await page.click('#hintModal .btn-primary');
}

// 进货页
await page.evaluate(() => { window.goTab('buy'); });
await new Promise((r) => setTimeout(r, 300));
const buyIcons = await page.evaluate(() => Array.from(document.querySelectorAll('#view .hint-ic')).map((el) => ({
  inTitle: !!el.closest('h3'),
  afterText: el.previousSibling && el.previousSibling.nodeType === 3 ? el.previousSibling.textContent.trim().slice(0, 10) : ''
})));
console.log('buy page icons:', JSON.stringify(buyIcons));
if (buyIcons.length) {
  await page.click('#view .hint-ic');
  await page.waitForSelector('#hintModal .modal', { visible: true, timeout: 5000 });
  await page.click('#hintModal .btn-primary');
}

await new Promise((r) => setTimeout(r, 800));
console.log('captured errors:', JSON.stringify(errors, null, 2));
await browser.close();
if (errors.length) process.exit(2);
console.log('BROWSER CHECK PASSED');

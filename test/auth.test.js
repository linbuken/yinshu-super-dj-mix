'use strict';
/**
 * 本地接口守卫 · 单元测试
 *   node test/auth.test.js
 */
const assert = require('node:assert');
const A = require('../src/auth');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

const TOKEN = 'a'.repeat(64);
const PORT = 43117;
const base = { 'sec-fetch-site': 'same-origin', origin: `http://127.0.0.1:${PORT}`, cookie: `lyriclab_token=${TOKEN}` };

console.log('\n本地接口守卫 · 单元测试\n');

test('同源页面 + 正确 Cookie 放行', () => {
  const r = A.check({ headers: base, port: PORT, token: TOKEN });
  assert.strictEqual(r.ok, true);
});

test('同源页面 + 正确 Header 放行（不用 Cookie）', () => {
  const r = A.check({ headers: { 'sec-fetch-site': 'same-origin', 'x-lyriclab-token': TOKEN }, port: PORT, token: TOKEN });
  assert.strictEqual(r.ok, true);
});

test('跨站请求直接拒绝（即使带了正确 Cookie）', () => {
  const r = A.check({ headers: { ...base, 'sec-fetch-site': 'cross-site' }, port: PORT, token: TOKEN });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.status, 403);
  assert.strictEqual(r.code, 'cross-site');
});

test('同站但不同源也拒绝', () => {
  const r = A.check({ headers: { ...base, 'sec-fetch-site': 'same-site' }, port: PORT, token: TOKEN });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'cross-site');
});

test('Origin 不是本机端口时拒绝', () => {
  const r = A.check({ headers: { ...base, origin: 'http://evil.example' }, port: PORT, token: TOKEN });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.status, 403);
  assert.strictEqual(r.code, 'origin');
});

test('localhost 与 127.0.0.1 都算本机', () => {
  assert.strictEqual(A.check({ headers: { ...base, origin: `http://localhost:${PORT}` }, port: PORT, token: TOKEN }).ok, true);
});

test('同源但没有 Token 时 401', () => {
  const r = A.check({ headers: { 'sec-fetch-site': 'same-origin', origin: `http://127.0.0.1:${PORT}` }, port: PORT, token: TOKEN });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.status, 401);
  assert.strictEqual(r.code, 'token');
});

test('Cookie 里的 Token 不对时 401', () => {
  const r = A.check({ headers: { ...base, cookie: 'lyriclab_token=wrong' }, port: PORT, token: TOKEN });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'token');
});

test('没有 Origin / Sec-Fetch 的本机命令行请求放行', () => {
  const r = A.check({ headers: { host: `127.0.0.1:${PORT}` }, port: PORT, token: TOKEN });
  assert.strictEqual(r.ok, true);
});

test('直接地址栏打开（Sec-Fetch-Site: none）带 Cookie 放行', () => {
  const r = A.check({ headers: { 'sec-fetch-site': 'none', cookie: `lyriclab_token=${TOKEN}` }, port: PORT, token: TOKEN });
  assert.strictEqual(r.ok, true);
});

test('Cookie 解析：多值、空格、URL 编码', () => {
  const c = A.parseCookies('a=1; lyriclab_token=abc%20def; b=2');
  assert.strictEqual(c.a, '1');
  assert.strictEqual(c.lyriclab_token, 'abc def');
  assert.strictEqual(c.b, '2');
});

test('Cookie 头带 HttpOnly / SameSite=Strict', () => {
  const s = A.cookie(TOKEN);
  assert.ok(s.includes('HttpOnly'));
  assert.ok(s.includes('SameSite=Strict'));
  assert.ok(s.includes('Path=/'));
  assert.ok(s.includes(`lyriclab_token=${TOKEN}`));
});

test('Token 长度足够且每次不同', () => {
  const a = A.newToken(), b = A.newToken();
  assert.strictEqual(a.length, 64);
  assert.notStrictEqual(a, b);
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
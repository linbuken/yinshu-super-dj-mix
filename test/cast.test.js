'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { makeCastStore } = require('../src/cast');

const tmp = path.join(__dirname, '..', 'out', 'test-cast');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

let balance = 1000;
const account = { charge(cost) { balance -= cost; return { cost, balance }; } };
const cast = makeCastStore(tmp);

console.log('\n无线投屏授权 · 单元测试\n');

test('未购买时无授权', () => {
  assert.strictEqual(cast.summary('d1').active, false);
  assert.strictEqual(cast.summary('d1').packages.length, 3);
});

test('购买 7 天授权并扣积分', () => {
  const r = cast.purchase('cast-7', { account, deviceId: 'd1', deviceName: '电脑 A' });
  assert.strictEqual(r.summary.active, true);
  assert.strictEqual(r.summary.daysLeft, 7);
  assert.strictEqual(balance, 901);
});

test('其他设备不可用', () => {
  assert.strictEqual(cast.summary('d2').active, false);
  assert.strictEqual(cast.summary('d2').otherDevice, true);
});

test('同设备续费顺延', () => {
  const before = cast.summary('d1').expiresAt;
  const r = cast.purchase('cast-7', { account, deviceId: 'd1' });
  assert.ok(r.summary.expiresAt > before);
  assert.ok(r.summary.daysLeft >= 14);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
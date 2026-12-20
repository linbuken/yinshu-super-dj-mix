'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { makeDeviceStore } = require('../src/device');

const tmp = path.join(__dirname, '..', 'out', 'test-device');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\n设备绑定 · 单元测试\n');
const dev = makeDeviceStore(tmp);
const ACC = 'FY20260086';

test('绑定当前设备', () => {
  const s = dev.bind(ACC, { id: 'd1', name: '电脑 A' });
  assert.strictEqual(s.count, 1);
  assert.strictEqual(s.devices[0].current, true);
  assert.ok(dev.has(ACC, 'd1'));
});

test('最多绑定 3 台', () => {
  dev.bind(ACC, { id: 'd2', name: '电脑 B' });
  dev.bind(ACC, { id: 'd3', name: '电脑 C' });
  assert.throws(() => dev.bind(ACC, { id: 'd4', name: '电脑 D' }), /最多绑定/);
});

test('解绑其他设备', () => {
  const s = dev.unbindOthers(ACC, 'd1');
  assert.strictEqual(s.count, 1);
  assert.strictEqual(s.devices[0].id, 'd1');
});

test('解绑指定设备', () => {
  dev.unbind(ACC, 'd1');
  assert.strictEqual(dev.summary(ACC, 'd1').count, 0);
  assert.strictEqual(dev.has(ACC, 'd1'), false);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
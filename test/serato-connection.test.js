'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describeSeratoConnection } = require('../src/serato-connection');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};
const baseRem = { running: true, listening: 1234, connected: false, error: '' };

console.log('\nSerato 连接阶段 · 单元测试\n');

test('已连接', () => {
  const c = describeSeratoConnection({ running: true }, { ...baseRem, connected: true });
  assert.equal(c.phase, 'connected');
  assert.equal(c.canReconnect, false);
});

test('Serato 运行且广播就绪：等待激活并给出 External Control 提示', () => {
  const c = describeSeratoConnection({ running: true }, baseRem);
  assert.equal(c.phase, 'waiting-activate');
  assert.match(c.reason, /External Control/);
  assert.match(c.reason, /YINSHU/);
  assert.equal(c.canReconnect, true);
});

test('Serato 未运行：idle，不误判为已连接', () => {
  const c = describeSeratoConnection({ running: false, connected: true }, baseRem);
  assert.equal(c.phase, 'idle');
  assert.equal(c.canReconnect, true);
});

test('进程在运行但广播未启动：connecting', () => {
  const c = describeSeratoConnection({ running: true }, { running: false, listening: 0, connected: false, error: '' });
  assert.equal(c.phase, 'connecting');
});

test('用户主动停止：stopped 优先于其它状态', () => {
  const c = describeSeratoConnection({ running: true }, baseRem, { autoDisabled: true });
  assert.equal(c.phase, 'stopped');
});

test('广播异常：failed 并带原因', () => {
  const c = describeSeratoConnection({ running: true }, { ...baseRem, error: 'mDNS 广播失败' });
  assert.equal(c.phase, 'failed');
  assert.match(c.reason, /mDNS/);
});

test('刚断开 15 秒内：reconnecting', () => {
  const now = 100000;
  const c = describeSeratoConnection({ running: true }, {
    ...baseRem, lastConnectedAt: now - 5000, lastSessionClosedAt: now - 1000
  }, { now });
  assert.equal(c.phase, 'reconnecting');
});

test('连接教学包含 External Control 激活步骤与重连/停止入口', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'track-sync.js'), 'utf8');
  assert.match(src, /External Control/);
  assert.match(src, /YINSHU/);
  assert.match(src, /serato-reconnect/);
  assert.match(src, /serato-stop/);
});

test('首页自动连接不再提前标记已连接，并支持 stopped/waiting-activate', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'home.js'), 'utf8');
  assert.match(src, /conn\.phase === 'stopped'/);
  assert.match(src, /phase === 'waiting-activate'/);
  assert.match(src, /\/api\/serato\/' \+ \(useReconnect \? 'reconnect' : 'connect'\)/);
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
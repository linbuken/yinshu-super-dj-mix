'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { makeScreen } = require('../src/screen');

const tmp = path.join(__dirname, '..', 'out', 'test-screen');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\n大屏状态与祝福墙 · 单元测试\n');
const screen = makeScreen(tmp);

test('默认状态', () => {
  const s = screen.read();
  assert.strictEqual(s.welcome.show, false);
  assert.strictEqual(s.blackout, false);
  assert.strictEqual(s.brightness, 100);
});

test('更新欢迎词/黑场/亮度', () => {
  const s = screen.update({ welcome: { show: true, text: '测试欢迎' }, blackout: true, brightness: 61 });
  assert.strictEqual(s.welcome.show, true);
  assert.strictEqual(s.welcome.text, '测试欢迎');
  assert.strictEqual(s.blackout, true);
  assert.strictEqual(s.brightness, 61);
});

test('发送祝福并去重', () => {
  const b = screen.bless({ text: '生日快乐', from: '观众A' });
  assert.strictEqual(b.text, '生日快乐');
  assert.strictEqual(screen.read().blessings.length, 1);
  assert.throws(() => screen.bless({ text: '生日快乐', from: '观众A' }), /刚发过/);
});

test('清空祝福', () => {
  screen.clearBlessings();
  assert.strictEqual(screen.read().blessings.length, 0);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
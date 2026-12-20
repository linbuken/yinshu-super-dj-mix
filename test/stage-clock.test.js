'use strict';
/**
 * 现场时钟（微调速率追偏差）· 单元测试
 *   node test/stage-clock.test.js
 */
const assert = require('node:assert');
const { create } = require('../public/stage-clock');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\n现场时钟 · 单元测试\n');

test('暂停时直接对齐', () => {
  const c = create();
  c.update({ playing: false, currentTimeMs: 1234, rate: 1 }, 5000);
  assert.strictEqual(c.now(9000), 1234);
});

test('开始播放从目标时间起步', () => {
  const c = create();
  c.update({ playing: true, currentTimeMs: 1000, rate: 1 }, 1000);
  assert.strictEqual(c.now(1500), 1500);
});

test('小偏差不硬跳，改为微调速率追赶', () => {
  const c = create();
  c.update({ playing: true, currentTimeMs: 1000, rate: 1 }, 1000);
  const before = c.now(1200);
  c.update({ playing: true, currentTimeMs: 1220, rate: 1 }, 1200);
  const after = c.now(1200);
  assert.ok(Math.abs(after - before) < 0.001, '同步瞬间位置不应跳变');
  assert.ok(c.rate > 1 && c.rate <= 1.081, '应轻微加速');
  assert.ok(c.now(1400) > 1400, '接下来应追赶目标');
});

test('负偏差时减速', () => {
  const c = create();
  c.update({ playing: true, currentTimeMs: 1000, rate: 1 }, 1000);
  c.update({ playing: true, currentTimeMs: 1180, rate: 1 }, 1200);
  assert.ok(c.rate < 1 && c.rate >= 0.919);
});

test('大偏差（跳播）直接对齐', () => {
  const c = create();
  c.update({ playing: true, currentTimeMs: 1000, rate: 1 }, 1000);
  c.update({ playing: true, currentTimeMs: 5000, rate: 1 }, 1200);
  assert.strictEqual(c.now(1200), 5000);
});

test('切换倍速后按新倍速走', () => {
  const c = create();
  c.update({ playing: true, currentTimeMs: 0, rate: 1 }, 0);
  c.update({ playing: true, currentTimeMs: 1000, rate: 1.5 }, 1000);
  assert.ok(Math.abs(c.now(2000) - 2500) < 1);
});

test('速率修正有上限（±8%）', () => {
  const c = create({ maxAdjust: 0.08 });
  c.update({ playing: true, currentTimeMs: 1000, rate: 1 }, 1000);
  c.update({ playing: true, currentTimeMs: 1490, rate: 1 }, 1500);
  assert.ok(c.rate <= 1.0801);
});

test('暂停后恢复播放不会带入旧速率', () => {
  const c = create();
  c.update({ playing: true, currentTimeMs: 1000, rate: 1 }, 1000);
  c.update({ playing: true, currentTimeMs: 1490, rate: 1 }, 1500);
  c.update({ playing: false, currentTimeMs: 2000, rate: 1 }, 2000);
  c.update({ playing: true, currentTimeMs: 2000, rate: 1 }, 3000);
  assert.strictEqual(c.rate, 1);
  assert.strictEqual(c.now(3500), 2500);
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
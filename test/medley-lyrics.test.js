'use strict';
const assert = require('node:assert');
const { mergeTimelines, toLrc, lrcTime } = require('../src/medley-lyrics');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

const item = (durationMs, lines) => ({
  timeline: {
    version: 2, unit: 'ms', durationMs,
    segments: lines.map((x, i) => ({ id: i, startMs: x[0], endMs: x[1], durationMs: x[1] - x[0], text: x[2], tokenIds: [i] })),
    tokens: lines.map((x, i) => ({ id: i, text: x[2], startMs: x[0], endMs: x[1] }))
  }
});

console.log('\n歌词串烧 · 单元测试\n');

test('无交叉淡化按顺序偏移', () => {
  const r = mergeTimelines([item(5000, [[0, 1000, 'A']]), item(4000, [[0, 1000, 'B']])]);
  assert.strictEqual(r.timeline.durationMs, 9000);
  assert.strictEqual(r.timeline.segments[0].startMs, 0);
  assert.strictEqual(r.timeline.segments[1].startMs, 5000);
  assert.strictEqual(r.timeline.tokens[1].startMs, 5000);
});

test('交叉淡化扣减偏移', () => {
  const r = mergeTimelines([item(5000, [[0, 1000, 'A']]), item(4000, [[0, 1000, 'B']])], { crossfadeMs: 2000 });
  assert.strictEqual(r.timeline.durationMs, 7000);
  assert.strictEqual(r.timeline.segments[1].startMs, 3000);
});

test('LRC 时间与文本', () => {
  assert.strictEqual(lrcTime(61000), '[01:01.00]');
  const r = mergeTimelines([item(5000, [[0, 1000, '第一句']])]);
  const lrc = toLrc(r.timeline, { title: '测试串烧' });
  assert.ok(lrc.includes('[ti:测试串烧]'));
  assert.ok(lrc.includes('[00:00.00]第一句'));
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
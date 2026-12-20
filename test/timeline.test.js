'use strict';
/**
 * 时间轴对齐逻辑的自测（不联网、不依赖前端）
 *   node test/timeline.test.js
 */
const assert = require('node:assert');
const { buildTimeline, indexAt } = require('../src/timeline');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
}

console.log('\n时间轴对齐 · 单元测试\n');

/* 1. 正常情况：句子不重叠 */
test('正常句子：毫秒整数、顺序正确', () => {
  const tl = buildTimeline({
    duration: 10,
    lines: [
      { start: 0.5, end: 2.25, text: '第一句', words: [] },
      { start: 3, end: 5.5, text: '第二句', words: [] }
    ]
  });
  assert.strictEqual(tl.durationMs, 10000);
  assert.strictEqual(tl.lineCount, 2);
  assert.strictEqual(tl.segments[0].startMs, 500);
  assert.strictEqual(tl.segments[0].endMs, 2250);
  assert.strictEqual(tl.segments[1].startMs, 3000);
  assert.ok(Number.isInteger(tl.segments[0].startMs), '必须是整数毫秒');
});

/* 2. 句子重叠 → 必须被修成不重叠 */
test('重叠句子：被修正为不重叠', () => {
  const tl = buildTimeline({
    duration: 10,
    lines: [
      { start: 0, end: 5, text: 'AAAA' },
      { start: 3, end: 8, text: 'BBBB' }
    ]
  });
  const [a, b] = tl.segments;
  assert.ok(b.startMs >= a.endMs, `重叠未修复: ${a.endMs} > ${b.startMs}`);
});

/* 3. 乱序输入 → 必须重新排序 */
test('乱序输入：按时间重排', () => {
  const tl = buildTimeline({
    duration: 10,
    lines: [
      { start: 6, end: 8, text: '后' },
      { start: 1, end: 3, text: '前' }
    ]
  });
  assert.strictEqual(tl.segments[0].text, '前');
  assert.strictEqual(tl.segments[1].text, '后');
});

/* 4. 零长度 / 负长度 → 给最小长度 */
test('零长度句子：补足最小长度', () => {
  const tl = buildTimeline({
    duration: 10,
    lines: [{ start: 2, end: 2, text: '零长' }]
  });
  assert.ok(tl.segments[0].endMs > tl.segments[0].startMs);
});

/* 5. 超出总时长 → 被裁剪 */
test('超出总时长：裁剪到音频末尾', () => {
  const tl = buildTimeline({
    duration: 5,
    lines: [{ start: 4, end: 99, text: '超长' }],
    source: { duration: 5 }
  }, { durationMs: 5000 });
  assert.ok(tl.segments[0].endMs <= 5000, `末句 ${tl.segments[0].endMs} 超过 5000`);
});

/* 6. 无词级时间 → 按宽度分配，且不越界 */
test('无词级：按字符宽度分配时间', () => {
  const tl = buildTimeline({
    duration: 5,
    lines: [{ start: 0, end: 2, text: '你好世界hello', words: [] }]
  });
  const seg = tl.segments[0];
  assert.ok(seg.tokenIds.length > 0, '应生成 token');
  const toks = seg.tokenIds.map(i => tl.tokens[i]);
  assert.ok(toks.every(t => t.startMs >= seg.startMs && t.endMs <= seg.endMs + 1), 'token 越界');
  // 递增
  for (let i = 1; i < toks.length; i++) {
    assert.ok(toks[i].startMs >= toks[i - 1].startMs, 'token 时间未递增');
  }
});

/* 7. 有词级时间 → 保留原时间 */
test('有词级：保留 ASR 词级时间戳', () => {
  const tl = buildTimeline({
    duration: 5,
    lines: [{
      start: 0, end: 3, text: '你好',
      words: [{ start: 0.2, end: 1.0, text: '你' }, { start: 1.2, end: 2.4, text: '好' }]
    }]
  });
  const toks = tl.segments[0].tokenIds.map(i => tl.tokens[i]);
  assert.strictEqual(toks[0].startMs, 200);
  assert.strictEqual(toks[0].endMs, 1000);
  assert.strictEqual(toks[1].startMs, 1200);
});

/* 8. 二分查找准确性 */
test('二分查找：任意时刻定位到正确句子', () => {
  const tl = buildTimeline({
    duration: 30,
    lines: [
      { start: 0, end: 5, text: 'A' },
      { start: 5, end: 10, text: 'B' },
      { start: 10, end: 20, text: 'C' },
      { start: 20, end: 30, text: 'D' }
    ]
  });
  assert.strictEqual(indexAt(tl, 0), 0);
  assert.strictEqual(indexAt(tl, 4999), 0);
  assert.strictEqual(indexAt(tl, 5000), 1);
  assert.strictEqual(indexAt(tl, 12000), 2);
  assert.strictEqual(indexAt(tl, 29999), 3);
  assert.strictEqual(indexAt(tl, -100), -1);
});

/* 9. 前导静音（第一句不在 0 秒） */
test('前导静音：0 秒时没有当前句', () => {
  const tl = buildTimeline({
    duration: 10,
    lines: [{ start: 3, end: 6, text: '迟到的歌词' }]
  });
  assert.strictEqual(indexAt(tl, 1000), -1, '1 秒时应无当前句');
  assert.strictEqual(indexAt(tl, 3500), 0);
});

/* 10. 空输入不崩溃 */
test('空结果：安全返回', () => {
  const tl = buildTimeline({ lines: [] });
  assert.strictEqual(tl.lineCount, 0);
  assert.strictEqual(indexAt(tl, 1000), -1);
});

/* 11. 大量句子（性能 + 正确性） */
test('1000 句：构建与查找正常', () => {
  const lines = [];
  for (let i = 0; i < 1000; i++) {
    lines.push({ start: i * 2, end: i * 2 + 1.8, text: '第' + i + '句' });
  }
  const t0 = Date.now();
  const tl = buildTimeline({ duration: 2000, lines });
  const buildMs = Date.now() - t0;
  assert.strictEqual(tl.lineCount, 1000);
  assert.ok(buildMs < 500, `构建耗时 ${buildMs}ms 过长`);
  // 每句 2 秒一轮：i 从 0 开始，第 i 句覆盖 [i*2000, i*2000+1800]
  const idx = indexAt(tl, 500 * 2000 + 100); // 1000100ms → 第 500 句
  assert.strictEqual(tl.segments[idx].text, '第500句');
  assert.strictEqual(indexAt(tl, 0), 0);
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;

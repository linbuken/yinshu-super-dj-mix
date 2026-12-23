'use strict';
const assert = require('node:assert');
const { buildTimeline } = require('../src/timeline');
const { analyzeTimeline, applyEdits } = require('../src/lyrics-review');

const timeline = buildTimeline({
  lines: [
    { start: 1, end: 3, text: '这是一首正常的歌词' },
    { start: 3, end: 3.2, text: '短句' },
    { start: 4, end: 6, text: "let's go 歌词" },
    { start: 6, end: 8, text: '好好好好好' },
    { start: 8, end: 10, text: '低置信度句子', confidence: 0.2 }
  ]
}, { durationMs: 12000 });

const review = analyzeTimeline(timeline, { threshold: 30 });
assert.equal(review.total, 5);
assert.ok(review.flagged >= 4, '至少标出短句/混排/重复/低置信度');
const byId = new Map(review.items.map(x => [x.segId, x]));
assert.equal(byId.has(0), false, '正常歌词不应被标记');
assert.ok(byId.get(1).reasons.some(r => r.includes('ms')));
assert.ok(byId.get(2).reasons.some(r => r.includes('中英混排')));
assert.ok(byId.get(3).reasons.some(r => r.includes('重复字符')));
assert.ok(byId.get(4).reasons.some(r => r.includes('置信度')));
assert.equal(byId.get(4).explicitConfidence, 0.2);

const next = applyEdits(timeline, [{ segId: 0, text: '修改后的歌词' }], { durationMs: 12000 });
assert.equal(next.segments[0].text, '修改后的歌词');
assert.equal(next.segments[1].text, '短句');
assert.equal(next.segments[0].startMs, 1000);
assert.ok(next.tokens.length > 0 && next.tokens.some(t => t.seg === 0 && t.text.includes('修')));

// 起止时间可修改
const timed = applyEdits(timeline, [{ segId: 1, startMs: 3200, endMs: 3900 }], { durationMs: 12000 });
assert.equal(timed.segments[1].startMs, 3200);

assert.throws(() => applyEdits(timeline, [{ segId: 0, text: '   ' }]), /不能为空/);
assert.throws(() => applyEdits(timeline, [{ segId: 0, startMs: 5000, endMs: 5000 }]), /起止时间无效/);
assert.throws(() => applyEdits(timeline, []), /没有需要保存/);
console.log('lyrics-review 测试通过');
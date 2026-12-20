'use strict';
/**
 * 歌词编辑 / 时间轴微调 —— 服务端校验与重建的单元测试
 *   node test/edit.test.js
 */
const assert = require('node:assert');
const { normalizeEdited } = require('../src/timeline');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

const base = () => ({
  durationMs: 12000,
  segments: [
    { startMs: 400, endMs: 2800, text: '夜色慢慢降临这座城市', words: null },
    { startMs: 2900, endMs: 5200, text: '我们跟随节拍一起律动', words: null },
    { startMs: 5400, endMs: 7800, text: '音乐不会停下来', words: null }
  ]
});

console.log('\n歌词编辑 · 单元测试\n');

test('编辑文字：重新分配词级时间，且都在句内', () => {
  const b = base();
  b.segments[0].text = '我改了这一句';
  const tl = normalizeEdited(b);
  assert.strictEqual(tl.segments[0].text, '我改了这一句');
  const toks = tl.segments[0].tokenIds.map(i => tl.tokens[i]);
  assert.ok(toks.length > 0, '应重新生成 token');
  assert.ok(toks.every(t => t.startMs >= 400 && t.endMs <= 2800 + 1), 'token 越界');
  for (let i = 1; i < toks.length; i++) assert.ok(toks[i].startMs >= toks[i - 1].startMs);
});

test('拆分：两段不重叠、时间连续、文字拼接还原', () => {
  const b = base();
  const seg = b.segments[1];
  const t = 4000;
  const k = 4;
  const chars = Array.from(seg.text);
  b.segments.splice(1, 1,
    { startMs: seg.startMs, endMs: t, text: chars.slice(0, k).join(''), words: null },
    { startMs: t, endMs: seg.endMs, text: chars.slice(k).join(''), words: null }
  );
  const tl = normalizeEdited(b);
  assert.strictEqual(tl.lineCount, 4);
  assert.strictEqual(tl.segments[1].endMs, 4000);
  assert.strictEqual(tl.segments[2].startMs, 4000);
  assert.ok(tl.segments[1].endMs <= tl.segments[2].startMs, '拆分后不应重叠');
  assert.strictEqual(tl.segments[1].text + tl.segments[2].text, seg.text);
});

test('合并：合并后文字与时间范围正确', () => {
  const b = base();
  const a = b.segments[1], c = b.segments[2];
  b.segments.splice(1, 2, { startMs: a.startMs, endMs: c.endMs, text: a.text + c.text, words: null });
  const tl = normalizeEdited(b);
  assert.strictEqual(tl.lineCount, 2);
  assert.strictEqual(tl.segments[1].startMs, 2900);
  assert.strictEqual(tl.segments[1].endMs, 7800);
  assert.strictEqual(tl.segments[1].text, '我们跟随节拍一起律动音乐不会停下来');
});

test('删除：行数减少，剩余保持有序', () => {
  const b = base();
  b.segments.splice(1, 1);
  const tl = normalizeEdited(b);
  assert.strictEqual(tl.lineCount, 2);
  assert.strictEqual(tl.segments[0].text, '夜色慢慢降临这座城市');
  assert.strictEqual(tl.segments[1].text, '音乐不会停下来');
  assert.ok(tl.segments[0].endMs <= tl.segments[1].startMs);
});

test('整体偏移 +500ms：每句时间都后移', () => {
  const b = base();
  for (const s of b.segments) { s.startMs += 500; s.endMs += 500; }
  const tl = normalizeEdited(b);
  assert.strictEqual(tl.segments[0].startMs, 900);
  assert.strictEqual(tl.segments[0].endMs, 3300);
  assert.strictEqual(tl.segments[2].startMs, 5900);
});

test('整体偏移 -500ms：不出现负时间', () => {
  const b = base();
  for (const s of b.segments) {
    s.startMs = Math.max(0, s.startMs - 500);
    s.endMs = Math.max(0, s.endMs - 500);
  }
  const tl = normalizeEdited(b);
  assert.strictEqual(tl.segments[0].startMs, 0);
  assert.ok(tl.segments.every(s => s.startMs >= 0 && s.endMs > s.startMs));
});

test('拖动句首制造重叠：被自动修正为不重叠', () => {
  const b = base();
  b.segments[1].startMs = 1000;   // 与上一句重叠
  const tl = normalizeEdited(b);
  assert.ok(tl.segments[1].startMs >= tl.segments[0].endMs, '重叠应被修正');
});

test('拖动句尾超过下一句：被自动修正', () => {
  const b = base();
  b.segments[0].endMs = 5000;
  const tl = normalizeEdited(b);
  assert.ok(tl.segments[0].endMs <= tl.segments[1].startMs + 1, '不应压到下一句');
});

test('空歌词行被忽略；全部为空时报错', () => {
  const b = base();
  b.segments.push({ startMs: 9000, endMs: 9500, text: '   ', words: null });
  const tl = normalizeEdited(b);
  assert.strictEqual(tl.lineCount, 3);
  let threw = false;
  try { normalizeEdited({ durationMs: 1000, segments: [{ startMs: 0, endMs: 100, text: '  ' }] }); }
  catch (e) { threw = true; }
  assert.ok(threw, '全部为空应报错');
});

test('非法输入被拒绝', () => {
  for (const bad of [null, {}, { segments: 'x' }, { segments: [{ startMs: 'a', endMs: 1, text: 'x' }] }]) {
    let threw = false;
    try { normalizeEdited(bad); } catch { threw = true; }
    assert.ok(threw, '应拒绝：' + JSON.stringify(bad));
  }
});

test('编辑后 startsMs 索引同步更新', () => {
  const b = base();
  b.segments[0].endMs = 2000;
  b.segments[1].startMs = 2200;
  const tl = normalizeEdited(b);
  assert.deepStrictEqual(tl.startsMs, tl.segments.map(s => s.startMs));
  assert.strictEqual(tl.startsMs[1], 2200);
});

test('词级文本未覆盖整句：自动按宽度重新分配（不会缺字）', () => {
  const tl = normalizeEdited({
    durationMs: 6000,
    segments: [{
      startMs: 0, endMs: 3000, text: '我们跟随节拍一起律动',
      words: [{ text: '我们', startMs: 0, endMs: 500 }, { text: '跟随', startMs: 500, endMs: 1000 }]
    }]
  });
  const seg = tl.segments[0];
  const joined = seg.tokenIds.map(i => tl.tokens[i].text).join('');
  assert.strictEqual(joined, '我们跟随节拍一起律动', '逐字层应覆盖整句');
});

test('编辑后词级文本与句子一致', () => {
  const b = base();
  b.segments[0].text = '新歌词';
  const tl = normalizeEdited(b);
  const seg = tl.segments[0];
  const joined = seg.tokenIds.map(i => tl.tokens[i].text).join('');
  assert.strictEqual(joined, '新歌词');
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;

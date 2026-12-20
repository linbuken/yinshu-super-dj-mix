'use strict';
/**
 * 歌词文件解析单元测试（LRC / SRT / VTT / ASS）
 *   node test/lyrics.test.js
 */
const assert = require('node:assert');
const P = require('../src/lyrics-parse');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\n歌词解析 · 单元测试\n');

/* ---------- LRC ---------- */

test('LRC：基本时间标签与文本', () => {
  const r = P.parseLrc('[00:01.20]第一句\n[00:05.50]第二句\n');
  assert.strictEqual(r.segments.length, 2);
  assert.strictEqual(r.segments[0].startMs, 1200);
  assert.strictEqual(r.segments[0].text, '第一句');
  assert.strictEqual(r.segments[1].startMs, 5500);
});

test('LRC：结束时间取下一条开始', () => {
  const r = P.parseLrc('[00:01.00]A\n[00:04.00]B\n');
  assert.strictEqual(r.segments[0].endMs, 4000);
  assert.strictEqual(r.segments[1].endMs, 4000 + 5000);   // 末条兜底 5 秒
});

test('LRC：一行多个时间标签', () => {
  const r = P.parseLrc('[00:10.00][01:10.00]副歌\n');
  assert.strictEqual(r.segments.length, 2);
  assert.strictEqual(r.segments[0].startMs, 10000);
  assert.strictEqual(r.segments[1].startMs, 70000);
});

test('LRC：offset 元信息生效', () => {
  const r = P.parseLrc('[offset:+500]\n[00:01.00]句\n');
  assert.strictEqual(r.segments[0].startMs, 1500);
});

test('LRC：读取 ti/ar/by 元信息', () => {
  const r = P.parseLrc('[ti:歌名]\n[ar:歌手]\n[by:制作者]\n[00:01.00]句\n');
  assert.strictEqual(r.meta.title, '歌名');
  assert.strictEqual(r.meta.artist, '歌手');
  assert.strictEqual(r.meta.by, '制作者');
});

test('LRC：跳过空行与纯时间标签', () => {
  const r = P.parseLrc('[00:01.00]\n\n[00:02.00]有字\n');
  assert.strictEqual(r.segments.length, 1);
});

test('LRC：毫秒位数不一致（.5 / .123）', () => {
  const a = P.parseLrc('[00:01.5]A\n');
  const b = P.parseLrc('[00:01.500]A\n');
  assert.strictEqual(a.segments[0].startMs, 1500);
  assert.strictEqual(b.segments[0].startMs, 1500);
});

/* ---------- SRT ---------- */

const SRT = `1
00:00:01,230 --> 00:00:04,500
夜色慢慢降临

2
00:00:05,000 --> 00:00:08,000
<i>我们</i> 跟随节拍
第二行
`;

test('SRT：解析时间与多行文本', () => {
  const r = P.parseSubRip(SRT);
  assert.strictEqual(r.segments.length, 2);
  assert.strictEqual(r.segments[0].startMs, 1230);
  assert.strictEqual(r.segments[0].endMs, 4500);
  assert.strictEqual(r.segments[0].text, '夜色慢慢降临');
});

test('SRT：同一 cue 内多行合并为一行', () => {
  const r = P.parseSubRip(SRT);
  assert.ok(r.segments[1].text.includes('跟随节拍'));
  assert.ok(r.segments[1].text.includes('第二行'));
});

test('SRT：去掉 HTML 标签', () => {
  const r = P.parseSubRip(SRT);
  assert.ok(!r.segments[1].text.includes('<i>'), r.segments[1].text);
  assert.ok(r.segments[1].text.includes('我们'));
});

/* ---------- VTT ---------- */

test('VTT：带头部与点号毫秒', () => {
  const r = P.parseSubRip(`WEBVTT

00:00:01.500 --> 00:00:03.250
测试字幕
`);
  assert.strictEqual(r.format, 'vtt');
  assert.strictEqual(r.segments[0].startMs, 1500);
  assert.strictEqual(r.segments[0].endMs, 3250);
});

/* ---------- ASS ---------- */

const ASS = `[Script Info]
Title: 来自ASS的标题
ScriptType: v4.00+

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.20,0:00:04.50,CJK,,0,0,0,,{\\an5\\pos(960,540)}{\\kf45}我{\\kf45}们
Dialogue: 1,0:00:05.00,0:00:07.00,GHOST,,0,0,0,,下一句\\N换行
`;

test('ASS：剥离覆盖块与 karaoke 标签', () => {
  const r = P.parseAss(ASS);
  assert.strictEqual(r.segments.length, 2);
  assert.strictEqual(r.segments[0].text, '我们');
  assert.strictEqual(r.segments[0].startMs, 1200);
  assert.strictEqual(r.segments[0].endMs, 4500);
});

test('ASS：\\N 转空格', () => {
  const r = P.parseAss(ASS);
  assert.strictEqual(r.segments[1].text, '下一句 换行');
});

test('ASS：读取 Script Info 标题', () => {
  const r = P.parseAss(ASS);
  assert.strictEqual(r.meta.title, '来自ASS的标题');
});

test('ASS：文本字段含逗号不被截断', () => {
  const r = P.parseAss(`[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:02.00,CJK,,0,0,0,,你好，世界，测试
`);
  assert.strictEqual(r.segments[0].text, '你好，世界，测试');
});

/* ---------- 自动识别 ---------- */

test('parse：按内容自动识别 LRC', () => {
  const r = P.parse('[00:01.00]句\n[00:02.00]句2');
  assert.strictEqual(r.format, 'lrc');
});

test('parse：按内容自动识别 SRT', () => {
  const r = P.parse('1\n00:00:01,000 --> 00:00:02,000\n句\n');
  assert.strictEqual(r.format, 'srt');
});

test('parse：按内容自动识别 ASS', () => {
  const r = P.parse('[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,D,,0,0,0,,句\n');
  assert.strictEqual(r.format, 'ass');
});

test('parse：按扩展名优先', () => {
  const r = P.parse('[00:01.00]句\n', 'lrc');
  assert.strictEqual(r.format, 'lrc');
});

test('parse：无分隔符的 mm:ss 文本也能解析', () => {
  const r = P.parse('00:12 第一句\n01:05.5 第二句\n');
  assert.strictEqual(r.segments.length, 2);
  assert.strictEqual(r.segments[0].startMs, 12000);
  assert.strictEqual(r.segments[1].startMs, 65500);
});

/* ---------- 后处理 ---------- */

test('重叠被修正：前一条结束不越过后一条开始', () => {
  const r = P.parse('1\n00:00:01,000 --> 00:00:09,000\nA\n\n2\n00:00:03,000 --> 00:00:05,000\nB\n');
  assert.ok(r.segments[0].endMs <= r.segments[1].startMs + 1,
    `${r.segments[0].endMs} 应 <= ${r.segments[1].startMs}`);
});

test('完全重复的行被去重', () => {
  const r = P.dedupe([{ startMs: 1000, endMs: 2000, text: 'A' }, { startMs: 1000, endMs: 2000, text: 'A' }]);
  assert.strictEqual(r.length, 1);
});

test('空文本被丢弃', () => {
  const r = P.dedupe([{ startMs: 0, endMs: 100, text: '   ' }, { startMs: 200, endMs: 300, text: '有' }]);
  assert.strictEqual(r.length, 1);
});

test('空输入安全返回', () => {
  assert.strictEqual(P.parse('').segments.length, 0);
  assert.strictEqual(P.parse(null).format, 'empty');
  assert.strictEqual(P.parse('完全不是歌词的一行话').segments.length, 0);
});

test('时间全部非负且为整数', () => {
  const r = P.parseLrc('[00:01.234]A\n[00:02.000]B\n');
  r.segments.forEach(s => {
    assert.ok(Number.isInteger(s.startMs) && Number.isInteger(s.endMs));
    assert.ok(s.startMs >= 0 && s.endMs > s.startMs);
  });
});

test('JSON：逐字时间与 tokenIds 可导入', () => {
  const raw = JSON.stringify({
    timeline: {
      segments: [{ startMs: 1000, endMs: 2400, text: '风吹过', tokenIds: [0, 1] }],
      tokens: [
        { id: 0, text: '风', startMs: 1000, endMs: 1500 },
        { id: 1, text: '吹过', startMs: 1500, endMs: 2400 }
      ]
    }
  });
  const r = P.parse(raw, 'json');
  assert.strictEqual(r.format, 'json');
  assert.strictEqual(r.segments.length, 1);
  assert.deepStrictEqual(r.segments[0].words.map(w => w.text), ['风', '吹过']);
  assert.strictEqual(r.segments[0].words[1].start, 1.5);
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;

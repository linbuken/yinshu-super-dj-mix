'use strict';
/**
 * ASS 生成（导出 MP4 的字幕层）单元测试
 *   node test/export.test.js
 */
const assert = require('node:assert');
const E = require('../src/export');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

const TL = {
  durationMs: 12000,
  segments: [
    { id: 0, startMs: 400, endMs: 2800, text: '夜色慢慢降临', tokenIds: [0, 1, 2, 3, 4, 5] },
    { id: 1, startMs: 2900, endMs: 5200, text: 'DROP THE BEAT', tokenIds: [6, 7, 8, 9] },
    { id: 2, startMs: 5400, endMs: 7800, text: '音乐不会停下来', tokenIds: [] }
  ],
  tokens: [
    { id: 0, text: '夜', startMs: 400, endMs: 800 },
    { id: 1, text: '色', startMs: 800, endMs: 1200 },
    { id: 2, text: '慢', startMs: 1200, endMs: 1600 },
    { id: 3, text: '慢', startMs: 1600, endMs: 2000 },
    { id: 4, text: '降', startMs: 2000, endMs: 2400 },
    { id: 5, text: '临', startMs: 2400, endMs: 2800 },
    { id: 6, text: 'DROP', startMs: 2900, endMs: 3500 },
    { id: 7, text: ' THE', startMs: 3500, endMs: 4100 },
    { id: 8, text: ' BE', startMs: 4100, endMs: 4700 },
    { id: 9, text: 'AT', startMs: 4700, endMs: 5200 }
  ]
};

console.log('\nASS 导出 · 单元测试\n');

/* ---------- 颜色 ---------- */

test('#rrggbb 转 ASS 的 &HAABBGGRR', () => {
  assert.strictEqual(E.assColor('#ffffff'), '&H00FFFFFF');
  assert.strictEqual(E.assColor('#ff0000'), '&H000000FF');   // 红 → BBGGRR
  assert.strictEqual(E.assColor('#00ff00'), '&H0000FF00');
});

test('带 alpha 时写在前两位', () => {
  assert.strictEqual(E.assColor('#ffffff', 0x4a), '&H4AFFFFFF');
});

test('三位缩写与非法值', () => {
  assert.strictEqual(E.assColor('#fff'), '&H00FFFFFF');
  assert.strictEqual(E.assColor('red'), '&H00FFFFFF');       // 回落白色
  assert.strictEqual(E.assColor(null), '&H00FFFFFF');
});

/* ---------- 时间与转义 ---------- */

test('毫秒转 h:mm:ss.cs', () => {
  assert.strictEqual(E.time(0), '0:00:00.00');
  assert.strictEqual(E.time(400), '0:00:00.40');
  assert.strictEqual(E.time(65_430), '0:01:05.43');
  assert.strictEqual(E.time(-10), '0:00:00.00');
});

test('转义花括号/反斜杠/换行，避免破坏 ASS', () => {
  assert.strictEqual(E.escapeText('a{b}c'), 'a(b)c');
  assert.strictEqual(E.escapeText('a\\b'), 'a\\\\b');
  assert.strictEqual(E.escapeText('a\nb'), 'a\\N b'.replace(' ', ''));
});

test('hasCJK 区分中英文', () => {
  assert.strictEqual(E.hasCJK('夜色'), true);
  assert.strictEqual(E.hasCJK('DROP THE BEAT'), false);
  assert.strictEqual(E.hasCJK(''), false);
});

/* ---------- 样式 ---------- */

test('normalizeStyle 裁剪越界并校验字体名', () => {
  const s = E.normalizeStyle({ fontSizeVw: 999, strokeWidth: -3, fontCjk: 'X"; System' });
  assert.strictEqual(s.fontSizeVw, 12);
  assert.strictEqual(s.strokeWidth, 0);
  assert.strictEqual(s.fontCjk, E.DEFAULT_STYLE.fontCjk, '含非法字符的字体名应回落');
});

test('fontPx 按 vw 换算到 1080p 像素', () => {
  assert.strictEqual(E.fontPx({ fontSizeVw: 5 }), 96);   // 5% × 1920
});

test('横屏与竖屏在 1080p 下字号一致（不再竖屏减半）', () => {
  const s = { fontSizeVw: 5 };
  assert.strictEqual(E.fontPx(s, 1920, 1080), 96);
  assert.strictEqual(E.fontPx(s, 1080, 1920), 96);
  assert.strictEqual(E.fontPx(s, 1280, 720), 64);
});

test('竖屏导出：PlayRes 跟随输出尺寸，位置不越界', () => {
  const a = E.buildAss({ timeline: TL, style: {}, width: 1080, height: 1920 });
  assert.ok(a.includes('PlayResX: 1080'));
  assert.ok(a.includes('PlayResY: 1920'));
  const main = a.split('\n').find(l => l.startsWith('Dialogue: 2,'));
  const m = /\\pos\((\d+),(\d+)\)/.exec(main);
  assert.strictEqual(Number(m[1]), 540);
  assert.ok(Number(m[2]) > 900 && Number(m[2]) < 1020, '主句应垂直居中');
  const ys = [...a.matchAll(/\\pos\(\d+,(\d+)\)/g)].map(x => Number(x[1]));
  assert.ok(Math.min(...ys) > 0 && Math.max(...ys) < 1920, '不能有越界位置');
});

test('竖屏长句自动缩字号，最多两行', () => {
  const long = { durationMs: 4000, segments: [{ id: 0, startMs: 0, endMs: 3000, text: '这是一句特别特别长的歌词用来测试竖屏自动缩小字号避免挤成很多行', tokenIds: [] }], tokens: [] };
  const a = E.buildAss({ timeline: long, style: {}, width: 1080, height: 1920 });
  const main = a.split('\n').find(l => l.startsWith('Dialogue: 2,'));
  const fs = Number(/\\fs(\d+)/.exec(main)[1]);
  assert.ok(fs < 96, `长句应缩小字号，实际 ${fs}`);
  assert.ok(fs >= 48, '不能缩得过小');
});

test('中英混排逐段切字体', () => {
  const a = E.buildAss({ timeline: TL, style: {}, width: 1920, height: 1080 });
  const main = a.split('\n').filter(l => l.startsWith('Dialogue: 2,'))[1]; // DROP THE BEAT
  assert.match(main, /\\fnAnton/, '英文应切到 Latin 字体');
});

/* ---------- ASS 结构 ---------- */

const ass = E.buildAss({ timeline: TL, style: {}, meta: { title: '测试' } });

test('包含必要段落与分辨率', () => {
  assert.ok(ass.includes('[Script Info]'));
  assert.ok(ass.includes('[V4+ Styles]'));
  assert.ok(ass.includes('[Events]'));
  assert.ok(ass.includes('PlayResX: 1920'));
  assert.ok(ass.includes('PlayResX: 1920'));
  assert.ok(ass.includes('ScaledBorderAndShadow: yes'));
});

test('生成 CJK / LATIN / GHOST 四类样式', () => {
  const styles = ass.split('\n').filter(l => l.startsWith('Style:'));
  assert.ok(styles.some(s => s.startsWith('Style: CJK,')));
  assert.ok(styles.some(s => s.startsWith('Style: LATIN,')));
  assert.ok(styles.some(s => s.startsWith('Style: GHOST,')));
});

test('中文行走 CJK 样式，纯英文行走 LATIN 样式', () => {
  const lines = ass.split('\n').filter(l => l.startsWith('Dialogue: 2,'));
  assert.ok(lines[0].includes(',CJK,'), lines[0]);
  assert.ok(lines[1].includes(',LATIN,'), lines[1]);
});

test('逐字扫色标签数量 = 词数', () => {
  const lines = ass.split('\n').filter(l => l.startsWith('Dialogue: 2,'));
  const kf0 = (lines[0].match(/\\kf\d+/g) || []).length;
  const kf1 = (lines[1].match(/\\kf\d+/g) || []).length;
  assert.strictEqual(kf0, 6);
  assert.strictEqual(kf1, 4);
});

test('无词级时间的句子按字符均分（7 字 → 7 段）', () => {
  const lines = ass.split('\n').filter(l => l.startsWith('Dialogue: 2,'));
  const kf2 = (lines[2].match(/\\kf\d+/g) || []).length;
  assert.strictEqual(kf2, Array.from('音乐不会停下来').length);
});

test('时间轴与片段一致', () => {
  const lines = ass.split('\n').filter(l => l.startsWith('Dialogue: 2,'));
  assert.ok(lines[0].includes('0:00:00.40,0:00:02.80'));
  assert.ok(lines[1].includes('0:00:02.90,0:00:05.20'));
});

test('上下句以 layer 1 + GHOST 样式输出', () => {
  const ghosts = ass.split('\n').filter(l => l.startsWith('Dialogue: 1,'));
  // 第1句有下一句；第2句有上一句+下一句；第3句有上一句
  assert.strictEqual(ghosts.length, 4);
  assert.ok(ghosts.every(g => /GHOST/.test(g)));
});

test('关闭上下句后只剩主句', () => {
  const a = E.buildAss({ timeline: TL, style: { showNeighbors: false } });
  const ghosts = a.split('\n').filter(l => l.startsWith('Dialogue: 1,'));
  assert.strictEqual(ghosts.length, 0);
});

test('底部对齐与居中对齐的 \\pos 不同', () => {
  const mid = E.buildAss({ timeline: TL, style: { align: 'middle', showNeighbors: false } });
  const bot = E.buildAss({ timeline: TL, style: { align: 'bottom', showNeighbors: false } });
  const y = s => Number(/\\pos\(960,(\d+)\)/.exec(s)[1]);
  const yMid = y(mid.split('\n').find(l => l.startsWith('Dialogue: 2,')));
  const yBot = y(bot.split('\n').find(l => l.startsWith('Dialogue: 2,')));
  assert.ok(yBot > yMid, `底部(${yBot}) 应在 居中(${yMid}) 下方`);
});

test('颜色写入样式行', () => {
  const a = E.buildAss({ timeline: TL, style: { sungColor: '#ffe066', unsungColor: '#42506b', strokeColor: '#ff2e93' } });
  const cjk = a.split('\n').find(l => l.startsWith('Style: CJK,'));
  assert.ok(cjk.includes('&H0066E0FF'), '已唱色');
  assert.ok(cjk.includes('&H006B5042'), '未唱色');
  assert.ok(cjk.includes('&H00932EFF'), '描边色');
});

test('描边写入 Outline，发光是独立垫层而不是把主文字打糊', () => {
  const a = E.buildAss({ timeline: TL, style: { strokeWidth: 4, glowSize: 30 } });
  const cjk = a.split('\n').find(l => l.startsWith('Style: CJK,'));
  const f = cjk.split(',');
  // 字段序：15 BorderStyle, 16 Outline, 17 Shadow
  assert.strictEqual(f[15], '1', 'BorderStyle');
  assert.ok(Number(f[16]) > 0, 'Outline 应大于 0');
  assert.strictEqual(f[17], '0', 'Shadow 必须为 0，否则会变成重影偏移');
  const main = a.split('\n').find(l => l.startsWith('Dialogue: 2,'));
  assert.ok(!/\\blur/.test(main), '主文字不应带 blur');
  const glow = a.split('\n').find(l => l.startsWith('Dialogue: 0,'));
  assert.match(glow, /\\blur\d+/, '发光层应有 \\blur 标签');
  assert.match(glow, /GLOW_/, '发光层应使用 GLOW 样式');
});

test('关闭发光时不产生 blur 标签', () => {
  const a = E.buildAss({ timeline: TL, style: { strokeWidth: 0, glowSize: 0 } });
  assert.ok(!/\\blur/.test(a), '整份 ASS 都不应有 \\blur');
  assert.ok(!a.includes('GLOW_CJK'), '关闭发光时不应有 GLOW 样式');
  const f = a.split('\n').find(l => l.startsWith('Style: CJK,')).split(',');
  assert.strictEqual(f[16], '0');
  assert.strictEqual(f[17], '0');
});

test('上下句与主句保持足够间距', () => {
  const a = E.buildAss({ timeline: TL, style: { showNeighbors: true } });
  const ys = [...a.matchAll(/\\pos\(960,(\d+)\)/g)].map(m => Number(m[1]));
  const main = Math.min(...new Set(ys));   // 主句居中 540
  const mainY = 540;
  const ghosts = ys.filter(y => y !== mainY);
  assert.ok(ghosts.length >= 2);
  assert.ok(Math.min(...ghosts) <= mainY - 150, '上句应明显偏上');
  assert.ok(Math.max(...ghosts) >= mainY + 150, '下句应明显偏下');
});

test('事件时间单调不减', () => {
  const lines = ass.split('\n').filter(l => l.startsWith('Dialogue: 2,'));
  const starts = lines.map(l => {
    const m = /,(\d):(\d\d):(\d\d)\.(\d\d),/.exec(l);
    return Number(m[1]) * 3600000 + Number(m[2]) * 60000 + Number(m[3]) * 1000 + Number(m[4]) * 10;
  });
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] >= starts[i - 1]);
});

test('空时间轴不报错', () => {
  const a = E.buildAss({ timeline: { durationMs: 0, segments: [], tokens: [] }, style: {} });
  assert.ok(a.includes('[Events]'));
  assert.strictEqual(a.split('\n').filter(l => l.startsWith('Dialogue:')).length, 0);
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;

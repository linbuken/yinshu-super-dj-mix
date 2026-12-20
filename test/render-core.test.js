'use strict';
/**
 * Canvas 渲染核心 · 单元测试
 *   node test/render-core.test.js
 */
const assert = require('node:assert');
const path = require('node:path');
const { createCanvas } = require('@napi-rs/canvas');
const RC = require('../public/render-core');
const { registerFonts } = require('../src/render-fonts');
const { buildTimeline } = require('../src/timeline');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

registerFonts(path.join(__dirname, '..', 'public'));

const STYLE = {
  fontSizeVw: 5.2, fontLatin: 'Anton', fontCjk: 'Smiley Sans',
  sungColor: '#ffffff', unsungColor: '#5b6472', strokeColor: '#000000', strokeWidth: 0,
  glowColor: '#34d399', glowSize: 0, letterSpacing: 0.02, enter: 'none', exit: 'none', align: 'middle'
};

const TL = buildTimeline({
  lines: [
    { start: 0, end: 2, text: '夜色慢慢降临' },
    { start: 2, end: 4, text: 'Screen Test 123' }
  ],
  duration: 4
}, { durationMs: 4000 });

function render(t, w, h, style) {
  const canvas = createCanvas(w || 1920, h || 1080);
  const ctx = canvas.getContext('2d');
  RC.renderFrame(ctx, {
    timeline: TL, style: style || STYLE, width: w || 1920, height: h || 1080,
    background: { type: 'color', color: '#101820' }
  }, t);
  return { canvas, ctx };
}

function countWhite(ctx, w, h) {
  const d = ctx.getImageData(0, 0, w, h).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i] > 220 && d[i + 1] > 220 && d[i + 2] > 220) n++;
  }
  return n;
}

function bbox(ctx, w, h) {
  const d = ctx.getImageData(0, 0, w, h).data;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (Math.abs(d[i] - 16) + Math.abs(d[i + 1] - 24) + Math.abs(d[i + 2] - 32) > 60) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { minX, minY, maxX, maxY };
}

function nonBg(ctx, w, h) {
  const d = ctx.getImageData(0, 0, w, h).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i] + d[i + 1] + d[i + 2] > 24) n++;
  }
  return n;
}

console.log('\nCanvas 渲染核心 · 单元测试\n');

test('字号换算：横竖屏 1080p 一致', () => {
  assert.strictEqual(RC.fontPx(RC.normalizeStyle({ fontSizeVw: 5 }), 1920, 1080), 96);
  assert.strictEqual(RC.fontPx(RC.normalizeStyle({ fontSizeVw: 5 }), 1080, 1920), 96);
});

test('样式越界被裁剪', () => {
  const s = RC.normalizeStyle({ fontSizeVw: 99, strokeWidth: -2, glowSize: 999 });
  assert.strictEqual(s.fontSizeVw, 12);
  assert.strictEqual(s.strokeWidth, 0);
  assert.strictEqual(s.glowSize, 60);
});

test('背景色填充到画布角落', () => {
  const { ctx } = render(100, 1920, 1080);
  const p = ctx.getImageData(5, 5, 1, 1).data;
  assert.deepStrictEqual([p[0], p[1], p[2]], [16, 24, 32]);
});

test('有歌词像素落在画面内', () => {
  const { ctx } = render(1000, 1920, 1080);
  const b = bbox(ctx, 1920, 1080);
  assert.ok(b.maxX > b.minX && b.maxY > b.minY, '应有非背景像素');
  assert.ok(b.minX >= 0 && b.maxX < 1920 && b.minY >= 0 && b.maxY < 1080);
});

test('逐字扫色：时间越往后，已唱像素越多', () => {
  const a = render(100, 1920, 1080);
  const b = render(1600, 1920, 1080);
  const wa = countWhite(a.ctx, 1920, 1080);
  const wb = countWhite(b.ctx, 1920, 1080);
  assert.ok(wb > wa, `后段白色像素应更多（${wa} → ${wb}）`);
});

test('竖向 1080×1920 不越界', () => {
  const { ctx } = render(1000, 1080, 1920, { ...STYLE, fontSizeVw: 6 });
  const b = bbox(ctx, 1080, 1920);
  assert.ok(b.minY >= 0 && b.maxY < 1920);
  assert.ok(b.maxY - b.minY > 40);
});

test('长句自动换行且每行不超宽', () => {
  const canvas = createCanvas(1920, 1080);
  const ctx = canvas.getContext('2d');
  const style = RC.normalizeStyle(STYLE);
  const lines = RC.wrapText(ctx, '这是一句特别特别长的歌词用来测试自动换行不会超出画面宽度', 96, style, 1920 * 0.92);
  assert.ok(lines.length >= 2);
  for (const ln of lines) assert.ok(ln.width <= 1920 * 0.92 + 2, `行宽 ${ln.width}`);
  assert.strictEqual(lines.map(l => l.text).join(''), '这是一句特别特别长的歌词用来测试自动换行不会超出画面宽度');
});

test('token 索引覆盖整句每个字', () => {
  const seg = TL.segments[0];
  const map = RC.tokenIndexFor(seg, TL.tokens);
  assert.strictEqual(map.length, Array.from(seg.text).length);
  assert.ok(map.every(m => m && m.id >= 0));
  assert.strictEqual(map[0].k, 0);
});

test('句末保留：默认保留，关闭后空隙淡出', () => {
  const tl = buildTimeline({
    lines: [{ start: 0, end: 1, text: '尾字测试' }], duration: 3
  }, { durationMs: 3000 });
  const drawAt = holdTail => {
    const canvas = createCanvas(1920, 1080);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 1920, 1080);
    RC.renderFrame(ctx, {
      timeline: tl,
      style: { ...STYLE, glowSize: 0, holdTail },
      width: 1920, height: 1080, background: { type: 'none' }
    }, 1500);
    return nonBg(ctx, 1920, 1080);
  };
  const hold = drawAt(true);
  const fade = drawAt(false);
  assert.ok(hold > 100, '保留尾字应有文字像素');
  assert.strictEqual(fade, 0, '关闭后句间空隙应完全淡出');
});

test('KTV 四点倒数：句前 4 秒显示，关闭后不显示', () => {
  const tl = {
    segments: [{ id: 0, startMs: 6000, endMs: 8000, text: '第一句歌词' }],
    tokens: []
  };
  const drawAt = countdown => {
    const canvas = createCanvas(640, 360);
    const ctx = canvas.getContext('2d');
    RC.renderFrame(ctx, {
      timeline: tl,
      style: { ...STYLE, countdown, enter: 'none', exit: 'none' },
      width: 640, height: 360, background: { type: 'none' }
    }, 3000);
    return nonBg(ctx, 640, 360);
  };
  assert.ok(drawAt(true) > 0, '开启时应有倒数圆点');
  assert.strictEqual(drawAt(false), 0, '关闭时不应绘制圆点');
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
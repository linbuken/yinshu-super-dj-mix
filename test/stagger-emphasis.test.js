'use strict';
/**
 * 逐字错峰 / 静态关键词强调 / 节拍参数 · 单元测试
 *   node test/stagger-emphasis.test.js
 */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createCanvas } = require('@napi-rs/canvas');
const RC = require('../public/render-core');
const StageStyle = require('../public/stage-style');
const { registerFonts } = require('../src/render-fonts');
const { buildTimeline } = require('../src/timeline');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

registerFonts(path.join(__dirname, '..', 'public'));

// 单句时间轴：避免标准版式“下句预览”干扰逐字错峰像素断言
const TL_ONE = buildTimeline({
  lines: [{ start: 0, end: 2, text: '夜色慢慢降临' }],
  duration: 4
}, { durationMs: 4000 });

const BASE = {
  fontSizeVw: 5.2, fontLatin: 'Anton', fontCjk: 'Smiley Sans',
  sungColor: '#ffffff', unsungColor: '#ffffff', strokeColor: '#000000', strokeWidth: 0,
  glowColor: '#34d399', glowSize: 0, letterSpacing: 0.02,
  enter: 'none', exit: 'none', align: 'middle',
  shadow: { enabled: false }, gradient: { enabled: false }
};

function render(t, style) {
  const canvas = createCanvas(1920, 1080);
  const ctx = canvas.getContext('2d');
  RC.renderFrame(ctx, {
    timeline: TL_ONE, style: Object.assign({}, BASE, style), width: 1920, height: 1080,
    background: { type: 'color', color: '#000000' }
  }, t);
  return ctx.getImageData(0, 0, 1920, 1080).data;
}

function countPixels(data, predicate, x0, x1) {
  let n = 0;
  for (let y = 0; y < 1080; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * 1920 + x) * 4;
      if (predicate(data[i], data[i + 1], data[i + 2], data[i + 3])) n++;
    }
  }
  return n;
}

console.log('\n逐字错峰 / 关键词强调 · 单元测试\n');

test('舞台样式归一化：新增字段越界裁剪、默认值不变', () => {
  const d = StageStyle.normalizeSettings({});
  assert.strictEqual(d.staggerMs, 0);
  assert.strictEqual(d.charRandom, false);
  assert.strictEqual(d.hitMs, 380);
  assert.strictEqual(d.windowMs, 350);
  assert.deepStrictEqual(d.emphasis, { enabled: false, words: '', color: '#ffe24a', scale: 1.15, box: false });
  const s = StageStyle.normalizeSettings({
    staggerMs: 999, charRandom: 'yes', hitMs: 20, windowMs: 5000,
    emphasis: { enabled: true, words: '爱你，今夜 爱你', color: 'bad', scale: 9, box: true }
  });
  assert.strictEqual(s.staggerMs, 80);
  assert.strictEqual(s.charRandom, false);
  assert.strictEqual(s.hitMs, 100);
  assert.strictEqual(s.windowMs, 1000);
  assert.deepStrictEqual(s.emphasis, { enabled: true, words: '爱你,今夜', color: '#ffe24a', scale: 1.6, box: true });
});

test('渲染核心归一化：staggerMs / charRandom / emphasis 安全裁剪', () => {
  const d = RC.normalizeStyle({});
  assert.strictEqual(d.staggerMs, 0);
  assert.strictEqual(d.charRandom, false);
  assert.strictEqual(d.emphasis.enabled, false);
  const s = RC.normalizeStyle({ staggerMs: -5, charRandom: true, emphasis: { enabled: true, words: '夜, 临', scale: 0.2, box: 1 } });
  assert.strictEqual(s.staggerMs, 0);
  assert.strictEqual(s.charRandom, true);
  assert.strictEqual(s.emphasis.enabled, true);
  assert.strictEqual(s.emphasis.words, '夜,临');
  assert.strictEqual(s.emphasis.scale, 1);
  assert.strictEqual(s.emphasis.box, false);
});

test('关键词区间：最长优先、不重叠、支持逗号分隔', () => {
  const em = RC.normalizeEmphasis({ enabled: true, words: '慢慢, 慢慢降临, 夜' });
  const ranges = RC.buildEmphasisRanges('夜色慢慢降临', em);
  assert.deepStrictEqual(ranges.map(r => [r.start, r.end]), [[0, 1], [2, 6]]);
  assert.deepStrictEqual(RC.buildEmphasisRanges('夜色慢慢降临', { enabled: false, words: '夜' }), []);
});

test('静态关键词强调：开启后出现强调色像素，底色块面积更大', () => {
  const plain = render(500, {});
  const magenta = (r, g, b) => r > 170 && g < 110 && b > 100;
  assert.strictEqual(countPixels(plain, magenta, 0, 1920), 0);

  const em = { enabled: true, words: '慢慢', color: '#ff00aa', scale: 1.25, box: false };
  const on = render(500, { emphasis: em });
  const emPixels = countPixels(on, magenta, 0, 1920);
  assert.ok(emPixels > 100, '应渲染出静态强调色像素，实际 ' + emPixels);

  const boxed = render(500, { emphasis: { ...em, box: true } });
  const boxPixels = countPixels(boxed, magenta, 0, 1920);
  assert.ok(boxPixels > 1000, '底色块仍应可见，实际 ' + boxPixels);
  const nonBlack = (r, g, b) => r + g + b > 15;
  const onArea = countPixels(on, nonBlack, 0, 1920);
  const boxArea = countPixels(boxed, nonBlack, 0, 1920);
  assert.ok(boxArea > onArea * 1.15, '底色块应扩大整体着色面积：' + boxArea + ' vs ' + onArea);
});

test('逐字错峰入场：句初只显示前段字，不显示末段字；默认模式行为不变', () => {
  const bright = (r, g, b) => r + g + b > 120;
  const staggered = render(80, { enter: 'fade-up', fadeInMs: 450, staggerMs: 60, intensity: 0.8 });
  const left = countPixels(staggered, bright, 0, 960);
  const right = countPixels(staggered, bright, 960, 1920);
  assert.ok(left > 30, '句初前段字应已出现，实际 ' + left);
  assert.ok(right < left * 0.1, '末段字应仍处于错峰延迟中：左 ' + left + ' / 右 ' + right);

  const whole = render(80, { enter: 'fade-up', fadeInMs: 450, staggerMs: 0, intensity: 0.8 });
  const wl = countPixels(whole, bright, 0, 960);
  const wr = countPixels(whole, bright, 960, 1920);
  assert.ok(wl > 0 && wr > 0, '默认整行入场应同时出现左右区域');
});

test('随机错峰：同一时刻输出确定且可复现', () => {
  const style = { enter: 'fade-up', fadeInMs: 450, staggerMs: 50, charRandom: true, intensity: 0.8 };
  const a = render(120, style);
  const b = render(120, style);
  assert.strictEqual(Buffer.compare(Buffer.from(a), Buffer.from(b)), 0);
  const c = render(120, { ...style, charRandom: false });
  assert.notStrictEqual(Buffer.compare(Buffer.from(a), Buffer.from(c)), 0);
});

test('live-engine 样式归一化保留节拍与强调字段', () => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'live-engine.js'), 'utf8');
  const ctx = { console };
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  const n = ctx.FanyuLiveStyle.normalize({
    size: 60, staggerMs: 25, charRandom: true, hitMs: 500, windowMs: 420,
    emphasis: { enabled: true, words: '爱你, 今夜', color: '#ff00aa', scale: 1.3, box: true }
  });
  assert.strictEqual(n.staggerMs, 25);
  assert.strictEqual(n.charRandom, true);
  assert.strictEqual(n.hitMs, 500);
  assert.strictEqual(n.windowMs, 420);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(n.emphasis)), { enabled: true, words: '爱你,今夜', color: '#ff00aa', scale: 1.3, box: true });
});

test('live-engine 特效主文字：逐字错峰 + 关键词强调共同生效', () => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'live-engine.js'), 'utf8');
  const ctx = { console };
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  const lines = [{
    start: 0, end: 2, text: '夜色慢慢降临',
    words: [
      { start: 0, end: 0.4, text: '夜' }, { start: 0.4, end: 0.8, text: '色' },
      { start: 0.8, end: 1.2, text: '慢' }, { start: 1.2, end: 1.6, text: '慢' },
      { start: 1.6, end: 1.9, text: '降' }, { start: 1.9, end: 2, text: '临' }
    ]
  }];
  const drawAt = (t) => {
    const cv = createCanvas(1920, 1080);
    cv.setAttribute = () => {};
    const c = cv.getContext('2d');
    const prefs = ctx.FanyuLiveEffects.settings({
      effect: 'fxThunderFlash', intensity: 0.5,
      style: {
        font: 'PingFang SC', size: 90, fill: '#ffffff', base: '#ffffff',
        staggerMs: 40, charRandom: false, fadeIn: 0.3, hitMs: 380, windowMs: 350,
        emphasis: { enabled: true, words: '慢慢', color: '#00ff55', scale: 1.2, box: false }
      }
    });
    const st = ctx.FanyuLiveStyle.apply({ size: 90, font: 'PingFang SC' }, prefs);
    ctx.FanyuLiveEffects.paint(cv, lines, st, t, prefs, ctx.FanyuLyricPreview);
    const d = c.getImageData(0, 0, 1920, 1080).data;
    let green = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 1] > 150 && d[i] < 130 && d[i + 2] < 180) green++;
    return green;
  };
  assert.strictEqual(drawAt(0.05), 0, '句初延迟中的“慢慢”不应提前显色');
  assert.ok(drawAt(0.5) > 5000, '错峰结束后关键词应显示强调色');
});

console.log('\n结果：' + passed + ' 通过，' + failed + ' 失败');
if (failed) process.exit(1);
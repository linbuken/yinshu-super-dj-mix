'use strict';
/**
 * 现场舞台版式 / 动画 / 滚条 / 跑场设置 · 单元测试
 *   node test/stage-layouts.test.js
 */
const assert = require('node:assert');
const path = require('node:path');
const { createCanvas } = require('@napi-rs/canvas');
const S = require('../public/stage-style.js');
const RC = require('../public/render-core.js');
const { registerFonts } = require('../src/render-fonts');
const { buildTimeline } = require('../src/timeline');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

registerFonts(path.join(__dirname, '..', 'public'));

const TL = buildTimeline({
  lines: [
    { start: 0, end: 2, text: '夜色慢慢降临' },
    { start: 2, end: 4, text: '霓虹点亮今夜舞台' }
  ],
  duration: 4
}, { durationMs: 4000 });

console.log('\n现场舞台增强 · 单元测试\n');

test('提供 8 套版式且 id 唯一', () => {
  assert.strictEqual(S.LAYOUTS.length, 8);
  assert.strictEqual(new Set(S.LAYOUTS.map(x => x.id)).size, 8);
});

test('入场 / 退场各至少 30 个动画且 id 唯一', () => {
  assert.ok(S.ENTER.length >= 30, `入场只有 ${S.ENTER.length}`);
  assert.ok(S.EXIT.length >= 30, `退场只有 ${S.EXIT.length}`);
  assert.strictEqual(new Set(S.ENTER.map(x => x.id)).size, S.ENTER.length);
  assert.strictEqual(new Set(S.EXIT.map(x => x.id)).size, S.EXIT.length);
});

test('版式 / 强度 / 滚条越界回落', () => {
  assert.strictEqual(S.normalizeSettings({ layout: 'bad' }).layout, 'standard');
  assert.strictEqual(S.normalizeSettings({ layout: 'poster' }).layout, 'poster');
  assert.strictEqual(S.normalizeSettings({ intensity: 9 }).intensity, 1);
  assert.strictEqual(S.normalizeSettings({ intensity: -1 }).intensity, 0);
  const t = S.normalizeSettings({ ticker: { enabled: true, text: '  今晚一起嗨  ', speed: 999 } }).ticker;
  assert.strictEqual(t.enabled, true);
  assert.strictEqual(t.text, '今晚一起嗨');
  assert.strictEqual(t.speed, 160);
  const seg = S.normalizeSettings({
    ticker: {
      welcomeText: '  欢迎来到测试夜场  ',
      contactText: '  扫码点歌  ',
      blockWords: '  广告,抖音  ',
      showNext: false,
      fontSize: 999,
      opacity: 1
    }
  }).ticker;
  assert.strictEqual(seg.welcomeText, '欢迎来到测试夜场');
  assert.strictEqual(seg.contactText, '扫码点歌');
  assert.strictEqual(seg.blockWords, '广告,抖音');
  assert.strictEqual(seg.showNext, false);
  assert.strictEqual(seg.fontSize, 48);
  assert.strictEqual(seg.opacity, 40);
  const q = S.normalizeSettings({ qr: { title: '  扫码点歌  ', size: 99, x: -1, y: 95, opacity: 120 } }).qr;
  assert.strictEqual(q.title, '扫码点歌');
  assert.strictEqual(q.size, 24);
  assert.strictEqual(q.x, 6);
  assert.strictEqual(q.y, 90);
  assert.strictEqual(q.opacity, 100);
  const logo = S.normalizeSettings({ logo: { size: 1, x: 100, y: 0, opacity: 10 } }).logo;
  assert.strictEqual(logo.size, 5);
  assert.strictEqual(logo.x, 96);
  assert.strictEqual(logo.y, 4);
  assert.strictEqual(logo.opacity, 30);
});

test('所有动画在强度 0 / 1 下返回有限变换', () => {
  for (const a of S.ENTER) {
    for (const k of [0, 1]) {
      const tr = RC.enterTransform(a.id, 0.45, k);
      for (const key of ['alpha', 'dx', 'dy', 'sx', 'sy', 'angle']) {
        assert.ok(Number.isFinite(tr[key]), `${a.id} ${key}`);
      }
    }
  }
  for (const a of S.EXIT) {
    const tr = RC.exitTransform(a.id, 0.45, 1);
    assert.ok(Number.isFinite(tr.alpha) && Number.isFinite(tr.sx) && Number.isFinite(tr.angle), a.id);
  }
});

test('8 套版式均能画出非背景像素', () => {
  for (const layout of S.LAYOUTS.map(x => x.id)) {
    const canvas = createCanvas(1280, 720);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 1280, 720);
    RC.renderFrame(ctx, {
      timeline: TL,
      style: {
        fontSizeVw: 5.2, fontLatin: 'Anton', fontCjk: 'Smiley Sans',
        sungColor: '#ffffff', unsungColor: '#5b6472', glowColor: '#34d399',
        glowSize: 0, layout, intensity: 0.8, enter: 'none', exit: 'none'
      },
      width: 1280, height: 720, background: { type: 'none' }
    }, 1000);
    const d = ctx.getImageData(0, 0, 1280, 720).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 40) n++;
    assert.ok(n > 800, `${layout} 像素过少：${n}`);
  }
});

test('模板库 22 套俱乐部 + 21 套歌词特效', () => {
  assert.strictEqual(S.CLUB_TEMPLATES.length, 22);
  assert.strictEqual(S.LYRIC_EFFECTS.length, 21);
  assert.strictEqual(S.TEMPLATES.length, 43);
  const ids = new Set(S.TEMPLATES.map(t => t.id));
  assert.strictEqual(ids.size, 43);
  assert.ok(!ids.has('fxTornadoColumn'), '龙卷字柱应已移除');
  for (const id of ['club_lock_screen', 'club_now_playing', 'fxWordScaleColor', 'fxHighlightBox']) {
    assert.ok(ids.has(id), id);
  }
  const patch = S.applyTemplate('club_fs_vinyl_stage');
  assert.strictEqual(patch.template, 'club_fs_vinyl_stage');
  assert.strictEqual(patch.layout, 'spotlight');
  assert.strictEqual(patch.sungColor, '#ff8c5a');
  assert.ok(S.ENTER_IDS.has(patch.enter));
  assert.ok(S.EXIT_IDS.has(patch.exit));
  assert.strictEqual(S.normalizeSettings({ template: 'not-exist' }).template, '');
});

test('43 套模板均能渲染出画面', () => {
  for (const tpl of S.TEMPLATES) {
    const canvas = createCanvas(640, 360);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 640, 360);
    RC.renderFrame(ctx, {
      timeline: TL,
      style: {
        ...S.applyTemplate(tpl.id),
        fontSizeVw: 5.2, fontLatin: 'Anton', fontCjk: tpl.font,
        strokeWidth: 0, glowSize: 0
      },
      width: 640, height: 360, background: { type: 'none' }
    }, 1000);
    const d = ctx.getImageData(0, 0, 640, 360).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 30) n++;
    assert.ok(n > 300, `${tpl.name} 像素过少：${n}`);
  }
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
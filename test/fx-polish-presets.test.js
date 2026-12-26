'use strict';
/**
 * 10 个“半成品/近似”歌词特效精修 + 派生预设导入 · 单元测试
 *   node test/fx-polish-presets.test.js
 */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createCanvas } = require('@napi-rs/canvas');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

const PUBLIC = path.join(__dirname, '..', 'public');
const code = fs.readFileSync(path.join(PUBLIC, 'live-engine.js'), 'utf8');

function createEngineContext() {
  const ctx = {
    console,
    document: {
      createElement: () => {
        const cv = createCanvas(1920, 1080);
        cv.setAttribute = () => {};
        return cv;
      }
    }
  };
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return ctx;
}

const LINES = [{
  start: 0, end: 2, text: '夜色慢慢降临',
  words: [
    { start: 0, end: 0.34, text: '夜' }, { start: 0.34, end: 0.68, text: '色' },
    { start: 0.68, end: 1.02, text: '慢' }, { start: 1.02, end: 1.36, text: '慢' },
    { start: 1.36, end: 1.68, text: '降' }, { start: 1.68, end: 2, text: '临' }
  ]
}];
const BASE_STYLE = {
  font: 'PingFang SC', size: 90, fill: '#ffffff', base: '#ffffff', outline: '#000000', outlineWidth: 2,
  staggerMs: 0, charRandom: false, fadeIn: 0.3, hitMs: 380, windowMs: 350,
  emphasis: { enabled: false, words: '', color: '#ffe24a', scale: 1.15, box: false }
};
const FX_POLISHED = [
  'fxParticleAssemble', 'fxLaserSlash', 'fxHeatWave', 'fxSpotFollow', 'fxHoloFloat',
  'fxFireRain', 'fxInkBurst', 'fxStarBarrage', 'fxThunderFlash'
];
const DERIVED = require('../public/fx-derived-presets.js');

function render(ctx, effect, style, t) {
  const cv = createCanvas(1920, 1080);
  cv.setAttribute = () => {};
  const c = cv.getContext('2d');
  const prefs = ctx.FanyuLiveEffects.settings({ effect, intensity: 0.6, style });
  const st = ctx.FanyuLiveStyle.apply({ size: 90, font: style.font || 'PingFang SC' }, prefs);
  ctx.FanyuLiveEffects.paint(cv, LINES, st, t, prefs, ctx.FanyuLyricPreview);
  return c.getImageData(0, 0, 1920, 1080).data;
}
function litPixels(data) {
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] + data[i + 1] + data[i + 2] > 90 && data[i + 3] > 0) n++;
  }
  return n;
}

console.log('\n歌词特效精修 / 派生预设 · 单元测试\n');

test('9 个目标特效均已移除半成品/近似标注', () => {
  const src = fs.readFileSync(path.join(PUBLIC, 'live-engine.js'), 'utf8');
  const home = fs.readFileSync(path.join(PUBLIC, 'home.js'), 'utf8');
  for (const id of FX_POLISHED) {
    assert.ok(src.includes(`"${id}"`), `${id} 应存在于 live-engine`);
    assert.ok(home.includes(`'${id}'`), `${id} 应存在于 home 模板清单`);
  }
  assert.ok(!/歌词特效·(样片\/半成品|扩容\/半成品|扩容\/近似)/.test(src), 'live-engine 不应再有半成品/近似描述');
  assert.ok(!/歌词特效·扩容', '[^']*(?:半成品|近似)/.test(home), 'home 不应再有半成品/近似描述');
});

test('9 个特效在入场/落定/极端节拍下均可渲染出非背景像素', () => {
  const ctx = createEngineContext();
  for (const id of FX_POLISHED) {
    const d1 = render(ctx, id, BASE_STYLE, 0.32);
    assert.ok(litPixels(d1) > 600, `${id} 在 0.32s 应绘制出可见内容`);
    const d2 = render(ctx, id, BASE_STYLE, 0.9);
    assert.ok(litPixels(d2) > 400, `${id} 在 0.9s 应保持可见`);
    const fast = Object.assign({}, BASE_STYLE, { hitMs: 100, windowMs: 100, staggerMs: 30 });
    const d3 = render(ctx, id, fast, 0.22);
    assert.ok(litPixels(d3) > 200, `${id} 在最短节拍参数下不应抛错或黑屏`);
  }
});

test('粒子拼装改为 500ms 级收拢且落定后仍保留余尘', () => {
  const ctx = createEngineContext();
  const early = render(ctx, 'fxParticleAssemble', BASE_STYLE, 0.04);
  assert.ok(litPixels(early) > 100, '早期应出现汇聚光点');
  const settled = render(ctx, 'fxParticleAssemble', Object.assign({}, BASE_STYLE, { staggerMs: 0 }), 1.1);
  assert.ok(litPixels(settled) > 600, '落定后文字与余尘应可见');
});

test('逐字错峰与关键词强调叠加在精修特效上仍生效', () => {
  const ctx = createEngineContext();
  const style = Object.assign({}, BASE_STYLE, {
    staggerMs: 40, fadeIn: 0.3,
    emphasis: { enabled: true, words: '慢慢', color: '#00ff55', scale: 1.2, box: false }
  });
  for (const id of FX_POLISHED) {
    const d = render(ctx, id, style, 0.55);
    assert.ok(litPixels(d) > 400, `${id} 叠加逐字错峰/强调后不应黑屏`);
  }
});

test('派生预设库：12 款、id 唯一、映射到现有特效且参数合法', () => {
  const list = DERIVED.list();
  assert.strictEqual(list.length, 12);
  const ids = new Set(list.map(p => p.id));
  assert.strictEqual(ids.size, 12, '派生预设 id 必须唯一');
  const homeSrc = fs.readFileSync(path.join(PUBLIC, 'home.js'), 'utf8');
  const validEffects = new Set([...homeSrc.matchAll(/'([a-z][a-zA-Z0-9_]+)'/g)].map(m => m[1]));
  for (const p of list) {
    assert.ok(p.name && p.desc && p.patch && p.patch.effect, `${p.id} 字段完整`);
    assert.ok(homeSrc.includes(`'${p.patch.effect}'`), `${p.id} 的 effect ${p.patch.effect} 应在现有模板白名单中`);
    const st = p.patch.staggerMs || 0;
    assert.ok(st >= 0 && st <= 80, `${p.id} staggerMs 应在 0-80`);
    if (p.patch.emphasisOn) {
      assert.ok(typeof p.patch.emphasisWords === 'string' && p.patch.emphasisWords.length > 0, `${p.id} 开启强调时应带示例重点词`);
    }
  }
});

test('派生预设逐款可由 live-engine 正常渲染', () => {
  const ctx = createEngineContext();
  for (const p of DERIVED.list()) {
    const patch = p.patch;
    const style = Object.assign({}, BASE_STYLE, {
      font: patch.font || BASE_STYLE.font,
      fill: patch.sung || BASE_STYLE.fill,
      base: patch.unsung || BASE_STYLE.base,
      outline: patch.outlineColor || BASE_STYLE.outline,
      outlineWidth: patch.outline != null ? patch.outline : BASE_STYLE.outlineWidth,
      staggerMs: patch.staggerMs || 0,
      charRandom: !!patch.charRandom,
      hitMs: patch.hitMs || 380,
      windowMs: patch.windowMs || 350,
      fadeIn: patch.enterMs || 0.3,
      emphasis: {
        enabled: !!patch.emphasisOn,
        words: patch.emphasisWords || '',
        color: patch.emphasisColor || '#ffe24a',
        scale: patch.emphasisScale || 1.15,
        box: !!patch.emphasisBox
      }
    });
    const d = render(ctx, patch.effect, style, 0.62);
    assert.ok(litPixels(d) > 350, `${p.id}（${patch.effect}）应能渲染出可见画面`);
  }
});

test('龙卷字柱已从模板库与派生预设移除', () => {
  const home = fs.readFileSync(path.join(PUBLIC, 'home.js'), 'utf8');
  assert.ok(!home.includes("'fxTornadoColumn'"), 'home 模板清单不应再包含 fxTornadoColumn');
  assert.ok(!home.includes("['龙卷字柱'"), 'home 模板清单不应再包含龙卷字柱');
  const stage = require('../public/stage-style.js');
  assert.ok(!stage.TEMPLATES.some(t => t.id === 'fxTornadoColumn'), 'stage-style 不应再包含龙卷字柱模板');
  assert.ok(!DERIVED.list().some(p => p.id === 'derived_tornado_pillar' || p.patch.effect === 'fxTornadoColumn'), '派生预设不应再包含龙卷字柱');
});

test('live.html 派生预设与歌词特效合并到模板网格并共用卡片预览', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'live.html'), 'utf8');
  const homeSrc = fs.readFileSync(path.join(PUBLIC, 'home.js'), 'utf8');
  assert.ok(html.includes('/fx-derived-presets.js'));
  const idxPreset = html.indexOf('/fx-derived-presets.js');
  const idxHome = html.indexOf('/home.js');
  assert.ok(idxPreset > 0 && idxPreset < idxHome, '派生预设模块必须在 home.js 之前加载');
  assert.ok(html.includes('id="templateGrid"'), '模板网格应存在');
  assert.ok(html.includes('id="templateCountTotal"'), '合并后的模板数量应可动态更新');
  assert.ok(html.includes('id="templateCountDetail"'), '合并后的模板分类说明应可动态更新');
  assert.ok(html.includes('33 款歌词特效'), '歌词特效与派生预设应合并为 33 款歌词特效');
  for (const id of ['derivedPresetImport', 'l3PresetName', 'l3PresetSave', 'l3PresetList']) {
    assert.strictEqual((html.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, `#${id} 应唯一存在`);
  }
  for (const legacy of ['derivedPresetSelect', 'derivedPresetApply', 'derivedPresetDesc']) {
    assert.ok(!html.includes(`id="${legacy}"`), `旧的独立下拉/应用控件 #${legacy} 应已移除`);
  }
  assert.ok(homeSrc.includes('data-derived-id'), '派生预设应作为卡片渲染进模板网格');
  assert.ok(homeSrc.includes('motionHtml + fxHtml + derivedHtml'), '派生预设卡片应与动感模板/歌词特效合并展示');
  assert.ok(homeSrc.includes('const lyricCount = FX_TEMPLATES.length + derivedList.length'), '歌词特效数量应按 21 款特效 + 12 款派生合并统计');
  assert.ok(homeSrc.includes('<em>歌词特效·派生</em>'), '派生卡片应归入歌词特效分类');
  assert.ok(homeSrc.includes("key.indexOf('derived:') === 0"), '派生预设缩略图应复用模板预览渲染');
  assert.ok(homeSrc.includes("s.activePresetId.indexOf('derived:') === 0"), '派生预设同步大屏时应优先透传自身配色与入场参数');
});

console.log('\n结果：' + passed + ' 通过，' + failed + ' 失败');
if (failed) process.exit(1);
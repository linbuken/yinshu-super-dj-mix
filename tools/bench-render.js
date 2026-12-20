'use strict';
/**
 * Canvas 渲染取像素基准：render / getImageData / canvas.data()
 *   node tools/bench-render.js [宽] [高] [帧数]
 */
const fs = require('node:fs');
const path = require('node:path');
const { createCanvas } = require('@napi-rs/canvas');

const ROOT = path.resolve(__dirname, '..');
process.chdir(ROOT);
const RenderCore = require(path.join(ROOT, 'public', 'render-core.js'));
const StageStyle = require(path.join(ROOT, 'public', 'stage-style.js'));
const { registerFonts } = require(path.join(ROOT, 'src', 'render-fonts'));

registerFonts(path.join(ROOT, 'public'));
RenderCore.clearMeasureCache();

const timeline = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'data', 'demo-timeline.json'), 'utf8'));
const W = Number(process.argv[2]) || 3840;
const H = Number(process.argv[3]) || 2160;
const N = Number(process.argv[4]) || 15;

const canvas = createCanvas(W, H);
const ctx = canvas.getContext('2d', { alpha: false });

function frame(t) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  RenderCore.renderFrame(ctx, {
    timeline,
    style: StageStyle.DEFAULTS,
    width: W,
    height: H,
    background: { type: 'none' },
    convert: x => x
  }, t);
}

// 预热字体与缓存
for (let i = 0; i < 3; i++) { frame(1000 + i * 33); canvas.data(); }

let tRender = 0, tGet = 0, tData = 0;
for (let i = 0; i < N; i++) {
  const t = 1000 + i * 33;
  let a = performance.now();
  frame(t);
  let b = performance.now();
  ctx.getImageData(0, 0, W, H);
  let c = performance.now();
  canvas.data();
  let d = performance.now();
  tRender += b - a;
  tGet += c - b;
  tData += d - c;
}

const per = x => (x / N).toFixed(1);
console.log(`${W}×${H} · ${N} 帧`);
console.log(`  绘制        ${per(tRender)} ms/帧`);
console.log(`  getImageData ${per(tGet)} ms/帧`);
console.log(`  canvas.data  ${per(tData)} ms/帧`);
console.log(`  合计        ${per(tRender + tGet)} ms/帧（旧） / ${per(tRender + tData)} ms/帧（新）`);
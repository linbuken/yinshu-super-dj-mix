'use strict';
/**
 * 渲染一致性对比：同一时间点，Canvas 渲染帧 vs ASS/libass 导出帧
 *   node tools/parity.js [timeMs]
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createCanvas } = require('@napi-rs/canvas');

const ROOT = path.resolve(__dirname, '..');
process.chdir(ROOT);

const { buildTimeline } = require(path.join(ROOT, 'src', 'timeline'));
const { buildAss } = require(path.join(ROOT, 'src', 'export'));
const { locate } = require(path.join(ROOT, 'src', 'audio'));
const { registerFonts } = require(path.join(ROOT, 'src', 'render-fonts'));
const RC = require(path.join(ROOT, 'public', 'render-core.js'));

const tMs = Number(process.argv[2]) || 1000;
const W = 1920, H = 1080;
const OUT = path.join(ROOT, 'out', 'parity');
fs.mkdirSync(OUT, { recursive: true });

const timeline = buildTimeline({
  lines: [
    { start: 0.3, end: 1.7, text: '夜色慢慢降临' },
    { start: 1.8, end: 3.0, text: 'Screen Test 123' }
  ],
  duration: 3.5
}, { durationMs: 3500 });

const style = {
  fontSizeVw: 5.2,
  fontLatin: 'Anton',
  fontCjk: 'Smiley Sans',
  sungColor: '#ffffff',
  unsungColor: '#5b6472',
  strokeColor: '#000000',
  strokeWidth: 0,
  glowColor: '#34d399',
  glowSize: 18,
  letterSpacing: 0.02,
  enter: 'none',
  exit: 'none',
  align: 'middle'
};

const fonts = registerFonts(path.join(ROOT, 'public'));
console.log('字体注册：', fonts.registered, '失败：', fonts.failed.length);

const canvas = createCanvas(W, H);
const ctx = canvas.getContext('2d');
RC.renderFrame(ctx, { timeline, style, width: W, height: H, background: { type: 'color', color: '#101820' } }, tMs);
const canvasPng = path.join(OUT, 'canvas.png');
fs.writeFileSync(canvasPng, canvas.toBuffer('image/png'));

const assPath = path.join(OUT, 'frame.ass');
fs.writeFileSync(assPath, buildAss({
  timeline, style, meta: { title: 'parity' }, width: W, height: H
}), 'utf8');

const ff = locate().ffmpeg;
const assPng = path.join(OUT, 'ass.png');
execFileSync(ff, [
  '-y', '-hide_banner', '-v', 'error',
  '-f', 'lavfi', '-i', `color=c=0x101820:s=${W}x${H}:r=30:d=4`,
  '-vf', `ass=${path.relative(ROOT, assPath).split(path.sep).join('/')}:fontsdir=${path.relative(ROOT, path.join(ROOT, 'public', 'fonts')).split(path.sep).join('/')}`,
  '-ss', String(tMs / 1000), '-frames:v', '1', assPng
], { cwd: ROOT, stdio: 'inherit' });

const side = path.join(OUT, 'side-by-side.png');
execFileSync(ff, ['-y', '-hide_banner', '-v', 'error', '-i', assPng, '-i', canvasPng,
  '-filter_complex', 'hstack=inputs=2', side], { cwd: ROOT });

// 差异度：越小越接近
try {
  const log = execFileSync(ff, ['-hide_banner', '-i', assPng, '-i', canvasPng,
    '-filter_complex', 'blend=all_mode=difference,signalstats,metadata=print',
    '-f', 'null', '-'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const m = /lavfi\.signalstats\.YAVG=([\d.]+)/.exec(log);
  if (m) console.log('亮度平均差异 YAVG =', m[1]);
} catch (e) {
  console.log('差异度计算失败：', e.message);
}

console.log('Canvas:', canvasPng);
console.log('ASS   :', assPng);
console.log('对比  :', side);
/* 音术 Super DJ Mix · 品牌图标生成
 * 输入：public/brand/logo-source.png（白底方形 LOGO）
 * 输出：
 *   public/brand/logo.png / logo-1024.png / logo-256.png / logo-64.png / favicon.png（透明底）
 *   build/icon.png（1024，透明底）
 *   build/icon.ico（16/24/32/48/64/128/256 多尺寸，PNG 压缩条目）
 * 用法：node tools/make-brand-icons.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { createCanvas, loadImage } = require('@napi-rs/canvas');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'public', 'brand', 'logo-source.png');
const BRAND_DIR = path.join(ROOT, 'public', 'brand');
const BUILD_DIR = path.join(ROOT, 'build');

function nearWhite(r, g, b, tol) {
  return r >= 255 - tol && g >= 255 - tol && b >= 255 - tol;
}

/** 从四边泛洪，去掉与边缘连通的白色背景，返回带 alpha 的 canvas */
function cutoutWhiteBackground(img) {
  const w = img.width;
  const h = img.height;
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, w, h);
  const px = data.data;

  // 背景采样：四角与四边中线，取最亮值作为白底基准
  const corners = [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1], [Math.floor(w / 2), 0], [0, Math.floor(h / 2)]];
  let minEdge = 255;
  for (const [x, y] of corners) {
    const i = (y * w + x) * 4;
    minEdge = Math.min(minEdge, px[i], px[i + 1], px[i + 2]);
  }
  const tol = Math.max(10, Math.min(40, 255 - minEdge + 12));

  const visited = new Uint8Array(w * h);
  const stack = [];
  const push = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const idx = y * w + x;
    if (visited[idx]) return;
    visited[idx] = 1;
    stack.push(idx);
  };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }

  while (stack.length) {
    const idx = stack.pop();
    const i = idx * 4;
    if (!nearWhite(px[i], px[i + 1], px[i + 2], tol)) continue;
    px[i + 3] = 0;
    const x = idx % w;
    const y = (idx - x) / w;
    push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1);
  }

  // 边缘羽化：与透明像素相邻的半透明白边，降低不透明度，避免白边
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      if (px[i + 3] === 0) continue;
      const up = ((y - 1) * w + x) * 4;
      const nb = [((y - 1) * w + x) * 4, ((y + 1) * w + x) * 4, (y * w + x - 1) * 4, (y * w + x + 1) * 4];
      let transparentNb = 0;
      for (const n of nb) if (px[n + 3] === 0) transparentNb++;
      if (transparentNb && nearWhite(px[i], px[i + 1], px[i + 2], 34)) {
        px[i + 3] = Math.max(0, 255 - transparentNb * 90);
      }
      void up;
    }
  }

  ctx.putImageData(data, 0, 0);
  return canvas;
}

function resize(canvas, size) {
  const out = createCanvas(size, size);
  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, size, size);
  ctx.drawImage(canvas, 0, 0, size, size);
  return out;
}

function writePng(canvas, file) {
  fs.writeFileSync(file, canvas.toBuffer('image/png'));
}

/** 生成 PNG 压缩条目的 ICO */
function writeIco(pngBuffers, file) {
  const count = pngBuffers.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);
  const entries = [];
  let offset = 6 + count * 16;
  const blobs = [];
  for (const item of pngBuffers) {
    const size = item.size;
    const buf = item.buf;
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(buf.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += buf.length;
    entries.push(entry);
    blobs.push(buf);
  }
  fs.writeFileSync(file, Buffer.concat([header, ...entries, ...blobs]));
}

(async () => {
  const img = await loadImage(SRC);
  const cut = cutoutWhiteBackground(img);

  const sizes = [
    { size: 1024, file: path.join(BRAND_DIR, 'logo-1024.png') },
    { size: 512, file: path.join(BRAND_DIR, 'logo.png') },
    { size: 256, file: path.join(BRAND_DIR, 'logo-256.png') },
    { size: 64, file: path.join(BRAND_DIR, 'logo-64.png') },
    { size: 64, file: path.join(BRAND_DIR, 'favicon.png') },
    { size: 180, file: path.join(BRAND_DIR, 'apple-touch-icon.png') },
  ];
  const rendered = {};
  for (const s of sizes) {
    if (!rendered[s.size]) rendered[s.size] = resize(cut, s.size);
    writePng(rendered[s.size], s.file);
  }

  fs.mkdirSync(BUILD_DIR, { recursive: true });
  writePng(resize(cut, 1024), path.join(BUILD_DIR, 'icon.png'));

  const icoSizes = [16, 24, 32, 48, 64, 128, 256];
  const icoEntries = icoSizes.map((size) => ({ size, buf: resize(cut, size).toBuffer('image/png') }));
  writeIco(icoEntries, path.join(BUILD_DIR, 'icon.ico'));

  console.log('生成完成：');
  for (const s of sizes) console.log('  ' + path.relative(ROOT, s.file) + ' (' + s.size + 'px)');
  console.log('  ' + path.relative(ROOT, path.join(BUILD_DIR, 'icon.png')));
  console.log('  ' + path.relative(ROOT, path.join(BUILD_DIR, 'icon.ico')));
})();
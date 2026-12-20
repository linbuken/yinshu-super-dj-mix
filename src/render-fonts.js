'use strict';
/**
 * 给 @napi-rs/canvas 注册项目自带字体（woff2 也支持）
 * 返回 { registered, failed }
 */
const fs = require('node:fs');
const path = require('node:path');
const { GlobalFonts } = require('@napi-rs/canvas');

let done = false;

function registerFonts(publicDir) {
  if (done) return { registered: 0, failed: [] };
  const dir = publicDir || path.join(__dirname, '..', 'public');
  const listFile = path.join(dir, 'fonts', 'fonts.json');
  const out = { registered: 0, failed: [] };
  let list = [];
  try { list = JSON.parse(fs.readFileSync(listFile, 'utf8')); } catch { return out; }
  for (const f of list) {
    if (f.system || !f.file) continue;
    const rel = String(f.file).replace(/^\/+/, '');
    const file = path.join(dir, rel);
    if (!fs.existsSync(file)) { out.failed.push(f.family + '（文件缺失）'); continue; }
    try {
      GlobalFonts.registerFromPath(file, f.family);
      out.registered++;
    } catch (e) {
      out.failed.push(f.family + '：' + e.message);
    }
  }
  done = true;
  return out;
}

module.exports = { registerFonts };
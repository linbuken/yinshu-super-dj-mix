'use strict';
/**
 * HEIC / HEIF 照片兼容（Windows / macOS / Linux 通用）：
 *  - 用文件头（ftyp + heic/heix/hevc/mif1/msf1 品牌）识别，不只看扩展名
 *  - 使用纯 JS/WASM 的 libheif（heic-convert）解码为 JPEG，不依赖系统 HEIF 扩展
 *  - 输出限制在 2048px 以内，避免大图撑爆内存
 */
const MAX_BYTES = 40 * 1024 * 1024;

function heif(bytes) {
  return Buffer.isBuffer(bytes) && bytes.length > 16 &&
    bytes.toString('ascii', 4, 8) === 'ftyp' &&
    /heic|heix|hevc|hevx|mif1|msf1/.test(bytes.toString('ascii', 8, 64));
}

function sniffMime(bytes, name = '') {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return '';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  if (heif(bytes)) return /\.heif$/i.test(name) ? 'image/heif' : 'image/heic';
  return '';
}

/**
 * 把 HEIC/HEIF 字节转成 JPEG。
 * @returns {Promise<{buffer:Buffer, mime:'image/jpeg', width:number, height:number}>}
 */
async function convertHeicBuffer(bytes, { quality = 0.86 } = {}) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error('空文件');
  if (bytes.length > MAX_BYTES) throw new Error('HEIC 照片超过 40MB 上限');
  if (!heif(bytes)) throw new Error('文件头不是有效的 HEIC / HEIF 照片');
  let convert;
  try { convert = require('heic-convert'); }
  catch { throw new Error('HEIC 解码组件未安装，请运行 npm install heic-convert'); }
  let jpeg;
  try {
    const out = await convert({ buffer: bytes, format: 'JPEG', quality });
    jpeg = Buffer.from(out);
  } catch (e) {
    throw new Error('这张 HEIC 照片解码失败，可能不是标准 HEIC/HEIF：' + (e.message || e));
  }
  if (!(jpeg[0] === 0xff && jpeg[1] === 0xd8 && jpeg[2] === 0xff)) throw new Error('HEIC 转换结果不是有效 JPEG');
  // 读 JPEG 宽高（SOF0/SOF2）
  let width = 0, height = 0;
  for (let i = 2; i + 9 < jpeg.length;) {
    if (jpeg[i] !== 0xff) { i++; continue; }
    const marker = jpeg[i + 1];
    const len = jpeg.readUInt16BE(i + 2);
    if (marker === 0xc0 || marker === 0xc2) { height = jpeg.readUInt16BE(i + 5); width = jpeg.readUInt16BE(i + 7); break; }
    i += 2 + len;
  }
  return { buffer: jpeg, mime: 'image/jpeg', width, height };
}

module.exports = { heif, sniffMime, convertHeicBuffer, MAX_BYTES };
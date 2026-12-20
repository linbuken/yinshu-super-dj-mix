'use strict';
/**
 * 网易云音乐 .ncm 解密
 * 仅用于用户自有/已获授权文件的本地格式转换；不解码 DRM 之外的任何访问控制。
 * 文件结构：8B magic + 2B gap + (4B keyLen + keyData) + (4B metaLen + metaData) + 4B crc + 5B gap + 音频流
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAGIC = Buffer.from('CTENFDAM', 'ascii');
const CORE_KEY = Buffer.from('687A4852416D736F356B496E62617857', 'hex'); // hzHRAmso5kInbaxW
const META_KEY = Buffer.from('2331346C6A6B5F215C5D2630553C2728', 'hex');
const KEY_PREFIX = Buffer.from('neteasecloudmusic', 'ascii');
const META_PREFIX_LEN = 22; // "163 key(Don't modify):"

function isNcmFile(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(8);
    fs.readSync(fd, head, 0, 8, 0);
    fs.closeSync(fd);
    return head.equals(MAGIC);
  } catch { return false; }
}

function aesEcbDecrypt(buf, key) {
  const decipher = crypto.createDecipheriv('aes-128-ecb', key, null);
  decipher.setAutoPadding(true);
  return Buffer.concat([decipher.update(buf), decipher.final()]);
}

function xorBuffer(buf, mask) {
  const out = Buffer.allocUnsafe(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = buf[i] ^ mask;
  return out;
}

function detectAudioExt(head) {
  if (head.length >= 4 && head.slice(0, 4).toString('ascii') === 'fLaC') return '.flac';
  if (head.length >= 3 && head.slice(0, 3).toString('ascii') === 'ID3') return '.mp3';
  if (head.length >= 8 && head.slice(4, 8).toString('ascii') === 'ftyp') return '.m4a';
  if (head.length >= 2 && head[0] === 0xFF && (head[1] & 0xE0) === 0xE0) return '.mp3';
  return '.bin';
}

/**
 * 解密 .ncm 为普通音频文件（保持原始音频编码，交给 ffmpeg 再转目标格式）
 * @returns {{file:string, ext:string, format:string, meta:object, title:string, audioBytes:number}}
 */
function decryptNcm(file, outDir) {
  const buf = fs.readFileSync(file);
  if (buf.length < 32 || !buf.slice(0, 8).equals(MAGIC)) {
    const err = new Error('不是有效的网易云 .ncm 文件（缺少 CTENFDAM 文件头）');
    err.code = 'NCM_BAD_MAGIC';
    throw err;
  }
  let offset = 10;
  function need(n) {
    if (offset + n > buf.length) {
      const err = new Error('NCM 文件不完整或已损坏');
      err.code = 'NCM_TRUNCATED';
      throw err;
    }
  }
  need(4);
  const keyLen = buf.readUInt32LE(offset); offset += 4;
  if (keyLen > 4096) {
    const err = new Error('NCM 密钥区长度异常');
    err.code = 'NCM_BAD_HEADER';
    throw err;
  }
  need(keyLen);
  const encKey = xorBuffer(buf.slice(offset, offset + keyLen), 0x64); offset += keyLen;
  let keyPlain = aesEcbDecrypt(encKey, CORE_KEY);
  if (keyPlain.length > KEY_PREFIX.length + 1 && keyPlain.slice(0, KEY_PREFIX.length).equals(KEY_PREFIX)) {
    keyPlain = keyPlain.slice(KEY_PREFIX.length);
  }
  const rc4Key = keyPlain;

  need(4);
  const metaLen = buf.readUInt32LE(offset); offset += 4;
  need(metaLen);
  const encMeta = xorBuffer(buf.slice(offset, offset + metaLen), 0x63); offset += metaLen;
  let meta = {};
  if (metaLen > 0) {
    try {
      const metaPlain = aesEcbDecrypt(encMeta, META_KEY);
      const b64 = metaPlain.slice(META_PREFIX_LEN).toString('utf8');
      meta = JSON.parse(Buffer.from(b64, 'base64').toString('utf8')) || {};
    } catch { meta = {}; }
  }
  need(4 + 5);
  offset += 4; // CRC32
  offset += 5; // 保留字节
  if (offset >= buf.length) throw new Error('NCM 文件没有音频数据');

  // 初始化 RC4 key box
  const box = new Uint8Array(256);
  for (let i = 0; i < 256; i++) box[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + box[i] + (rc4Key[i % rc4Key.length] || 0)) & 0xff;
    const t = box[i]; box[i] = box[j]; box[j] = t;
  }

  const audio = Buffer.allocUnsafe(buf.length - offset);
  let i = 0; j = 0;
  for (let p = 0; p < audio.length; p++) {
    i = (i + 1) & 0xff;
    j = (j + box[i]) & 0xff;
    const t = box[i]; box[i] = box[j]; box[j] = t;
    const k = box[(box[i] + box[j]) & 0xff];
    audio[p] = buf[offset + p] ^ k;
  }
  const ext = detectAudioExt(audio.slice(0, 16));
  fs.mkdirSync(outDir, { recursive: true });
  const base = path.basename(file).replace(/\.ncm$/i, '');
  const temp = path.join(outDir, `ncm-${crypto.randomUUID().slice(0, 12)}${ext}`);
  fs.writeFileSync(temp, audio);
  const title = meta.musicName || meta.songName || meta.name || meta.title || base;
  return {
    file: temp,
    ext,
    format: String(meta.format || '').toLowerCase() || ext.replace('.', ''),
    meta,
    title,
    audioBytes: audio.length
  };
}

module.exports = { isNcmFile, decryptNcm, MAGIC };
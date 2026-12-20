'use strict';
/**
 * 加密祝福视频保险库（.fyv，兼容源项目 FYV20701 格式）：
 *   文件头 32 字节：8 字节 magic "FYV20701" + 16 字节 IV + 8 字节明文大小（BigUInt64BE）
 *   正文：AES-256-CTR 密文；支持 HTTP Range 按 16 字节块对齐解密流式输出
 * 仅用于本地祝福视频模板的加密存放和播放，不改变原视频内容。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');

const MAGIC = Buffer.from('FYV20701', 'ascii');
const HEADER_LEN = 32;

function deriveVaultKey() {
  const parts = [
    [0x46, 0x61, 0x6e, 0x79, 0x75, 0x41, 0x44],
    [0x32, 0x30, 0x37, 0x2d, 0x42, 0x6c, 0x65, 0x73, 0x73],
    [0x56, 0x61, 0x75, 0x6c, 0x74, 0x23, 0x47, 0x34, 0x58, 0x33],
    [0x4b, 0x65, 0x79, 0x2d, 0x53, 0x65, 0x61, 0x6c, 0x39, 0x31]
  ].map(arr => Buffer.from(arr)).reduce((a, b) => Buffer.concat([a, b]));
  return crypto.createHash('sha256').update(parts).update('com.fanyu.lyrics.live.vault.v1').digest();
}
const VAULT_KEY = deriveVaultKey();

function incrementCounter(iv, blocks) {
  const out = Buffer.from(iv);
  let carry = BigInt(blocks);
  for (let i = 15; i >= 0 && carry > 0n; i--) {
    const sum = BigInt(out[i]) + (carry & 0xffn);
    out[i] = Number(sum & 0xffn);
    carry = (carry >> 8n) + (sum >> 8n);
  }
  return out;
}

function isFyv(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= HEADER_LEN && buffer.subarray(0, 8).equals(MAGIC);
}

function encryptBuffer(plain, iv = crypto.randomBytes(16)) {
  const header = Buffer.alloc(HEADER_LEN);
  MAGIC.copy(header, 0);
  iv.copy(header, 8);
  header.writeBigUInt64BE(BigInt(plain.length), 24);
  const cipher = crypto.createCipheriv('aes-256-ctr', VAULT_KEY, iv);
  return Buffer.concat([header, cipher.update(plain), cipher.final()]);
}

function decryptBuffer(buf) {
  if (!isFyv(buf)) throw new Error('不是有效的 .fyv 加密文件');
  const iv = Buffer.from(buf.subarray(8, 24));
  const plainSize = Number(buf.readBigUInt64BE(24));
  const decipher = crypto.createDecipheriv('aes-256-ctr', VAULT_KEY, iv);
  const plain = Buffer.concat([decipher.update(buf.subarray(HEADER_LEN)), decipher.final()]);
  if (plain.length !== plainSize) throw new Error('加密文件长度与文件头不一致');
  return plain;
}

function encryptFile(srcPath, dstPath) {
  const plain = fs.readFileSync(srcPath);
  const data = encryptBuffer(plain);
  fs.mkdirSync(path.dirname(dstPath), { recursive: true });
  const tmp = dstPath + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, dstPath);
  return { srcPath, dstPath, plainSize: plain.length, size: data.length };
}

function readHeader(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(HEADER_LEN);
    const n = fs.readSync(fd, header, 0, HEADER_LEN, 0);
    if (n !== HEADER_LEN || !header.subarray(0, 8).equals(MAGIC)) return null;
    const iv = Buffer.from(header.subarray(8, 24));
    const plainSize = Number(header.readBigUInt64BE(24));
    return { iv, plainSize };
  } finally {
    fs.closeSync(fd);
  }
}

function serveEncryptedVideo(req, res, filePath, mime = 'video/mp4') {
  const meta = readHeader(filePath);
  if (!meta || meta.plainSize <= 0) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '加密素材文件损坏' }));
    return;
  }
  const total = meta.plainSize;
  const baseHeaders = {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'Content-Disposition': 'inline',
    'X-Content-Type-Options': 'nosniff'
  };
  let start = 0, end = total - 1, status = 200;
  const range = req.headers.range;
  if (typeof range === 'string' && range.startsWith('bytes=')) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    const reqStart = match[1] === '' ? null : Number(match[1]);
    const reqEnd = match[2] === '' ? null : Number(match[2]);
    if (reqStart === null && reqEnd !== null) { start = Math.max(0, total - reqEnd); end = total - 1; }
    else { start = reqStart || 0; end = reqEnd === null ? total - 1 : Math.min(total - 1, reqEnd); }
    if (start < 0 || start > end || start >= total) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    status = 206;
    baseHeaders['Content-Range'] = `bytes ${start}-${end}/${total}`;
  }
  const length = end - start + 1;
  baseHeaders['Content-Length'] = String(length);
  res.writeHead(status, baseHeaders);
  if (req.method === 'HEAD') { res.end(); return; }

  const blockIndex = Math.floor(start / 16);
  const blockOffset = start % 16;
  const alignedStart = blockIndex * 16;
  const iv = incrementCounter(meta.iv, blockIndex);
  const decipher = crypto.createDecipheriv('aes-256-ctr', VAULT_KEY, iv);
  let skip = blockOffset;
  let remaining = length;
  const slicer = new Transform({
    transform(chunk, _enc, cb) {
      let buf = chunk;
      if (skip > 0) {
        if (buf.length <= skip) { skip -= buf.length; cb(); return; }
        buf = buf.subarray(skip); skip = 0;
      }
      if (remaining <= 0) { cb(); return; }
      if (buf.length > remaining) buf = buf.subarray(0, remaining);
      remaining -= buf.length;
      cb(null, buf);
    }
  });
  const stream = fs.createReadStream(filePath, { start: HEADER_LEN + alignedStart, end: HEADER_LEN + end });
  const cleanup = () => { try { stream.destroy(); } catch {} try { decipher.destroy(); } catch {} try { slicer.destroy(); } catch {} };
  req.on('close', cleanup);
  stream.on('error', cleanup); decipher.on('error', cleanup); slicer.on('error', cleanup);
  stream.pipe(decipher).pipe(slicer).pipe(res);
}

if (require.main === module) {
  const [, , cmd, src, dst] = process.argv;
  if (cmd === 'encrypt' && src && dst) {
    const r = encryptFile(src, dst);
    console.log('ENCRYPTED_OK', JSON.stringify(r));
  } else if (cmd === 'decrypt' && src && dst) {
    fs.writeFileSync(dst, decryptBuffer(fs.readFileSync(src)));
    console.log('DECRYPTED_OK', dst);
  } else {
    console.error('Usage: node src/fyv.js encrypt|decrypt <src> <dst>');
    process.exit(1);
  }
}

module.exports = { MAGIC, HEADER_LEN, encryptBuffer, decryptBuffer, encryptFile, readHeader, serveEncryptedVideo, isFyv };
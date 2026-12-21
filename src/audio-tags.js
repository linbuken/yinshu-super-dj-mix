'use strict';
/**
 * 轻量音频标签读取（不依赖第三方库 / ffprobe）：
 * 支持 MP3(ID3v2 / ID3v1)、M4A/MP4(ilst)、FLAC(Vorbis Comment)。
 * 用途：很多音乐文件文件名是随机串（例如 0az4fbrctsrv9o6j.m4a），
 * 真正可识别的曲名/歌手在音频标签里，曲库匹配与重定位需要读取它。
 */
const fs = require('node:fs');
const path = require('node:path');

function cleanText(v) {
  return String(v == null ? '' : v)
    .replace(/^\uFEFF/, '')
    .replace(/\u0000/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeTextBuffer(buf, encoding) {
  if (!buf || !buf.length) return '';
  let b = buf;
  if (encoding === 1 || encoding === 2) {
    if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) {
      const swapped = Buffer.from(b.subarray(2));
      for (let i = 0; i + 1 < swapped.length; i += 2) {
        const t = swapped[i]; swapped[i] = swapped[i + 1]; swapped[i + 1] = t;
      }
      return cleanText(swapped.toString('utf16le'));
    }
    if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) b = b.subarray(2);
    return cleanText(b.toString('utf16le'));
  }
  if (encoding === 3) return cleanText(b.toString('utf8'));
  return cleanText(b.toString('latin1'));
}

function decodeId3Text(buf, start, end) {
  if (start >= end) return '';
  const enc = buf[start];
  let b = buf.subarray(start + 1, end);
  // 文本帧可能包含多个以 0 分隔的值，只取第一个
  if (enc === 0 || enc === 3) {
    const zero = b.indexOf(0);
    if (zero >= 0) b = b.subarray(0, zero);
    return decodeTextBuffer(b, enc);
  }
  if (b.length >= 2) {
    const step = 2;
    for (let i = 0; i + 1 < b.length; i += step) {
      if (b[i] === 0 && b[i + 1] === 0) { b = b.subarray(0, i); break; }
    }
  }
  return decodeTextBuffer(b, enc);
}

function parseId3v2(head) {
  if (head.length < 10 || head.toString('latin1', 0, 3) !== 'ID3') return null;
  const ver = head[3];
  const flags = head[5];
  const size = ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) | ((head[8] & 0x7f) << 7) | (head[9] & 0x7f);
  let pos = 10;
  const end = Math.min(head.length, 10 + size);
  if (flags & 0x40) {
    if (ver === 4) {
      const es = ((head[pos] & 0x7f) << 21) | ((head[pos + 1] & 0x7f) << 14) | ((head[pos + 2] & 0x7f) << 7) | (head[pos + 3] & 0x7f);
      pos += es;
    } else if (ver === 3) {
      pos += 4 + head.readUInt32BE(pos);
    } else {
      pos += 4 + (head.readUIntBE(pos, 3) || 0);
    }
  }
  const tags = {};
  while (pos + 6 <= end && head[pos] !== 0) {
    let id, fsize, hlen;
    if (ver === 2) {
      id = head.toString('latin1', pos, pos + 3);
      fsize = head.readUIntBE(pos + 3, 3);
      hlen = 6;
    } else {
      id = head.toString('latin1', pos, pos + 4);
      if (!/^[A-Z0-9]{4}$/.test(id)) break;
      fsize = ver === 4
        ? (((head[pos + 4] & 0x7f) << 21) | ((head[pos + 5] & 0x7f) << 14) | ((head[pos + 6] & 0x7f) << 7) | (head[pos + 7] & 0x7f))
        : head.readUInt32BE(pos + 4);
      hlen = 10;
    }
    if (!fsize || pos + hlen + fsize > end) break;
    const bodyStart = pos + hlen;
    const bodyEnd = bodyStart + fsize;
    if (id === 'TIT2' || id === 'TT2') tags.title = decodeId3Text(head, bodyStart, bodyEnd);
    else if (id === 'TPE1' || id === 'TP1') tags.artist = decodeId3Text(head, bodyStart, bodyEnd);
    else if (id === 'TALB' || id === 'TAL') tags.album = decodeId3Text(head, bodyStart, bodyEnd);
    pos = bodyEnd;
  }
  return tags;
}

function parseId3v1(tail) {
  if (!tail || tail.length < 128 || tail.toString('latin1', 0, 3) !== 'TAG') return null;
  const take = s => cleanText(s);
  const title = take(tail.toString('latin1', 3, 33));
  const artist = take(tail.toString('latin1', 33, 63));
  const album = take(tail.toString('latin1', 63, 93));
  return { title, artist, album };
}

function parseFlac(head) {
  if (head.length < 8 || head.toString('latin1', 0, 4) !== 'fLaC') return null;
  let pos = 4;
  const tags = {};
  while (pos + 4 <= head.length) {
    const h = head[pos];
    const last = !!(h & 0x80);
    const type = h & 0x7f;
    const len = head.readUIntBE(pos + 1, 3);
    pos += 4;
    if (pos + len > head.length) break;
    if (type === 4) {
      let p = pos;
      const vendorLen = head.readUInt32LE(p); p += 4 + vendorLen;
      if (p + 4 > pos + len) break;
      const count = head.readUInt32LE(p); p += 4;
      for (let i = 0; i < count && p + 4 <= pos + len; i++) {
        const l = head.readUInt32LE(p); p += 4;
        if (!l || p + l > pos + len) break;
        const line = head.toString('utf8', p, p + l);
        p += l;
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        const key = line.slice(0, eq).toUpperCase();
        const val = cleanText(line.slice(eq + 1));
        if (key === 'TITLE') tags.title = val;
        else if (key === 'ARTIST') tags.artist = val;
        else if (key === 'ALBUM') tags.album = val;
      }
    }
    pos += len;
    if (last) break;
  }
  return tags;
}

function readAt(fd, offset, length) {
  const buf = Buffer.alloc(length);
  let got = 0;
  try { got = fs.readSync(fd, buf, 0, length, offset); } catch { return Buffer.alloc(0); }
  return got === length ? buf : buf.subarray(0, got);
}

/** 读取 M4A/MP4 的 moov/udta/meta/ilst 标签，按 atom 头跳转，不整文件读入内存。 */
function parseMp4Tags(fd, fileSize) {
  const tags = {};
  const ascii = (buf, s, e) => buf.toString('latin1', s, e);
  function readAtomHeader(offset) {
    if (offset + 8 > fileSize) return null;
    const h = readAt(fd, offset, 16);
    if (h.length < 8) return null;
    let size = h.readUInt32BE(0);
    const type = ascii(h, 4, 8);
    let headerLen = 8;
    if (size === 1) {
      if (h.length < 16) return null;
      const hi = h.readUInt32BE(8), lo = h.readUInt32BE(12);
      size = hi * 4294967296 + lo;
      headerLen = 16;
    } else if (size === 0) {
      size = fileSize - offset;
    }
    if (size < headerLen || offset + size > fileSize + 1) return null;
    return { size, type, headerLen };
  }
  function walkList(start, end, depth) {
    let pos = start;
    let guard = 0;
    while (pos + 8 <= end && guard++ < 500) {
      const a = readAtomHeader(pos);
      if (!a) break;
      const atomEnd = Math.min(end, pos + a.size);
      const body = pos + a.headerLen;
      if ((a.type === 'moov' || a.type === 'udta' || a.type === 'ilst') && depth < 6) {
        walkList(body, atomEnd, depth + 1);
      } else if (a.type === 'meta' && depth < 6) {
        // meta 是 FullBox：4 字节 version/flags 之后才是子 atom
        walkList(body + 4, atomEnd, depth + 1);
      } else if (a.type === '©nam' || a.type === '©ART' || a.type === '©alb' || a.type === 'aART') {
        let p = body;
        let g2 = 0;
        while (p + 8 <= atomEnd && g2++ < 8) {
          const da = readAtomHeader(p);
          if (!da) break;
          if (da.type === 'data') {
            const dataStart = p + da.headerLen + 8; // data type(4) + locale(4)
            const dataEnd = Math.min(p + da.size, atomEnd);
            if (dataStart < dataEnd) {
              const payload = readAt(fd, dataStart, Math.min(dataEnd - dataStart, 2048));
              const encFlag = readAt(fd, p + da.headerLen, 4).readUInt32BE(0);
              // MP4 data atom 类型：1=UTF-8（绝大多数）、2=UTF-16
              const text = cleanText(encFlag === 2 ? decodeTextBuffer(payload, 1) : payload.toString('utf8'));
              if (a.type === '©nam') tags.title = text;
              else if (a.type === '©ART') tags.artist = text;
              else if (a.type === '©alb') tags.album = text;
              else if (a.type === 'aART' && !tags.artist) tags.artist = text;
            }
            break;
          }
          if (da.size < 8) break;
          p += da.size;
        }
      }
      if (atomEnd <= pos) break;
      pos = atomEnd;
    }
  }
  walkList(0, fileSize, 0);
  return tags;
}

const _cache = new Map();

function readAudioTags(file) {
  const input = String(file || '').trim();
  if (!input) return { title: '', artist: '', album: '' };
  let stat;
  try { stat = fs.statSync(input); } catch { return { title: '', artist: '', album: '' }; }
  const key = path.resolve(input).toLowerCase();
  const stamp = stat.size + ':' + stat.mtimeMs;
  const hit = _cache.get(key);
  if (hit && hit.stamp === stamp) return hit.tags;
  let tags = { title: '', artist: '', album: '' };
  let fd = null;
  try {
    fd = fs.openSync(input, 'r');
    const headLen = Math.min(stat.size, 262144);
    const head = headLen > 0 ? readAt(fd, 0, headLen) : Buffer.alloc(0);
    const ext = path.extname(input).toLowerCase();
    let parsed = null;
    if (head.length >= 3 && head.toString('latin1', 0, 3) === 'ID3') parsed = parseId3v2(head);
    else if (head.length >= 4 && head.toString('latin1', 0, 4) === 'fLaC') parsed = parseFlac(head);
    if (parsed) tags = { ...tags, ...parsed };
    if (!tags.title && !tags.artist && (ext === '.m4a' || ext === '.mp4' || ext === '.mov' || ext === '.aac' || (head.length >= 12 && head.toString('latin1', 4, 8) === 'ftyp'))) {
      try { const mp4 = parseMp4Tags(fd, stat.size); if (mp4) tags = { ...tags, ...mp4 }; } catch {}
    }
    if (!tags.title && !tags.artist && ext !== '.m4a' && ext !== '.mp4') {
      try {
        const tail = readAt(fd, Math.max(0, stat.size - 128), Math.min(128, stat.size));
        const v1 = parseId3v1(tail);
        if (v1) tags = { ...tags, title: tags.title || v1.title, artist: tags.artist || v1.artist, album: tags.album || v1.album };
      } catch {}
    }
  } catch {}
  finally { if (fd !== null) { try { fs.closeSync(fd); } catch {} } }
  tags = { title: cleanText(tags.title), artist: cleanText(tags.artist), album: cleanText(tags.album) };
  if (_cache.size > 4000) _cache.clear();
  _cache.set(key, { stamp, tags });
  return tags;
}

module.exports = { readAudioTags };
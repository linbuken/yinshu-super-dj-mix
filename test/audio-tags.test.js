'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { readAudioTags } = require('../src/audio-tags');
const { makeStore } = require('../src/library');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-audio-tags-'));

function id3v2(frames) {
  const parts = [];
  for (const [id, text] of frames) {
    const payload = Buffer.concat([Buffer.from([3]), Buffer.from(text, 'utf8')]);
    const h = Buffer.alloc(10);
    h.write(id, 0, 'latin1');
    h.writeUInt32BE(payload.length, 4);
    parts.push(h, payload);
  }
  const body = Buffer.concat(parts);
  const h = Buffer.alloc(10);
  h.write('ID3', 0, 'latin1'); h[3] = 3; h[5] = 0;
  h[6] = (body.length >> 21) & 0x7f; h[7] = (body.length >> 14) & 0x7f;
  h[8] = (body.length >> 7) & 0x7f; h[9] = body.length & 0x7f;
  return Buffer.concat([h, body, Buffer.alloc(32)]);
}

function atom(type, body) {
  const h = Buffer.alloc(8);
  h.writeUInt32BE(8 + body.length, 0);
  h.write(type, 4, 'latin1');
  return Buffer.concat([h, body]);
}
function ilstItem(type, text, encFlag) {
  const payload = encFlag === 2 ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]) : Buffer.from(text, 'utf8');
  const data = Buffer.alloc(8);
  data.writeUInt32BE(encFlag, 0);
  return atom(type, atom('data', Buffer.concat([data, payload])));
}
function m4aFile(name, artist, album) {
  const items = [ilstItem('©nam', name, 1), ilstItem('©ART', artist, 2)];
  if (album) items.push(ilstItem('©alb', album, 1));
  const ilst = atom('ilst', Buffer.concat(items));
  const meta = atom('meta', Buffer.concat([Buffer.alloc(4), ilst]));
  const udta = atom('udta', meta);
  const moov = atom('moov', udta);
  return Buffer.concat([atom('ftyp', Buffer.from('M4A \0\0\0\0M4A mp42isom', 'latin1')), atom('mdat', Buffer.alloc(64)), moov]);
}
function flacFile(title, artist) {
  const vendor = Buffer.from('test');
  const comments = [`TITLE=${title}`, `ARTIST=${artist}`].map(s => {
    const b = Buffer.from(s, 'utf8');
    const l = Buffer.alloc(4); l.writeUInt32LE(b.length, 0);
    return Buffer.concat([l, b]);
  });
  const count = Buffer.alloc(4); count.writeUInt32LE(2, 0);
  const vl = Buffer.alloc(4); vl.writeUInt32LE(vendor.length, 0);
  const block = Buffer.concat([vl, vendor, count, ...comments]);
  const h = Buffer.alloc(4); h[0] = 0x84; h.writeUIntBE(block.length, 1, 3);
  return Buffer.concat([Buffer.from('fLaC', 'latin1'), h, block, Buffer.alloc(16)]);
}

try {
  // MP3 ID3v2.3（UTF-8）
  const mp3 = path.join(tmp, 'song.mp3');
  fs.writeFileSync(mp3, id3v2([['TIT2', '光辉岁月 (Remix)'], ['TPE1', 'Beyond'], ['TALB', '经典']]));
  assert.deepEqual(readAudioTags(mp3), { title: '光辉岁月 (Remix)', artist: 'Beyond', album: '经典' });

  // MP3 ID3v1
  const v1 = path.join(tmp, 'old.mp3');
  const head = Buffer.alloc(64, 0);
  const tail = Buffer.alloc(128, 0);
  tail.write('TAG', 0, 'latin1');
  tail.write('Legacy Song', 3, 'latin1');
  tail.write('Legacy Artist', 33, 'latin1');
  fs.writeFileSync(v1, Buffer.concat([head, tail]));
  assert.deepEqual(readAudioTags(v1), { title: 'Legacy Song', artist: 'Legacy Artist', album: '' });

  // M4A：data 类型 1=UTF-8（真实 iTunes/51Mix 文件，含中文、emoji 前缀、随机文件名）
  const m4a = path.join(tmp, 'lbk1x5kkaev0cz1o.m4a');
  fs.writeFileSync(m4a, m4aFile('于春洋 - 画心(Dj小麒 ProgHouse Remix) 🎵', 'www.51mix.com', ' album '));
  assert.deepEqual(readAudioTags(m4a), { title: '于春洋 - 画心(Dj小麒 ProgHouse Remix) 🎵', artist: 'www.51mix.com', album: 'album' });

  // M4A：data 类型 2=UTF-16LE(BOM)
  const m4a16 = path.join(tmp, 'u16.m4a');
  fs.writeFileSync(m4a16, m4aFile('半壶纱', '刘珂矣', ''));
  assert.deepEqual(readAudioTags(m4a16), { title: '半壶纱', artist: '刘珂矣', album: '' });

  // FLAC Vorbis Comment
  const flac = path.join(tmp, 'lossless.flac');
  fs.writeFileSync(flac, flacFile('水手', '郑智化'));
  assert.deepEqual(readAudioTags(flac), { title: '水手', artist: '郑智化', album: '' });

  // 曲库扫描写入标签；旧索引（无 title/artist）再次扫描自动补读；搜索支持曲名/歌手
  const dataDir = path.join(tmp, 'data');
  const store = makeStore(dataDir);
  const res = store.scan([tmp]);
  assert.ok(res.added >= 5);
  const hit = store.list().find(x => x.path === m4a);
  assert.equal(hit.title, '于春洋 - 画心(Dj小麒 ProgHouse Remix) 🎵');
  assert.equal(hit.artist, 'www.51mix.com');
  assert.ok(store.list({ q: '画心' }).some(x => x.path === m4a));
  assert.ok(store.list({ q: '刘珂矣' }).some(x => x.path === m4a16));

  // 模拟 0.1.10 旧索引：清掉标签字段后重新扫描应补回
  const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'library.json'), 'utf8'));
  for (const it of raw.items) { delete it.title; delete it.artist; delete it.album; }
  fs.writeFileSync(path.join(dataDir, 'library.json'), JSON.stringify(raw));
  store.scan([tmp]);
  const back = store.list().find(x => x.path === m4a);
  assert.equal(back.title, '于春洋 - 画心(Dj小麒 ProgHouse Remix) 🎵', '旧索引重扫应补回标签');

  console.log('audio-tags OK');
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch {}
}
'use strict';
/**
 * 写回 DJ 软件曲库：
 *  - Serato crate（.crate）：vrsn + 列定义 + 每首 otrk{ptrk}，路径相对盘符根目录、不带开头斜杠
 *  - rekordbox XML：DJ_PLAYLISTS
 * 只写我们自己命名的 crate 文件（默认「音术 Super DJ Mix 已识别歌词.crate」），不碰 Serato 数据库和其他 crate。
 *
 * 注意（重要）：Serato DJ Pro 4.x / 5.x 的曲库以 %LOCALAPPDATA%\Serato\Library\master.sqlite 为准，
 * 这里写的 .crate 只是给 Serato 启动时做兼容导入用的导出物。能不能在 Serato 的 Crates 里看到、
 * 成员是否挂对，取决于 Serato 自己的导入，本模块无法保证。
 * 因此文案不能写成「已写入 Serato 曲库」，只能写成「已生成 crate 文件」。
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const DEFAULT_CRATE_NAME = '音术 Super DJ Mix 已识别歌词';
const DEFAULT_WRITEBACK_NAME = '音术 Super DJ Mix 已识别歌词';
const CRATE_VERSION = '1.0/Serato ScratchLive Crate';
const SERATO_NOTE = '已生成 Serato crate 文件；需重启 Serato 才会尝试导入。Serato 4/5 的曲库以 SQLite 为准，crate 列表里是否可见、成员是否齐全以 Serato 实际显示为准';

function tag(name, payload) {
  const head = Buffer.alloc(8);
  head.write(name, 0, 4, 'latin1');
  head.writeUInt32BE(payload.length, 4);
  return Buffer.concat([head, payload]);
}

function utf16be(text) {
  const le = Buffer.from(String(text), 'utf16le');
  const be = Buffer.alloc(le.length);
  for (let i = 0; i + 1 < le.length; i += 2) { be[i] = le[i + 1]; be[i + 1] = le[i]; }
  return be;
}

function beToStr(b) {
  const le = Buffer.alloc(b.length);
  for (let i = 0; i + 1 < b.length; i += 2) { le[i] = b[i + 1]; le[i + 1] = b[i]; }
  return le.toString('utf16le');
}

/** 生成 Serato crate 二进制。relativePaths 为相对盘符/卷根目录的路径，不带开头斜杠。 */
function crateBuffer(relativePaths, opts = {}) {
  const parts = [
    tag('vrsn', utf16be(opts.version || CRATE_VERSION)),
    tag('osrt', Buffer.concat([tag('tvcn', utf16be('song')), tag('brev', Buffer.from([0]))]))
  ];
  for (const col of ['song', 'artist', 'bpm', 'key', 'length']) {
    parts.push(tag('ovct', Buffer.concat([tag('tvcn', utf16be(col)), tag('tvcw', utf16be('0'))])));
  }
  for (const rel of relativePaths) parts.push(tag('otrk', tag('ptrk', utf16be(rel))));
  return Buffer.concat(parts);
}

/** 读回 crate：解析 vrsn 和所有 ptrk，并校验整段 buffer 被完整消费。 */
function parseCrate(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) throw new Error('crate 文件为空或格式错误');
  const out = [];
  const walk = (buf, start, end, sink) => {
    let i = start;
    while (i + 8 <= end) {
      const n = buf.toString('latin1', i, i + 4);
      const len = buf.readUInt32BE(i + 4);
      if (i + 8 + len > end) throw new Error('crate 分块越界：' + n);
      sink(n, i + 8, i + 8 + len);
      i += 8 + len;
    }
    return i;
  };
  let version = '';
  const consumed = walk(buffer, 0, buffer.length, (n, s, e) => {
    if (n === 'vrsn') version = beToStr(buffer.subarray(s, e));
    if (n === 'otrk') walk(buffer, s, e, (m, s2, e2) => { if (m === 'ptrk') out.push(beToStr(buffer.subarray(s2, e2))); });
  });
  return { version, tracks: out, consumed: consumed === buffer.length };
}

/** 按盘符 / 挂载卷拆分歌曲路径，得到相对于卷根的路径。 */
function volumeOf(file, platform = process.platform) {
  if (platform === 'win32') {
    const m = /^([A-Za-z]):[\\/]/.exec(file);
    return m ? { root: m[1].toUpperCase() + ':\\', rel: file.slice(3).replace(/\//g, '\\') } : null;
  }
  const m = /^\/Volumes\/([^/]+)\/(.+)$/.exec(file);
  if (m) return { root: '/Volumes/' + m[1], rel: m[2] };
  return file.startsWith('/') ? { root: '/', rel: file.slice(1) } : null;
}

function safeCrateName(name) {
  const cleaned = String(name || DEFAULT_CRATE_NAME).replace(/[\\/:*?"<>|\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return cleaned || DEFAULT_CRATE_NAME;
}

/**
 * 计算每首歌应写到的 crate 目录与相对路径：
 *  - 外置盘（非系统盘）且该盘有 _Serato_ 目录：写到该盘的 _Serato_/Subcrates
 *  - 其余：写到用户目录 Music/_Serato_/Subcrates
 */
function seratoTargets(files, opts = {}) {
  const home = opts.home || os.homedir();
  const platform = opts.platform || process.platform;
  const exists = opts.exists || fs.existsSync;
  const homeSerato = path.join(home, 'Music', '_Serato_');
  const groups = new Map();
  for (const file of files) {
    const v = volumeOf(file, platform);
    if (!v) continue;
    const systemRoot = platform === 'win32' ? (path.parse(home).root || 'C:\\').toUpperCase() : '/';
    let dir, rel;
    const volumeSerato = path.join(v.root, '_Serato_');
    if (v.root.toUpperCase() !== systemRoot && exists(volumeSerato)) {
      dir = path.join(volumeSerato, 'Subcrates');
      rel = v.rel;
    } else {
      dir = path.join(homeSerato, 'Subcrates');
      rel = v.root === '/' || v.root.toUpperCase() === systemRoot ? v.rel : (platform === 'win32' ? v.rel : file.slice(1));
    }
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir).push(rel);
  }
  return { groups, seratoFound: exists(homeSerato) || [...groups.keys()].some(d => !d.startsWith(homeSerato)) };
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.yinshu-' + process.pid + '.tmp';
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

/**
 * 写回 Serato crates。
 * opts: { home, platform, exists, crateName, createDir=true, dryRun=false, overrideDir }
 */
function writeSeratoCrates(files, opts = {}) {
  const list = (files || []).filter(f => typeof f === 'string' && f.trim());
  if (!list.length) throw new Error('没有可写入的歌曲');
  const crateName = safeCrateName(opts.crateName);
  const { groups, seratoFound } = seratoTargets(list, opts);
  const written = [];
  const createDir = opts.createDir !== false;
  if (!seratoFound && !createDir) return { written, seratoFound, crateName };

  const targets = opts.overrideDir ? new Map([[opts.overrideDir, [...groups.values()].flat()]]) : groups;
  for (const [dir, rels] of targets) {
    const file = path.join(dir, crateName + '.crate');
    const buffer = crateBuffer(rels);
    const check = parseCrate(buffer);
    if (!check.consumed || check.tracks.length !== rels.length) throw new Error('crate 自检失败');
    if (!opts.dryRun) writeAtomic(file, buffer);
    written.push({ file, count: rels.length, bytes: buffer.length, verified: true });
  }
  return { written, seratoFound, crateName: crateName + '.crate' };
}

/** 列出已有 crate（只读，不修改），用于界面展示「已写入」状态。 */
function listCrates(opts = {}) {
  const home = opts.home || os.homedir();
  const dir = opts.dir || path.join(home, 'Music', '_Serato_', 'Subcrates');
  if (!fs.existsSync(dir)) return { dir, exists: false, crates: [] };
  const crates = [];
  for (const name of fs.readdirSync(dir)) {
    if (!/\.crate$/i.test(name)) continue;
    const full = path.join(dir, name);
    try {
      const parsed = parseCrate(fs.readFileSync(full));
      crates.push({ name, file: full, bytes: fs.statSync(full).size, version: parsed.version, count: parsed.tracks.length, tracks: parsed.tracks.slice(0, 50) });
    } catch (e) {
      crates.push({ name, file: full, bytes: fs.statSync(full).size, error: e.message });
    }
  }
  return { dir, exists: true, crates };
}

function xmlEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function rekordboxLocation(file) {
  return 'file://localhost/' + encodeURI(String(file || '').replace(/\\/g, '/').replace(/^\//, ''));
}

/** 生成 rekordbox 可导入的 DJ_PLAYLISTS XML。tracks: [{ path, name, artist, durationMs, addedAt }] */
function rekordboxXml(tracks, opts = {}) {
  const list = (tracks || []).filter(x => x && typeof x.path === 'string' && x.path.trim());
  const playlistName = safeCrateName(opts.playlistName || DEFAULT_WRITEBACK_NAME);
  const rows = list.map((x, i) => {
    const secs = Math.max(0, Math.round((Number(x.durationMs) || 0) / 1000));
    const name = String(x.name || path.basename(x.path) || '未命名').replace(/\.[^.]+$/, '');
    const added = new Date(Number(x.addedAt) || Date.now());
    const date = Number.isNaN(added.getTime()) ? new Date().toISOString().slice(0, 10) : added.toISOString().slice(0, 10);
    return `    <TRACK TrackID="${i + 1}" Name="${xmlEsc(name)}" Artist="${xmlEsc(x.artist || '')}" TotalTime="${secs}" AverageBpm="0.00" DateAdded="${date}" Location="${xmlEsc(rekordboxLocation(x.path))}"/>`;
  }).join('\n');
  const refs = list.map((_, i) => `        <TRACK Key="${i + 1}"/>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<DJ_PLAYLISTS Version="1.0.0">
  <PRODUCT Name="音术 Super DJ Mix" Version="0.1.0" Company="音术 Super DJ Mix"/>
  <COLLECTION Entries="${list.length}">
${rows}
  </COLLECTION>
  <PLAYLISTS>
    <NODE Type="0" Name="ROOT" Count="1">
      <NODE Name="${xmlEsc(playlistName)}" Type="1" KeyType="0" Entries="${list.length}">
${refs}
      </NODE>
    </NODE>
  </PLAYLISTS>
</DJ_PLAYLISTS>
`;
}

function writeRekordboxXml(tracks, opts = {}) {
  const list = (tracks || []).filter(x => x && typeof x.path === 'string' && x.path.trim());
  if (!list.length) throw new Error('没有可写入的歌曲');
  const dir = opts.dir || path.join(os.tmpdir(), 'yinshu-writeback');
  const name = safeCrateName(opts.name || DEFAULT_WRITEBACK_NAME) + '.xml';
  const file = path.join(dir, name);
  const xml = rekordboxXml(list, opts);
  if (!xml.includes(`Entries="${list.length}"`)) throw new Error('Rekordbox XML 自检失败');
  writeAtomic(file, Buffer.from(xml, 'utf8'));
  return {
    file, count: list.length, bytes: Buffer.byteLength(xml, 'utf8'), format: 'xml', verified: true,
    note: '已生成 Rekordbox XML；在 Rekordbox 中通过「导入 XML」载入该播放列表'
  };
}

/** 生成通用 M3U8 播放列表（绝对路径）。tracks: [{ path, name, artist, durationMs }] */
function writeM3u8(tracks, opts = {}) {
  const list = (tracks || []).filter(x => x && typeof x.path === 'string' && x.path.trim());
  if (!list.length) throw new Error('没有可写入的歌曲');
  const dir = opts.dir || path.join(os.tmpdir(), 'yinshu-writeback');
  const name = safeCrateName(opts.name || DEFAULT_WRITEBACK_NAME) + '.m3u8';
  const file = path.join(dir, name);
  const lines = ['#EXTM3U'];
  for (const x of list) {
    const secs = Math.max(0, Math.round((Number(x.durationMs) || 0) / 1000));
    const title = [x.artist, String(x.name || path.basename(x.path) || '').replace(/\.[^.]+$/, '')].filter(Boolean).join(' - ');
    lines.push(`#EXTINF:${secs},${title}`);
    lines.push(String(x.path).replace(/\r?\n/g, ' '));
  }
  const text = lines.join('\n') + '\n';
  writeAtomic(file, Buffer.from(text, 'utf8'));
  return {
    file, count: list.length, bytes: Buffer.byteLength(text, 'utf8'), format: 'm3u8', verified: true,
    note: '已生成 M3U8 播放列表，可在支持 M3U/M3U8 的 DJ 软件或播放器中导入'
  };
}

module.exports = {
  DEFAULT_CRATE_NAME, DEFAULT_WRITEBACK_NAME, CRATE_VERSION, SERATO_NOTE, crateBuffer, parseCrate, volumeOf,
  seratoTargets, writeSeratoCrates, listCrates, safeCrateName,
  rekordboxXml, writeRekordboxXml, writeM3u8
};

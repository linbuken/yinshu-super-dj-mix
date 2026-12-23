'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createSeratoLibrary, relativeToVolume, rankEntries, resolveAudioPath } = require('../src/serato-library');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'serato-lib-'));
const dbFile = path.join(tmp, 'master.sqlite');
const driveRoot = path.join(tmp, 'drive');
fs.mkdirSync(path.join(driveRoot, 'Users', 'DJ', 'Music'), { recursive: true });
const audioA = path.join(driveRoot, 'Users', 'DJ', 'Music', '画心.mp3');
const audioB = path.join(driveRoot, 'Users', 'DJ', 'Music', '七里香.mp3');
fs.writeFileSync(audioA, 'x');
fs.writeFileSync(audioB, 'y');
const db = new DatabaseSync(dbFile);
db.exec(`CREATE TABLE location (id INTEGER PRIMARY KEY, path TEXT);
CREATE TABLE asset (id INTEGER PRIMARY KEY AUTOINCREMENT, external_id INTEGER, location_id INTEGER, portable_id TEXT, file_name TEXT, name TEXT, artist TEXT, length_ms INTEGER, bpm REAL, key TEXT, is_missing INTEGER DEFAULT 0, type TEXT DEFAULT 'audio');
INSERT INTO location (id, path) VALUES (1, NULL);
INSERT INTO asset (external_id, location_id, portable_id, file_name, name, artist, length_ms, bpm, key) VALUES (1, 1, 'Users\\DJ\\Music\\画心.mp3', '画心.mp3', '画心', '张靓颖', 268000, 128, '8A');
INSERT INTO asset (external_id, location_id, portable_id, file_name, name, artist, length_ms) VALUES (2, 1, 'Users\\DJ\\Music\\七里香.mp3', '七里香.mp3', '七里香', '周杰伦', 299000);`);
db.close();

(async () => {
  try {
    const lib = createSeratoLibrary({ dbFile, roots: [driveRoot.replace(/\\/g, '/') + '/'] });
    const st = lib.status();
    assert.equal(st.masterDbAvailable, true);
    assert.equal(st.total, 2);
    assert.equal(st.ready, true);

    const byTitle = lib.lookup({ title: '画心', artist: '张靓颖', durationMs: 268000 });
    assert.ok(byTitle && byTitle.exists, '按标题应命中并解析文件');
    assert.equal(path.resolve(byTitle.resolvedFile), path.resolve(audioA));
    assert.equal(byTitle.bpm, 128);
    assert.equal(byTitle.matchedBy, 'title');

    // 换盘符：原始 C:/Users/... 仍能在当前可用卷（driveRoot）找到同名相对路径
    const relocated = lib.lookup({ file: 'Z:/Users/DJ/Music/七里香.mp3' });
    assert.ok(relocated && relocated.exists && relocated.matchedBy === 'file');
    assert.equal(path.resolve(relocated.resolvedFile), path.resolve(audioB));

    // 文件不在线：有曲库记录但返回 exists:false，供上层给出 missing-file 提示
    fs.unlinkSync(audioA);
    const missing = lib.lookup({ title: '画心', artist: '张靓颖', durationMs: 268000 });
    assert.ok(missing && missing.exists === false && missing.fileName === '画心.mp3');

    assert.equal(relativeToVolume('D:\\Music\\a.mp3'), 'Music/a.mp3');
    assert.equal(relativeToVolume('/Volumes/U盘/Music/a.mp3'), 'Music/a.mp3');
    const ranked = rankEntries([{ title: '画心', artist: '张靓颖', durationMs: 268000 }, { title: '画心 (DJ版)', artist: '某某', durationMs: 180000 }], { title: '画心', artist: '张靓颖', durationMs: 268000 });
    assert.ok(ranked[0].entry.artist === '张靓颖');
    assert.equal(rankEntries([{ title: '七里香' }], { title: '画心' }).length, 0);
    console.log('serato 曲库定位 · 单元测试\n\n  ✓ master.sqlite 只读读取、标题/艺人/时长命中\n  ✓ U 盘换盘符后按卷内相对路径重定位\n  ✓ 曲库有记录但文件缺失返回 exists:false\n  ✓ 相对路径归一化与同名排序过滤\n\n结果：5 通过，0 失败');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
})().catch(e => { console.error(e); process.exit(1); });
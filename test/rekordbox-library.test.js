'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createRekordboxLibrary, resolveAudioPath, joinRekordboxPath, parseRekordboxXml, rankEntries
} = require('../src/rekordbox-library');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

(async () => {
  console.log('\nrekordbox 曲库定位 · 单元测试\n');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-rb-lib-'));

  await test('拼接 folderPath 与文件名时避免重复文件名', () => {
    assert.strictEqual(joinRekordboxPath('C:/Music/foo.mp3', 'foo.mp3'), 'C:/Music/foo.mp3');
    assert.strictEqual(joinRekordboxPath('C:/Music', 'foo.mp3'), 'C:/Music/foo.mp3');
    assert.strictEqual(joinRekordboxPath('C:\\Music\\', 'bar.flac'), 'C:/Music/bar.flac');
  });

  await test('外接盘换盘符后按卷内相对路径重新定位音频', () => {
    const root = path.join(tmp, 'usb') + path.sep;
    fs.mkdirSync(path.join(root, 'Music', 'Set'), { recursive: true });
    const audio = path.join(root, 'Music', 'Set', 'song.mp3');
    fs.writeFileSync(audio, 'x');
    const hit = resolveAudioPath('Z:/Music/Set/song.mp3', [root.replace(/\\/g, '/')]);
    assert.strictEqual(hit, path.resolve(audio));
  });

  await test('解析 rekordbox XML 并保留标题/艺人/时长/文件路径', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<DJ_PLAYLISTS Version="1.0.0"><COLLECTION>
  <TRACK TrackID="1" Name="画心" Artist="于春洋" TotalTime="245" Location="file://localhost/C:/Music/%E7%94%BB%E5%BF%83.mp3" />
</COLLECTION></DJ_PLAYLISTS>`;
    const list = parseRekordboxXml(xml);
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].title, '画心');
    assert.strictEqual(list[0].artist, '于春洋');
    assert.strictEqual(list[0].durationMs, 245000);
    assert.ok(list[0].path.toLowerCase().endsWith('/music/画心.mp3') || list[0].path.toLowerCase().endsWith(': /music/画心.mp3'));
  });

  await test('同名歌曲按歌手与时长优先排序，过滤明显不同版本', () => {
    const entries = [
      { title: '画心', artist: '于春洋', durationMs: 245000 },
      { title: '画心', artist: '张靓颖', durationMs: 200000 },
      { title: '画心 (Remix)', artist: 'DJ', durationMs: 300000 }
    ];
    const ranked = rankEntries(entries, { title: '画心', artist: '于春洋', durationMs: 244000 });
    assert.ok(ranked.length >= 1);
    assert.strictEqual(ranked[0].entry.artist, '于春洋');
  });

  await test('XML 曲库索引可按曲名/艺人定位已存在文件', () => {
    const audio = path.join(tmp, '画心.mp3');
    fs.writeFileSync(audio, 'x');
    const loc = 'file://localhost/' + audio.replace(/\\/g, '/').replace(/^\/+/, '');
    const xml = `<DJ_PLAYLISTS><COLLECTION><TRACK TrackID="1" Name="画心" Artist="于春洋" TotalTime="245" Location="${loc}" /></COLLECTION></DJ_PLAYLISTS>`;
    const xmlPath = path.join(tmp, 'rekordbox.xml');
    fs.writeFileSync(xmlPath, xml, 'utf8');
    const lib = createRekordboxLibrary({
      roots: [],
      env: {
        REKORDBOX_XML: xmlPath,
        REKORDBOX_MASTER_DB: path.join(tmp, 'not-exist-master.db'),
        REKORDBOX_ONELIB_DB: ''
      }
    });
    const st = lib.status();
    assert.strictEqual(st.sources.xml, 1);
    const hit = lib.lookup({ title: '画心', artist: '于春洋', durationMs: 245000 });
    assert.ok(hit && hit.exists, 'should locate existing xml track');
    assert.strictEqual(path.resolve(hit.resolvedFile), path.resolve(audio));
  });

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exitCode = failed ? 1 : 0;
})();
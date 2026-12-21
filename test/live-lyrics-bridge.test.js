'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { syncLiveLyrics, segmentsToLines } = require('../src/live-lyrics-bridge');

const tmp = path.join(__dirname, '..', 'out', 'test-live-lyrics-bridge');
fs.rmSync(tmp, { recursive: true, force: true });
const dataDir = path.join(tmp, 'data');
const outDir = path.join(dataDir, 'medley-studio', '.live-lyrics');
fs.mkdirSync(path.join(dataDir, 'projects'), { recursive: true });

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\n串烧工坊 · 识别歌词桥接测试\n');

const songPath = path.join(tmp, 'music', 'demo-song.mp3');
const projectId = '11111111-1111-1111-1111-111111111111';
const timeline = {
  version: 2, unit: 'ms', durationMs: 8000, lineCount: 2, tokenCount: 4,
  segments: [
    { id: 0, startMs: 1000, endMs: 3000, text: '第一句歌词' },
    { id: 1, startMs: 4000, endMs: 6500, text: '第二句歌词' }
  ],
  tokens: [
    { id: 0, seg: 0, text: '第一句', startMs: 1000, endMs: 2000 },
    { id: 1, seg: 0, text: '歌词', startMs: 2000, endMs: 3000 },
    { id: 2, seg: 1, text: '第二句', startMs: 4000, endMs: 5200 },
    { id: 3, seg: 1, text: '歌词', startMs: 5200, endMs: 6500 }
  ]
};
fs.writeFileSync(path.join(dataDir, 'projects', projectId + '.json'), JSON.stringify({ id: projectId, name: '测试歌曲', timeline }));
fs.writeFileSync(path.join(dataDir, 'library.json'), JSON.stringify({
  items: [{ id: 'lib1', path: songPath, name: 'demo-song.mp3', status: 'recognized', projectId, recognizedAt: 123 }]
}));

test('segmentsToLines 转换秒级整句并保留逐字', () => {
  const lines = segmentsToLines(timeline);
  assert.strictEqual(lines.length, 2);
  assert.deepStrictEqual(lines[0], {
    start: 1, end: 3, text: '第一句歌词',
    words: [{ start: 1, end: 2, text: '第一句' }, { start: 2, end: 3, text: '歌词' }]
  });
});

test('桥接生成目标分析器可读的 content-*.json', () => {
  const r = syncLiveLyrics(dataDir, outDir, { force: true });
  assert.strictEqual(r.written, 1);
  const files = fs.readdirSync(outDir).filter(f => /^content-/.test(f));
  assert.strictEqual(files.length, 1);
  const data = JSON.parse(fs.readFileSync(path.join(outDir, files[0]), 'utf8'));
  assert.strictEqual(data.source.file, songPath);
  assert.strictEqual(data.source.title, '测试歌曲');
  assert.strictEqual(data.lines.length, 2);
  assert.strictEqual(data.lines[1].text, '第二句歌词');
  assert.ok(r.index.get(songPath.toLowerCase()).lyricsCount === 2);
});

test('数据未变时命中签名缓存不重复写', () => {
  const r = syncLiveLyrics(dataDir, outDir);
  assert.strictEqual(r.written, 0);
  assert.strictEqual(r.index.get(songPath.toLowerCase()).title, '测试歌曲');
});

test('重新识别更新工程后覆盖桥接文件', () => {
  timeline.segments[1].text = '第二句新歌词';
  timeline.tokens[2].text = '第二句';
  timeline.tokens[3].text = '新歌词';
  fs.writeFileSync(path.join(dataDir, 'projects', projectId + '.json'), JSON.stringify({ id: projectId, name: '测试歌曲', timeline }));
  const r = syncLiveLyrics(dataDir, outDir, { force: true });
  assert.strictEqual(r.written, 1);
  const files = fs.readdirSync(outDir).filter(f => /^content-/.test(f));
  const data = JSON.parse(fs.readFileSync(path.join(outDir, files[0]), 'utf8'));
  assert.strictEqual(data.lines[1].text, '第二句新歌词');
  assert.strictEqual(data.lines[1].words[1].text, '新歌词');
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n通过 ${passed}，失败 ${failed}\n`);
process.exit(failed ? 1 : 0);
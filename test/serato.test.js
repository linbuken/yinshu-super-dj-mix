'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseTrack, scan, parseTasklist, createBridge } = require('../src/serato');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\nSerato 联动 · 单元测试\n');

test('窗口标题解析：艺人 - 曲目', () => {
  const r = parseTrack('Serato DJ Pro - DJ Snake - Let Me Love You');
  assert.strictEqual(r.artist, 'DJ Snake');
  assert.strictEqual(r.title, 'Let Me Love You');
});

test('窗口标题没有曲目时安全返回空', () => {
  const r = parseTrack('Serato DJ Pro');
  assert.strictEqual(r.artist, '');
  assert.strictEqual(r.title, '');
});

test('scan 在本机不抛错', () => {
  const r = scan();
  assert.strictEqual(typeof r.running, 'boolean');
  assert.strictEqual(typeof r.windowTitle, 'string');
  assert.strictEqual(r.scanOk, true, '精简 tasklist 应能正常完成进程检测');
});

test('精简 tasklist 输出（无 /v）可识别 Serato 进程', () => {
  const raw = '"Serato DJ Pro.exe","28044","Console","1","123,456 K"\r\n"explorer.exe","1234","Console","1","55,000 K"';
  const r = parseTasklist(raw);
  assert.strictEqual(r.running, true);
  assert.strictEqual(r.pid, 28044);
  assert.strictEqual(r.windowTitle, '');
});

test('服务重启不恢复旧连接与旧歌，History 不作当前曲目兜底', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-serato-state-'));
  const stateFile = path.join(tmp, 'state.json');
  fs.writeFileSync(stateFile, JSON.stringify({
    connected: true, windowTitle: 'Serato DJ Pro - 旧歌手 - 旧歌', pid: 99999, updatedAt: Date.now()
  }));
  try {
    const b = createBridge({ stateFile });
    const s = b.snapshot();
    assert.strictEqual(s.connected, false);
    assert.strictEqual(s.title, '');
    assert.strictEqual(s.artist, '');
    assert.strictEqual(s.trackSource, 'none');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
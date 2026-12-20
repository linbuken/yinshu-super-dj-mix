'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { makeHls, STAGE_TITLE } = require('../src/hls');

const tmp = path.join(__dirname, '..', 'out', 'test-hls');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\n大屏 HLS · 单元测试\n');
const hls = makeHls(tmp);

test('初始未运行', () => {
  const s = hls.status();
  assert.strictEqual(s.running, false);
  assert.strictEqual(s.ready, false);
  assert.strictEqual(s.title, STAGE_TITLE);
});

test('拒绝非法切片路径', () => {
  assert.strictEqual(hls.fileOf('../secret'), null);
  assert.strictEqual(hls.fileOf('evil.sh'), null);
  assert.strictEqual(hls.fileOf('index.m3u8'), null);
});

test('停止空任务安全', () => {
  assert.strictEqual(hls.stop().running, false);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
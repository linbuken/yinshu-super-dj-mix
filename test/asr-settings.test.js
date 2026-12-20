'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const tmp = path.join(__dirname, '..', 'out', 'test-asr-settings');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });
process.env.LYRICLAB_DATA = tmp;
delete process.env.LYRICLAB_ASR;

const config = require('../src/config');
const adapter = require('../src/asr-adapter');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\nASR 设置 · 单元测试\n');

test('默认使用 Mock', () => {
  assert.strictEqual(config.readConfig().asr.provider, 'mock');
  assert.strictEqual(adapter.provider(), 'mock');
});

test('切换到云端并持久化', () => {
  const next = config.writeConfig({ asr: { provider: 'cloud' } });
  assert.strictEqual(next.asr.provider, 'cloud');
  assert.strictEqual(config.readConfig().asr.provider, 'cloud');
});

test('拒绝未知 provider', () => {
  assert.throws(() => config.writeConfig({ asr: { provider: 'xxx' } }), /不支持的 ASR/);
});

test('切回 Mock', () => {
  config.writeConfig({ asr: { provider: 'mock' } });
  assert.strictEqual(adapter.info().mock, true);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
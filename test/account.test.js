'use strict';
/**
 * 调试账号 / 积分 / Mock 识别 · 单元测试
 *   node test/account.test.js
 */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { makeStore } = require('../src/account');
const mockAsr = require('../src/mock-asr');

const tmp = path.join(__dirname, '..', 'out', 'test-account');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\n调试账号 / 积分 · 单元测试\n');

const account = makeStore(tmp);

test('默认本地账号为未登录空态，不再带调试身份', () => {
  const a = account.summary();
  assert.strictEqual(a.loggedIn, false);
  assert.strictEqual(a.mock, true);
  assert.strictEqual(a.credits, 0);
  assert.strictEqual(a.id, '');
  assert.strictEqual(a.nickname, '未登录');
  assert.notStrictEqual(a.nickname, '夜场小王子');
});

test('识别扣积分：1 积分 / 分钟', () => {
  account.recharge('p500');
  const joined = account.summary().credits;
  const r = account.charge(3, { name: '测试歌曲' });
  assert.strictEqual(r.cost, 3);
  assert.strictEqual(r.balance, joined - 3);
  assert.strictEqual(account.summary().credits, joined - 3);
  const d = account.detail();
  assert.strictEqual(d.ledger[0].type, 'recognize');
  assert.strictEqual(d.ledger[0].amount, -3);
});

test('缓存命中不扣积分', () => {
  const before = account.summary().credits;
  const r = account.recordCached({ name: '测试歌曲' });
  assert.strictEqual(r.cost, 0);
  assert.strictEqual(r.balance, before);
  assert.strictEqual(account.summary().credits, before);
});

test('余额不足抛出 insufficient-credits', () => {
  try {
    account.charge(99999);
    throw new Error('应该抛错');
  } catch (e) {
    assert.strictEqual(e.code, 'insufficient-credits');
    assert.ok(e.required > e.balance);
  }
});

test('模拟充值增加积分并写流水', () => {
  const r = account.recharge('p500');
  assert.strictEqual(r.credits, account.summary().credits);
  assert.strictEqual(r.package.credits, 500);
  assert.strictEqual(account.detail().ledger[0].type, 'recharge');
});

test('重置调试账号回到未登录空态', () => {
  const a = account.reset();
  assert.strictEqual(a.loggedIn, false);
  assert.strictEqual(a.credits, 0);
  assert.strictEqual(a.totalSpent, 0);
});

test('Mock 识别：行/词时间合法、覆盖文本', () => {
  const r = mockAsr.recognize({ name: 'demo.mp3', durationMs: 9000, language: 'zh' });
  assert.ok(r.lines.length >= 2);
  assert.ok(r.lines[r.lines.length - 1].end <= r.duration + 0.01);
  for (const line of r.lines) {
    assert.ok(line.end > line.start);
    if (line.words) {
      assert.strictEqual(line.words.map(w => w.text).join(''), line.text);
      for (const w of line.words) assert.ok(w.end >= w.start);
    }
  }
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
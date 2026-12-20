'use strict';
/**
 * 素材商城 · 购买 / 已购 / 真实文件
 *   node test/materials.test.js
 */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { makeStore: makeAccount } = require('../src/account');
const { makeStore: makeMaterials } = require('../src/materials');

const tmp = path.join(__dirname, '..', 'out', 'test-materials');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\n素材商城 · 单元测试\n');

const account = makeAccount(tmp);
const store = makeMaterials(tmp, path.join(__dirname, '..', 'public'));

// 账号默认是未登录 0 积分；购买类用例需要余额支撑，先充值（合计 1700：
// 够付 low-1 的 50，扣完后仍够测试里的 1200 清空，且清空后余额低于 high-1 的 800）。
account.recharge('p1200');
account.recharge('p500');

test('免费素材领取后可下载，且不扣积分', () => {
  const before = account.summary().credits;
  const r = store.purchase('free-30', account);
  assert.strictEqual(r.cost, 0);
  assert.strictEqual(account.summary().credits, before);
  const m = store.list().find(x => x.id === 'free-30');
  assert.strictEqual(m.owned, true);
  assert.ok(store.fileOf('free-30'));
});

test('低价素材购买扣 50 积分并写已购', () => {
  const before = account.summary().credits;
  const r = store.purchase('low-1', account);
  assert.strictEqual(r.cost, 50);
  assert.strictEqual(account.summary().credits, before - 50);
  assert.strictEqual(store.list().find(x => x.id === 'low-1').owned, true);
});

test('积分不足时购买失败，不写已购', () => {
  account.spend(1200, '测试清空余额');
  try {
    store.purchase('high-1', account);
    throw new Error('应该失败');
  } catch (e) {
    assert.strictEqual(e.code, 'insufficient-credits');
    assert.strictEqual(store.list().find(x => x.id === 'high-1').owned, false);
  }
});

test('重复领取不会重复扣费', () => {
  const before = account.summary().credits;
  const r = store.purchase('low-1', account);
  assert.strictEqual(r.already, true);
  assert.strictEqual(account.summary().credits, before);
});

test('上传素材可列出并删除', () => {
  const item = store.addUploaded({
    id: 'up-test', title: '测试上传', seconds: 5, width: 640, height: 360,
    file: '__test-upload.mp4', thumb: ''
  });
  assert.strictEqual(item.source, 'upload');
  assert.ok(store.list().some(x => x.id === 'up-test'));
  store.remove('up-test');
  assert.ok(!store.list().some(x => x.id === 'up-test'));
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
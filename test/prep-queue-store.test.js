'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../src/prep-queue-store');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-queue-'));
const file = path.join(dir, 'prep-queue.json');
(async () => {
  try {
    const now = Date.now();
    const records = new Map();
    const items = [];
    const add = (key, status, at, extra = {}) => {
      const rec = { trackKey: key, source: 'serato', index: 1, status, error: '', projectId: '', audioId: '', at, ...extra };
      records.set(key, rec);
      if (status === 'queued' || status === 'recognizing') items.push({ trackKey: key, source: 'serato', index: 1, file: 'C:\\music\\' + key + '.mp3', title: key, artist: 'A', durationMs: 200000, at, record: rec });
    };
    add('k-queued-1', 'queued', now - 1000);
    add('k-recognizing', 'recognizing', now - 500);
    add('k-ready', 'ready', now - 2000, { projectId: 'p1' });
    add('k-old-failed', 'failed', now - 60 * 60 * 1000, { error: 'old' });
    assert.equal(store.saveState(file, records, items), true);

    const loaded = store.loadState(file, { maxItems: 4, now });
    assert.equal(loaded.items.length, 2, '应恢复 queued 与 recognizing');
    assert.equal(loaded.items.some(it => it.trackKey === 'k-recognizing'), true);
    assert.equal(loaded.records.get('k-recognizing').status, 'queued', '重启后 recognizing 复位为 queued');
    assert.equal(loaded.records.get('k-ready').status, 'ready');
    assert.ok(loaded.records.get('k-ready').projectId === 'p1');
    assert.equal(loaded.records.has('k-old-failed'), false, '过期失败记录应被清理');
    assert.ok(loaded.items.every(it => it.record === loaded.records.get(it.trackKey)));

    // 超过上限时只恢复前 maxItems 个
    const loaded2 = store.loadState(file, { maxItems: 1, now });
    assert.equal(loaded2.items.length, 1);

    // 损坏文件安全返回空状态
    fs.writeFileSync(file, '{bad json');
    const loaded3 = store.loadState(file, { now });
    assert.equal(loaded3.items.length, 0);
    assert.equal(loaded3.records.size, 0);
    console.log('预识别队列持久化 · 单元测试\n\n  ✓ queued/recognizing 任务重启后恢复\n  ✓ recognizing 复位为 queued 且引用一致\n  ✓ 就绪记录保留、过期失败清理\n  ✓ 超出上限截断与损坏文件安全降级\n\n结果：4 通过，0 失败');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
})().catch(e => { console.error(e); process.exit(1); });
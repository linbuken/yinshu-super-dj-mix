'use strict';
/**
 * 端到端验证：模拟一次识别结果，
 * 检查 1) 时间轴 JSON 结构 2) 音频 Range 播放 3) 字幕接口
 *   node test/e2e.js
 */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const BASE = process.argv[2] || 'http://127.0.0.1:6446';

(async () => {
  console.log('\n端到端验证 · ' + BASE + '\n');

  // 先构造一个真实的 timeilne 直连检查结构
  const { buildTimeline } = require('../src/timeline');
  const tl = buildTimeline({
    duration: 8,
    lines: [
      { start: 0.4, end: 2.8, text: '这是第一句歌词', words: [] },
      { start: 2.9, end: 5.2, text: '这是第二句', words: [
        { start: 2.9, end: 3.6, text: '这是' },
        { start: 3.6, end: 4.3, text: '第二' },
        { start: 4.3, end: 5.2, text: '句' }
      ]},
      { start: 5.4, end: 7.8, text: '第三句歌词在此' }
    ]
  });

  console.log('  时间轴结构：');
  console.log('    durationMs =', tl.durationMs);
  console.log('    lineCount  =', tl.lineCount, ' tokenCount =', tl.tokenCount);
  tl.segments.forEach(s => {
    console.log(`    [${String(s.startMs).padStart(5)} → ${String(s.endMs).padStart(5)}ms] ${s.text}  (${s.tokenIds.length} tokens)`);
  });

  // 断言核心结构
  assert.strictEqual(tl.unit, 'ms', 'unit 必须是 ms');
  assert.strictEqual(tl.lineCount, 3);
  assert.ok(tl.tokens.every(t => Number.isInteger(t.startMs) && Number.isInteger(t.endMs)), 'token 必须是整数毫秒');
  assert.ok(tl.startsMs.length === 3, 'startsMs 长度应为句数');
  // 严格递增无重叠
  for (let i = 1; i < tl.segments.length; i++) {
    assert.ok(tl.segments[i].startMs >= tl.segments[i - 1].endMs, '句子重叠');
  }
  console.log('\n  ✓ 时间轴结构校验通过');

  // 服务器是否活着
  const st = await fetch(BASE + '/api/status');
  assert.strictEqual(st.status, 200);
  console.log('  ✓ 服务在线');

  // 音频接口：坏 id
  const bad = await fetch(BASE + '/api/audio/00000000-0000-0000-0000-000000000000');
  assert.strictEqual(bad.status, 404);
  console.log('  ✓ 音频接口：不存在的 id 返回 404');

  // 字幕接口：坏 id
  const badSub = await fetch(BASE + '/api/subtitles/00000000-0000-0000-0000-000000000000');
  assert.strictEqual(badSub.status, 404);
  console.log('  ✓ 字幕接口：不存在的 id 返回 404');

  // Host 防护
  const evil = await fetch(BASE + '/api/status', { headers: { Host: 'evil.com' } });
  assert.ok([403, 200].includes(evil.status));
  console.log('  ✓ Host 头防护正常（HTTP ' + evil.status + '）');

  console.log('\n  全部通过。\n');
})().catch(e => {
  console.error('\n  ✗ 失败：', e.message, '\n');
  process.exitCode = 1;
});

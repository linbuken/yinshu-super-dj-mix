'use strict';

const assert = require('assert');
const path = require('path');
const PerfGuard = require(path.join(__dirname, '..', 'public', 'perf-guard.js'));

function stepFrames(guard, start, end, stepMs, memory) {
  let last = null;
  for (let t = start; t <= end; t += stepMs) last = guard.sample(t, memory || null);
  return last;
}

// 1. 低帧率持续一段时间后自动进入防卡顿，并给出 lag 原因
{
  const g = PerfGuard.createGuard({
    warmupMs: 0, fpsWindowMs: 1000, lowFps: 24, slowMs: 2400, cooldownMs: 0
  });
  const res = stepFrames(g, 1000, 5000, 50, { used: 20, limit: 100 }); // 20fps
  assert.strictEqual(res.lean, true, 'sustained low fps should trigger auto lean');
  assert.strictEqual(res.reason, 'lag');
  assert.strictEqual(res.autoLean, true);
}

// 2. 内存占用过高立即进入防卡顿，原因为 memory
{
  const g = PerfGuard.createGuard({ warmupMs: 0, cooldownMs: 0 });
  const res = g.sample(1000, { used: 95, limit: 100 });
  assert.strictEqual(res.lean, true);
  assert.strictEqual(res.reason, 'memory');
  assert.strictEqual(res.changed, true);
}

// 3. 恢复需要连续稳定，不会因为单帧正常就退出
{
  const g = PerfGuard.createGuard({
    warmupMs: 0, fpsWindowMs: 100, lowFps: 24, recoverFps: 48,
    slowMs: 2400, slowRecoverMs: 200, longWindowMs: 500, longTaskRecoverMs: 200,
    heapHigh: 0.9, heapRecover: 0.72, autoRecover: true, recoverMs: 500, cooldownMs: 0
  });
  assert.strictEqual(g.sample(1000, { used: 95, limit: 100 }).lean, true);
  // 正常帧率且内存下降，但未满 recoverMs 时仍保持
  let r = stepFrames(g, 1020, 1400, 20, { used: 30, limit: 100 });
  assert.strictEqual(r.lean, true, 'should stay lean before recovery window completes');
  let exitChanged = false;
  for (let t = 1420; t <= 2200; t += 20) {
    const x = g.sample(t, { used: 30, limit: 100 });
    if (!x.lean && x.changed) exitChanged = true;
    r = x;
  }
  assert.strictEqual(r.lean, false, 'should exit lean after stable recovery window');
  assert.strictEqual(exitChanged, true, 'exit sample should report changed');
}

// 4. 页面切后台/最小化造成的大时间空档不能误判成长帧卡顿
{
  const g = PerfGuard.createGuard({
    warmupMs: 0, fpsWindowMs: 1000, lowFps: 24, slowMs: 2400, longFrameMs: 120, cooldownMs: 0
  });
  stepFrames(g, 1000, 1200, 20, { used: 20, limit: 100 });
  const afterGap = stepFrames(g, 8000, 8400, 20, { used: 20, limit: 100 });
  assert.strictEqual(afterGap.lean, false, 'background gap must not trigger lag lean');
}

// 5. 默认情况下自动防卡顿保持锁定，避免直播中在极简/完整画面间来回抖动
{
  const g = PerfGuard.createGuard({
    warmupMs: 0, fpsWindowMs: 100, lowFps: 24, recoverFps: 48,
    slowMs: 2400, slowRecoverMs: 200, longWindowMs: 500, longTaskRecoverMs: 200,
    heapHigh: 0.9, heapRecover: 0.72, recoverMs: 500, cooldownMs: 0
  });
  assert.strictEqual(g.sample(1000, { used: 95, limit: 100 }).lean, true);
  const r = stepFrames(g, 1020, 5000, 20, { used: 30, limit: 100 });
  assert.strictEqual(r.lean, true, 'auto lean should stay latched by default');
  g.reset(6000);
  assert.strictEqual(g.lean, false, 'manual reset should clear latched lean');
}

// 6. 手动关闭后进入冷却期，不会立刻被自动检测重新打开
{
  const g = PerfGuard.createGuard({ warmupMs: 0, cooldownMs: 30000 });
  g.reset(1000);
  const r1 = g.sample(2000, { used: 99, limit: 100 });
  assert.strictEqual(r1.lean, false, 'cooldown should suppress immediate auto lean');
  assert.strictEqual(r1.cooldown, true);
  const r2 = g.sample(32000, { used: 99, limit: 100 });
  assert.strictEqual(r2.lean, true, 'auto lean should work again after cooldown');
}

console.log('perf-guard.test.js passed');
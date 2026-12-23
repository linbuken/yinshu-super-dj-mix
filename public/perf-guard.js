(function (global) {
  'use strict';
  /**
   * 防卡顿自动检测：根据 rAF 帧率和 JS 堆占用判断是否需要进入「极简歌词」模式。
   * 触发后保持滞后恢复（需连续稳定一段时间），避免全量画面和极简画面来回抖动。
   */
  var DEFAULTS = {
    fpsWindowMs: 1000,
    lowFps: 24,
    recoverFps: 48,
    slowMs: 2400,
    slowRecoverMs: 200,
    longFrameMs: 120,
    longTaskMs: 700,
    longWindowMs: 3000,
    longTaskRecoverMs: 200,
    heapHigh: 0.9,
    heapRecover: 0.72,
    autoRecover: false,
    recoverMs: 30000,
    cooldownMs: 30000,
    warmupMs: 6000,
    skipGapMs: 1500
  };

  function createGuard(options) {
    var cfg = Object.assign({}, DEFAULTS, options || {});
    var windowStart = 0;
    var lastTs = 0;
    var frames = 0;
    var slowMs = 0;
    var longTaskMs = 0;
    var longWindowStart = 0;
    var recoverSince = 0;
    var cooldownUntil = 0;
    var startedAt = 0;
    var lean = false;
    var reason = '';
    var lastFps = 0;
    var lastRatio = 0;

    function clearMetrics(t) {
      windowStart = t || 0;
      lastTs = t || 0;
      frames = 0;
      slowMs = 0;
      longTaskMs = 0;
      longWindowStart = t || 0;
      recoverSince = 0;
    }

    function reset(now) {
      var t = Number.isFinite(Number(now)) ? Number(now) : (typeof performance !== 'undefined' ? performance.now() : Date.now());
      lean = false;
      reason = '';
      lastFps = 0;
      lastRatio = 0;
      clearMetrics(0);
      startedAt = t;
      cooldownUntil = t + Math.max(0, Number(cfg.cooldownMs) || 0);
    }

    function suspend() {
      clearMetrics(0);
    }

    function recordLongTask(duration) {
      var d = Number(duration) || 0;
      if (d > 0) longTaskMs += d;
    }

    function sample(now, memory) {
      var t = Number.isFinite(Number(now)) ? Number(now) : (typeof performance !== 'undefined' ? performance.now() : Date.now());
      if (!lastTs) {
        clearMetrics(t);
        if (!startedAt) startedAt = t;
      } else if (t - lastTs > cfg.skipGapMs) {
        // 页面从后台/最小化恢复：丢弃这段空档，避免把暂停误判成长帧卡顿
        clearMetrics(t);
      }

      var dt = Math.max(0, t - lastTs);
      lastTs = t;
      frames++;
      var inWarmup = (t - startedAt) < cfg.warmupMs;
      if (!inWarmup && dt > cfg.longFrameMs) slowMs += Math.min(dt, 1000);

      var windowMs = Math.max(1, t - windowStart);
      if (windowMs >= cfg.fpsWindowMs) {
        lastFps = frames * 1000 / windowMs;
        frames = 0;
        windowStart = t;
        if (!inWarmup) {
          if (lastFps < cfg.lowFps) slowMs += windowMs;
          else slowMs = Math.max(0, slowMs - windowMs * 0.6);
        }
      }
      if (inWarmup) {
        // 页面刚启动的加载/首帧耗时不算卡顿，避免一打开就误进极简模式
        slowMs = 0;
        longTaskMs = 0;
        longWindowStart = t;
      }

      var ratio = 0;
      if (memory && Number(memory.limit) > 0) {
        ratio = Math.max(0, Number(memory.used) || 0) / Number(memory.limit);
      } else if (typeof performance !== 'undefined' && performance.memory && performance.memory.jsHeapSizeLimit > 0) {
        ratio = performance.memory.usedJSHeapSize / performance.memory.jsHeapSizeLimit;
      }
      lastRatio = ratio;

      if (t - longWindowStart > cfg.longWindowMs) {
        longTaskMs = 0;
        longWindowStart = t;
      }

      var memHigh = ratio >= cfg.heapHigh;
      var lagHigh = slowMs >= cfg.slowMs || longTaskMs >= cfg.longTaskMs;
      var changed = false;
      var changedReason = '';

      if (!lean) {
        if (!inWarmup && t >= cooldownUntil && (memHigh || lagHigh)) {
          lean = true;
          reason = memHigh ? 'memory' : 'lag';
          recoverSince = 0;
          changed = true;
          changedReason = reason;
        }
      } else if (cfg.autoRecover) {
        var stable = !memHigh && ratio <= cfg.heapRecover && lastFps >= cfg.recoverFps
          && slowMs <= cfg.slowRecoverMs && longTaskMs < cfg.longTaskRecoverMs;
        if (stable) {
          if (!recoverSince) recoverSince = t;
          if (t - recoverSince >= cfg.recoverMs) {
            lean = false;
            reason = '';
            recoverSince = 0;
            cooldownUntil = t + Math.max(0, Number(cfg.cooldownMs) || 0);
            changed = true;
          }
        } else {
          recoverSince = 0;
        }
      } else {
        // 默认保持防卡顿直到用户手动关闭/刷新，避免极简画面与完整画面来回抖动
        recoverSince = 0;
      }

      return {
        lean: lean,
        autoLean: lean,
        reason: reason,
        changed: changed,
        changedReason: changedReason,
        fps: Math.round(lastFps),
        heapRatio: ratio,
        slowMs: Math.round(slowMs),
        cooldown: cooldownUntil > t
      };
    }

    return {
      sample: sample,
      reset: reset,
      suspend: suspend,
      recordLongTask: recordLongTask,
      get lean() { return lean; },
      get reason() { return reason; },
      get fps() { return lastFps; },
      get heapRatio() { return lastRatio; },
      config: cfg
    };
  }

  function readHeap() {
    try {
      if (typeof performance !== 'undefined' && performance.memory && performance.memory.jsHeapSizeLimit > 0) {
        return { used: performance.memory.usedJSHeapSize, limit: performance.memory.jsHeapSizeLimit };
      }
    } catch (e) {}
    return null;
  }

  global.PerfGuard = { createGuard: createGuard, readHeap: readHeap, DEFAULTS: DEFAULTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.PerfGuard;
})(typeof window !== 'undefined' ? window : globalThis);
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StageClock = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  /**
   * 现场时钟：用「微调播放速率」追编辑页的偏差，避免每 200ms 硬跳导致扫色回退。
   * 只有偏差超过 hardSeekMs（默认 500ms，跳播/暂停恢复）才直接对齐。
   */
  function create(opts = {}) {
    const hardSeekMs = opts.hardSeekMs || 500;
    const maxAdjust = opts.maxAdjust || 0.08;   // 最多 ±8% 速率

    let playing = false;
    let baseMs = 0;
    let baseWall = 0;
    let rate = 1;
    let nominal = 1;

    const now = (wall) => playing
      ? baseMs + ((wall == null ? performance.now() : wall) - baseWall) * rate
      : baseMs;

    function update(m, wall, opts) {
      const t = wall == null ? performance.now() : wall;
      const hardMs = opts && Number(opts.hardSeekMs) > 0 ? Number(opts.hardSeekMs) : hardSeekMs;
      const target = Number(m && m.currentTimeMs) || 0;
      const nextNominal = Number(m && m.rate) || 1;
      const nextPlaying = !!(m && m.playing);

      if (!nextPlaying) {
        playing = false;
        baseMs = target;
        baseWall = t;
        nominal = nextNominal;
        rate = nextNominal;
        return;
      }

      if (!playing) {
        playing = true;
        baseMs = target;
        baseWall = t;
        nominal = nextNominal;
        rate = nextNominal;
        return;
      }

      const pos = baseMs + (t - baseWall) * rate;
      const drift = target - pos;
      if (Math.abs(drift) > hardMs) {
        baseMs = target;
        baseWall = t;
        nominal = nextNominal;
        rate = nextNominal;
        return;
      }

      // 不跳：把当前位置作为新锚点，用 ±8% 的速率在接下来几百毫秒内追偏差
      baseMs = pos;
      baseWall = t;
      nominal = nextNominal;
      const adj = clamp(drift / 1000, -maxAdjust, maxAdjust);
      rate = nextNominal * (1 + adj);
    }

    function step(wall) {
      return now(wall);
    }

    return {
      now,
      update,
      step,
      get playing() { return playing; },
      get rate() { return rate; },
      get nominal() { return nominal; }
    };
  }

  return { create };
});
'use strict';
/**
 * 识别分段计时统计（内存环形缓冲，最近 100 次）。
 * 阶段：probe（时长探测/指纹）、cache（缓存查询）、prepare（ASR 输入转码）、asr（云端识别）、timeline（时间轴转换）。
 */
const MAX_SAMPLES = 100;

function createRecognitionMetrics() {
  const samples = [];
  const counters = { total: 0, ok: 0, failed: 0, cached: 0, busy: 0 };
  function record(input = {}) {
    counters.total++;
    const ok = input.ok !== false;
    const cached = !!input.cached;
    if (ok) counters.ok++; else counters.failed++;
    if (cached) counters.cached++;
    if (input.busy) counters.busy++;
    const stages = {};
    for (const k of ['probeMs', 'hashMs', 'cacheMs', 'prepareMs', 'asrMs', 'timelineMs']) {
      const v = Number(input[k]);
      if (Number.isFinite(v) && v >= 0) stages[k] = Math.round(v);
    }
    const sample = {
      at: Date.now(), name: String(input.name || '').slice(0, 80), source: String(input.source || ''),
      ok, cached, durationMs: Math.max(0, Math.round(Number(input.durationMs) || 0)),
      totalMs: Math.max(0, Math.round(Number(input.totalMs) || 0)), stages,
      error: input.error ? String(input.error).slice(0, 120) : ''
    };
    samples.push(sample);
    if (samples.length > MAX_SAMPLES) samples.shift();
    return sample;
  }
  function percentile(arr, p) {
    if (!arr.length) return null;
    const s = arr.slice().sort((a, b) => a - b);
    return Math.round(s[Math.min(s.length - 1, Math.max(0, Math.floor((s.length - 1) * p)))]);
  }
  function stats() {
    const okSamples = samples.filter(s => s.ok && !s.cached);
    const totals = okSamples.map(s => s.totalMs).filter(Boolean);
    const stageAvg = {};
    for (const k of ['probeMs', 'hashMs', 'cacheMs', 'prepareMs', 'asrMs', 'timelineMs']) {
      const vals = samples.map(s => s.stages[k]).filter(v => Number.isFinite(v));
      if (vals.length) stageAvg[k.replace(/Ms$/, '')] = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
    }
    const last = samples.length ? samples[samples.length - 1] : null;
    return {
      ...counters,
      sampleCount: samples.length,
      cacheHitRate: counters.total ? Math.round(counters.cached / counters.total * 1000) / 1000 : null,
      avgTotalMs: totals.length ? Math.round(totals.reduce((a, b) => a + b, 0) / totals.length) : null,
      p50Ms: percentile(totals, 0.5), p95Ms: percentile(totals, 0.95),
      stageAvgMs: stageAvg, last, recent: samples.slice(-10)
    };
  }
  return { record, stats, reset() { samples.length = 0; for (const k of Object.keys(counters)) counters[k] = 0; } };
}

module.exports = { createRecognitionMetrics, MAX_SAMPLES };
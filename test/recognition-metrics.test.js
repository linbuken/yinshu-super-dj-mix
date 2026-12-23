'use strict';
const assert = require('node:assert');
const { createRecognitionMetrics, MAX_SAMPLES } = require('../src/recognition-metrics');

const m = createRecognitionMetrics();
m.record({ name: '画心', ok: true, cached: false, totalMs: 1000, probeMs: 100, cacheMs: 20, asrMs: 700, timelineMs: 80 });
m.record({ name: '画心', ok: true, cached: true, totalMs: 30, probeMs: 10, cacheMs: 5 });
m.record({ name: '水手', ok: false, totalMs: 500, probeMs: 80, error: 'busy', busy: true });
let st = m.stats();
assert.equal(st.total, 3);
assert.equal(st.ok, 2);
assert.equal(st.cached, 1);
assert.equal(st.failed, 1);
assert.equal(st.busy, 1);
assert.equal(st.cacheHitRate, 0.333);
assert.equal(st.avgTotalMs, 1000, '缓存命中不参与平均总耗时');
assert.equal(st.p50Ms, 1000);
assert.equal(st.stageAvgMs.probe, 63);
assert.equal(st.last.name, '水手');
assert.equal(st.last.error, 'busy');

for (let i = 0; i < MAX_SAMPLES + 20; i++) m.record({ ok: true, totalMs: 10 + i });
st = m.stats();
assert.equal(st.sampleCount, MAX_SAMPLES);
assert.equal(st.recent.length, 10);

m.reset();
st = m.stats();
assert.equal(st.total, 0);
assert.equal(st.p50Ms, null);
assert.equal(st.cacheHitRate, null);
console.log('recognition-metrics 测试通过');
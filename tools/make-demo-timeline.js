'use strict';
/** 生成 public/data/demo-timeline.json（渲染回归 / stage?demo=1 用） */
const fs = require('node:fs');
const path = require('node:path');
const { buildTimeline } = require('../src/timeline');

const ROOT = path.resolve(__dirname, '..');
const tl = buildTimeline({
  lines: [
    { start: 0.3, end: 1.7, text: '夜色慢慢降临' },
    { start: 1.8, end: 3.0, text: 'Screen Test 123' }
  ],
  duration: 3.5
}, { durationMs: 3500 });

const out = path.join(ROOT, 'public', 'data', 'demo-timeline.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(tl, null, 2));
console.log('written', out, tl.lineCount, 'lines');
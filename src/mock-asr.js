'use strict';
/**
 * 本地 Mock 识别：不联网、不调用任何云端 ASR。
 * 返回与真实结果同结构的 { lines, duration, model, taskId }，供调试界面/积分链路使用。
 */
const crypto = require('node:crypto');

const POOLS = [
  [
    '夜色慢慢降临这座城市',
    '霓虹把影子拉得很长',
    '我们跟着节拍一起摇晃',
    '把心事都交给音响',
    '灯光扫过每一张脸',
    '这一刻没有人孤单',
    '让低音再靠近一点',
    '今晚的故事还没讲完'
  ],
  [
    '风吹过凌晨的街道',
    '耳机里循环着旧调',
    '你说别急着离开',
    '再把这一首听完',
    '时间在鼓点里变慢',
    '人群在光里散开',
    '我们唱着同样的答案',
    '把黑夜唱成白天'
  ],
  [
    'Turn the music up tonight',
    'We are dancing in the light',
    'Every shadow comes alive',
    'Feel the bass inside your mind',
    'No one here is going home',
    'We don\'t have to be alone',
    'Let the rhythm take control',
    'This is where we lose it all'
  ]
];

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function splitWords(text) {
  const out = [];
  const re = /[\u4e00-\u9fa5]{1,2}|[A-Za-z0-9']+|[^\s]/g;
  let m;
  while ((m = re.exec(text))) out.push(m[0]);
  return out.length ? out : [text];
}

function recognize({ name = 'song', durationMs = 180000, language = 'zh' } = {}) {
  const duration = Math.max(1, Number(durationMs) / 1000);
  const pool = language === 'en' ? POOLS[2] : POOLS[hash(name) % 2];
  const lines = [];
  let t = 0.25;
  let i = 0;

  while (t < duration - 0.35 && lines.length < 200) {
    const text = pool[i % pool.length];
    const end = Math.min(duration - 0.1, t + 3.2);
    if (end - t < 0.5) break;

    const parts = splitWords(text);
    const totalChars = parts.reduce((n, w) => n + w.length, 0) || 1;
    let wt = t;
    const words = parts.map(w => {
      const d = (end - t) * (w.length / totalChars);
      const item = { start: Number(wt.toFixed(3)), end: Number((wt + d).toFixed(3)), text: w };
      wt += d;
      return item;
    });

    lines.push({
      start: Number(t.toFixed(3)),
      end: Number(end.toFixed(3)),
      text,
      words
    });
    t = end + 0.18;
    i++;
  }

  if (!lines.length) {
    lines.push({ start: 0.1, end: Math.max(0.6, duration - 0.1), text: '调试歌词' });
  }

  return {
    lines,
    duration,
    model: 'mock-asr-v1',
    taskId: 'mock-' + crypto.randomUUID().slice(0, 8),
    mock: true
  };
}

module.exports = { recognize, splitWords, POOLS };
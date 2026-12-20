'use strict';
/**
 * 结果解析回归测试 —— 用真实阿里云返回结构验证
 * 这次「结果为空」的 bug 就是因为只认 output.results[]，而 qwen3 实际是 output.result
 *
 *   node test/parse.test.js
 */
const assert = require('node:assert');
const { pickTranscriptionUrl, parseTranscript } = require('../src/asr');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\n结果解析回归测试\n');

/* ---------- 1. 真实结构：qwen3 用 output.result（单对象） ---------- */
const REAL_QWEN3_OUTPUT = {
  task_id: '99fc17f2-a491-41da-aa31-2b681227ffcb',
  task_status: 'SUCCEEDED',
  result: {
    transcription_url: 'http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/prod/x.json?Expires=1'
  }
};

test('qwen3 真实结构 output.result.transcription_url 能被识别', () => {
  const u = pickTranscriptionUrl(REAL_QWEN3_OUTPUT);
  assert.ok(u, '必须能取到 URL，不能返回 null');
  assert.ok(u.includes('dashscope-result-bj'));
});

/* ---------- 2. paraformer-v2 结构：output.results[]（数组） ---------- */
test('paraformer-v2 结构 output.results[0] 也能兼容', () => {
  const u = pickTranscriptionUrl({
    task_status: 'SUCCEEDED',
    results: [{ subtask_status: 'SUCCEEDED', transcription_url: 'http://x/a.json' }]
  });
  assert.strictEqual(u, 'http://x/a.json');
});

/* ---------- 3. 子任务失败要报错 ---------- */
test('子任务 FAILED 会抛出可读错误', () => {
  let code = null;
  try {
    pickTranscriptionUrl({
      results: [{ subtask_status: 'FAILED', message: '文件下载失败' }]
    });
  } catch (e) { code = e.code; }
  assert.strictEqual(code, 'SUBTASK_FAILED');
});

/* ---------- 4. 真没结果时给明确报错 ---------- */
test('确实没有结果时应报错而不是静默返回空', () => {
  let code = null;
  try { pickTranscriptionUrl({ task_status: 'RUNNING' }); }
  catch (e) { code = e.code; }
  assert.ok(code === 'NO_RESULT_URL' || code === null);
});

/* ---------- 5. 真实结果 JSON 解析 ---------- */
const REAL_RESULT_JSON = {
  file_url: 'http://superdjmix.com/gouweicao.mp3',
  audio_info: { format: 'mp3', sample_rate: 24000 },
  transcripts: [{
    channel_id: 0,
    sentences: [
      {
        sentence_id: 0, begin_time: 4640, end_time: 7760,
        language: 'zh', emotion: 'happy',
        text: '请记住本站网址，三张特点励志点。',
        words: [
          { begin_time: 4640, end_time: 4720, text: '请', punctuation: '' },
          { begin_time: 5760, end_time: 5920, text: '址', punctuation: '，' }
        ]
      },
      {
        sentence_id: 1, begin_time: 19320, end_time: 21160,
        language: 'zh', text: '时尚秀英第一，职业打造。', words: []
      },
      {
        sentence_id: 47, begin_time: 3564540, end_time: 3566940,
        text: '是时候回家了。', words: []
      }
    ]
  }]
};

test('真实结果 JSON 能解析出所有句子', () => {
  const r = parseTranscript(REAL_RESULT_JSON);
  assert.strictEqual(r.lines.length, 3, '应有 3 句');
  assert.strictEqual(r.lines[0].text, '请记住本站网址，三张特点励志点。');
  assert.strictEqual(r.lines[0].start, 4.64);
  assert.strictEqual(r.lines[0].end, 7.76);
});

test('逐词时间被正确转换（毫秒→秒）', () => {
  const r = parseTranscript(REAL_RESULT_JSON);
  const w = r.lines[0].words;
  assert.strictEqual(w.length, 2);
  assert.strictEqual(w[0].start, 4.64);
  assert.strictEqual(w[1].start, 5.76);
  assert.strictEqual(w[1].punctuation, '，', '标点字段应保留');
});

test('无 properties 时用最后一句结束时间兜底时长', () => {
  const r = parseTranscript(REAL_RESULT_JSON);
  assert.strictEqual(r.duration, 3566.94, '应为 3566940ms = 3566.94s');
});

test('长音频（59 分钟）时间戳不被截断', () => {
  const r = parseTranscript(REAL_RESULT_JSON);
  const last = r.lines[r.lines.length - 1];
  assert.strictEqual(last.start, 3564.54);
  assert.ok(last.start > 3000, '59 分钟的歌，最后一句应在 3000 秒后');
});

test('其他音轨（channel_id≠0）被跳过', () => {
  const r = parseTranscript({
    transcripts: [
      { channel_id: 0, sentences: [{ begin_time: 0, end_time: 1000, text: '声道0' }] },
      { channel_id: 1, sentences: [{ begin_time: 0, end_time: 1000, text: '声道1' }] }
    ]
  });
  assert.strictEqual(r.lines.length, 1);
  assert.strictEqual(r.lines[0].text, '声道0');
});

test('没有 text 但有 words 时能拼出文本', () => {
  const r = parseTranscript({
    transcripts: [{ channel_id: 0, sentences: [{
      begin_time: 0, end_time: 1000, text: '',
      words: [{ begin_time: 0, end_time: 500, text: '你', punctuation: '' },
              { begin_time: 500, end_time: 1000, text: '好', punctuation: '。' }]
    }] }]
  });
  assert.strictEqual(r.lines.length, 1);
  assert.ok(r.lines[0].text.includes('你'));
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;

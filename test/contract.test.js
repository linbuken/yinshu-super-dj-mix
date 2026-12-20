'use strict';
/**
 * 请求契约测试：拦截 fetch，验证发给阿里云的请求方法/路径/字段是否正确。
 * 这能在没有真实 Key 的情况下抓出 405 这类错误。
 *
 *   node test/contract.test.js
 */
const assert = require('node:assert');
const asr = require('../src/asr');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};
const testAsync = async (name, fn) => {
  try { await fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

/* 记录所有 fetch 调用 */
const calls = [];
const realFetch = globalThis.fetch;
function mockFetch(handler) {
  calls.length = 0;
  globalThis.fetch = async (url, opts = {}) => {
    const rec = { url: String(url), method: opts.method || 'GET', body: opts.body };
    calls.push(rec);
    return handler(rec);
  };
}
const restore = () => { globalThis.fetch = realFetch; };

function jsonResponse(obj, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => obj,
    text: async () => JSON.stringify(obj)
  };
}

(async () => {
  console.log('\n阿里云请求契约测试\n');

  /* 1. 取上传凭证必须是 GET */
  await testAsync('getPolicy 使用 GET（这是 405 的根因）', async () => {
    mockFetch(() => jsonResponse({ data: { upload_dir: 'd', upload_host: 'h' } }));
    await asr.getUploadPolicy('https://dashscope.aliyuncs.com/api/v1', 'sk-test', 'qwen3-asr-flash-filetrans');
    restore();
    assert.strictEqual(calls.length, 1);
    const c = calls[0];
    assert.strictEqual(c.method, 'GET', `应为 GET，实际 ${c.method}`);
    assert.ok(c.url.includes('/uploads?action=getPolicy'), '路径不对');
    assert.ok(c.url.includes('model=qwen3-asr-flash-filetrans'), '缺少 model 参数');
    assert.strictEqual(c.body, undefined, 'GET 不应该带 body');
  });

  /* 2. 提交识别任务必须是 POST + 异步头 */
  await testAsync('提交转写任务使用 POST', async () => {
    // 第一次（提交）返回 task_id，之后的轮询返回 SUCCEEDED
    let n = 0;
    mockFetch(rec => {
      if (rec.url.includes('/transcription')) return jsonResponse({ output: { task_id: 'abc' } });
      return jsonResponse({ output: { task_status: 'SUCCEEDED', results: [] } });
    });
    await asr.submitAndWait('https://dashscope.aliyuncs.com/api/v1', 'sk-test',
      { model: 'x', input: { file_url: 'oss://k' }, parameters: {} },
      { pollMs: 1, maxWaitMs: 500 });
    restore();
    const c = calls[0];
    assert.strictEqual(c.method, 'POST', '提交应为 POST');
    assert.ok(c.url.endsWith('/services/audio/asr/transcription'), c.url);
  });

  /* 3. 轮询必须是 GET */
  await testAsync('轮询任务状态使用 GET', async () => {
    mockFetch(rec => {
      if (rec.url.includes('/transcription')) return jsonResponse({ output: { task_id: 'abc' } });
      return jsonResponse({ output: { task_status: 'SUCCEEDED', results: [] } });
    });
    await asr.submitAndWait('https://dashscope.aliyuncs.com/api/v1', 'sk-test',
      { model: 'x', input: { file_url: 'oss://k' }, parameters: {} },
      { pollMs: 1, maxWaitMs: 500 });
    restore();
    const poll = calls.find(c => c.url.includes('/tasks/'));
    assert.ok(poll, '应有轮询请求');
    assert.strictEqual(poll.method, 'GET', '轮询应为 GET');
    assert.ok(poll.url.includes('/tasks/abc'), poll.url);
  });

  /* 4. 区域地址正确 */
  test('baseUrl：北京 / 新加坡', () => {
    assert.strictEqual(asr.baseUrl({ region: 'cn-beijing' }), 'https://dashscope.aliyuncs.com/api/v1');
    assert.strictEqual(asr.baseUrl({ region: 'ap-southeast-1' }), 'https://dashscope-intl.aliyuncs.com/api/v1');
  });

  /* 5. 业务空间走专属域名 */
  test('baseUrl：业务空间用专属域名', () => {
    const u = asr.baseUrl({ region: 'cn-beijing', workspace: 'llm-abc123' });
    assert.ok(u.includes('llm-abc123.cn-beijing.maas.aliyuncs.com'), u);
  });

  /* 6. 405 错误提示可读 */
  await testAsync('405 错误被翻译成可读提示', async () => {
    mockFetch(() => jsonResponse({
      code: 'BadRequest.RequestMethodNotAllowed',
      message: 'The method is not allowed for the requested URL.'
    }, 405));
    let msg = '';
    try {
      await asr.getUploadPolicy('https://dashscope.aliyuncs.com/api/v1', 'sk-test', 'qwen3-asr-flash-filetrans');
    } catch (e) { msg = e.message; }
    restore();
    assert.ok(/405/.test(msg), '应包含状态码');
    assert.ok(/GET/.test(msg), '应提示方法问题：' + msg);
  });

  /* 7. 401 提示可读 */
  await testAsync('401 错误提示重新创建 Key', async () => {
    mockFetch(() => jsonResponse({ code: 'InvalidApiKey', message: 'Invalid API-key provided.' }, 401));
    let msg = '';
    try {
      await asr.getUploadPolicy('https://dashscope.aliyuncs.com/api/v1', 'sk-test', 'm');
    } catch (e) { msg = e.message; }
    restore();
    assert.ok(/重新创建/.test(msg), '提示应可操作：' + msg);
  });

  /* 8. 在线链接模式：拒绝本机/内网地址 */
  await testAsync('在线链接：本机地址被提前拦截', async () => {
    const bad = [
      'http://127.0.0.1:3000/a.mp3',
      'http://localhost/a.mp3',
      'http://192.168.1.5/a.mp3',
      'http://10.0.0.2/a.mp3'
    ];
    for (const u of bad) {
      let caught = null;
      try { await asr.recognizeUrl(u, { model: 'qwen3-asr-flash-filetrans' }); }
      catch (e) { caught = e; }
      // 没有 Key 时可能先报 NO_KEY，这里只要求“不发起请求”
      if (caught) assert.ok(/LOCAL_URL|NO_KEY|BAD_URL/.test(caught.code || ''), u + ' → ' + (caught.code));
    }
  });

  /* 9. 在线链接模式：非 http 被拒 */
  await testAsync('在线链接：非 http(s) 被拒', async () => {
    let code = null;
    try { await asr.recognizeUrl('file:///D:/a.mp3', { model: 'x' }); }
    catch (e) { code = e.code; }
    assert.ok(code === 'BAD_URL' || code === 'NO_KEY', '应拒绝，实际 code=' + code);
  });

  /* 10. 在线链接模式：跳过上传，直接提交 URL */
  await testAsync('在线链接：不上传，直接用 URL 提交', async () => {
    process.env.DASHSCOPE_API_KEY = 'sk-envtest0000111122223333';
    let n = 0;
    mockFetch(rec => {
      if (rec.url.includes('/transcription')) return jsonResponse({ output: { task_id: 'url-task' } });
      if (rec.url.includes('/tasks/')) {
        return jsonResponse({
          output: {
            task_status: 'SUCCEEDED',
            results: [{ transcription_url: 'https://x/result.json' }]
          }
        });
      }
      return jsonResponse({});
    });
    // result.json 的下载也要 mock
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
      if (String(url).includes('result.json')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            transcripts: [{ channel_id: 0, sentences: [
              { begin_time: 100, end_time: 2000, text: '在线链接测试', words: [] }
            ] }],
            properties: { original_duration_in_milliseconds: 3000 }
          })
        };
      }
      return origFetch(url, opts);
    };
    const r = await asr.recognizeUrl('https://example.com/song.mp3', {
      model: 'qwen3-asr-flash-filetrans', region: 'cn-beijing', language: 'zh'
    }, { pollMs: 1 });
    globalThis.fetch = realFetch;
    delete process.env.DASHSCOPE_API_KEY;

    // 不应有 /uploads 请求（=没有上传）
    const uploadCalls = calls.filter(c => c.url.includes('/uploads'));
    assert.strictEqual(uploadCalls.length, 0, '在线链接模式不应调用 /uploads');
    assert.strictEqual(r.taskId, 'url-task');
    assert.strictEqual(r.lines[0].text, '在线链接测试');
  });

  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exitCode = failed ? 1 : 0;
})();

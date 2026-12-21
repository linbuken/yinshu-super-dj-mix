'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRecognitionService, normalizeServerTimeline } = require('../src/recognition-service');

const task = (id, extra = {}) => ({ id, status:'queued', revision:1, updated_at:1, ...extra });
const ready = (id, extra = {}) => task(id, { status:'ready', revision:2, result:{
  segments:[{text:'第一句',startMs:300,endMs:1700,words:[]},{text:'第二句',startMs:2000,endMs:3400,words:[]}], durationMs:4000,
}, ...extra });

async function test() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-recognition-'));
  const keyFile = path.join(tmp, 'jobs.json');
  const src = path.join(tmp, 'sample.mp3'); fs.writeFileSync(src, 'fake encoded payload');
  const calls = []; let serverStatus = 'queued'; let seq=0;
  const client = {
    readSession: () => ({ token: 'x' }),
    uploadFile: async (api, file, opts) => {
      calls.push({ api, file, opts });
      return { task: task('rec_'+String(++seq).padStart(24,'0'), { status:serverStatus }) };
    },
    request: async (method, api) => {
      calls.push({ api, method });
      const id = /tasks\/(rec_[a-f0-9]{24})/.exec(api)?.[1];
      return { task: serverStatus === 'ready' ? ready(id) : task(id, { status:serverStatus }) };
    },
  };
  const svc = createRecognitionService({ client, jobMapFile:keyFile });
  const q = await svc.enqueue({ audioPath:src, name:'demo.mp3', language:'zh', audioId:'local-audio-id' });
  assert.equal(q.status,'queued');
  assert.equal(calls.length,1);
  assert.equal(calls[0].api,'yinshu/asr/tasks');
  assert.equal(calls[0].opts.fields.clientKey.length > 12,true);
  assert.equal(calls[0].opts.fields.language,'zh');
  // 轮询同一服务端 id，不重新上传。
  const got = await svc.get(q.id); assert.equal(got.id,q.id); assert.equal(calls.length,2);
  serverStatus='ready';
  const done=await svc.get(q.id); assert.equal(done.status,'ready'); assert.equal(calls.length,3);
  const timeline=normalizeServerTimeline(done.result);
  assert.equal(timeline.segments.length,2); assert.equal(timeline.segments[0].text,'第一句'); assert.equal(timeline.segments[0].startMs,300);
  assert.match(timeline.segments[0].tokens?.[0]?.text || timeline.tokens[0]?.text || '', /.+/);
  assert.equal(done.result.audioId,undefined); // server result won't expose private local mapping
  assert.equal(done.audioId,'local-audio-id');
  // 重启新进程模型：只有本地键映射，不需要另造本地任务号。
  const svc2=createRecognitionService({ client, jobMapFile:keyFile });
  assert.equal(await svc2.get(q.id) === null,false);
  assert.equal(calls.length,4);
  const saved = client.readSession; client.readSession = () => null;
  await assert.rejects(()=>svc.enqueue({ audioPath:src, name:'noauth', language:'zh' }), /登录/);
  client.readSession = saved;
  // 错误形时间轴不能当成成功结果渲染。
  assert.throws(()=>normalizeServerTimeline({ segments:[{text:'坏时间',startMs:200,endMs:200}], durationMs:1000 }), /时间轴/);
  fs.rmSync(tmp,{recursive:true,force:true});
  console.log('recognition-service OK');
}
test().catch(e=>{ console.error(e); process.exit(1); });

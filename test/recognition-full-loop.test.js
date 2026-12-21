'use strict';
/**
 * E2E = 真本机服务进程 + 真HTTP本地入口 + 只监听127.0.0.1的假任务后端。
 * 假后端没有阿里云/腾讯云调用，无真实用户或真实计费；只用本地合成极短WAV做HTTP传输。
 * 仅验证契约和本地保存—重读；不能证明外部 ASR 的识别质量。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

async function main() {
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-full-loop-'));
const DATA = path.join(dir, 'data'); fs.mkdirSync(DATA);
const server = http.createServer(handleFake);
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const backend = 'http://127.0.0.1:' + server.address().port;
let calls=0, posts=0, polls=0, run=0, current='rec_aaaaaaaaaaaaaaaaaaaaaaaa';
const result = () => ({segments:[
  {text:'第一句原文',startMs:400,endMs:1300,words:[{text:'第一',startMs:400,endMs:700},{text:'句原文',startMs:700,endMs:1300}]},
  {text:'第二句原文',startMs:1600,endMs:2900,words:[]},
], durationMs:3200});
let taskResult = result();
let uploadFields;
function reply(res, code, data) { res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(code===200?{code:200,msg:'ok',data}:{code,msg:data?.error||'error',data})); }
async function handleFake(req,res) {
  calls++;
  if (req.method==='POST' && req.url==='/api/yinshu/asr/tasks') {
    posts++; const chunks=[]; for await (const c of req) chunks.push(c);
    const raw=Buffer.concat(chunks); const txt=raw.toString('utf8'); const m=/name="([^"]+)"/g; const n={}; let x; while ((x=m.exec(txt))) { if(['clientKey','language','name'].includes(x[1])) n[x[1]]=''; }
    uploadFields = n;
    if (!/clientKey/.test(txt) || !/language/.test(txt)) return reply(res,400,{error:'missing fields'});
    return reply(res,200,{task:{id: current, status:'queued', revision:1}});
  }
  if (req.method==='GET' && /^\/api\/yinshu\/asr\/tasks\/rec_/.test(req.url)) {
    polls++;
    if (polls===1) return reply(res,200,{task:{id:current,status:'running',revision:1}});
    if (polls===2) return reply(res,200,{task:{id:current,status:'ready',revision:2,result:taskResult,billed_minutes:1,billing_ref:'fake-receipt-not-charged'}});
    return reply(res,200,{task:{id:current,status:'ready',revision:2,result:taskResult,billed_minutes:1,billing_ref:'fake-receipt-not-charged'}});
  }
  if (req.url.includes('/api/yinshu/account/index')) return reply(res,200,{account:{nickname:'隔离测试账号',credits:50},userinfo:{id:99,aid:1}});
  if (req.url.includes('/api/yinshu/config/index')) return reply(res,200,{config:{},packages:[]});
  return reply(res,404,{error:'unexpected backend request '+req.url});
}
fs.writeFileSync(path.join(DATA,'cloud-config.json'), JSON.stringify({mode:'cloud',baseUrl:backend,aid:1}));
fs.writeFileSync(path.join(DATA,'cloud-session.json'), JSON.stringify({token:'offline-test-token',mid:99,aid:1}));

const app = spawn(process.execPath,[path.join(__dirname,'..','src','server.js'),'--test-pick-port'],{
  env:{...process.env,LYRICLAB_DATA:DATA,YINSHU_CLOUD_URL:backend,YINSHU_CLOUD_MODE:'cloud',YINSHU_CLOUD_AID:'1'},
  stdio:['ignore','pipe','pipe'],windowsHide:true,
});
let logs='', api='', finished=false, exitCode=1, againRef=null;
const guard=setTimeout(()=>finish(Error('E2E timeout')),20000); guard.ref();
function finish(e){ if(finished) return; finished=true;clearTimeout(guard); console.error(e&&e.stack||e||'');try{app.kill();}catch{} try{server.close();}catch{} setTimeout(()=>{try{fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150});}catch{};process.exit(exitCode);},200);}
app.stderr.setEncoding('utf8');app.stderr.on('data',x=>{logs+=x;});
app.stdout.setEncoding('utf8');app.stdout.on('data',async x=>{
  logs+=x; const mm=/http:\/\/127\.0\.0\.1:(\d+)/.exec(logs); if(!mm||api)return;api='http://127.0.0.1:'+mm[1];
  try {
    // 生成真实可解码的极短PCM WAV，仅本地合成，不发给云ASR。
    const n=1600, wav=Buffer.alloc(44+n*2); wav.write('RIFF');wav.writeUInt32LE(36+n*2,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(n*2,40);
    for(let i=0;i<n;i++)wav.writeInt16LE(Math.round(Math.sin(2*Math.PI*440*i/8000)*5000),44+i*2);
    const fd=new FormData(); fd.append('file',new Blob([wav],{type:'audio/wav'}),'隔离测试曲.wav');
    const up=await (await fetch(api+'/api/recognition/uploads',{method:'POST',body:fd})).json(); assert.equal(up.ok,true);
    const audioId=up.audioId; assert.match(audioId,/^[a-f0-9-]{36}$/);
    assert.equal(fs.existsSync(path.join(DATA,'audio',audioId+'.wav')),true);
    let req={audioPath:audioId,name:'隔离测试曲.wav',language:'zh'};
    let got=await (await fetch(api+'/api/recognition/tasks',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(req)})).json();
    assert.equal(got.ok,true); let t=got.task; assert.equal(t.id,current); assert.equal(t.status,'queued');
    assert.match(t.clientKey,/^[a-f0-9-]{36}$/); assert.equal(posts,1);
    got=await (await fetch(api+'/api/recognition/tasks/'+t.id)).json(); assert.equal(got.task.status,'running'); assert.equal(got.ok,true);
    got=await (await fetch(api+'/api/recognition/tasks/'+t.id)).json(); assert.equal(got.task.status,'ready'); assert.equal(got.ok,true);
    const tl=got.task.result.timeline; assert.equal(tl.segments.length,2); assert.equal(tl.segments[0].text,'第一句原文'); assert.equal(tl.segments[0].startMs,400);
    assert.equal(got.task.result.audioId,audioId); assert.equal(posts,1,'poll does not re-upload');
    // 原 editor 的 lyric 保存入口：验证跨进程重开仍是人工修正，不是后台原结果。
    const proj=(await (await fetch(api+'/api/projects')).json()).projects[0]; assert.ok(proj);
    const p=await (await fetch(api+'/api/projects/'+proj.id)).json(); assert.ok(p.project||p.timeline);
    const p0=p.project||p; const edited={...p0.timeline,segments:p0.timeline.segments.map(s=>({...s,text:s.text.replace('原文','人工校对')}))};
    const saved=await (await fetch(api+'/api/projects',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...p0,timeline:edited})})).json();
    assert.equal(saved.ok,true); assert.equal(saved.id,p0.id);
    // 同一服务端任务被再次查询：以原文响应的后端仍不应覆盖校对版。
    got=await (await fetch(api+'/api/recognition/tasks/'+t.id)).json();
    assert.match(got.task.result.timeline.segments[0].text,/人工校对/);
    const savedSub=await (await fetch(api+'/api/subtitles/'+audioId)).json(); assert.match(JSON.stringify(savedSub),/人工校对/);
    assert.equal(posts,1,'whole sequence uploads only once');
    // 重复点击提交相同 audioId：使用本机同一幂等键，不能生成新任务或再上传。
    const dup=await (await fetch(api+'/api/recognition/tasks',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...req,clientKey:t.clientKey})})).json();
    assert.equal(dup.ok,true); assert.equal(dup.task.id,t.id); assert.equal(posts,1,'identical idempotency key must reuse server task');
    const again=spawn(process.execPath,[path.join(__dirname,'..','src','server.js'),'--test-pick-port'],{env:{...process.env,LYRICLAB_DATA:DATA,YINSHU_CLOUD_URL:backend,YINSHU_CLOUD_MODE:'cloud',YINSHU_CLOUD_AID:'1'},stdio:['ignore','pipe','pipe'],windowsHide:true});
    againRef=again; again.stderr.setEncoding('utf8'); again.stderr.on('data',x=>logs+=x); again.stdout.setEncoding('utf8');
    let againLogs=''; let mm2=null; while(!mm2){const [buf]=await once(again.stdout,'data'); againLogs+=buf; mm2=/http:\/\/127\.0\.0\.1:(\d+)/.exec(againLogs);} assert.ok(mm2);
    const againUrl='http://127.0.0.1:'+mm2[1];
    // 先直接查原任务：不靠先打开项目来预热内存。
    const firstAfter=await (await fetch(againUrl+'/api/recognition/tasks/'+t.id)).json(); assert.equal(firstAfter.ok,true); assert.equal(firstAfter.task.status,'ready',JSON.stringify(firstAfter));
    const projectsAgain=(await (await fetch(againUrl+'/api/projects')).json()).projects;
    assert.ok(projectsAgain.some(x=>x.id===p0.id),'project survives process restart');
    const pAgain=await (await fetch(againUrl+'/api/projects/'+p0.id)).json(); assert.match(JSON.stringify(pAgain),/人工校对/);
    const gotAgain=await (await fetch(againUrl+'/api/recognition/tasks/'+t.id)).json(); if(!gotAgain.task?.result){console.error('after restart task',gotAgain);throw Error('task result absent after restart');}
    assert.match(gotAgain.task.result.timeline.segments[0].text,/人工校对/);
    const audioCheck=await fetch(againUrl+'/api/audio/'+audioId,{headers:{Range:'bytes=0-43'}}); assert.equal(audioCheck.status,206);
    const cab=new Uint8Array(await audioCheck.arrayBuffer()); assert.equal(cab.length,44); assert.equal(new TextDecoder().decode(cab.slice(0,4)),'RIFF');
    const wholeAudio=await fetch(againUrl+'/api/audio/'+audioId); assert.equal(wholeAudio.status,200); assert.equal((await wholeAudio.arrayBuffer()).byteLength,wav.length);
    console.log('recognition-full-loop OK (Fake ASR; real local HTTP + save + re-read)');
  } catch(e){ exitCode=1;finish(e);return; }
  exitCode=0; finish();
});
app.on('exit',()=>{ if (!finished) finish(Error('local server exited early '+logs.slice(-500))); });

}
main().catch(e=>{console.error(e);process.exit(1);});

'use strict';
/**
 * 渲染回归：无头 Edge（CDP 强制 1920×1080 / DPR=1）截大屏 vs Node Canvas 同帧
 *   node tools/parity-stage.js
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createCanvas, loadImage } = require('@napi-rs/canvas');

const ROOT = path.resolve(__dirname, '..');
process.chdir(ROOT);

const { registerFonts } = require(path.join(ROOT, 'src', 'render-fonts'));
const RenderCore = require(path.join(ROOT, 'public', 'render-core.js'));
const StageStyle = require(path.join(ROOT, 'public', 'stage-style.js'));

const W = 1920, H = 1080, T = 1000;
const OUT = path.join(ROOT, 'out', 'parity-stage');
fs.mkdirSync(OUT, { recursive: true });

const EDGE_CANDIDATES = [
  process.env.EDGE_PATH,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
].filter(Boolean);
const EDGE = EDGE_CANDIDATES.find(p => fs.existsSync(p));

function startServer(dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], {
      env: { ...process.env, LYRICLAB_DATA: dataDir }, windowsHide: true
    });
    let out = '';
    const timer = setTimeout(() => reject(new Error('服务启动超时：' + out)), 15000);
    child.stdout.on('data', d => {
      out += String(d);
      const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
      if (m) { clearTimeout(timer); resolve({ child, port: Number(m[1]) }); }
    });
    child.stderr.on('data', d => { out += String(d); });
    child.on('exit', code => { if (code) reject(new Error('服务退出 ' + code)); });
  });
}

function launchEdge(userDir) {
  return new Promise(async (resolve, reject) => {
    const port = 9400 + Math.floor(Math.random() * 400);
    const child = spawn(EDGE, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars',
      `--remote-debugging-port=${port}`, `--user-data-dir=${userDir}`, 'about:blank'
    ], { windowsHide: true });
    let err = '';
    child.stderr.on('data', d => { err += String(d); });
    child.on('error', reject);
    const started = Date.now();
    while (Date.now() - started < 20000) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (r.ok) { resolve({ child, port }); return; }
      } catch {}
      await new Promise(r => setTimeout(r, 250));
    }
    try { child.kill(); } catch {}
    reject(new Error('Edge 启动超时：' + err.slice(-400)));
  });
}

async function openTarget(devPort, url) {
  const r = await fetch(`http://127.0.0.1:${devPort}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  if (!r.ok) throw new Error('打不开调试页面：' + r.status);
  return r.json();
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.onerror = reject;
    ws.onopen = () => {
      let id = 0;
      const pending = new Map();
      ws.onmessage = ev => {
        const m = JSON.parse(ev.data);
        if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      };
      const send = (method, params) => new Promise(res => {
        const mid = ++id;
        pending.set(mid, res);
        ws.send(JSON.stringify({ id: mid, method, params }));
      });
      resolve({ ws, send });
    };
  });
}

function renderNode(outFile, width, height) {
  const timeline = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'data', 'demo-timeline.json'), 'utf8'));
  registerFonts(path.join(ROOT, 'public'));
  RenderCore.clearMeasureCache();
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);
  RenderCore.renderFrame(ctx, {
    timeline,
    style: StageStyle.DEFAULTS,
    width,
    height,
    background: { type: 'none' },
    convert: t => t
  }, T);
  fs.writeFileSync(outFile, canvas.toBuffer('image/png'));
}

function bbox(data, w, h) {
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (data[i] + data[i + 1] + data[i + 2] > 30) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { minX, minY, maxX, maxY };
}

(async () => {
  if (!EDGE) {
    console.log('找不到 Edge/Chrome，跳过（可用 EDGE_PATH 指定）');
    return;
  }
  if (typeof WebSocket === 'undefined') {
    console.log('当前 Node 没有 WebSocket，跳过');
    return;
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyriclab-parity-data-'));
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyriclab-parity-edge-'));
  const stagePng = path.join(OUT, 'stage.png');
  const nodePng = path.join(OUT, 'node.png');
  const diffPng = path.join(OUT, 'diff.png');

  let srv = null, edge = null;
  try {
    const s = await startServer(dataDir);
    srv = s.child;
    const e = await launchEdge(userDir);
    edge = e.child;

    const url = `http://127.0.0.1:${s.port}/stage?demo=1&t=${T}&clean=1`;
    const target = await openTarget(e.port, url);
    const { send, ws } = await connect(target.webSocketDebuggerUrl);

    await send('Runtime.enable', {});
    await send('Page.enable', {});
    await send('Emulation.setDeviceMetricsOverride', {
      width: W, height: H, deviceScaleFactor: 1, mobile: false
    });

    await new Promise(r => setTimeout(r, 5000));

    const sizeRes = await send('Runtime.evaluate', {
      expression: 'JSON.stringify({w:canvas.width,h:canvas.height,dpr:devicePixelRatio,iw:innerWidth,ih:innerHeight,fs:settings.fontSize,px:RenderCore.fontPx(RenderCore.normalizeStyle(settings),canvas.width,canvas.height)})',
      returnByValue: true
    });
    const size = JSON.parse(sizeRes.result.result.value);
    console.log('舞台画布：', size);

    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(stagePng, Buffer.from(shot.result.data, 'base64'));
    try { ws.close(); } catch {}

    renderNode(nodePng, size.w, size.h);

    const a = await loadImage(stagePng);
    const b = await loadImage(nodePng);
    if (a.width !== b.width || a.height !== b.height) {
      throw new Error(`尺寸不一致：${a.width}×${a.height} vs ${b.width}×${b.height}`);
    }

    const w = a.width, h = a.height;
    const ca = createCanvas(w, h), cb = createCanvas(w, h);
    ca.getContext('2d').drawImage(a, 0, 0);
    cb.getContext('2d').drawImage(b, 0, 0);
    const da = ca.getContext('2d').getImageData(0, 0, w, h).data;
    const db = cb.getContext('2d').getImageData(0, 0, w, h).data;

    let diffPixels = 0, sum = 0, maxDiff = 0;
    const diffImg = createCanvas(w, h);
    const dctx = diffImg.getContext('2d');
    const out = dctx.createImageData(w, h);
    for (let i = 0; i < da.length; i += 4) {
      const d = Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]);
      sum += d;
      if (d > maxDiff) maxDiff = d;
      if (d > 60) diffPixels++;
      const v = Math.min(255, d * 8);
      out.data[i] = v; out.data[i + 1] = v; out.data[i + 2] = v; out.data[i + 3] = 255;
    }
    dctx.putImageData(out, 0, 0);
    fs.writeFileSync(diffPng, diffImg.toBuffer('image/png'));

    const total = w * h;
    const ratio = diffPixels / total * 100;
    const mean = sum / total / 3;
    const ba = bbox(da, w, h), bb = bbox(db, w, h);

    console.log('舞台截图：', stagePng);
    console.log('Node 帧 ：', nodePng);
    console.log('差异图  ：', diffPng);
    console.log('明显差异像素：', diffPixels, `(${ratio.toFixed(3)}%)`, '平均差：', mean.toFixed(3), '最大差：', maxDiff);
    console.log('包围盒 stage：', ba);
    console.log('包围盒 node ：', bb);
    console.log('包围盒偏差：',
      'L' + Math.abs(ba.minX - bb.minX),
      'R' + Math.abs(ba.maxX - bb.maxX),
      'T' + Math.abs(ba.minY - bb.minY),
      'B' + Math.abs(ba.maxY - bb.maxY));

    const ok = ratio < 3 && mean < 3 &&
      Math.abs(ba.minX - bb.minX) <= 6 && Math.abs(ba.maxX - bb.maxX) <= 6 &&
      Math.abs(ba.minY - bb.minY) <= 6 && Math.abs(ba.maxY - bb.maxY) <= 6;
    console.log(ok ? 'PASS：预览与导出同帧' : 'FAIL：差异超出阈值');
    process.exitCode = ok ? 0 : 1;
  } finally {
    if (edge) { try { edge.kill(); } catch {} }
    if (srv) { try { srv.kill(); } catch {} }
    await new Promise(r => setTimeout(r, 600));
    for (const dir of [dataDir, userDir]) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  }
})().catch(e => {
  console.error('FAIL:', e.message);
  process.exitCode = 1;
});
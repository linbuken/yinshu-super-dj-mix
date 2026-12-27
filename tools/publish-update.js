'use strict';

/**
 * 一键发布音术 Super DJ Mix客户端更新到自有云端后台
 * 用法：
 *   node tools/publish-update.js --version 0.1.1 --token <管理端Token> \
 *     --notes "修复大屏同步" [--min-version 0.1.0] [--force]
 * 也可以设置环境变量 YINSHU_ADMIN_TOKEN 代替 --token。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function parseArgs(argv) {
  const out = {
    base: process.env.YINSHU_CLOUD_BASE || 'https://admin.superdjmix.com',
    aid: Number(process.env.YINSHU_AID || 48),
    platform: 'win',
    token: process.env.YINSHU_ADMIN_TOKEN || '',
    version: '',
    minVersion: '',
    force: false,
    notes: '',
    notesFile: '',
    exe: '',
    blockmap: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--base') out.base = next();
    else if (a === '--aid') out.aid = Number(next());
    else if (a === '--platform') out.platform = String(next() || '').toLowerCase();
    else if (a === '--token') out.token = next();
    else if (a === '--version') out.version = next();
    else if (a === '--min-version') out.minVersion = next();
    else if (a === '--force') out.force = true;
    else if (a === '--notes') out.notes = next();
    else if (a === '--notes-file') out.notesFile = next();
    else if (a === '--exe') out.exe = next();
    else if (a === '--blockmap') out.blockmap = next();
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

function usage() {
  console.log(`用法: node tools/publish-update.js --version 0.1.1 --token <管理端Token> --notes "更新说明" [选项]

选项:
  --version <x.y.z>        必填，发布版本号
  --token <token>          管理端登录令牌，或设置 YINSHU_ADMIN_TOKEN
  --base <url>             云端地址，默认 https://admin.superdjmix.com
  --aid <n>                租户 ID，默认 48
  --platform <win|mac-arm64|mac-x64>
                           目标平台，默认 win；macOS 必须明确指定 Apple Silicon (mac-arm64) 或 Intel (mac-x64)
  --min-version <x.y.z>    低于该版本强制更新
  --force                  强制所有低于新版本的客户端更新
  --notes <text>           更新说明
  --notes-file <file>      从文件读取更新说明
  --exe <file>             指定安装包文件（默认按平台读取 release/ 下对应安装包，macOS 默认取 .dmg）
  --blockmap <file>        指定差异包（Windows 默认 release/YinshuSuperDJMix-Setup-<version>.exe.blockmap）`);
}

function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1024 * 1024 * 1024) return (v / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  if (v >= 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB';
  return Math.round(v / 1024) + ' KB';
}

async function requestJson(url, options, label) {
  let res;
  try {
    res = await fetch(url, { ...options, signal: AbortSignal.timeout(180000) });
  } catch (e) {
    throw new Error((label || '请求失败') + '：' + (e && e.message || e));
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) {}
  if (!res.ok || !json) {
    throw new Error((label || '请求失败') + ' HTTP ' + res.status + ' ' + text.slice(0, 200));
  }
  if (json.code !== undefined && Number(json.code) !== 200) {
    throw new Error((label || '请求失败') + '：' + (json.msg || json.message || ('code ' + json.code)));
  }
  return json;
}

async function abortUpload(cfg, uploadId) {
  if (!uploadId) return;
  try {
    await requestJson(cfg.base + '/admin/user/yinshu/release/uploadAbort?aid=' + encodeURIComponent(cfg.aid), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ upload_id: uploadId }),
    }, '取消上传');
  } catch (e) {
    // 清理失败不覆盖原始上传错误
  }
}

async function uploadCosFile(cfg, filePath, stat, fileName, initData, auth) {
  const uploadId = initData.upload_id;
  const partSize = Number(initData.part_size) || 0;
  const total = Number(initData.total_parts) || 0;
  const urls = Array.isArray(initData.upload_urls)
    ? initData.upload_urls.slice().sort((a, b) => Number(a.part_number) - Number(b.part_number))
    : [];
  if (!uploadId || partSize <= 0 || total <= 0 || urls.length !== total) {
    throw new Error('COS 直传初始化响应不完整（缺少 upload_id / part_size / upload_urls）');
  }
  const fd = fs.openSync(filePath, 'r');
  const hash = crypto.createHash('sha512');
  const parts = [];
  try {
    for (const item of urls) {
      const n = Number(item.part_number);
      if (!n || !item.url) throw new Error('预签名分片地址无效');
      const offset = (n - 1) * partSize;
      const len = Math.min(partSize, stat.size - offset);
      if (len <= 0) throw new Error(`分片 ${n} 范围无效`);
      const buf = Buffer.allocUnsafe(len);
      let readTotal = 0;
      while (readTotal < len) {
        const read = fs.readSync(fd, buf, readTotal, len - readTotal, offset + readTotal);
        if (read <= 0) throw new Error(`读取安装包分片 ${n} 失败`);
        readTotal += read;
      }
      hash.update(buf);
      let res;
      try {
        res = await fetch(item.url, { method: 'PUT', body: buf, signal: AbortSignal.timeout(600000) });
      } catch (e) {
        throw new Error(`分片 ${n} 直传 COS 失败：` + (e && e.message || e));
      }
      if (!res.ok) {
        let detail = '';
        try {
          detail = String(await res.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
        } catch (e) {}
        throw new Error(`分片 ${n} 直传 COS 失败（HTTP ${res.status}）` + (detail ? '：' + detail : ''));
      }
      const etag = res.headers.get('etag') || res.headers.get('ETag');
      if (!etag) throw new Error(`分片 ${n} 响应缺少 ETag，请检查 COS 响应与桶配置`);
      parts.push({ part_number: n, etag: etag.trim() });
      const pct = Math.round((Math.min(stat.size, offset + len) / stat.size) * 100);
      if (parts.length === total || pct % 10 === 0 || total <= 10) {
        process.stdout.write(`  直传 COS ${fileName}: ${pct}% (${fmtBytes(Math.min(stat.size, offset + len))}/${fmtBytes(stat.size)})\n`);
      }
    }
  } catch (e) {
    await abortUpload(cfg, uploadId);
    throw e;
  } finally {
    fs.closeSync(fd);
  }
  const sha512 = hash.digest('base64');
  try {
    const done = await requestJson(cfg.base + '/admin/user/yinshu/release/uploadComplete?aid=' + encodeURIComponent(cfg.aid), {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ upload_id: uploadId, parts, size: stat.size, sha512 }),
    }, '完成 COS 分片合并与校验');
    return done.data;
  } catch (e) {
    await abortUpload(cfg, uploadId);
    throw e;
  }
}

async function uploadFile(cfg, filePath, fileType) {
  if (!fs.existsSync(filePath)) throw new Error('文件不存在：' + filePath);
  const stat = fs.statSync(filePath);
  const fileName = path.basename(filePath);
  const auth = { Authorization: 'Bearer ' + cfg.token };
  const q = '?aid=' + encodeURIComponent(cfg.aid);
  const init = await requestJson(cfg.base + '/admin/user/yinshu/release/uploadInit' + q, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ file_name: fileName, file_type: fileType, size: stat.size, platform: cfg.platform, version: cfg.version || '' }),
  }, '初始化上传');
  if (init.data.storage === 'cos') {
    return await uploadCosFile(cfg, filePath, stat, fileName, init.data, auth);
  }
  const uploadId = init.data.upload_id;
  const chunkSize = Number(init.data.chunk_size) || 4 * 1024 * 1024;
  const total = Math.ceil(stat.size / chunkSize);
  const fd = fs.openSync(filePath, 'r');
  try {
    for (let i = 0; i < total; i++) {
      const size = Math.min(chunkSize, stat.size - i * chunkSize);
      const buf = Buffer.allocUnsafe(size);
      let readTotal = 0;
      while (readTotal < size) {
        const read = fs.readSync(fd, buf, readTotal, size - readTotal, i * chunkSize + readTotal);
        if (read <= 0) throw new Error(`读取安装包分片 ${i} 失败`);
        readTotal += read;
      }
      const form = new FormData();
      form.append('upload_id', uploadId);
      form.append('index', String(i));
      form.append('platform', cfg.platform);
      form.append('chunk', new Blob([buf]), fileName + '.part');
      await requestJson(cfg.base + '/admin/user/yinshu/release/uploadChunk' + q, {
        method: 'POST',
        headers: auth,
        body: form,
      }, '上传分片 ' + (i + 1) + '/' + total);
      const pct = Math.round(((i + 1) / total) * 100);
      if (i === total - 1 || pct % 10 === 0 || total <= 10) {
        process.stdout.write(`  上传 ${fileName}: ${pct}% (${fmtBytes(Math.min(stat.size, (i + 1) * chunkSize))}/${fmtBytes(stat.size)})\n`);
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  const done = await requestJson(cfg.base + '/admin/user/yinshu/release/uploadComplete' + q, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ upload_id: uploadId, platform: cfg.platform }),
  }, '合并文件');
  return done.data;
}

async function main() {
  const cfg = parseArgs(process.argv.slice(2));
  if (cfg.help) { usage(); return; }
  cfg.version = String(cfg.version || '').trim().replace(/^v/i, '');
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(cfg.version)) {
    console.error('缺少或无效的 --version，例如 0.1.1');
    usage();
    process.exit(1);
  }
  if (!cfg.token) {
    console.error('缺少管理端 Token：请传入 --token 或设置环境变量 YINSHU_ADMIN_TOKEN');
    process.exit(1);
  }
  cfg.base = String(cfg.base).replace(/\/+$/, '');
  if (!['win', 'mac-arm64', 'mac-x64'].includes(cfg.platform)) {
    console.error('无效的 --platform：仅支持 win、mac-arm64（Apple Silicon）或 mac-x64（Intel）');
    process.exit(1);
  }
  if (!cfg.exe) {
    if (cfg.platform === 'mac-arm64' || cfg.platform === 'mac-x64') {
      const arch = cfg.platform === 'mac-arm64' ? 'arm64' : 'x64';
      const dmg = path.resolve('release', `YinshuSuperDJMix-${cfg.version}-mac-${arch}.dmg`);
      const zip = path.resolve('release', `YinshuSuperDJMix-${cfg.version}-mac-${arch}.zip`);
      cfg.exe = fs.existsSync(dmg) ? dmg : zip;
    } else {
      cfg.exe = path.resolve('release', `YinshuSuperDJMix-Setup-${cfg.version}.exe`);
    }
  }
  if (cfg.platform !== 'win' && cfg.exe && !/\.(dmg|zip)$/i.test(cfg.exe)) {
    console.error('macOS 安装包仅支持 .dmg 或 .zip：' + cfg.exe);
    process.exit(1);
  }
  if (!cfg.blockmap && cfg.platform === 'win' && fs.existsSync(cfg.exe + '.blockmap')) cfg.blockmap = cfg.exe + '.blockmap';
  if (cfg.notesFile) cfg.notes = fs.readFileSync(cfg.notesFile, 'utf8');

  console.log(`发布 v${cfg.version} -> ${cfg.base} (aid ${cfg.aid})`);
  console.log('1/3 上传安装包…');
  const installer = await uploadFile(cfg, cfg.exe, 'installer');
  console.log(`  完成：${installer.file_name} (${fmtBytes(installer.size)})`);

  let blockmap = null;
  if (cfg.blockmap && fs.existsSync(cfg.blockmap)) {
    console.log('2/3 上传差异包…');
    blockmap = await uploadFile(cfg, cfg.blockmap, 'blockmap');
    console.log(`  完成：${blockmap.file_name} (${fmtBytes(blockmap.size)})`);
  } else {
    console.log('2/3 未找到 .blockmap，跳过差异包');
  }

  console.log('3/3 发布版本…');
  const payload = {
    platform: cfg.platform,
    version: cfg.version,
    min_version: String(cfg.minVersion || '').trim().replace(/^v/i, ''),
    force_update: cfg.force ? 1 : 0,
    notes: String(cfg.notes || '').trim(),
    installer: {
      file_name: installer.file_name,
      file_url: installer.file_url,
      size: installer.size,
      sha512: installer.sha512,
      storage: installer.storage || (/^https?:\/\//i.test(String(installer.file_url || '')) ? 'cos' : 'local'),
    },
    blockmap: blockmap ? { file_name: blockmap.file_name, file_url: blockmap.file_url } : null,
  };
  const pub = await requestJson(cfg.base + '/admin/user/yinshu/release/publish?aid=' + encodeURIComponent(cfg.aid), {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }, '发布版本');
  const rel = (pub.data && pub.data.release) || {};
  console.log(`发布成功：v${rel.version || cfg.version}`);
  console.log(`更新源：${(pub.data && pub.data.feed_url) || ''}`);
  console.log(`安装包：${rel.download_url || ''}`);
  if (rel.sha512) console.log(`sha512：${rel.sha512}`);
}

main().catch((err) => {
  console.error('发布失败：' + (err && err.message || err));
  process.exit(1);
});
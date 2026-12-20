'use strict';
/**
 * 配置与 API Key 存储
 *
 * 优先级（读取）：
 *   1. 环境变量 DASHSCOPE_API_KEY   （开发/CI 用）
 *   2. 操作系统钥匙串                （生产首选，不明文落盘）
 *   3. 本地加密文件 data/secrets.bin （钥匙串不可用时的回退，DPAPI 加密）
 *
 * 这个文件只负责「拿到 key」，不关心业务。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = process.env.LYRICLAB_DATA || path.join(ROOT, 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const SECRET_FILE = path.join(DATA_DIR, 'secrets.bin');
const PS_SERVICE = 'LyricLab.DashScope';
const TENCENT_SECRET_FILE = path.join(DATA_DIR, 'tencent-secrets.bin');
const TENCENT_PS_SERVICE = 'LyricLab.TencentASR';

const DEFAULT_CONFIG = {
  dashscope: {
    // 模型白名单，和云厂商实际支持的保持一致
    model: 'qwen3-asr-flash-filetrans',
    region: 'cn-beijing',       // cn-beijing | ap-southeast-1
    workspace: '',              // 百炼业务空间 ID，可留空
    language: 'zh'              // zh | en | yue | mixed
  },
  tencent: {
    // 腾讯云语音识别 · 录音文件识别（CreateRecTask）
    engine: '16k_zh_en_2.0',    // 大模型2.0 中英（推荐）
    resTextFormat: 3,           // 3 = 基础结果 + 词级时间戳 + 标点且按标点分段（字幕场景）
    region: 'ap-guangzhou',
    extra: '',                  // 原样传给 Extra（如 {"Domain":3} = 歌曲领域增强）；留空不传
    hotwordList: '',
    filterPunc: 0,
    filterModal: 0,
    sentenceMaxLength: 0
  },
  asr: {
    provider: 'mock'            // mock | cloud | tencent
  },
  app: {
    host: '127.0.0.1',         // 手机祝福页需要局域网访问时改为 0.0.0.0
    port: 0,                    // 0 = 随机端口，只绑 127.0.0.1
    ffmpeg: '',
    ffprobe: ''
  }
};

const ALLOWED_MODELS = new Set([
  'qwen3-asr-flash-filetrans',
  'qwen-audio-3.0-asr-flash-filetrans',
  'paraformer-v2'
]);

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
}

/* ---------------- 配置 ---------------- */

function readConfig() {
  ensureDataDir();
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[config] 读取失败，使用默认值：', e.message);
  }
  return {
    dashscope: { ...DEFAULT_CONFIG.dashscope, ...(saved.dashscope || {}) },
    tencent: { ...DEFAULT_CONFIG.tencent, ...(saved.tencent || {}) },
    asr: { ...DEFAULT_CONFIG.asr, ...(saved.asr || {}) },
    app: { ...DEFAULT_CONFIG.app, ...(saved.app || {}) }
  };
}

function writeConfig(patch) {
  ensureDataDir();
  const cur = readConfig();
  const next = {
    dashscope: { ...cur.dashscope, ...(patch.dashscope || {}) },
    tencent: { ...cur.tencent, ...(patch.tencent || {}) },
    asr: { ...cur.asr, ...(patch.asr || {}) },
    app: { ...cur.app, ...(patch.app || {}) }
  };
  if (!['mock', 'cloud', 'tencent'].includes(next.asr.provider)) {
    throw new Error('不支持的 ASR provider');
  }
  if (!ALLOWED_MODELS.has(next.dashscope.model)) {
    throw new Error('不支持的模型：' + next.dashscope.model);
  }
  // 原子写，避免写一半断电把配置写坏
  const tmp = CONFIG_FILE + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, CONFIG_FILE);
  return next;
}

/* ---------------- 钥匙串（Windows 凭据管理器） ---------------- */

function psRun(script) {
  return execFileSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-Command', script
  ], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
}

function winCredGet() {
  const script = `
$ErrorActionPreference='Stop'
try {
  $c = New-Object System.Management.Automation.PSCredential("${PS_SERVICE}", (ConvertTo-SecureString -String 'x' -AsPlainText -Force))
  [void]$c
} catch {}
try {
  $sig = @'
using System; using System.Runtime.InteropServices; using System.Text;
public class Cred {
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool CredReadW(string t, int type, int flags, out IntPtr cred);
  [DllImport("advapi32.dll", SetLastError=true)] public static extern void CredFree(IntPtr c);
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct CREDENTIAL {
    public int Flags; public int Type; public IntPtr TargetName; public IntPtr Comment;
    public long LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob;
    public int Persist; public int AttributeCount; public IntPtr Attributes;
    public IntPtr TargetAlias; public IntPtr UserName;
  }
  public static string Read(string target) {
    IntPtr p;
    if (!CredReadW(target, 1, 0, out p)) return null;
    try {
      var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      return Marshal.PtrToStringUni(c.CredentialBlob, c.CredentialBlobSize / 2);
    } finally { CredFree(p); }
  }
}
'@
  if (-not ("Cred" -as [type])) { Add-Type -TypeDefinition $sig -Language CSharp }
  $v = [Cred]::Read("${PS_SERVICE}")
  if ($v) { [Console]::Out.Write($v) }
} catch { exit 0 }
`;
  try {
    const out = psRun(script);
    const v = (out || '').trim();
    return v || null;
  } catch {
    return null;
  }
}

function winCredSet(key) {
  // 用 base64 传值，避免 Key 里的特殊字符破坏 PowerShell 转义
  const b64 = Buffer.from(key, 'utf8').toString('base64');
  const script = `
$ErrorActionPreference='Stop'
$keyBytes = [Convert]::FromBase64String('${b64}')
$key = [Text.Encoding]::UTF8.GetString($keyBytes)
$sig = @'
using System; using System.Runtime.InteropServices; using System.Text;
public class CredW {
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool CredWriteW(ref CREDENTIAL c, int flags);
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct CREDENTIAL {
    public int Flags; public int Type; public IntPtr TargetName; public IntPtr Comment;
    public long LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob;
    public int Persist; public int AttributeCount; public IntPtr Attributes;
    public IntPtr TargetAlias; public IntPtr UserName;
  }
  public static bool Write(string target, string secret) {
    var blob = Encoding.Unicode.GetBytes(secret);
    var c = new CREDENTIAL();
    c.Type = 1; c.Persist = 2;
    c.TargetName = Marshal.StringToCoTaskMemUni(target);
    c.UserName = Marshal.StringToCoTaskMemUni("LyricLab");
    c.CredentialBlob = Marshal.AllocHGlobal(blob.Length);
    Marshal.Copy(blob, 0, c.CredentialBlob, blob.Length);
    c.CredentialBlobSize = blob.Length;
    return CredWriteW(ref c, 0);
  }
}
'@
if (-not ("CredW" -as [type])) { Add-Type -TypeDefinition $sig -Language CSharp }
if (-not [CredW]::Write("${PS_SERVICE}", $key)) { throw "CredWrite failed: $([ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error()).Message)" }
`;
  psRun(script);
}

/* ---------------- 回退：DPAPI 加密文件 ---------------- */

function dpapiProtect(plain) {
  const b64 = Buffer.from(plain, 'utf8').toString('base64');
  const script = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$raw = [Convert]::FromBase64String('${b64}')
$enc = [Security.Cryptography.ProtectedData]::Protect($raw, $null, 'CurrentUser')
[Console]::Out.Write([Convert]::ToBase64String($enc))
`;
  return psRun(script).trim();
}

function dpapiUnprotect(b64) {
  const script = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$enc = [Convert]::FromBase64String('${b64}')
$raw = [Security.Cryptography.ProtectedData]::Unprotect($enc, $null, 'CurrentUser')
[Console]::Out.Write([Convert]::ToBase64String($raw))
`;
  return Buffer.from(psRun(script).trim(), 'base64').toString('utf8');
}

function fileGet() {
  try {
    const raw = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    if (!raw) return null;
    if (process.platform !== 'win32') return Buffer.from(raw, 'base64').toString('utf8') || null;
    return dpapiUnprotect(raw);
  } catch {
    return null;
  }
}

function fileSet(key) {
  ensureDataDir();
  const enc = process.platform === 'win32' ? dpapiProtect(key) : Buffer.from(String(key), 'utf8').toString('base64');
  const tmp = SECRET_FILE + '.tmp';
  fs.writeFileSync(tmp, enc, { mode: 0o600 });
  fs.renameSync(tmp, SECRET_FILE);
}

/* ---------------- 对外 API ---------------- */

function isValidKey(key) {
  return typeof key === 'string' && /^sk-[A-Za-z0-9_\-]{16,}$/.test(key);
}

/** 读出 Key（可能为 null）；进程内缓存，避免每次请求都起 PowerShell 读凭据 */
let keyCache = null;

function readKey() {
  if (process.env.DASHSCOPE_API_KEY) {
    return { key: process.env.DASHSCOPE_API_KEY, source: 'env' };
  }
  const fromCred = process.platform === 'win32' ? winCredGet() : null;
  if (fromCred && isValidKey(fromCred)) {
    return { key: fromCred, source: 'credential-manager' };
  }
  const fromFile = fileGet();
  if (fromFile && isValidKey(fromFile)) {
    return { key: fromFile, source: 'encrypted-file' };
  }
  return { key: null, source: 'none' };
}

function getApiKey() {
  if (!keyCache) keyCache = readKey();
  return keyCache.key;
}

/** 保存 Key：先试钥匙串，失败退 DPAPI 文件 */
function setApiKey(key) {
  const v = String(key || '').trim();
  if (!isValidKey(v)) {
    throw new Error('API Key 格式不正确（应以 sk- 开头，长度 ≥ 19）');
  }
  let where = 'file';
  if (process.platform === 'win32') {
    try {
      winCredSet(v);
      if (winCredGet() === v) where = 'credential-manager';
      else throw new Error('回读校验失败');
    } catch (e) {
      console.warn('[key] 凭据管理器不可用，退回加密文件：', e.message);
      fileSet(v);
    }
  } else {
    fileSet(v);
    where = 'protected-file';
  }
  // 回读校验，确保真的存进去了
  keyCache = null;
  const back = getApiKey();
  if (back !== v) throw new Error('Key 保存后回读不一致，请重试');
  return { stored: where, masked: maskKey(v) };
}

function winCredDelete() {
  const script = `
$ErrorActionPreference='Stop'
$sig = @'
using System; using System.Runtime.InteropServices;
public class CredD {
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool CredDeleteW(string t, int type, int flags);
}
'@
if (-not ("CredD" -as [type])) { Add-Type -TypeDefinition $sig -Language CSharp }
try { [void][CredD]::CredDeleteW("${PS_SERVICE}", 1, 0) } catch {}
`;
  try { psRun(script); } catch {}
}

function clearApiKey() {
  try { fs.unlinkSync(SECRET_FILE); } catch {}
  if (process.platform === 'win32') winCredDelete();
  keyCache = null;
  return true;
}

function maskKey(key) {
  if (!key) return '';
  if (key.length <= 12) return '****';
  return key.slice(0, 5) + '••••••••' + key.slice(-4);
}

function keyStatus() {
  if (!keyCache) keyCache = readKey();
  return {
    configured: !!keyCache.key,
    masked: maskKey(keyCache.key),
    source: keyCache.source
  };
}

/* ---------------- 腾讯云 ASR 密钥（SecretId / SecretKey） ---------------- */
/**
 * 独立存一份 JSON（{secretId, secretKey}），DPAPI 加密后写 tencent-secrets.bin（只本机当前用户可解）。
 * 不走 Windows 凭据管理器：那里一条凭据只能存一个字符串，这里要两个字段。
 */
let tEncCache = null;

function dpapiProtectText(plain) {
  if (process.platform !== 'win32') return plain;
  // 直接用 config.js 里已有的 dpapiProtect
  return dpapiProtect(plain);
}
function dpapiUnprotectText(text) {
  if (process.platform !== 'win32') return text;
  return dpapiUnprotect(text);
}

function readTencentKey() {
  if (tEncCache) return tEncCache;
  let obj = null;
  try {
    const raw = fs.readFileSync(TENCENT_SECRET_FILE, 'utf8').trim();
    const json = dpapiUnprotectText(raw);
    obj = JSON.parse(json);
  } catch { obj = null; }
  tEncCache = obj && obj.secretId ? obj : null;
  return tEncCache;
}

function getTencentKey() { return readTencentKey(); }

function setTencentKey(secretId, secretKey) {
  const id = String(secretId || '').trim();
  const key = String(secretKey || '').trim();
  if (!id || !key) throw new Error('SecretId 和 SecretKey 都要填');
  const json = JSON.stringify({ secretId: id, secretKey: key });
  const out = dpapiProtectText(json);
  fs.writeFileSync(TENCENT_SECRET_FILE + '.tmp', out, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(TENCENT_SECRET_FILE + '.tmp', TENCENT_SECRET_FILE);
  tEncCache = { secretId: id, secretKey: key };
  return { secretId: id, masked: maskKey(id) };
}

function clearTencentKey() {
  try { fs.unlinkSync(TENCENT_SECRET_FILE); } catch {}
  tEncCache = null;
  return true;
}

function tencentKeyStatus() {
  const k = readTencentKey();
  return { configured: !!k, masked: k ? maskKey(k.secretId) : '', source: k ? 'dpapi-file' : 'none' };
}

module.exports = {
  DATA_DIR, ALLOWED_MODELS,
  readConfig, writeConfig,
  getApiKey, setApiKey, clearApiKey, keyStatus, isValidKey, maskKey,
  getTencentKey, setTencentKey, clearTencentKey, tencentKeyStatus
};

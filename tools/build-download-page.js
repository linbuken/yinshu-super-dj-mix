'use strict';
// 生成单页面 HTML 下载页（内联 CSS/JS + 内嵌 logo）
const fs = require('node:fs');
const path = require('node:path');

const OUT = process.argv[2] || path.join(__dirname, '..', 'download.html');
const logoB64 = fs.readFileSync(path.join(__dirname, '..', 'out', '_logo256.b64'), 'utf8').trim();
const LOGO = 'data:image/png;base64,' + logoB64;

const VERSION = '0.1.6';
const RELEASE_DATE = '2026-12-18';
const WIN_SIZE = '523,977,567';
const WIN_SHA256 = 'BE7F5053150A073D933D0E66EE8A00E5D9F879601732E1D52B6FD2E84CB274A0';

const html = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>音术 Super DJ Mix ${VERSION} 下载 · Windows / macOS</title>
<meta name="description" content="音术 Super DJ Mix ${VERSION} 官方下载页面。Windows、macOS Apple Silicon（M 系列）、macOS Intel 三个版本，选择对应安装包下载即可。" />
<meta name="theme-color" content="#0b1020" />
<link rel="icon" href="${LOGO}" />
<style>
:root{
  --bg:#0b1020; --bg2:#0e1528; --panel:#121b31; --panel2:#16233d;
  --line:#243352; --line2:#33486b;
  --text:#e8eefc; --text2:#a9b8d4; --muted:#7889a8;
  --accent:#7c5cff; --accent2:#9d7cff; --accent-soft:#c6b4ff;
  --red:#ff3b57; --red-soft:#ff8a9a;
  --ok:#34d399; --gold:#fbbf24;
  --r:18px; --shadow:0 20px 60px rgba(0,0,0,.45);
  color-scheme:dark;
}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{
  min-height:100vh;
  background:
    radial-gradient(900px 500px at 12% -8%, rgba(124,92,255,.22), transparent 60%),
    radial-gradient(700px 420px at 92% 4%, rgba(255,59,87,.14), transparent 60%),
    var(--bg);
  color:var(--text);
  font:15px/1.65 "Microsoft YaHei UI","Microsoft YaHei","PingFang SC","Hiragino Sans GB",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  -webkit-font-smoothing:antialiased;
}
a{color:var(--accent-soft)}
.wrap{max-width:1080px;margin:0 auto;padding:0 22px}

/* ---------- top bar ---------- */
.top{display:flex;align-items:center;gap:12px;padding:22px 0 6px}
.top img{width:44px;height:44px;border-radius:12px;box-shadow:0 6px 20px rgba(255,59,87,.28)}
.top .brand{font-weight:800;font-size:18px;letter-spacing:.3px}
.top .brand small{display:block;font-weight:500;color:var(--muted);font-size:12px;letter-spacing:.4px}
.top .ver{margin-left:auto;font-size:12px;color:var(--text2);border:1px solid var(--line);background:rgba(124,92,255,.08);padding:4px 12px;border-radius:999px}
.top .ver b{color:var(--accent-soft)}

/* ---------- hero ---------- */
.hero{padding:46px 0 22px;text-align:center}
.hero .heroLogo{width:104px;height:104px;border-radius:28px;box-shadow:0 18px 50px rgba(255,59,87,.3);margin-bottom:18px}
.hero h1{margin:0 0 10px;font-size:clamp(28px,4.6vw,44px);line-height:1.18;letter-spacing:.5px}
.hero h1 .grad{background:linear-gradient(92deg,#c6b4ff,#ff8a9a);-webkit-background-clip:text;background-clip:text;color:transparent}
.hero p.sub{margin:0 auto;max-width:660px;color:var(--text2);font-size:15px}
.hero .meta{margin-top:14px;display:flex;gap:8px;justify-content:center;flex-wrap:wrap}
.chip{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--text2);border:1px solid var(--line);background:rgba(255,255,255,.03);padding:4px 11px;border-radius:999px}
.chip i{width:6px;height:6px;border-radius:50%;background:var(--ok);box-shadow:0 0 0 3px rgba(52,211,153,.16)}

/* ---------- download cards ---------- */
.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin:26px 0 10px}
.card{
  position:relative;display:flex;flex-direction:column;
  background:linear-gradient(180deg,var(--panel),var(--panel2));
  border:1px solid var(--line);border-radius:var(--r);padding:22px 20px 18px;
  transition:transform .16s ease, border-color .16s ease, box-shadow .16s ease;
}
.card:hover{transform:translateY(-2px);border-color:var(--line2);box-shadow:var(--shadow)}
.card.reco{border-color:rgba(124,92,255,.65);box-shadow:0 0 0 1px rgba(124,92,255,.25),0 16px 44px rgba(124,92,255,.18)}
.card .recotag{position:absolute;top:-12px;left:18px;font-size:11px;font-weight:700;letter-spacing:.4px;color:#fff;background:linear-gradient(90deg,var(--accent),var(--accent2));padding:3px 10px;border-radius:999px}
.card .os{display:flex;align-items:center;gap:10px;font-weight:800;font-size:19px}
.card .os svg{width:26px;height:26px;flex:none}
.card .sub{color:var(--muted);font-size:12px;margin:4px 0 14px}
.card .spec{display:flex;gap:14px;flex-wrap:wrap;color:var(--text2);font-size:12px;margin-bottom:16px}
.card .spec b{color:var(--text);font-weight:600}
.card .dl{
  margin-top:auto;display:flex;align-items:center;justify-content:center;gap:8px;
  text-decoration:none;color:#fff;font-weight:700;font-size:15px;
  background:linear-gradient(90deg,var(--accent),#6b46f5);border:1px solid rgba(255,255,255,.12);
  border-radius:12px;padding:12px 14px;cursor:pointer;
  transition:filter .15s ease, transform .12s ease;
}
.card .dl:hover{filter:brightness(1.12)}
.card .dl:active{transform:translateY(1px)}
.card .dl svg{width:18px;height:18px}
.card .file{margin-top:9px;font-size:11px;color:var(--muted);word-break:break-all;text-align:center}
.card .file code{font-family:Consolas,ui-monospace,Menlo,monospace}
.card .sha{margin-top:4px;font-size:10.5px;color:var(--muted);text-align:center;word-break:break-all}

/* ---------- notes / steps ---------- */
.block{margin:44px 0 0}
.block h2{font-size:20px;margin:0 0 14px;display:flex;align-items:center;gap:8px}
.block h2::before{content:"";width:4px;height:18px;border-radius:2px;background:linear-gradient(180deg,var(--accent),var(--red))}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.panel{background:rgba(18,27,49,.72);border:1px solid var(--line);border-radius:var(--r);padding:18px 20px}
.panel h3{margin:0 0 8px;font-size:15px}
.steps{counter-reset:s;list-style:none;margin:0;padding:0}
.steps li{counter-increment:s;position:relative;padding-left:30px;margin:9px 0;color:var(--text2)}
.steps li::before{content:counter(s);position:absolute;left:0;top:1px;width:20px;height:20px;border-radius:50%;
  background:rgba(124,92,255,.2);border:1px solid rgba(124,92,255,.5);color:var(--accent-soft);
  font-size:11px;font-weight:800;display:flex;align-items:center;justify-content:center}
.panel ul.feat{margin:0;padding-left:18px;color:var(--text2)}
.panel ul.feat li{margin:6px 0}
.panel ul.feat b{color:var(--text)}
.warn{color:var(--gold)}
code.k{background:rgba(255,255,255,.06);border:1px solid var(--line);border-radius:6px;padding:1px 6px;font-family:Consolas,ui-monospace,monospace;font-size:12px;color:var(--accent-soft)}

details.faq{border:1px solid var(--line);border-radius:12px;background:rgba(18,27,49,.6);padding:0 16px;margin:8px 0}
details.faq summary{cursor:pointer;padding:13px 0;font-weight:600;list-style:none}
details.faq summary::-webkit-details-marker{display:none}
details.faq summary::before{content:"＋";margin-right:8px;color:var(--accent-soft);font-weight:800}
details.faq[open] summary::before{content:"－"}
details.faq p{margin:0 0 14px;color:var(--text2)}

footer{margin:56px 0 36px;text-align:center;color:var(--muted);font-size:12px;line-height:1.9}
footer .fl{display:flex;gap:14px;justify-content:center;flex-wrap:wrap;margin-bottom:6px}
footer a{color:var(--text2)}

@media (max-width:860px){
  .cards{grid-template-columns:1fr}
  .grid2{grid-template-columns:1fr}
}
.hide{display:none !important}
.toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%) translateY(20px);opacity:0;
  background:#1d2b47;border:1px solid var(--line2);color:var(--text);padding:9px 16px;border-radius:10px;font-size:13px;transition:.2s;pointer-events:none;z-index:99}
.toast.show{opacity:1;transform:translateX(-50%)}
::selection{background:rgba(124,92,255,.45)}
</style>
</head>
<body>
<div class="wrap">

  <header class="top">
    <img src="${LOGO}" alt="音术 Super DJ Mix 图标" />
    <div class="brand">音术 Super DJ Mix <small>本地歌词识别 · 排轴 · 大屏 · 导出</small></div>
    <div class="ver">最新版本 <b>v${VERSION}</b> · ${RELEASE_DATE}</div>
  </header>

  <section class="hero">
    <img class="heroLogo" src="${LOGO}" alt="音术 Super DJ Mix" />
    <h1>音术 <span class="grad">Super DJ Mix</span> 下载</h1>
    <p class="sub">给 DJ 的本地歌词识别与现场提词工具：读取 Serato DJ Pro / rekordbox 正在播放的曲目，自动匹配歌词、排轴，一键推上现场大屏，还能导出歌词 MP4。</p>
    <div class="meta">
      <span class="chip"><i></i> v${VERSION} · 正式版</span>
      <span class="chip">Windows 10 / 11 64 位</span>
      <span class="chip">macOS Apple 芯片 / Intel</span>
      <span class="chip">本地运行 · 不上传音频</span>
    </div>
  </section>

  <section class="cards" id="cards">
    <!-- Windows -->
    <article class="card" data-os="win">
      <div class="os">
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 5.2 10.6 4v7.4H3V5.2Zm8.7-1.4L21 2.1v9.3h-9.3V3.8ZM3 12.6h7.6V20L3 18.8v-6.2Zm8.7 0H21v9.3l-9.3-1.3v-8Z"/></svg>
        Windows 版
      </div>
      <div class="sub">Windows 10 (1809+) / Windows 11 · 64 位</div>
      <div class="spec"><span>安装包 <b>约 500 MB</b></span><span>格式 <b>.exe</b></span></div>
      <a class="dl" data-dl="win" href="#" download>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M4 20h16"/></svg>
        下载 Windows 安装包
      </a>
      <div class="file"><code data-file="win"></code></div>
      <div class="sha">SHA-256：<span data-sha="win"></span></div>
    </article>

    <!-- macOS Apple Silicon -->
    <article class="card" data-os="mac-arm64">
      <div class="os">
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.4 12.9c0-2.4 1.9-3.5 2-3.6-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.1-2.8.9-3.5.9-.7 0-1.8-.9-3-.8-1.5 0-2.9.9-3.7 2.3-1.6 2.7-.4 6.8 1.1 9 .8 1.1 1.6 2.3 2.8 2.2 1.1 0 1.5-.7 2.9-.7 1.3 0 1.7.7 2.9.7 1.2 0 2-1.1 2.7-2.2.9-1.3 1.2-2.5 1.2-2.6-.1 0-2.3-.9-2.3-3.4ZM14.3 5.4c.6-.8 1-1.8.9-2.9-.9 0-2 .6-2.7 1.4-.6.7-1.1 1.8-.9 2.8 1 .1 2-.5 2.7-1.3Z"/></svg>
        macOS 版 · Apple 芯片
      </div>
      <div class="sub">Apple M 系列芯片（M1 / M2 / M3 / M4）· arm64</div>
      <div class="spec"><span>格式 <b>.dmg</b></span><span>适配 <b>Apple Silicon</b></span></div>
      <a class="dl" data-dl="mac-arm64" href="#" download>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M4 20h16"/></svg>
        下载 macOS（Apple 芯片）
      </a>
      <div class="file"><code data-file="mac-arm64"></code></div>
      <div class="sha">如不确定芯片：点屏幕左上角苹果菜单 →「关于本机」查看「芯片」</div>
    </article>

    <!-- macOS Intel -->
    <article class="card" data-os="mac-x64">
      <div class="os">
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.4 12.9c0-2.4 1.9-3.5 2-3.6-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.1-2.8.9-3.5.9-.7 0-1.8-.9-3-.8-1.5 0-2.9.9-3.7 2.3-1.6 2.7-.4 6.8 1.1 9 .8 1.1 1.6 2.3 2.8 2.2 1.1 0 1.5-.7 2.9-.7 1.3 0 1.7.7 2.9.7 1.2 0 2-1.1 2.7-2.2.9-1.3 1.2-2.5 1.2-2.6-.1 0-2.3-.9-2.3-3.4ZM14.3 5.4c.6-.8 1-1.8.9-2.9-.9 0-2 .6-2.7 1.4-.6.7-1.1 1.8-.9 2.8 1 .1 2-.5 2.7-1.3Z"/></svg>
        macOS 版 · Intel 芯片
      </div>
      <div class="sub">Intel 处理器的 Mac（2015–2020 款）· x64</div>
      <div class="spec"><span>格式 <b>.dmg</b></span><span>适配 <b>Intel x64</b></span></div>
      <a class="dl" data-dl="mac-x64" href="#" download>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M4 20h16"/></svg>
        下载 macOS（Intel）
      </a>
      <div class="file"><code data-file="mac-x64"></code></div>
      <div class="sha">如不确定芯片：点屏幕左上角苹果菜单 →「关于本机」查看「处理器」</div>
    </article>
  </section>

  <section class="block">
    <h2>安装步骤</h2>
    <div class="grid2">
      <div class="panel">
        <h3>Windows</h3>
        <ol class="steps">
          <li>点击上方「下载 Windows 安装包」（.exe）。</li>
          <li>双击运行安装包，按提示选择安装目录（默认即可）。</li>
          <li>装好后从桌面 / 开始菜单打开「音术 Super DJ Mix」。</li>
          <li>首次打开若 SmartScreen 提示，点「更多信息 → 仍要运行」即可（安装包未做商业签名）。</li>
        </ol>
      </div>
      <div class="panel">
        <h3>macOS</h3>
        <ol class="steps">
          <li>按芯片选择版本：Apple M 系列 →「Apple 芯片」；Intel →「Intel 芯片」。</li>
          <li>打开下载的 .dmg，把「音术 Super DJ Mix」拖进「应用程序」。</li>
          <li>首次打开若提示"无法验证开发者"：系统设置 → 隐私与安全性 → 仍要打开。</li>
          <li>如需读取 Serato / rekordbox 的窗口标题，需在「辅助功能」里授权。</li>
        </ol>
      </div>
    </div>
  </section>

  <section class="block">
    <h2>它能做什么</h2>
    <div class="grid2">
      <div class="panel">
        <ul class="feat">
          <li><b>读盘联动</b>：读取 rekordbox / Serato DJ Pro 当前播放曲目，自动跟随。</li>
          <li><b>AI 歌词识别</b>：按歌识别歌词并自动打轴，命中缓存不重复扣积分。</li>
          <li><b>现场大屏</b>：20+ 俱乐部模板 / 歌词特效，逐字卡拉 OK、逐句高亮。</li>
          <li><b>导出 MP4</b>：横竖屏、多套版式与动效，一键生成歌词视频。</li>
        </ul>
      </div>
      <div class="panel">
        <ul class="feat">
          <li><b>歌曲库</b>：扫描本地目录，批量识别、格式转换、人声分离、一键串烧。</li>
          <li><b>歌曲同步</b>：未识别时点「识别当前歌曲」，自动写入大屏。</li>
          <li><b>演出帮手</b>：顶部滚条、二维码、Logo、跑场方案，保存即用。</li>
          <li><b>本地运行</b>：服务只绑 127.0.0.1，不上传你的音频。</li>
        </ul>
      </div>
    </div>
  </section>

  <section class="block">
    <h2>常见问题</h2>
    <details class="faq"><summary>该下哪个版本？</summary>
      <p>Windows 电脑 → 下载「Windows 版」。Mac 电脑：点屏幕左上角苹果菜单 →「关于本机」——「芯片」显示 Apple M 系列 → 选「Apple 芯片」；显示「处理器」为 Intel → 选「Intel 芯片」。</p></details>
    <details class="faq"><summary>macOS 打开提示"无法验证开发者"怎么办？</summary>
      <p>这是 macOS 对未公证应用的拦截：到「系统设置 → 隐私与安全性」最下面点「仍要打开」；或者右键点击 App 图标 →「打开」→「打开」。</p></details>
    <details class="faq"><summary>安装时提示需要 Windows 10 1809 或更高？</summary>
      <p>新版 Electron 需要 Windows 10 1809（内部版本 17763）以上。请升级系统，或换一台 Windows 11 的电脑。</p></details>
    <details class="faq"><summary>安装要多久、占多少磁盘？</summary>
      <p>安装约 1–2 分钟。解压峰值约需 2 GB，建议预留 3 GB 以上空闲磁盘空间；安装后约占 0.9 GB。</p></details>
    <details class="faq"><summary>下载的安装包安全吗？</summary>
      <p>请从本页面的官方地址下载。页面下方列出的 SHA-256 可用来校验文件是否完整：Windows 安装包请核对 SHA-256。</p></details>
  </section>

  <footer>
    <div class="fl"><span>音术 Super DJ Mix v${VERSION}</span><span>·</span><span>${RELEASE_DATE} 发布</span><span>·</span><span>© 音术</span></div>
    <div>遇到问题请通过软件内「在线客服」联系我们。</div>
  </footer>
</div>

<div class="toast" id="toast"></div>

<script>
/* ==========================================================================
   ★ 下载地址：改这里的 DOWNLOAD_BASE 就行。
   ==========================================================================
   你拿到域名后，把 DOWNLOAD_BASE 改成例如：
     "https://dl.example.com/yinshu"
   页面会把文件名拼在后面：
     <DOWNLOAD_BASE>/YinshuSuperDJMix-Setup-0.1.6.exe
     <DOWNLOAD_BASE>/YinshuSuperDJMix-0.1.6-mac-arm64.dmg
     <DOWNLOAD_BASE>/YinshuSuperDJMix-0.1.6-mac-x64.dmg
   留空（''）时 = 用相对路径，把安装包和本页面放同一目录即可。
   ========================================================================== */
var DOWNLOAD_BASE = '';   // ← 改这里（末尾不要带斜杠）

var VERSION = '${VERSION}';
var FILES = {
  'win':        'YinshuSuperDJMix-Setup-' + VERSION + '.exe',
  'mac-arm64':  'YinshuSuperDJMix-' + VERSION + '-mac-arm64.dmg',
  'mac-x64':    'YinshuSuperDJMix-' + VERSION + '-mac-x64.dmg'
};
var SIZED = { 'win': '${WIN_SIZE} 字节（约 500 MB）' };
var SHA = { 'win': '${WIN_SHA256}' };

function urlFor(key) {
  var base = (DOWNLOAD_BASE || '').replace(/\\/+$/, '');
  return (base ? base + '/' : '') + encodeURIComponent(FILES[key]);
}
(function init() {
  Object.keys(FILES).forEach(function (key) {
    var a = document.querySelector('[data-dl="' + key + '"]');
    if (a) { a.href = urlFor(key); a.setAttribute('download', FILES[key]); }
    var f = document.querySelector('[data-file="' + key + '"]');
    if (f) f.textContent = FILES[key];
    var s = document.querySelector('[data-sha="' + key + '"]');
    if (s) s.textContent = SHA[key] || '';
  });

  // 自动识别当前系统，把对应的卡片标为推荐
  // （浏览器 UA 拿不到 Mac 的芯片信息，所以 Mac 上两个版本都标为「检测到 macOS」）
  var ua = navigator.userAgent || '';
  var plat = navigator.platform || '';
  var keys = [];
  if (/Windows/i.test(ua) || /Win/i.test(plat)) keys = ['win'];
  else if (/Mac/i.test(ua) || /Mac/i.test(plat)) keys = ['mac-arm64', 'mac-x64'];
  keys.forEach(function (key) {
    var card = document.querySelector('.card[data-os="' + key + '"]');
    if (!card) return;
    card.classList.add('reco');
    var tag = document.createElement('span');
    tag.className = 'recotag';
    tag.textContent = key === 'win' ? '检测到 Windows · 推荐下载' : '检测到 macOS · 按芯片选择';
    card.appendChild(tag);
  });

  // 点击下载给一点反馈
  document.querySelectorAll('.dl').forEach(function (a) {
    a.addEventListener('click', function () {
      var t = document.getElementById('toast');
      t.textContent = '开始下载：' + FILES[a.getAttribute('data-dl')];
      t.classList.add('show');
      setTimeout(function () { t.classList.remove('show'); }, 2400);
    });
  });
})();
</script>
</body>
</html>
`;

fs.writeFileSync(OUT, html, 'utf8');
console.log('written', OUT, Buffer.byteLength(html, 'utf8'), 'bytes');

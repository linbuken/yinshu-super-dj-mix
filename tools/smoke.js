'use strict';
/**
 * 页面 / 接口 smoke：node tools/smoke.js [baseUrl]
 */
const BASE = process.argv[2] || process.env.SMOKE_URL || 'http://127.0.0.1:10850';
const checks = [
  ['/', /音术 Super DJ Mix[\s\S]*现场/],
  ['/index.html', /音术 Super DJ Mix[\s\S]*现场/],
  ['/live.html', /音术 Super DJ Mix[\s\S]*现场/],
  ['/studio.html', /音术 Super DJ Mix[\s\S]*现场/],
  ['/studio-ui.js', /showResource/],
  ['/home.css', /--accent/],
  ['/theme.css', /--accent-soft/],
  ['/ui.js', /navTree/],
  ['/home.js', /loadMaterials/],
  ['/live-engine.js', /FanyuLiveEffects/],
  ['/timeline-core.js', /YinshuTimeline/],
  ['/library.html', /歌曲库/],
  ['/library.css', /songRow/],
  ['/library.js', /batch-recognize/],
  ['/bless.html', /现场祝福/],
  ['/bless.css', /--accent/],
  ['/bless.js', /screen\/blessing/],
  ['/cast.html', /系统投屏/],
  ['/cast.css', /--accent/],
  ['/cast.js', /CastContext/],
  ['/cast-shop.html', /DJ 包厢 4K 超高清专用无线投屏器/],
  ['/cast-shop.css', /shopBuyCard/],
  ['/cast-shop.js', /yinshu\.castShop\.orders/],
  ['/screen-bless.html', /大屏与祝福/],
  ['/screen-bless.js', /loadQr/],
  ['/help.html', /帮助与协议/],
  ['/zh-trad-convert.js', /FanyuZhConvert/],
  ['/track-title-cleaner300.js', /FanyuTrackCleaner300/],
  ['/stage-style.js', /StageStyle/],
  ['/stream-mode-engine.js', /FanyuStreamEngine/],
  ['/album.html', /祝福相册/],
  ['/assets/live-bg.jpg', null, 'image/jpeg'],
  ['/api/status', /"account"/],
  ['/api/materials', /"materials"/],
  ['/api/library', /"songs"/],
  ['/api/convert', /"jobs"/],
  ['/api/medley', /"jobs"/],
  ['/api/asr', /"provider"/],
  ['/api/screen', /"blessings"/],
  ['/api/screen/qr', /"qr"/],
  ['/api/devices', /"devices"/],
  ['/api/cast', /"packages"/],
  ['/api/hls', /"ready"/],
  ['/api/projects/match?title=test', /"score"/],
  ['/api/live', /"serato"/],
  ['/api/serato/remote', /"decks"/],
  ['/api/history', /"entries"/],
  ['/api/setlist', /"items"/],
  ['/api/performance', /"current"/],
  ['/api/diagnostics', /"checks"/],
  ['/api/help', /"terms"/],
  ['/stage?demo=1&t=1000', /stageCanvas|RenderCore/]
];

(async () => {
  let failed = 0;
  for (const [path, re, type] of checks) {
    try {
      const r = await fetch(BASE + path);
      const body = await r.text();
      const ok = r.ok && (!re || re.test(body)) && (!type || (r.headers.get('content-type') || '').includes(type));
      console.log(ok ? '  ✓' : '  ✗', path, r.status);
      if (!ok) failed++;
    } catch (e) {
      console.log('  ✗', path, e.message);
      failed++;
    }
  }
  console.log(failed ? `\n${failed} 项失败\n` : '\n全部通过\n');
  process.exitCode = failed ? 1 : 0;
})();
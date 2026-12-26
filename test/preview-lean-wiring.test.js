'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', 'public');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

const home = read('home.js');
const stage = read('stage.js');
const stageHtml = read('stage.html');
const liveHtml = read('live.html');
const homeCss = read('home.css');
const stageCss = read('stage.css');
const renderCore = read('render-core.js');

// 预览区嵌入大屏同源渲染
assert.ok(home.includes("const PREVIEW_STAGE_URL = '/stage.html?embed=1'"), 'preview iframe URL');
assert.ok(home.includes('function ensurePreviewStageFrame()'), 'preview iframe initializer');
assert.ok(home.includes("frame.id = 'previewStageFrame'"), 'preview iframe element');
assert.ok(homeCss.includes('.livePreview.iframePreview'), 'iframe preview styles');
assert.ok(homeCss.includes('#previewLyricCanvas'), 'preview drag hot zone styles');

// 大屏嵌入模式 & 极简歌词模式
assert.ok(stageHtml.indexOf('/perf-guard.js') > 0 && stageHtml.indexOf('/perf-guard.js') < stageHtml.indexOf('/stage.js'), 'perf-guard loads before stage.js');
assert.ok(liveHtml.indexOf('/perf-guard.js') > 0 && liveHtml.indexOf('/perf-guard.js') < liveHtml.indexOf('/home.js'), 'perf-guard loads before home.js');
assert.ok(stage.includes("const stageEmbed = pageQuery.get('embed') === '1'"), 'stage embed flag');
assert.ok(stage.includes("document.body.classList.toggle('lean-mode', leanMode)"), 'stage lean body class');
assert.ok(stage.includes("{ lean: leanMode }"), 'render core receives lean option');
assert.ok(renderCore.includes('const lean = !!opts.lean'), 'render core lean option');
assert.ok(stageCss.includes('body.lean-mode .tickerBar'), 'lean mode hides non-lyric layers');
assert.ok(stageCss.includes('html.stage-embed .controls'), 'embed mode hides controls');

// 防卡顿开关与同步（自动防卡顿已关闭，仅保留手动开关）
assert.ok(!home.includes('PerfGuard.createGuard'), 'home must not create auto perf guard');
assert.ok(!stage.includes('PerfGuard.createGuard'), 'stage must not create auto perf guard');
assert.ok(home.includes('autoLean: false'), 'home must tell stage autoLean=false');
assert.ok(stage.includes('const wantLean = !!lagEcoStage'), 'stage lean mode only follows manual switch');
assert.ok(home.includes("const ECO_PREF_KEY = 'yinshu.lagEco.v1'"), 'manual lean preference persisted');
assert.ok(home.includes('function setManualEco'), 'manual lean setter');
assert.ok(home.includes('function handleStageLeanReport'), 'stage auto lean report handler');
assert.ok(stage.includes("{ type: 'lean-state'"), 'stage reports lean state');
assert.ok(stage.includes('m.resetAuto'), 'stage accepts resetAuto control');
assert.ok(stage.includes('data-leanReason') || stage.includes("dataset.leanReason"), 'stage records lean reason');
assert.ok(stage.includes('const next = stageEmbed && wantLean'), 'lean mode is limited to embedded preview');

// 大屏只保留歌词样式设置，并新增 Logo / 亮度快捷控制
assert.ok(!stageHtml.includes('/fonts-preview'), 'stage removes font preview link');
assert.ok(stageHtml.includes('class="sp-mainOnly" hidden'), 'stage hides main-control sections');
assert.ok(stageHtml.includes('id="btnLogo"') && stageHtml.includes('id="qLogoSize"') && stageHtml.includes('id="qLogoOpacity"'), 'stage adds logo quick controls');
assert.ok(stageHtml.includes('id="qBrightness"') && stageHtml.includes('id="qBrightnessVal"'), 'stage adds brightness control');
assert.ok(stage.includes('function showStageToast') && stage.includes('function syncQuickControls'), 'stage toast and quick controls');
assert.ok(home.includes("仅首页预览只保留歌词"), 'home lean copy clarifies preview-only behavior');

console.log('preview-lean-wiring.test.js passed');
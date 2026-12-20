'use strict';
/**
 * 生成 public/fonts/fonts.css 和 fonts.json
 * 约定：woff2 文件名 = 字体标识；中文与拉丁分开，便于界面分别选择。
 */
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.resolve(__dirname, '..', 'public', 'fonts');

// 元数据：id → { label, lang, note }
const META = {
  // 中文展示体
  'SmileySans-Oblique':    { family: 'Smiley Sans',         label: '得意黑（斜）',        lang: 'zh', note: '海报感 · 速度感' },
  'ZCOOLQingKeHuangYou':   { family: 'ZCOOL QingKe HuangYou', label: '站酷庆科黄油体',    lang: 'zh', note: '粗圆 · 霓虹灯牌' },
  'ZCOOLKuaiLe':           { family: 'ZCOOL KuaiLe',        label: '站酷快乐体',          lang: 'zh', note: '活泼 · 派对' },
  'NotoSansSC-Heavy':      { family: 'Noto Sans SC Heavy',  label: '思源黑体 Heavy',      lang: 'zh', note: '中性超粗 · 最稳' },
  'MiSans-Heavy':          { family: 'MiSans Heavy',        label: 'MiSans Heavy',        lang: 'zh', note: '干净现代' },
  'HarmonyOSSansSC-Black': { family: 'HarmonyOS Sans SC Black', label: 'HarmonyOS Sans Black', lang: 'zh', note: '硬朗' },
  'AlibabaPuHuiTi3-Black': { family: 'Alibaba PuHuiTi 3 Black', label: '阿里巴巴普惠体 Black', lang: 'zh', note: '笔直有力' },
  // 拉丁展示体
  'Anton':              { family: 'Anton',            label: 'Anton',             lang: 'latin', note: '超窄超粗 · 海报' },
  'BebasNeue':          { family: 'Bebas Neue',       label: 'Bebas Neue',        lang: 'latin', note: '高瘦大写 · flyer' },
  'Orbitron-Bold':      { family: 'Orbitron',         label: 'Orbitron Bold',     lang: 'latin', note: '几何科技 · 电音' },
  'ChakraPetch-Bold':   { family: 'Chakra Petch',     label: 'Chakra Petch Bold', lang: 'latin', note: '赛博机甲' },
  'Michroma':           { family: 'Michroma',         label: 'Michroma',          lang: 'latin', note: '超宽科技' },
  'Audiowide':          { family: 'Audiowide',        label: 'Audiowide',         lang: 'latin', note: '复古电子' },
  'Monoton':            { family: 'Monoton',          label: 'Monoton',           lang: 'latin', note: '霓虹灯管' },
  'Bungee':             { family: 'Bungee',           label: 'Bungee',            lang: 'latin', note: '街头潮流' },
  'RubikGlitch':        { family: 'Rubik Glitch',     label: 'Rubik Glitch',      lang: 'latin', note: '故障艺术' },
  'SairaStencilOne':    { family: 'Saira Stencil One', label: 'Saira Stencil One', lang: 'latin', note: '模板喷漆' },
  'BlackOpsOne':        { family: 'Black Ops One',    label: 'Black Ops One',     lang: 'latin', note: '军用硬核' },
  'RussoOne':           { family: 'Russo One',        label: 'Russo One',         lang: 'latin', note: '厚重方头' },
  'Syncopate-Bold':     { family: 'Syncopate',        label: 'Syncopate Bold',    lang: 'latin', note: '超宽间距' },
  'SpaceGrotesk-Bold':  { family: 'Space Grotesk',    label: 'Space Grotesk Bold', lang: 'latin', note: '现代极简' },
  'PressStart2P':       { family: 'Press Start 2P',   label: 'Press Start 2P',    lang: 'latin', note: '8-bit 像素' }
};

// 系统字体（不打包，直接调用）
const SYSTEM = [
  { id: 'sys-yahei', family: 'Microsoft YaHei', label: '微软雅黑', lang: 'zh', note: '系统自带', system: true },
  { id: 'sys-heiti', family: 'SimHei',          label: '黑体',     lang: 'zh', note: '系统自带', system: true },
  { id: 'sys-simsun', family: 'SimSun',         label: '宋体',     lang: 'zh', note: '系统自带', system: true },
  { id: 'sys-kaiti', family: 'KaiTi',           label: '楷体',     lang: 'zh', note: '系统自带', system: true },
  { id: 'sys-impact', family: 'Impact',         label: 'Impact',   lang: 'latin', note: '系统自带', system: true },
  { id: 'sys-arialblack', family: 'Arial Black', label: 'Arial Black', lang: 'latin', note: '系统自带', system: true }
];

const files = fs.readdirSync(DIR).filter(f => f.endsWith('.woff2')).map(f => f.replace(/\.woff2$/, ''));
const list = [];
const css = ['/* 自动生成：node tools/gen-font-css.js  —— 本地打包的展示字体（全部可商用） */', ''];

for (const id of files) {
  const meta = META[id];
  if (!meta) {
    console.warn('缺少元数据，跳过：', id);
    continue;
  }
  css.push(
    `@font-face{font-family:"${meta.family}";src:url("/fonts/${id}.woff2") format("woff2");` +
    `font-display:swap;font-style:normal;font-weight:100 900;}`
  );
  list.push({ id, family: meta.family, label: meta.label, lang: meta.lang, note: meta.note, file: `/fonts/${id}.woff2` });
}

// 中文在前，拉丁按字母序
list.sort((a, b) => (a.lang === b.lang ? a.label.localeCompare(b.label, 'zh') : a.lang === 'zh' ? -1 : 1));
const all = list.concat(SYSTEM.map(s => ({ ...s })));

fs.writeFileSync(path.join(DIR, 'fonts.css'), css.join('\n') + '\n', 'utf8');
fs.writeFileSync(path.join(DIR, 'fonts.json'), JSON.stringify(all, null, 2), 'utf8');
console.log(`生成 fonts.css（${list.length} 个 @font-face）与 fonts.json（${all.length} 条，含 ${SYSTEM.length} 个系统字体）`);

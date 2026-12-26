/*
 * 派生预设：不新增独立特效，只把现有 45 款模板/特效与逐字错峰、静态关键词强调、
 * 节拍参数组合成可直接应用的方案，并可一键导入“我的方案”持久化。
 * 依赖：在 home.js 之前加载；无 DOM 依赖，可在 Node 中直接 require 做单测。
 */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.FanyuDerivedPresets = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  const LIST = [
    {
      id: "derived_word_focus",
      name: "词级重点",
      group: "剪映派生",
      desc: "词级缩放变色 + 静态重点词放大，示例重点词：爱你 / 今夜",
      patch: {
        effect: "fxWordScaleColor", fxStrength: 62, enter: "pop", enterMs: 0.3,
        staggerMs: 22, charRandom: false, hitMs: 380, windowMs: 350,
        emphasisOn: true, emphasisWords: "爱你,今夜", emphasisColor: "#ffe24a", emphasisScale: 1.26, emphasisBox: false
      }
    },
    {
      id: "derived_keyword_box",
      name: "关键词底色",
      group: "剪映派生",
      desc: "高亮底色块 + 静态重点词，示例重点词：爱你 / 今夜",
      patch: {
        effect: "fxHighlightBox", fxStrength: 64, enter: "pop", enterMs: 0.28,
        staggerMs: 18, charRandom: false, hitMs: 380, windowMs: 350,
        emphasisOn: true, emphasisWords: "爱你,今夜", emphasisColor: "#ffe24a", emphasisScale: 1.16, emphasisBox: true
      }
    },
    {
      id: "derived_stagger_reveal",
      name: "逐字显影",
      group: "剪映派生",
      desc: "经典双行 + 跟随扫色逐字错峰，文字按演唱进度依次显影",
      patch: {
        effect: "standard", fxStrength: 50, enter: "fade", enterMs: 0.42, sweep: "follow",
        staggerMs: 42, charRandom: false, hitMs: 380, windowMs: 350,
        emphasisOn: false, emphasisWords: "", emphasisScale: 1.15, emphasisBox: false,
        unsung: "#ffffff", sung: "#20bfff", outlineColor: "#111111", triGrad: true, fontSize: 95, outline: 3
      }
    },
    {
      id: "derived_typewriter",
      name: "打字机",
      group: "剪映派生",
      desc: "激光刻字逐字扫出 + 逐字错峰，模拟键盘敲击节奏",
      patch: {
        effect: "fxLaserEtch", fxStrength: 62, enter: "none", enterMs: 0.25, sweep: "uniform",
        staggerMs: 55, charRandom: false, hitMs: 300, windowMs: 350,
        emphasisOn: false, emphasisWords: "", emphasisScale: 1.15, emphasisBox: false,
        unsung: "#e8e8e8", sung: "#ffffff", outlineColor: "#111111", outline: 2, triGrad: false
      }
    },
    {
      id: "derived_color_glitch",
      name: "彩色故障",
      group: "剪映派生",
      desc: "RGB 错位 + 随机逐字相位，短促数字故障感",
      patch: {
        effect: "fxColorGlitch", fxStrength: 66, enter: "fade", enterMs: 0.22,
        staggerMs: 16, charRandom: true, hitMs: 420, windowMs: 360,
        emphasisOn: false, emphasisWords: "", emphasisScale: 1.15, emphasisBox: false,
        unsung: "#dff9ff", sung: "#45e5ff", outlineColor: "#101018", triGrad: false
      }
    },
    {
      id: "derived_neon_sign",
      name: "霓虹灯牌",
      group: "剪映派生",
      desc: "港风双管霓虹灯牌 + 重点词换色，示例重点词：今夜 / 霓虹",
      patch: {
        effect: "club_hk_neon", fxStrength: 62, enter: "fade", enterMs: 0.32,
        staggerMs: 20, charRandom: false, hitMs: 420, windowMs: 380,
        emphasisOn: true, emphasisWords: "今夜,霓虹", emphasisColor: "#ff4fd8", emphasisScale: 1.12, emphasisBox: false,
        triGrad: false
      }
    },
    {
      id: "derived_neon_marquee",
      name: "霓虹跑马",
      group: "剪映派生",
      desc: "跑马灯边框 + 随机错峰，适合快歌副歌",
      patch: {
        effect: "fxNeonMarquee", fxStrength: 60, enter: "fade", enterMs: 0.28,
        staggerMs: 16, charRandom: true, hitMs: 420, windowMs: 380,
        emphasisOn: false, emphasisWords: "", emphasisScale: 1.15, emphasisBox: false,
        unsung: "#e8fff8", sung: "#ff4ad8", outlineColor: "#100a1a", triGrad: false
      }
    },
    {
      id: "derived_multiline_title",
      name: "多行标题组",
      group: "剪映派生",
      desc: "满屏运镜大字 + 逐字错峰 + 重点词，示例重点词：今夜 / 舞台",
      patch: {
        effect: "club_fs_kinetic_cam", fxStrength: 62, fontSize: 84, enter: "zoom", enterMs: 0.34,
        staggerMs: 24, charRandom: false, hitMs: 400, windowMs: 350,
        emphasisOn: true, emphasisWords: "今夜,舞台", emphasisColor: "#ffe24a", emphasisScale: 1.18, emphasisBox: false,
        triGrad: false
      }
    },
    {
      id: "derived_gold_rain",
      name: "金粉飘落",
      group: "剪映派生",
      desc: "火焰字雨改为金粉配色，落定后拖出金粉余烬",
      patch: {
        effect: "fxFireRain", fxStrength: 56, enter: "fade", enterMs: 0.3,
        staggerMs: 24, charRandom: false, hitMs: 420, windowMs: 360,
        emphasisOn: false, emphasisWords: "", emphasisScale: 1.15, emphasisBox: false,
        unsung: "#fff6df", sung: "#ffcf5a", outlineColor: "#3a2208", outline: 2, triGrad: false
      }
    },
    {
      id: "derived_ink_wash",
      name: "水墨晕开",
      group: "剪映派生",
      desc: "水墨炸开 + 楷体 + 跟随扫色，墨浪晕开后逐字显形",
      patch: {
        effect: "fxInkBurst", fxStrength: 60, enter: "fade", enterMs: 0.34, sweep: "follow",
        staggerMs: 28, charRandom: false, hitMs: 400, windowMs: 380,
        emphasisOn: false, emphasisWords: "", emphasisScale: 1.15, emphasisBox: false,
        font: "KaiTi", unsung: "#e9e4d8", sung: "#ffffff", outlineColor: "#111111", outline: 2, triGrad: false
      }
    },
    {
      id: "derived_star_twinkle",
      name: "星光闪闪",
      group: "剪映派生",
      desc: "星爆弹幕 700ms 飞入 + 随机错峰 + 定帧星光闪烁",
      patch: {
        effect: "fxStarBarrage", fxStrength: 58, enter: "fade", enterMs: 0.3,
        staggerMs: 22, charRandom: true, hitMs: 380, windowMs: 360,
        emphasisOn: false, emphasisWords: "", emphasisScale: 1.15, emphasisBox: false,
        unsung: "#fff8e8", sung: "#ffd86b", outlineColor: "#20140a", triGrad: false
      }
    },
    {
      id: "derived_thunder_strike",
      name: "雷暴闪字",
      group: "剪映派生",
      desc: "电光 II 多道闪电 + 高频频闪 + 落定抖动",
      patch: {
        effect: "fxThunderFlash", fxStrength: 66, enter: "fade", enterMs: 0.24,
        staggerMs: 12, charRandom: false, hitMs: 300, windowMs: 260,
        emphasisOn: false, emphasisWords: "", emphasisScale: 1.15, emphasisBox: false,
        unsung: "#ffffff", sung: "#b0c4ff", outlineColor: "#0d1020", triGrad: false
      }
    },
    {
      id: "derived_tornado_pillar",
      name: "龙卷字柱",
      group: "剪映派生",
      desc: "金龙盘柱 700ms + 逐字旋转上升 + 气旋光带",
      patch: {
        effect: "fxTornadoColumn", fxStrength: 56, enter: "fade", enterMs: 0.3,
        staggerMs: 26, charRandom: true, hitMs: 420, windowMs: 360,
        emphasisOn: false, emphasisWords: "", emphasisScale: 1.15, emphasisBox: false,
        triGrad: false
      }
    }
  ];

  function list() {
    return LIST.map(function(item) {
      return { id: item.id, name: item.name, group: item.group, desc: item.desc, patch: Object.assign({}, item.patch) };
    });
  }
  function find(id) {
    const item = LIST.find(function(x) { return x.id === id; });
    return item ? { id: item.id, name: item.name, group: item.group, desc: item.desc, patch: Object.assign({}, item.patch) } : null;
  }

  return { version: "2026-12-26", list: list, find: find };
});
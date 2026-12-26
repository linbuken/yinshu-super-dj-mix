(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StageStyle = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ---------- 默认设置 ---------- */

  const DEFAULTS = {
    fontSize: 5.2,          // vw
    fontLatin: 'Anton',
    fontCjk: 'Smiley Sans',
    sungColor: '#ffffff',   // 已唱
    unsungColor: '#5b6472', // 未唱
    strokeColor: '#000000',
    strokeWidth: 0,         // px（0 = 关闭）
    glowColor: '#34d399',
    glowSize: 18,           // px（0 = 关闭）
    letterSpacing: 0.02,    // em
    enter: 'fade-up',
    exit: 'fade-out',
    variant: 'off',         // off | s2t | t2s
    holdTail: true,         // 句末是否保留尾字（false = 句间淡出）
    countdown: true,        // KTV 四点倒数
    staggerMs: 0,           // 逐字入场错峰（ms/字，0 = 整行）
    charRandom: false,      // 逐字错峰使用稳定随机相位
    hitMs: 380,             // 特效节拍 hit 衰减（ms）
    windowMs: 350,          // 故障/闪字等短窗口（ms）
    emphasis: {             // 静态关键词强调（不依赖逐字时间轴）
      enabled: false,
      words: '',
      color: '#ffe24a',
      scale: 1.15,
      box: false
    },
    shadow: {
      enabled: false,
      color: '#000000',
      blur: 14,
      x: 0,
      y: 5,
      opacity: 55
    },
    gradient: {
      enabled: false,
      c0: '#34d399',
      c1: '#67e8f9',
      c2: '#a78bfa',
      sweep: 'follow'
    },
    fadeInMs: 450,
    fadeOutMs: 450,
    tailHoldMs: 350,
    offsetX: 0,             // %（相对画面宽度）
    offsetY: 0,             // %（相对画面高度）
    prevOffsetY: 0,          // 上句单独上下偏移（%）
    nextOffsetY: 0,          // 下句单独上下偏移（%）
    background: {
      enabled: false,
      items: [],            // [{ materialId, title, kind }]
      seconds: 6,
      dim: 0,
      fit: 'cover',
      playMode: 'seq'
    },
    titleCard: {
      enabled: false,
      title: '',
      artist: '',
      creator: '',
      start: 3,
      end: 8,
      template: 'classic',
      accent: '#38f3ff',
      base: '#ffffff',
      outline: '#101010',
      outlineWidth: 3,
      shadow: true,
      fadeIn: 0.3,
      fadeOut: 0.3
    },
    portrait: {
      enabled: false,
      caption: 'standard',
      safe: true,
      green: false
    },
    hideLyrics: false,
    blackout: false,
    layout: 'standard',     // 8 套歌词版式
    template: '',           // 俱乐部模板 / 歌词特效 id
    intensity: 0.8,         // 动画强度 0–1
    ticker: {
      enabled: false,
      text: '',
      speed: 90,
      fontSize: 24,
      opacity: 82,
      showWelcome: true,
      welcomeText: '',
      showCurrent: true,
      showNext: true,
      showContact: true,
      contactText: '',
      blockWords: ''
    },
    qr: {
      enabled: false,
      title: '扫码加好友点歌',
      sub: '微信扫一扫 · 随时点歌互动',
      imageId: '',
      size: 16,
      x: 89,
      y: 50,
      opacity: 96
    },
    logo: {
      enabled: false,
      imageId: '',
      kind: 'image',
      size: 12,
      x: 84,
      y: 9,
      opacity: 96
    }
  };

  /* ---------- 8 套版式 ---------- */

  const LAYOUTS = [
    { id: 'standard', name: '标准双行', desc: '上下句 + 居中主句' },
    { id: 'lower', name: '底部大字', desc: '贴底大字 · 适合横屏 KTV' },
    { id: 'solo', name: '单行聚焦', desc: '只显示当前句 · 最大可读性' },
    { id: 'spotlight', name: '聚光舞台', desc: '中心压暗 · 光区聚焦主句' },
    { id: 'vertical', name: '竖排双列', desc: '汉字竖排 · 从右到左' },
    { id: 'split', name: '左对齐字卡', desc: '左侧竖线 · 主句左对齐' },
    { id: 'poster', name: '海报冲击', desc: '超大主句 · 斜切色带' },
    { id: 'minimal', name: '极简留白', desc: '小字号贴底 · 弱化邻句' }
  ];
  const LAYOUT_IDS = new Set(LAYOUTS.map(x => x.id));

  /* ---------- 源项目模板库 ---------- */
  // 源项目 live-templates.js：20 套俱乐部大模板 + 20 套歌词特效
  const CLUB_TEMPLATES = [
    ['club_fs_aurora_wall', '满屏流动词墙', '流动极光 · 满屏五句瀑布', 'Alibaba PuHuiTi 3 Black', '剪映满屏', 'standard', '#d6e4ff', '#67f5ff', 'fade-up', 'fade-out', .9],
    ['club_fs_vinyl_stage', '全屏黑胶唱片', '巨幕黑胶 · 频谱环 + 滚动词', 'Alibaba PuHuiTi 3 Black', '剪映满屏', 'spotlight', '#e6dcd5', '#ff8c5a', 'zoom-in', 'zoom-out-soft', .8],
    ['club_fs_kinetic_cam', '运镜冲击大字', '推拉倾镜 · 巨字水印爆燃', 'SimHei', '剪映满屏', 'poster', '#ffffff', '#d9ff3b', 'tilt', 'zoom-in-out', 1],
    ['club_fs_ripple_flow', '双色水波流光', '丝绸水波 · 错落拆分星芒', 'Alibaba PuHuiTi 3 Black', '剪映满屏', 'standard', '#e0f2fe', '#f472ff', 'breathe', 'fade-out', .75],
    ['club_fs_guochao_scroll', '国潮水墨满屏', '流云远山 · 多列竖排金墨', 'KaiTi', '剪映满屏', 'vertical', '#e8dcc4', '#f5c451', 'swing', 'swing-out', .8],
    ['club_fs_cyber_matrix', '赛博霓虹全屏', '透视网格 · 上下频谱电音场', 'Alibaba PuHuiTi 3 Black', '剪映满屏', 'split', '#d8f8ff', '#00f5ff', 'wipe', 'wipe-out', .9],
    ['club_fs_hk_neon_street', '港风霓虹满屏', '复古灯牌 · 王家卫电影霓虹', 'Microsoft YaHei', '剪映满屏', 'lower', '#fff1f5', '#ff3366', 'neon-pop', 'fade-out', .85],
    ['club_fs_pop_stickers', '潮牌气泡卡点', '逐词贴纸 · 弹跳色块满屏', 'SimHei', '剪映满屏', 'poster', '#ffffff', '#fde047', 'bounce-in', 'pop-out', 1],
    ['club_fs_cinema_widescreen', '电影剧照宽屏', '丁达尔光 · 2.39:1 宽银幕', 'SimSun', '剪映满屏', 'minimal', '#e7dec8', '#f3cb73', 'fade', 'fade-out', .6],
    ['club_fs_starry_dream', '浪漫星河情书', '流星银河 · 樱粉流光星芒', 'SimSun', '剪映满屏', 'solo', '#ffe8f4', '#ff7ac6', 'breathe', 'blur-out', .7],
    ['club_cyber_spectrum', '赛博霓虹频谱', '双色频谱 · 电音扫字', 'Alibaba PuHuiTi 3 Black', '电音爆款', 'split', '#d6f7ff', '#00f5ff', 'wipe', 'slide-out-right', .9],
    ['club_gold_3d', '3D 鎏金舞台', '立体鎏金 · 流光金粉', 'Alibaba PuHuiTi 3 Black', '夜店奢华', 'poster', '#f6e7c1', '#f7c954', 'zoom-in', 'zoom-out-soft', .9],
    ['club_jianying_impact', '剪映爆款冲击大字', '弹跳色块 · 逐词强调', 'SimHei', '剪映同款', 'poster', '#ffffff', '#d9ff3b', 'bounce-in', 'drop-out', 1],
    ['club_guochao_ink', '国潮竖排金墨', '竖排金墨 · 朱红印章', 'KaiTi', '国潮氛围', 'vertical', '#f5edda', '#f3c65f', 'swing', 'fade-out', .8],
    ['club_hk_neon', '港风复古霓虹灯牌', '双管霓虹 · 呼吸灯牌', 'Microsoft YaHei', '复古港风', 'lower', '#ffe8f5', '#ff2e93', 'neon-pop', 'fade-out', .85],
    ['club_aurora_glass', '极光毛玻璃歌词卡', '极光流边 · 透视字卡', 'Alibaba PuHuiTi 3 Black', '高级质感', 'split', '#edf4ff', '#4ff2ff', 'blur-in', 'blur-out', .75],
    ['club_flame_drop', '烈焰燃爆卡点', '烈焰渐变 · 飞溅火星', 'SimHei', '高燃蹦迪', 'poster', '#fff0d8', '#ff6b1a', 'fade-down', 'drop-out', .95],
    ['club_laser_glitch', '电音激光故障风', '扫射激光 · 色差故障', 'Alibaba PuHuiTi 3 Black', '蹦迪电音', 'poster', '#f2f8ff', '#38f3ff', 'flip-in', 'flip-out', .95],
    ['club_ktv_spark', 'KTV 炫彩星火扫字', '炫彩扫字 · 星火跟随', 'Alibaba PuHuiTi 3 Black', 'K歌必选', 'lower', '#ffffff', '#ffe44d', 'wipe', 'fade-out', .9],
    ['club_cinema_epic', '电影史诗宽屏', '香槟金字 · 宽屏光晕', 'SimSun', '抒情大气', 'minimal', '#efe4cc', '#e8c474', 'fade', 'fade-out', .6],
    ['club_lock_screen', '锁屏歌词', '手机锁屏 · 时间通知 · 歌词逐条弹出', 'Alibaba PuHuiTi 3 Black', '场景歌词卡', 'split', '#f8fbff', '#67e8f9', 'fade-up', 'fade-out', .7],
    ['club_now_playing', '正在播放', '专辑卡 · 进度条 · 环境光歌词', 'Alibaba PuHuiTi 3 Black', '场景歌词卡', 'split', '#f5f3ff', '#a78bfa', 'fade', 'fade-out', .7]
  ].map(([id, name, desc, font, tag, layout, base, fill, enter, exit, intensity]) => ({
    id, name, desc, font, tag, layout, base, fill, enter, exit, intensity, group: '俱乐部模板', kind: 'club'
  }));

  const LYRIC_EFFECTS = [
    ['fxPulse', '电音脉冲', '句初砰跳 · 脉冲楔', 'Alibaba PuHuiTi 3 Black', '歌词特效', 'poster', '#ffffff', '#ff2d6a', 'bounce-in', 'pop-out', 1],
    ['fxNeonMarquee', '霓虹跑马', '沿边光带跑（光带跑，非字跑）', 'Alibaba PuHuiTi 3 Black', '歌词特效', 'lower', '#e8fff8', '#ff4ad8', 'wipe', 'wipe-out', .95],
    ['fxGlassShatter', '玻璃碎裂', '字砸屏 · 碎面外崩', 'Alibaba PuHuiTi 3 Black', '歌词特效', 'poster', '#f7fbff', '#7cd9ef', 'zoom-in', 'pop-out', 1],
    ['fxParticleAssemble', '粒子拼装', '光点聚拢 · 虚到实', 'Alibaba PuHuiTi 3 Black', '歌词特效', 'solo', '#ffffff', '#c4b0ff', 'blur-in', 'blur-out', .9],
    ['fxColorGlitch', '彩色故障', 'RGB 错位 0.35s 归位', 'Alibaba PuHuiTi 3 Black', '歌词特效', 'poster', '#f2f8ff', '#45e5ff', 'flip-in', 'flip-out', 1],
    ['fxMercury', '液态水银', '金属流光狂扫 · 换句弹一下', 'Alibaba PuHuiTi 3 Black', '歌词特效·扩容', 'solo', '#e8eef5', '#9bdfff', 'zoom-in', 'zoom-out-soft', .95],
    ['fxMetroRun', '地铁跑字', '线路冲入 · 站点亮点', 'Alibaba PuHuiTi 3 Black', '歌词特效·扩容', 'split', '#ffffff', '#7cf5ff', 'slide-left', 'slide-out-left', .95],
    ['fxLaserEtch', '激光刻字', '细线扫刻 · 字随进度显', 'Alibaba PuHuiTi 3 Black', '歌词特效·扩容', 'split', '#f5ffff', '#63ffd2', 'wipe', 'fade-out', .9],
    ['fxBarSlam', '爆裂字幕条', '粗条砸入 · hit 抖动', 'SimHei', '歌词特效·扩容', 'poster', '#ffffff', '#ff7a3d', 'zoom-in', 'drop-out', 1],
    ['fxSupernova', '超新星', '中心爆开 · 光环外扩', 'Alibaba PuHuiTi 3 Black', '歌词特效·扩容', 'spotlight', '#ffffff', '#ffb020', 'zoom-out', 'zoom-in-out', 1],
    ['fxLaserSlash', '镭射刀光', '斜切刀光 · 短促合拢', 'Alibaba PuHuiTi 3 Black', '歌词特效·扩容', 'poster', '#ffffff', '#55ffd4', 'slide-left', 'slide-out-right', 1],
    ['fxMirrorBounce', '镜面反弹', '镜像对撞 · 外弹淡出', 'Alibaba PuHuiTi 3 Black', '歌词特效·扩容', 'solo', '#f5f0ff', '#b5bbff', 'bounce-in', 'pop-out', .95],
    ['fxHeatWave', '热浪扭曲', '热浪曲线 · 字轻呼吸', 'Alibaba PuHuiTi 3 Black', '歌词特效·扩容', 'standard', '#ffede0', '#ff9b6a', 'breathe', 'fade-out', .8],
    ['fxSpotFollow', '聚光追光', '中心亮区 · 四周压暗', 'Alibaba PuHuiTi 3 Black', '歌词特效·扩容', 'spotlight', '#fff4d6', '#ffe24a', 'fade', 'fade-out', .8],
    ['fxHoloFloat', '全息悬浮', '扫描线 · 半透明浮动', 'Alibaba PuHuiTi 3 Black', '歌词特效·扩容', 'solo', '#b8fff5', '#76ffe2', 'fade-up', 'slide-out-up', .8],
    ['fxFireRain', '火焰字雨', '上方落定 · 火星下落', 'SimHei', '歌词特效·扩容', 'poster', '#ffe7c2', '#ff5a1f', 'fade-down', 'drop-out', 1],
    ['fxInkBurst', '水墨炸开', '墨斑外扩 · 由虚到实', 'KaiTi', '歌词特效·扩容', 'poster', '#f3efe6', '#da4058', 'zoom-out', 'blur-out', .9],
    ['fxStarBarrage', '星爆弹幕', '四向飞入 · 聚成主句', 'Alibaba PuHuiTi 3 Black', '歌词特效·扩容', 'solo', '#fff8e7', '#ff7655', 'zoom-in', 'pop-out', 1],
    ['fxThunderFlash', '雷暴闪字', '单次闪光 · 下落 hit', 'SimHei', '歌词特效·扩容', 'poster', '#ffffff', '#b0c4ff', 'flip-in', 'flip-out', 1],
    ['fxTornadoColumn', '龙卷字柱', '旋转上升 · 展开横排', 'SimSun', '歌词特效·扩容', 'vertical', '#fff8e7', '#e9c77f', 'swing', 'swing-out', .9],
    ['fxWordScaleColor', '词级缩放变色', '当前词放大 · 变色 · 其余词退后', 'Alibaba PuHuiTi 3 Black', '词级特效', 'standard', '#dbeafe', '#fbbf24', 'fade', 'fade-out', .8],
    ['fxHighlightBox', '高亮框', '色块跟随当前词 · 逐词高亮', 'Alibaba PuHuiTi 3 Black', '词级特效', 'poster', '#e9d5ff', '#a78bfa', 'fade', 'fade-out', .8]
  ].map(([id, name, desc, font, tag, layout, base, fill, enter, exit, intensity]) => ({
    id, name, desc, font, tag, layout, base, fill, enter, exit, intensity, group: '歌词特效', kind: 'fx'
  }));

  const TEMPLATES = [...CLUB_TEMPLATES, ...LYRIC_EFFECTS];
  const TEMPLATE_IDS = new Set(TEMPLATES.map(x => x.id));

  function applyTemplate(id) {
    const t = TEMPLATES.find(x => x.id === id);
    if (!t) return {};
    return {
      template: t.id,
      layout: t.layout,
      fontCjk: t.font,
      unsungColor: t.base,
      sungColor: t.fill,
      glowColor: t.fill,
      enter: t.enter,
      exit: t.exit,
      intensity: t.intensity
    };
  }

  const ENTER = [
    { id: 'none', label: '直接出现' },
    { id: 'fade', label: '柔和淡入' },
    { id: 'fade-up', label: '上升入场' },
    { id: 'fade-down', label: '下降入场' },
    { id: 'zoom-in', label: '放大入场' },
    { id: 'zoom-out', label: '收拢入场' },
    { id: 'slide-left', label: '从右滑入' },
    { id: 'slide-right', label: '从左滑入' },
    { id: 'blur-in', label: '虚化聚焦' },
    { id: 'flip-in', label: '翻入' },
    { id: 'neon-pop', label: '霓虹跳亮' },
    { id: 'bounce-in', label: '弹入' },
    { id: 'wipe', label: '横向展开' },
    { id: 'swing', label: '摇摆入场' },
    { id: 'tilt', label: '倾斜归正' },
    { id: 'breathe', label: '呼吸放大' },
    { id: 'chromatic-split', label: '经典 · 色差分离' },
    { id: 'glitch', label: '经典 · 故障抖动' },
    { id: 'cinematic-zoom', label: '经典 · 电影推近' },
    { id: 'ripple-waves', label: '经典 · 波纹起伏' },
    { id: 'vertopen', label: '经典 · 纵向展开' },
    { id: 'hblur', label: '经典 · 横向虚化' },
    { id: 'dissolve', label: '经典 · 溶解' },
    { id: 'pixelize', label: '经典 · 像素化' },
    { id: 'horzopen', label: '经典 · 横向展开' },
    { id: 'horzclose', label: '经典 · 横向收拢' },
    { id: 'vertclose', label: '经典 · 纵向收拢' },
    { id: 'circleopen', label: '经典 · 圆形展开' },
    { id: 'circleclose', label: '经典 · 圆形收拢' },
    { id: 'diagtl', label: '经典 · 左上斜切' },
    { id: 'diagtr', label: '经典 · 右上斜切' },
    { id: 'diagbl', label: '经典 · 左下斜切' },
    { id: 'diagbr', label: '经典 · 右下斜切' }
  ];

  const EXIT = [
    { id: 'none', label: '直接消失' },
    { id: 'fade-out', label: '柔和淡出' },
    { id: 'fade-up-out', label: '向上退场' },
    { id: 'fade-down-out', label: '向下退场' },
    { id: 'zoom-out-soft', label: '缩小退场' },
    { id: 'blur-out', label: '虚化退场' },
    { id: 'slide-out-up', label: '向上滑出' },
    { id: 'slide-out-down', label: '向下滑出' },
    { id: 'slide-out-left', label: '向左滑出' },
    { id: 'slide-out-right', label: '向右滑出' },
    { id: 'zoom-in-out', label: '放大退场' },
    { id: 'pop-out', label: '弹跳退场' },
    { id: 'flip-out', label: '翻出' },
    { id: 'wipe-out', label: '横向收拢' },
    { id: 'swing-out', label: '摇摆退场' },
    { id: 'drop-out', label: '坠落退场' },
    { id: 'chromatic-split', label: '经典 · 色差分离' },
    { id: 'glitch', label: '经典 · 故障抖动' },
    { id: 'cinematic-zoom', label: '经典 · 电影拉远' },
    { id: 'ripple-waves', label: '经典 · 波纹消散' },
    { id: 'vertclose', label: '经典 · 纵向收拢' },
    { id: 'hblur', label: '经典 · 横向虚化' },
    { id: 'dissolve', label: '经典 · 溶解' },
    { id: 'pixelize', label: '经典 · 像素化' },
    { id: 'horzclose', label: '经典 · 横向收拢' },
    { id: 'circleclose', label: '经典 · 圆形收拢' },
    { id: 'diagtl', label: '经典 · 左上斜切' },
    { id: 'diagtr', label: '经典 · 右上斜切' },
    { id: 'diagbl', label: '经典 · 左下斜切' },
    { id: 'diagbr', label: '经典 · 右下斜切' }
  ];

  const ENTER_IDS = new Set(ENTER.map(a => a.id));
  const EXIT_IDS = new Set(EXIT.map(a => a.id));

  /* ---------- 校验与规范化 ---------- */

  const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

  function sanitizeColor(value, fallback) {
    if (typeof value !== 'string') return fallback || null;
    const v = value.trim();
    return HEX.test(v) ? v : (fallback || null);
  }

  const num = (v, min, max, def) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, n));
  };

  /** 把任意来源的设置对象整理成安全值（越界裁剪、非法回落默认） */
  function normalizeSettings(input) {
    const s = input && typeof input === 'object' ? input : {};
    return {
      fontSize: num(s.fontSize, 2, 12, DEFAULTS.fontSize),
      fontLatin: typeof s.fontLatin === 'string' && s.fontLatin ? s.fontLatin : DEFAULTS.fontLatin,
      fontCjk: typeof s.fontCjk === 'string' && s.fontCjk ? s.fontCjk : DEFAULTS.fontCjk,
      sungColor: sanitizeColor(s.sungColor, DEFAULTS.sungColor),
      unsungColor: sanitizeColor(s.unsungColor, DEFAULTS.unsungColor),
      strokeColor: sanitizeColor(s.strokeColor, DEFAULTS.strokeColor),
      strokeWidth: num(s.strokeWidth, 0, 12, DEFAULTS.strokeWidth),
      glowColor: sanitizeColor(s.glowColor, DEFAULTS.glowColor),
      glowSize: num(s.glowSize, 0, 60, DEFAULTS.glowSize),
      letterSpacing: num(s.letterSpacing, -0.05, 0.4, DEFAULTS.letterSpacing),
      enter: ENTER_IDS.has(s.enter) ? s.enter : DEFAULTS.enter,
      exit: EXIT_IDS.has(s.exit) ? s.exit : DEFAULTS.exit,
      variant: ['off', 's2t', 't2s'].includes(s.variant) ? s.variant : DEFAULTS.variant,
      holdTail: s.holdTail !== false,
      countdown: s.countdown !== false,
      staggerMs: num(s.staggerMs, 0, 80, DEFAULTS.staggerMs),
      charRandom: s.charRandom === true,
      hitMs: num(s.hitMs, 100, 1000, DEFAULTS.hitMs),
      windowMs: num(s.windowMs, 100, 1000, DEFAULTS.windowMs),
      emphasis: normalizeEmphasis(s.emphasis),
      shadow: normalizeShadow(s.shadow),
      gradient: normalizeGradient(s.gradient),
      fadeInMs: num(s.fadeInMs, 100, 2000, DEFAULTS.fadeInMs),
      fadeOutMs: num(s.fadeOutMs, 100, 2000, DEFAULTS.fadeOutMs),
      tailHoldMs: num(s.tailHoldMs, 0, 3000, DEFAULTS.tailHoldMs),
      offsetX: num(s.offsetX, -30, 30, DEFAULTS.offsetX),
      offsetY: num(s.offsetY, -30, 30, DEFAULTS.offsetY),
      prevOffsetY: num(s.prevOffsetY, -20, 20, DEFAULTS.prevOffsetY),
      nextOffsetY: num(s.nextOffsetY, -20, 20, DEFAULTS.nextOffsetY),
      hideLyrics: s.hideLyrics === true,
      blackout: s.blackout === true,
      layout: LAYOUT_IDS.has(s.layout) ? s.layout : DEFAULTS.layout,
    position: ['top', 'middle', 'bottom'].includes(s.position) ? s.position : 'bottom',
      template: TEMPLATE_IDS.has(s.template) ? s.template : '',
      intensity: num(s.intensity, 0, 1, DEFAULTS.intensity),
      ticker: normalizeTicker(s.ticker),
      qr: normalizeQr(s.qr),
      logo: normalizeLogo(s.logo),
      background: normalizeBackground(s.background),
      titleCard: normalizeTitleCard(s.titleCard),
      portrait: normalizePortrait(s.portrait)
    };
  }

  function normalizeEmphasis(input) {
    const e = input && typeof input === 'object' ? input : {};
    const rawWords = typeof e.words === 'string' ? e.words : '';
    const seen = new Set();
    const words = rawWords.split(/[\s,，、;；|]+/).map(w => w.trim()).filter(w => {
      if (!w || seen.has(w)) return false;
      seen.add(w);
      return true;
    }).slice(0, 12).map(w => w.slice(0, 20));
    return {
      enabled: e.enabled === true,
      words: words.join(','),
      color: sanitizeColor(e.color, DEFAULTS.emphasis.color),
      scale: num(e.scale, 1, 1.6, DEFAULTS.emphasis.scale),
      box: e.box === true
    };
  }

  function normalizeShadow(input) {
    const s = input && typeof input === 'object' ? input : {};
    return {
      enabled: s.enabled === true,
      color: sanitizeColor(s.color, DEFAULTS.shadow.color),
      blur: num(s.blur, 0, 60, DEFAULTS.shadow.blur),
      x: num(s.x, -20, 20, DEFAULTS.shadow.x),
      y: num(s.y, -20, 20, DEFAULTS.shadow.y),
      opacity: num(s.opacity, 0, 100, DEFAULTS.shadow.opacity)
    };
  }

  function normalizeGradient(input) {
    const g = input && typeof input === 'object' ? input : {};
    return {
      enabled: g.enabled === true,
      c0: sanitizeColor(g.c0, DEFAULTS.gradient.c0),
      c1: sanitizeColor(g.c1, DEFAULTS.gradient.c1),
      c2: sanitizeColor(g.c2, DEFAULTS.gradient.c2),
      sweep: g.sweep === 'even' ? 'even' : DEFAULTS.gradient.sweep
    };
  }

  function normalizeBackground(input) {
    const b = input && typeof input === 'object' ? input : {};
    const items = Array.isArray(b.items) ? b.items.slice(0, 20).map(item => {
      if (!item || typeof item !== 'object') return null;
      const materialId = String(item.materialId || '').trim().slice(0, 60);
      if (!/^[a-z0-9-]+$/i.test(materialId)) return null;
      return {
        materialId,
        title: String(item.title || '背景素材').trim().slice(0, 60),
        kind: item.kind === 'video' ? 'video' : 'image'
      };
    }).filter(Boolean) : [];
    return {
      enabled: b.enabled === true && items.length > 0,
      items,
      seconds: num(b.seconds, 1, 60, DEFAULTS.background.seconds),
      dim: num(b.dim, 0, 90, DEFAULTS.background.dim),
      fit: b.fit === 'contain' ? 'contain' : 'cover',
      playMode: ['seq', 'random', 'single', 'music'].includes(b.playMode) ? b.playMode : 'seq',
      activeIndex: Math.max(0, Math.min(Math.max(0, items.length - 1), Number(b.activeIndex) || 0))
    };
  }

  function normalizeTitleCard(input) {
    const c = input && typeof input === 'object' ? input : {};
    const text = v => String(v || '').trim().slice(0, 100);
    const start = num(c.start, 0, 36000, DEFAULTS.titleCard.start);
    let end = num(c.end, 0, 36000, DEFAULTS.titleCard.end);
    if (end <= start) end = Math.min(36000, start + 5);
    return {
      enabled: c.enabled === true,
      title: text(c.title),
      artist: text(c.artist),
      creator: text(c.creator),
      start,
      end,
      template: ['classic', 'neon', 'minimal', 'gold'].includes(c.template) ? c.template : 'classic',
      accent: sanitizeColor(c.accent, '#38f3ff'),
      base: sanitizeColor(c.base, DEFAULTS.titleCard.base),
      outline: sanitizeColor(c.outline, DEFAULTS.titleCard.outline),
      outlineWidth: num(c.outlineWidth, 0, 12, DEFAULTS.titleCard.outlineWidth),
      shadow: c.shadow !== false,
      fadeIn: num(c.fadeIn, 0, 2, DEFAULTS.titleCard.fadeIn),
      fadeOut: num(c.fadeOut, 0, 2, DEFAULTS.titleCard.fadeOut)
    };
  }

  function normalizePortrait(input) {
    const p = input && typeof input === 'object' ? input : {};
    return {
      enabled: p.enabled === true,
      caption: ['standard', 'lower', 'solo', 'poster'].includes(p.caption) ? p.caption : 'standard',
      safe: p.safe !== false,
      green: p.green === true
    };
  }

  function normalizeTicker(input) {
    const t = input && typeof input === 'object' ? input : {};
    const legacy = typeof t.text === 'string' ? t.text.trim().slice(0, 160) : '';
    const welcomeText = typeof t.welcomeText === 'string'
      ? t.welcomeText.trim().slice(0, 100)
      : legacy;
    return {
      enabled: t.enabled === true,
      text: welcomeText,
      speed: num(t.speed, 40, 160, DEFAULTS.ticker.speed),
      fontSize: num(t.fontSize, 24, 48, DEFAULTS.ticker.fontSize),
      opacity: num(t.opacity, 40, 100, DEFAULTS.ticker.opacity),
      showWelcome: t.showWelcome !== false,
      welcomeText,
      showCurrent: t.showCurrent !== false,
      showNext: t.showNext !== false,
      showContact: t.showContact !== false,
      contactText: typeof t.contactText === 'string' ? t.contactText.trim().slice(0, 120) : '',
      blockWords: typeof t.blockWords === 'string' ? t.blockWords.trim().slice(0, 300) : ''
    };
  }

  function normalizeQr(input) {
    const q = input && typeof input === 'object' ? input : {};
    return {
      enabled: q.enabled === true,
      title: typeof q.title === 'string' ? q.title.trim().slice(0, 24) : DEFAULTS.qr.title,
      sub: typeof q.sub === 'string' ? q.sub.trim().slice(0, 40) : DEFAULTS.qr.sub,
      imageId: typeof q.imageId === 'string' ? q.imageId.slice(0, 60) : '',
      size: num(q.size, 11, 24, DEFAULTS.qr.size),
      x: num(q.x, 6, 94, DEFAULTS.qr.x),
      y: num(q.y, 10, 90, DEFAULTS.qr.y),
      opacity: num(q.opacity, 65, 100, DEFAULTS.qr.opacity)
    };
  }

  function normalizeLogo(input) {
    const l = input && typeof input === 'object' ? input : {};
    return {
      enabled: l.enabled === true,
      imageId: typeof l.imageId === 'string' ? l.imageId.slice(0, 60) : '',
      kind: l.kind === 'video' ? 'video' : 'image',
      size: num(l.size, 5, 30, DEFAULTS.logo.size),
      x: num(l.x, 4, 96, DEFAULTS.logo.x),
      y: num(l.y, 4, 96, DEFAULTS.logo.y),
      opacity: num(l.opacity, 30, 100, DEFAULTS.logo.opacity),
      anim: num(l.anim, 0, 100, 50)
    };
  }

  /* ---------- 样式变量 ---------- */

  /** 生成要写入 :root 的 CSS 自定义属性 */
  function styleVars(s) {
    const settings = normalizeSettings(s);
    const vars = {
      '--font-size': settings.fontSize + 'vw',
      '--font-latin': '"' + settings.fontLatin + '"',
      '--font-cjk': '"' + settings.fontCjk + '"',
      '--sung': settings.sungColor,
      '--unsung': settings.unsungColor,
      '--stroke-color': settings.strokeColor,
      '--stroke-w': settings.strokeWidth + 'px',
      '--glow': settings.glowSize > 0
        ? `0 0 ${Math.round(settings.glowSize * 0.6)}px ${settings.glowColor}, 0 0 ${settings.glowSize}px ${settings.glowColor}`
        : 'none',
      '--ls': settings.letterSpacing + 'em'
    };
    return vars;
  }

  function applyVars(target, s) {
    if (!target || !target.style || !target.style.setProperty) return {};
    const vars = styleVars(s);
    for (const k of Object.keys(vars)) target.style.setProperty(k, vars[k]);
    return vars;
  }

  /* ---------- 简繁转换 ---------- */

  /** 用映射表生成转换函数；map 为 { 原字: 目标字 } */
  function makeConverter(map) {
    if (!map || typeof map !== 'object') return text => String(text == null ? '' : text);
    return function convert(text) {
      const str = String(text == null ? '' : text);
      let out = '';
      for (const ch of str) out += map[ch] || ch;
      return out;
    };
  }

  /** 同一批文本只转换一次的轻量缓存 */
  function createConverter(map) {
    const fn = makeConverter(map);
    const cache = new Map();
    return function (text) {
      const key = String(text == null ? '' : text);
      const hit = cache.get(key);
      if (hit !== undefined) return hit;
      const out = fn(key);
      if (cache.size > 4000) cache.clear();
      cache.set(key, out);
      return out;
    };
  }

  return {
    DEFAULTS, LAYOUTS, LAYOUT_IDS, ENTER, EXIT, ENTER_IDS, EXIT_IDS,
    CLUB_TEMPLATES, LYRIC_EFFECTS, TEMPLATES, TEMPLATE_IDS, applyTemplate,
    sanitizeColor, normalizeTicker, normalizeSettings, styleVars, applyVars,
    makeConverter, createConverter
  };
});

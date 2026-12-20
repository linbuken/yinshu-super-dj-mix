/* 泛娱词动 3.2.1 直播模式 304 绘制引擎（提取自源 live-stream-mode304.js） */
(function(global){
'use strict';
  var DEFAULTS = {
    enabled: false,
    effect: 'dual_stack',       // dual_stack | starlight | qingxu | fuguang
    bgMode: 'material',         // material | green_916 | green_full | black_916
    showGuide: true,
    demoPreview: false,
    boxX: 50,                   // 12 ~ 88 (%)
    boxY: 16,                   // 6 ~ 90 (%) 默认屏幕顶部偏上，正中
    boxWidth: 28,               // 16 ~ 86 (%) 默认 28% 刚好稳居 9:16 竖屏区（31.67%）内
    fontScale: 100,             // 50 ~ 185 (%)
    starlightSplit: true,       // 细碎星光：还原剪映交替大字夹橙金小字节奏
    fuguangQuotes: true         // 浮光映白：还原剪映首尾精致引号
  };

  var EFFECTS = [
    {
      id: 'dual_stack',
      name: '上下接力 · 纯净双排',
      tag: '最清晰',
      desc: '上排大字当前句 + 下排小字下一句，唱完顺滑上顶不变色'
    },
    {
      id: 'starlight',
      name: '细碎星光',
      tag: '剪映同款',
      desc: '复古修长明体 + 暖橙金电影辉光 + 细碎微光交替大字'
    },
    {
      id: 'qingxu',
      name: '清叙',
      tag: '剪映同款',
      desc: '清透月光白宋体，逐字雾化聚焦浮现，柔和雾散退场'
    },
    {
      id: 'fuguang',
      name: '浮光映白',
      tag: '剪映同款',
      desc: '电影奶油暖黄引号字幕，进场柔和竖向浮光扫白'
    }
  ];

  var DEMO_LINES = [
    { start: 0.0, end: 3.2, text: '深深的这段情让我至今难忘记' },
    { start: 3.2, end: 6.4, text: '每个梦都相连' },
    { start: 6.4, end: 9.6, text: '月光下我轻吟着爱的诗篇' },
    { start: 9.6, end: 12.8, text: '夜色温柔如水' },
    { start: 12.8, end: 16.0, text: '跟着今晚的节奏一起摇摆' }
  ];
  var DEMO_CYCLE_SEC = 16.0;


  function clampNum(v, min, max, fallback) {
    var n = Number(v);
    if (!isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  }

  function sanitizeState(raw) {
    var s = raw && typeof raw === 'object' ? raw : {};
    var eff = s.effect;
    if (eff !== 'dual_stack' && eff !== 'starlight' && eff !== 'qingxu' && eff !== 'fuguang') eff = DEFAULTS.effect;
    var bg = s.bgMode;
    if (bg !== 'material' && bg !== 'green_916' && bg !== 'green_full' && bg !== 'black_916') bg = DEFAULTS.bgMode;
    return {
      enabled: s.enabled === true,
      effect: eff,
      bgMode: bg,
      showGuide: s.showGuide !== false,
      demoPreview: s.demoPreview === true,
      boxX: clampNum(s.boxX, 12, 88, DEFAULTS.boxX),
      boxY: clampNum(s.boxY, 6, 90, DEFAULTS.boxY),
      boxWidth: clampNum(s.boxWidth, 16, 86, DEFAULTS.boxWidth),
      fontScale: clampNum(s.fontScale, 50, 185, DEFAULTS.fontScale),
      starlightSplit: s.starlightSplit !== false,
      fuguangQuotes: s.fuguangQuotes !== false
    };
  }


  var state = sanitizeState(DEFAULTS);
  var fixedDemoTime = null;
  var offscreenCanvas = null;
  var offscreenCtx = null;

  // ========== 1. 通用绘制数学与安全框智能折行 ==========
  function clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  }

  function easeOutCubic(t) {
    var x = 1 - clamp01(t);
    return 1 - x * x * x;
  }

  function easeInOutQuad(t) {
    var x = clamp01(t);
    return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
  }

  function hashSeed(str) {
    var h = 2166136261;
    var s = String(str || '');
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul ? Math.imul(h, 16777619) : ((h * 16777619) | 0);
    }
    return (h >>> 0) || 1337;
  }

  function pseudoRand(seed, n) {
    var x = Math.sin(seed * 0.0013 + n * 12.9898) * 43758.5453;
    return x - Math.floor(x);
  }

  function splitBalancedLines(ctx, text) {
    // 老板拍板：直播模式每句歌词始终保持单排显示，绝不折叠成两行，也不自动缩小字号
    var clean = String(text || '').replace(/\s+/g, ' ').trim();
    return clean ? [clean] : [];
  }

  function measureTrackedWidth(ctx, str, tracking) {
    var chars = Array.from(str);
    if (!tracking || chars.length <= 1) return ctx.measureText(str).width;
    var w = 0;
    for (var i = 0; i < chars.length; i++) {
      w += ctx.measureText(chars[i]).width;
      if (i < chars.length - 1) w += tracking;
    }
    return w;
  }

  function fillTrackedText(ctx, str, centerX, y, tracking) {
    if (!tracking) {
      ctx.fillText(str, centerX, y);
      return;
    }
    var chars = Array.from(str);
    var total = measureTrackedWidth(ctx, str, tracking);
    var x = centerX - total / 2;
    var prevAlign = ctx.textAlign;
    ctx.textAlign = 'left';
    for (var i = 0; i < chars.length; i++) {
      ctx.fillText(chars[i], x, y);
      x += ctx.measureText(chars[i]).width + tracking;
    }
    ctx.textAlign = prevAlign;
  }

  function getActiveLineIndex(lines, time) {
    if (!Array.isArray(lines) || !lines.length) return { idx: -1, prevIdx: -1, nextIdx: -1 };
    // 先按开始时间定位当前句：只要时间已经到达下一句（或提前 0.08s 接唱），就立刻切给下一句，绝不与上一句粘连重叠
    var chosen = -1;
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i];
      if (!l) continue;
      var nextL = i + 1 < lines.length ? lines[i + 1] : null;
      var effectiveEnd = l.end;
      if (nextL && isFinite(nextL.start)) {
        effectiveEnd = Math.min(effectiveEnd, nextL.start - 0.04);
      }
      if (time >= l.start - 0.06 && time <= effectiveEnd) {
        chosen = i;
      }
    }
    if (chosen >= 0) {
      return {
        idx: chosen,
        prevIdx: chosen > 0 ? chosen - 1 : -1,
        nextIdx: chosen + 1 < lines.length ? chosen + 1 : -1
      };
    }
    // 句间短停顿（<= 0.45s）保持刚唱完那句不闪黑；长间奏时干净空场，等新句真正唱起再出现
    for (var j = 0; j < lines.length; j++) {
      var ln = lines[j];
      if (!ln) continue;
      if (time < ln.start) {
        if (j > 0 && time - lines[j - 1].end <= 0.45) {
          return { idx: j - 1, prevIdx: j - 2 >= 0 ? j - 2 : -1, nextIdx: j };
        }
        return { idx: -1, prevIdx: j > 0 ? j - 1 : -1, nextIdx: j };
      }
    }
    var last = lines.length - 1;
    if (time - lines[last].end <= 0.45) {
      return { idx: last, prevIdx: last > 0 ? last - 1 : -1, nextIdx: -1 };
    }
    return { idx: -1, prevIdx: last, nextIdx: -1 };
  }

  // ========== 2. 四款直播歌词动效核心渲染器 ==========

  /**
   * 动效 1：上下接力 · 纯净双排（老板指定款）
   * 始终仅显示最多 2 排（上排 1 行大字 + 下排 1 行小字），绝不叠字、绝无残影、不变色不扫字，切句时下排干脆上顶变大。
   */
  function drawDualStack(ctx, lines, time, box, fontScale) {
    var pos = getActiveLineIndex(lines, time);
    var cur = pos.idx >= 0 ? lines[pos.idx] : null;
    if (!cur) return [];
    var next = pos.nextIdx >= 0 ? lines[pos.nextIdx] : null;

    var curText = splitBalancedLines(ctx, cur.text)[0] || '';
    var nextText = next ? (splitBalancedLines(ctx, next.text)[0] || '') : '';
    if (!curText) return [];

    var mainSize = Math.round(52 * fontScale);
    var subSize = Math.round(mainSize * 0.62);
    var fontStack = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Heiti SC", sans-serif';

    // 使用各自画布独立的单调时钟驱动切句上推，杜绝多画布互相覆盖或句间空档卡顿重叠
    var animBucket = ctx.canvas.__fys304DualAnim;
    if (!animBucket) {
      animBucket = { key: '', switchAt: 0 };
      ctx.canvas.__fys304DualAnim = animBucket;
    }
    var lineKey = pos.idx + ':' + curText;
    var nowMs = performance.now();
    if (animBucket.key !== lineKey) {
      animBucket.key = lineKey;
      animBucket.switchAt = nowMs;
    }
    var elapsedSec = fixedDemoTime !== null ? Math.max(0, time - cur.start) : Math.max(0, (nowMs - animBucket.switchAt) / 1000);
    var transT = easeOutCubic(Math.min(1, elapsedSec / 0.20));
    var isFirstLine = pos.prevIdx < 0;

    var gapBetween = Math.round(mainSize * 0.56);
    var topY = nextText ? (box.cy - gapBetween * 0.46) : box.cy;
    var subY = topY + Math.round(mainSize * 0.52) + Math.round(subSize * 0.52) + Math.round(mainSize * 0.26);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // 1) 上排当前句（纯白锐利清晰，无重影错位描边，切句时从下排顺滑上顶并放大）
    var curScale = isFirstLine ? (0.94 + 0.06 * transT) : (0.64 + 0.36 * transT);
    var curYOffset = isFirstLine ? (10 * (1 - transT)) : ((subY - topY) * (1 - transT));
    var curAlpha = isFirstLine ? transT : (0.72 + 0.28 * transT);

    ctx.save();
    ctx.translate(box.cx, topY + curYOffset);
    ctx.scale(curScale, curScale);
    ctx.globalAlpha = clamp01(curAlpha);
    ctx.font = '700 ' + mainSize + 'px ' + fontStack;
    // 先画干脆细腻的贴边暗影托底，再画纯白字芯（同一坐标 100% 重合，零错位、零毛边！）
    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = 7;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(curText, 0, 0);
    ctx.restore();

    // 2) 下排下一句（干净清透小字，等上排就位后柔和浮现，绝不与上排打架）
    if (nextText) {
      var subAppear = easeOutCubic(clamp01((elapsedSec - 0.05) / 0.22));
      var subSlideY = (1 - subAppear) * 14;
      ctx.save();
      ctx.globalAlpha = clamp01(0.74 * subAppear);
      ctx.font = '500 ' + subSize + 'px ' + fontStack;
      ctx.shadowColor = 'rgba(0, 0, 0, 0.68)';
      ctx.shadowBlur = 5;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 1.5;
      ctx.fillStyle = '#eef2fa';
      ctx.fillText(nextText, box.cx, subY + subSlideY);
      ctx.restore();
    }

    return [cur];
  }

  /**
   * 动效 2：细碎星光（1:1 还原剪映 7664496745895841065）
   * 复古修长明朝/宋体 + 暖橙金发光(#E27717/#EB7A18) + 交替电影大字夹橙金小字 + 细碎微星闪烁
   */
  function drawStarlightSparkles(ctx, seed, cx, cy, halfW, halfH, time, alpha) {
    if (alpha <= 0.05) return;
    ctx.save();
    var count = 7;
    for (var i = 0; i < count; i++) {
      var rx = (pseudoRand(seed, i * 3 + 1) - 0.5) * 2 * (halfW + 18);
      var ry = (pseudoRand(seed, i * 3 + 2) - 0.5) * 2 * (halfH + 14);
      var phase = pseudoRand(seed, i * 3 + 3) * Math.PI * 2;
      var twinkle = 0.25 + 0.75 * Math.pow(0.5 + 0.5 * Math.sin(time * (3.2 + (i % 3) * 1.1) + phase), 2);
      var size = (2.2 + (i % 3) * 1.3) * (0.75 + 0.35 * twinkle);
      var px = cx + rx;
      var py = cy + ry;
      ctx.globalAlpha = alpha * twinkle * 0.72;
      ctx.fillStyle = i % 2 === 0 ? '#ffd89b' : '#ff9a3c';
      ctx.shadowColor = '#ff7b1c';
      ctx.shadowBlur = 8;
      // 十字星芒
      ctx.beginPath();
      ctx.moveTo(px - size * 1.7, py);
      ctx.lineTo(px + size * 1.7, py);
      ctx.moveTo(px, py - size * 1.7);
      ctx.lineTo(px, py + size * 1.7);
      ctx.strokeStyle = i % 2 === 0 ? 'rgba(255, 224, 168, 0.85)' : 'rgba(255, 148, 56, 0.85)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(px, py, size * 0.52, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawStarlight(ctx, lines, time, box, fontScale, allowSplit) {
    var pos = getActiveLineIndex(lines, time);
    var cur = pos.idx >= 0 ? lines[pos.idx] : null;
    if (!cur) return [];

    var dur = Math.max(0.8, (cur.end || cur.start + 3) - cur.start);
    var age = Math.max(0, time - cur.start);
    var remain = Math.max(0, (cur.end || cur.start + dur) - time);
    var inA = easeOutCubic(Math.min(1, age / Math.min(0.42, dur * 0.22)));
    var outA = easeOutCubic(Math.min(1, remain / Math.min(0.32, dur * 0.18)));
    var masterAlpha = clamp01(Math.min(inA, outA));

    var serifFont = '"Songti SC", "STSong", "Noto Serif SC", "SimSun", Georgia, serif';
    var cleanText = String(cur.text || '').trim();
    var chars = Array.from(cleanText.replace(/\s+/g, ''));
    var seed = hashSeed(cleanText + ':' + pos.idx);

    // 剪映《细碎星光》标志性交替结构：偶数句且字数 4~7 时走「左右纯白大字 + 中间橙金小字浮现」（避免长句劈断词义）
    var useSplitMovie = allowSplit && (pos.idx % 2 === 1) && chars.length >= 4 && chars.length <= 7;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    if (useSplitMovie) {
      var leftLen = 2;
      var rightLen = chars.length >= 5 ? 2 : 1;
      if (chars.length === 4) { leftLen = 1; rightLen = 1; }
      var leftStr = chars.slice(0, leftLen).join('');
      var midStr = chars.slice(leftLen, chars.length - rightLen).join('');
      var rightStr = chars.slice(chars.length - rightLen).join('');

      var bigSize = Math.round(72 * fontScale);
      var midSize = Math.round(40 * fontScale);

      // 不自动缩小字号，保持原设定大小横向自然拉开
      ctx.font = '600 ' + bigSize + 'px ' + serifFont;
      var lw = ctx.measureText(leftStr).width * 0.86;
      ctx.font = '600 ' + midSize + 'px ' + serifFont;
      var mw = ctx.measureText(midStr).width * 0.92;

      var progress = clamp01(age / dur);
      var midReveal = easeOutCubic(clamp01((progress - 0.34) / 0.22));
      var sideDim = 1 - 0.62 * midReveal; // 中间橙金小字浮现时，两侧白字柔和退暗，电影感拉满

      var spread = mw * 0.5 + lw * 0.5 + bigSize * 0.36 + 16;

      // 两侧大号修长纯白发光字
      ctx.save();
      ctx.globalAlpha = masterAlpha * sideDim;
      ctx.font = '600 ' + bigSize + 'px ' + serifFont;
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = 'rgba(255, 240, 224, 0.85)';
      ctx.shadowBlur = 20;
      ctx.save();
      ctx.translate(box.cx - spread, box.cy);
      ctx.scale(0.84, 1.16);
      ctx.fillText(leftStr, 0, 0);
      ctx.restore();

      ctx.save();
      ctx.translate(box.cx + spread, box.cy);
      ctx.scale(0.84, 1.16);
      ctx.fillText(rightStr, 0, 0);
      ctx.restore();
      ctx.restore();

      // 中间橙金小字柔亮浮现
      if (midReveal > 0.01 && midStr) {
        ctx.save();
        ctx.globalAlpha = masterAlpha * midReveal;
        ctx.translate(box.cx, box.cy + 2);
        ctx.scale(0.9, 1.1);
        ctx.font = '600 ' + midSize + 'px ' + serifFont;
        ctx.fillStyle = '#eb7a18';
        ctx.shadowColor = 'rgba(255, 96, 18, 0.95)';
        ctx.shadowBlur = 22;
        ctx.fillText(midStr, 0, 0);
        ctx.shadowBlur = 8;
        ctx.fillStyle = '#ff9c42';
        ctx.fillText(midStr, 0, 0);
        ctx.restore();
      }

      drawStarlightSparkles(ctx, seed, box.cx, box.cy, box.w * 0.44, bigSize * 0.62, time, masterAlpha);
      return [cur];
    }

    // 常规/长句：剪映《细碎星光》暖夕阳橙金发光居中双行
    var baseSize = Math.round(54 * fontScale);
    ctx.font = '600 ' + baseSize + 'px ' + serifFont;
    // 因为绘制时会做 0.86 横向修长压缩，折行可用宽度对应放宽一点
    var wrapped = splitBalancedLines(ctx, cleanText, (box.w * 0.94) / 0.86, 1.5);
    var lineH = Math.round(baseSize * 1.26);
    var startY = -((wrapped.length - 1) * lineH) / 2;

    ctx.save();
    ctx.globalAlpha = masterAlpha;
    ctx.translate(box.cx, box.cy);
    ctx.scale(0.86, 1.14);
    ctx.font = '600 ' + baseSize + 'px ' + serifFont;

    var grad = ctx.createLinearGradient(0, -baseSize * 0.7, 0, baseSize * 0.7);
    grad.addColorStop(0, '#ffae52');
    grad.addColorStop(0.55, '#e27717');
    grad.addColorStop(1, '#d35a0e');

    for (var i = 0; i < wrapped.length; i++) {
      var ly = startY + i * lineH;
      // 底层宽橙红电影光晕
      ctx.shadowColor = 'rgba(255, 76, 10, 0.92)';
      ctx.shadowBlur = 28;
      ctx.fillStyle = '#e27717';
      fillTrackedText(ctx, wrapped[i], 0, ly, 1.5);

      // 中层暖橘金内光 + 亮橙字芯
      ctx.shadowColor = 'rgba(255, 148, 42, 0.78)';
      ctx.shadowBlur = 10;
      ctx.fillStyle = grad;
      fillTrackedText(ctx, wrapped[i], 0, ly, 1.5);
    }
    ctx.restore();

    drawStarlightSparkles(ctx, seed, box.cx, box.cy, box.w * 0.46, (wrapped.length * lineH) * 0.55, time, masterAlpha);
    return [cur];
  }

  /**
   * 动效 3：清叙（1:1 还原剪映 7633340127388962090）
   * 清透月光白宋体，从左到右逐字柔焦聚焦浮现，句尾整句柔和柔焦雾散淡出
   */
  function drawQingxu(ctx, lines, time, box, fontScale) {
    var pos = getActiveLineIndex(lines, time);
    var cur = pos.idx >= 0 ? lines[pos.idx] : null;
    if (!cur) return [];

    var dur = Math.max(0.8, (cur.end || cur.start + 3) - cur.start);
    var age = Math.max(0, time - cur.start);
    var remain = Math.max(0, (cur.end || cur.start + dur) - time);
    var outDur = Math.min(0.42, dur * 0.22);
    var exitProgress = remain < outDur ? (1 - remain / outDur) : 0;
    var exitEase = easeInOutQuad(exitProgress);

    var serifFont = '"Songti SC", "STSong", "Noto Serif SC", "SimSun", Georgia, serif';
    var fontSize = Math.round(50 * fontScale);
    var tracking = Math.round(fontSize * 0.08);
    ctx.font = '500 ' + fontSize + 'px ' + serifFont;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    var wrapped = splitBalancedLines(ctx, cur.text, box.w * 0.92, tracking);
    var lineH = Math.round(fontSize * 1.38);
    var startY = box.cy - ((wrapped.length - 1) * lineH) / 2;

    // 统计全部字符总数，计算每个字的逐字浮现起始时间
    var totalChars = 0;
    for (var r = 0; r < wrapped.length; r++) totalChars += Array.from(wrapped[r]).length;
    var revealSpan = Math.min(Math.max(0.65, dur * 0.58), Math.max(0.5, totalChars * 0.11));
    var step = totalChars > 1 ? revealSpan / totalChars : 0;
    var charFocusDur = 0.34;
    var supportsFilter = typeof ctx.filter === 'string';

    var globalIndex = 0;
    for (var li = 0; li < wrapped.length; li++) {
      var chars = Array.from(wrapped[li]);
      var rowW = measureTrackedWidth(ctx, wrapped[li], tracking);
      var x = box.cx - rowW / 2;
      var y = startY + li * lineH;

      for (var ci = 0; ci < chars.length; ci++) {
        var ch = chars[ci];
        var chW = ctx.measureText(ch).width;
        var charStart = globalIndex * step;
        var localAge = age - charStart;
        globalIndex++;

        if (localAge <= 0) {
          x += chW + tracking;
          continue;
        }

        var inT = easeOutCubic(Math.min(1, localAge / charFocusDur));
        var alpha = inT * (1 - exitEase);
        if (alpha <= 0.01) {
          x += chW + tracking;
          continue;
        }

        var blurPx = (1 - inT) * 9 + exitEase * 10;
        var scale = 0.94 + 0.06 * inT + exitEase * 0.03;

        ctx.save();
        ctx.translate(x + chW / 2, y);
        ctx.scale(scale, scale);
        ctx.textAlign = 'center';
        ctx.globalAlpha = clamp01(alpha);
        if (supportsFilter && blurPx > 0.35) {
          ctx.filter = 'blur(' + blurPx.toFixed(1) + 'px)';
        }
        ctx.fillStyle = '#ffffff';
        ctx.shadowColor = 'rgba(230, 244, 255, 0.72)';
        ctx.shadowBlur = 10 + blurPx * 1.4;
        ctx.fillText(ch, 0, 0);

        // Safari 13 若不支持 ctx.filter，用微偏移柔雾叠加模拟散焦
        if (!supportsFilter && blurPx > 1.2) {
          ctx.globalAlpha = clamp01(alpha * 0.35);
          var spread = blurPx * 0.32;
          ctx.fillText(ch, -spread, 0);
          ctx.fillText(ch, spread, 0);
          ctx.fillText(ch, 0, -spread);
          ctx.fillText(ch, 0, spread);
        }
        ctx.restore();

        x += chW + tracking;
      }
    }

    return [cur];
  }

  /**
   * 动效 4：浮光映白（1:1 还原剪映 7644866510250331428）
   * 电影奶油暖黄 #FFF582 + 柔光晕 + 首尾精致双引号 + 进场竖向亮白浮光扫过字面（绿幕绝对零溢光）
   */
  function ensureOffscreen(w, h) {
    if (!offscreenCanvas) {
      offscreenCanvas = document.createElement('canvas');
      offscreenCtx = offscreenCanvas.getContext('2d');
    }
    if (offscreenCanvas.width !== w || offscreenCanvas.height !== h) {
      offscreenCanvas.width = w;
      offscreenCanvas.height = h;
    }
    return offscreenCtx;
  }

  function drawFuguang(ctx, lines, time, box, fontScale, showQuotes) {
    var pos = getActiveLineIndex(lines, time);
    var cur = pos.idx >= 0 ? lines[pos.idx] : null;
    if (!cur) return [];

    var dur = Math.max(0.8, (cur.end || cur.start + 3) - cur.start);
    var age = Math.max(0, time - cur.start);
    var remain = Math.max(0, (cur.end || cur.start + dur) - time);
    var inA = easeOutCubic(Math.min(1, age / 0.24));
    var outA = easeOutCubic(Math.min(1, remain / 0.24));
    var alpha = clamp01(Math.min(inA, outA));

    var rawText = String(cur.text || '').trim();
    var displayStr = showQuotes ? ('"' + rawText + '"') : rawText;

    var sansFont = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Heiti SC", sans-serif';
    var fontSize = Math.round(48 * fontScale);
    var tracking = Math.round(fontSize * 0.04);
    ctx.font = '700 ' + fontSize + 'px ' + sansFont;

    var wrapped = splitBalancedLines(ctx, displayStr, box.w * 0.94, tracking);
    var lineH = Math.round(fontSize * 1.32);

    // 计算最大行宽，用于做局部离屏渲染（既保证 60fps 极速，又把竖向浮光严格锁在文字笔画内部！）
    var maxRowW = 0;
    for (var i = 0; i < wrapped.length; i++) {
      var rw = measureTrackedWidth(ctx, wrapped[i], tracking);
      if (rw > maxRowW) maxRowW = rw;
    }
    var padX = 48;
    var padY = 44;
    var bufW = Math.min(1920, Math.max(200, Math.ceil(maxRowW + padX * 2)));
    var bufH = Math.min(1080, Math.max(120, Math.ceil(wrapped.length * lineH + padY * 2)));
    var octx = ensureOffscreen(bufW, bufH);
    octx.clearRect(0, 0, bufW, bufH);

    octx.save();
    octx.font = '700 ' + fontSize + 'px ' + sansFont;
    octx.textAlign = 'center';
    octx.textBaseline = 'middle';
    var baseStartY = bufH / 2 - ((wrapped.length - 1) * lineH) / 2;

    // 奶油暖黄本体 + 细腻暗底托字
    octx.fillStyle = '#fff582';
    octx.shadowColor = 'rgba(255, 240, 128, 0.62)';
    octx.shadowBlur = 16;
    for (var r = 0; r < wrapped.length; r++) {
      fillTrackedText(octx, wrapped[r], bufW / 2, baseStartY + r * lineH, tracking);
    }

    // 竖向亮白浮光扫过字面（0.10s ~ 0.85s 扫一遍，若句长 > 2.2s 在中后段再轻柔回扫一次微光）
    var sweepT = clamp01((age - 0.08) / 0.72);
    if (sweepT > 0 && sweepT < 1) {
      octx.globalCompositeOperation = 'source-atop';
      var beamX = padX - 80 + (bufW - padX * 2 + 160) * easeInOutQuad(sweepT);
      var beamW = Math.max(70, fontSize * 1.9);
      var beamGrad = octx.createLinearGradient(beamX - beamW, 0, beamX + beamW, 0);
      beamGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      beamGrad.addColorStop(0.45, 'rgba(255, 255, 255, 0.96)');
      beamGrad.addColorStop(0.55, 'rgba(255, 255, 255, 1)');
      beamGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      octx.fillStyle = beamGrad;
      octx.fillRect(0, 0, bufW, bufH);
    }
    octx.restore();

    // 绘制到主画布
    ctx.save();
    ctx.globalAlpha = alpha;
    // 在非绿幕模式下补一层轻柔暗影提升可读性；绿幕模式下保持边缘极度干净方便抠像
    if (state.bgMode !== 'green_916' && state.bgMode !== 'green_full') {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 2;
    }
    ctx.drawImage(offscreenCanvas, Math.round(box.cx - bufW / 2), Math.round(box.cy - bufH / 2));

    // 进场瞬间在画面上划过一道极细的竖向星白流光丝（还原剪映缩略图里的那道标志性竖向白光！）
    if (sweepT > 0.04 && sweepT < 0.92 && state.bgMode !== 'green_916' && state.bgMode !== 'green_full') {
      var lineX = (box.cx - bufW / 2) + padX + (bufW - padX * 2) * easeInOutQuad(sweepT);
      var lineAlpha = Math.sin(sweepT * Math.PI) * 0.62 * alpha;
      var lineHBeam = Math.min(box.h * 1.25, wrapped.length * lineH + 54);
      var vGrad = ctx.createLinearGradient(0, box.cy - lineHBeam / 2, 0, box.cy + lineHBeam / 2);
      vGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      vGrad.addColorStop(0.5, 'rgba(255, 255, 255, ' + lineAlpha.toFixed(3) + ')');
      vGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.shadowBlur = 0;
      ctx.fillStyle = vGrad;
      ctx.fillRect(lineX - 1.5, box.cy - lineHBeam / 2, 3, lineHBeam);
    }
    ctx.restore();

    return [cur];
  }

  function paintStreamCanvas(canvas, lines, time, cfgOverride) {
    if (!canvas) return [];
    var ctx = canvas.getContext('2d');
    if (!ctx) return [];
    var W = canvas.width || 1920;
    var H = canvas.height || 1080;
    ctx.clearRect(0, 0, W, H);

    var cfg = sanitizeState(cfgOverride || state);
    state = cfg;
    var box = {
      cx: (cfg.boxX / 100) * W,
      cy: (cfg.boxY / 100) * H,
      w: (cfg.boxWidth / 100) * W,
      h: Math.max(110, 175 * (cfg.fontScale / 100))
    };
    var scale = (cfg.fontScale / 100) * (W / 1920);

    // 始终单排完整显示，不对长歌词做硬裁剪或自动缩字
    ctx.save();
    var painted = [];
    if (cfg.effect === 'starlight') {
      painted = drawStarlight(ctx, lines, time, box, scale, cfg.starlightSplit);
    } else if (cfg.effect === 'qingxu') {
      painted = drawQingxu(ctx, lines, time, box, scale);
    } else if (cfg.effect === 'fuguang') {
      painted = drawFuguang(ctx, lines, time, box, scale, cfg.fuguangQuotes);
    } else {
      painted = drawDualStack(ctx, lines, time, box, scale);
    }
    ctx.restore();
    return painted;
  }


function paintDemo(canvas, time, cfg){
  return paintStreamCanvas(canvas, DEMO_LINES, ((Number(time)||0) % DEMO_CYCLE_SEC + DEMO_CYCLE_SEC) % DEMO_CYCLE_SEC, sanitizeState(cfg));
}
global.FanyuStreamEngine = {
  DEFAULTS, EFFECTS, DEMO_LINES, DEMO_CYCLE_SEC, sanitizeState, paintStreamCanvas, paintDemo, getActiveLineIndex
};
})(typeof globalThis!=='undefined'?globalThis:this);

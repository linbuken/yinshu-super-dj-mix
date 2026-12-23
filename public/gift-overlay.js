'use strict';
/**
 * 音术 Super DJ Mix 礼物动画渲染层（大屏 / 主播预览共用）
 * - 同一时间只保留一个 SVGA 播放器，避免并发解码拖慢歌词 60fps。
 * - 只缓存最近 3 个已解析的 SVGA VideoItem（当前 / 下一款 / 预览）。
 */
(function (global) {
  var MAX_CACHE = 3;
  var cache = new Map();

  function clamp(n, min, max, fb) {
    var v = Number(n);
    if (!Number.isFinite(v)) return fb;
    return Math.max(min, Math.min(max, v));
  }

  function loadItem(url) {
    if (!global.SVGA || !global.SVGA.Parser) return Promise.reject(new Error('SVGA 播放器未加载'));
    if (cache.has(url)) {
      var hit = cache.get(url);
      cache.delete(url);
      cache.set(url, hit); // LRU
      return hit;
    }
    var p = new Promise(function (resolve, reject) {
      try {
        var parser = new global.SVGA.Parser();
        parser.load(url, function (item) { resolve(item); }, function (err) { reject(err || new Error('SVGA 解析失败')); });
      } catch (e) { reject(e); }
    });
    cache.set(url, p);
    p.catch(function () { cache.delete(url); });
    while (cache.size > MAX_CACHE) {
      var first = cache.keys().next().value;
      cache.delete(first);
    }
    return p;
  }

  function preload(url) {
    if (!url) return Promise.resolve(null);
    return loadItem(url).catch(function () { return null; });
  }

  function createLayer(opts) {
    var overlay = opts.overlay;
    var effect = opts.effect;
    var canvasBox = opts.canvasBox;
    var banner = opts.banner;
    var senderEl = opts.senderEl;
    var nameEl = opts.nameEl;
    var msgEl = opts.msgEl;
    var isPreview = !!opts.preview;
    var player = null;
    var videoEl = null;
    var seq = 0;
    var timer = 0;
    var currentResolve = null;
    var lastError = '';

    function releaseResources() {
      if (timer) { clearTimeout(timer); timer = 0; }
      if (player) {
        try { player.stopAnimation(true); } catch (e) {}
        try { player.clear(); } catch (e) {}
        player = null;
      }
      if (videoEl) {
        try { videoEl.pause(); videoEl.removeAttribute('src'); videoEl.load(); } catch (e) {}
        if (videoEl.parentNode) videoEl.parentNode.removeChild(videoEl);
        videoEl = null;
      }
      if (canvasBox) {
        var stale = canvasBox.querySelectorAll('canvas');
        for (var i = 0; i < stale.length; i++) stale[i].remove();
      }
    }

    function cleanup() {
      releaseResources();
      if (currentResolve) { var r = currentResolve; currentResolve = null; r('stopped'); }
    }

    function hide() {
      if (overlay) overlay.hidden = true;
    }

    function applyLayout(settings) {
      var s = settings || {};
      var scale = clamp(s.scale, 80, 120, 80);
      var pos = s.position || 'center';
      if (overlay) overlay.style.opacity = String(clamp(s.opacity, 10, 100, 100) / 100);
      if (effect) {
        // 大屏实际显示放大 1.5 倍（scale 配置口径保持 80~120，默认 80 → 实际 120% 视口宽）
        effect.style.width = (scale * 1.5) + '%';
        if (pos === 'top') {
          effect.style.left = '50%'; effect.style.top = '6%'; effect.style.right = 'auto'; effect.style.bottom = 'auto';
          effect.style.transform = 'translateX(-50%)';
        } else if (pos === 'bottom-right') {
          effect.style.left = 'auto'; effect.style.right = '3%'; effect.style.top = 'auto'; effect.style.bottom = '5%';
          effect.style.transform = 'none';
        } else {
          effect.style.left = '50%'; effect.style.top = '50%'; effect.style.right = 'auto'; effect.style.bottom = 'auto';
          effect.style.transform = 'translate(-50%, -50%)';
        }
      }
    }

    function setBanner(gift, settings) {
      if (!banner) return;
      var show = isPreview ? true : (settings && settings.showBanner !== false);
      banner.hidden = !show;
      if (!show) return;
      if (senderEl) senderEl.textContent = isPreview ? '预览' : (gift.sender || '现场观众');
      if (nameEl) nameEl.textContent = (gift.giftName || gift.name || '礼物') + (gift.count > 1 ? ' ×' + gift.count : '');
      if (msgEl) {
        var msg = gift.message || '';
        msgEl.textContent = msg ? '“' + msg + '”' : '';
        msgEl.hidden = !msg;
      }
    }

    function play(gift, settings) {
      cleanup();
      seq += 1;
      var my = seq;
      applyLayout(settings);
      setBanner(gift, settings);
      if (overlay) overlay.hidden = false;
      return new Promise(function (resolve) {
        currentResolve = function (why) { resolve(why || 'done'); };
        var fallbackMs = clamp(settings && settings.duration, 0, 30, 0) * 1000;
        var safety = fallbackMs > 0 ? fallbackMs + 400 : 12000;

        function finish(why) {
          if (my !== seq) return;
          var r = currentResolve;
          currentResolve = null;
          seq += 1;
          releaseResources();
          hide();
          if (r) r(why || 'done');
        }
        function armSafety(ms) {
          if (timer) clearTimeout(timer);
          timer = setTimeout(function () { finish('timeout'); }, ms);
        }

        var url = gift.videoUrl || '';
        if (url) {
          videoEl = document.createElement('video');
          videoEl.muted = true; videoEl.playsInline = true; videoEl.autoplay = true;
          videoEl.style.width = '100%'; videoEl.style.height = '100%'; videoEl.style.objectFit = 'contain';
          if (canvasBox) canvasBox.appendChild(videoEl);
          videoEl.onended = function () { finish('video-ended'); };
          videoEl.onerror = function () { armSafety(1600); setTimeout(function () { finish('video-error'); }, 1500); };
          videoEl.src = url;
          armSafety(fallbackMs > 0 ? fallbackMs + 400 : 12000);
          var pr = videoEl.play();
          if (pr && pr.catch) pr.catch(function () {});
          return;
        }

        var svgaUrl = gift.svgaUrl || ('/gifts/' + gift.id + '.svga');
        armSafety(8000); // 解析兜底：大体积 SVGA（3MB+）首次解析可能需数秒，避免过早截断
        loadItem(svgaUrl).then(function (item) {
          if (my !== seq) return;
          try {
            player = new global.SVGA.Player(canvasBox);
            player.loops = 1;
            player.clearsAfterStop = true;
            player.setContentMode('AspectFit');
            player.onFinished(function () { finish('svga-ended'); });
            player.setVideoItem(item);
            var durMs = 0;
            try { durMs = (item.frames / item.FPS) * 1000; } catch (e) {}
            var limit = fallbackMs > 0 ? fallbackMs : Math.max(1200, durMs || 5000);
            armSafety(limit + 1800);
            player.startAnimation();
          } catch (e) {
            armSafety(1600);
            setTimeout(function () { finish('svga-error'); }, 1500);
          }
        }).catch(function (err) {
          if (my !== seq) return;
          lastError = String((err && err.message) || err || 'SVGA 解析失败');
          // 素材异常：保留横幅提示 1.5s 后继续下一款
          armSafety(1600);
          setTimeout(function () { finish('svga-load-error'); }, 1500);
        });
      });
    }

    function stop() {
      seq += 1;
      cleanup();
      hide();
    }

    return { play: play, stop: stop, lastError: function () { return lastError; }, preload: function (gift) { return preload(gift && (gift.svgaUrl || ('/gifts/' + gift.id + '.svga'))); } };
  }

  global.YinshuGift = { createLayer: createLayer, preload: preload, loadItem: loadItem };
})(window);
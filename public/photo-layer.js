(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FanyuPhotoLayer = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var motions = {
    polaroid: '剪映 · 拍立得飞入堆叠',
    cinema: '剪映 · 影院景深流光',
    carousel3d: '剪映 · 3D 旋转画廊',
    collage: '剪映 · 节奏拼图卡点',
    fade: '淡入淡出',
    kenburns: '缓慢缩放',
    float: '飘入落位',
    carousel: '轮播',
    right: '从左往右滑',
    left: '从右往左滑',
    up: '从下往上',
    down: '从上往下',
    still: '静态'
  };
  var defaults = { motion: 'polaroid', interval: 5, transition: 0.85, x: 50, y: 50, width: 52, height: 64, frame: true, rounded: true, shadow: true, fit: 'contain' };
  function normalize(input) {
    if (input === undefined) input = {};
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('照片设置格式无效');
    var result = {};
    Object.keys(defaults).forEach(function (key) { result[key] = Object.prototype.hasOwnProperty.call(input, key) ? input[key] : defaults[key]; });
    if (typeof result.motion !== 'string' || !Object.prototype.hasOwnProperty.call(motions, result.motion)) throw Error('请选择可用照片动画');
    [['interval', 2, 60], ['transition', 0.1, 2], ['x', 0, 100], ['y', 0, 100], ['width', 10, 96], ['height', 10, 90]].forEach(function (range) {
      var value = result[range[0]];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < range[1] || value > range[2]) throw Error('照片 ' + range[0] + ' 须为' + range[1] + '至' + range[2]);
    });
    if (result.transition > result.interval / 2) throw Error('切换时长不能超过照片间隔的一半');
    ['frame', 'rounded', 'shadow'].forEach(function (key) { if (typeof result[key] !== 'boolean') throw Error('照片 ' + key + ' 须为布尔值'); });
    if (['contain', 'cover'].indexOf(result.fit) < 0) throw Error('请选择完整显示或铺满裁切');
    return result;
  }
  function layout(settings) {
    var width = settings.width * 19.2, height = settings.height * 10.8;
    return { width: width, height: height,
      x: Math.max(width / 2 + 24, Math.min(1896 - width / 2, settings.x * 19.2)),
      y: Math.max(height / 2 + 24, Math.min(1056 - height / 2, settings.y * 10.8)) };
  }
  function albumElapsed(album, now) { return album.elapsed + (album.paused ? 0 : Math.max(0, now - album.anchor) / 1000); }
  function ease(value) { return value * value * (3 - 2 * value); }
  function easeOutCubic(t) { var u = 1 - Math.max(0, Math.min(1, t)); return 1 - u * u * u; }
  function frameAt(settings, elapsed, count) {
    if (!Number.isFinite(elapsed) || elapsed < 0 || !Number.isInteger(count) || count <= 0) return [];
    var step = Math.floor(elapsed / settings.interval), local = elapsed % settings.interval;
    var index = step % count;
    var progress = count === 1 && step > 0 ? 1 : Math.min(1, local / settings.transition);
    var eased = ease(progress);
    var box = layout(settings);
    var current = { index: index, alpha: 1, dx: 0, dy: 0, rotation: 0, zoom: 1 };
    switch (settings.motion) {
      case 'right': current.dx = -(box.x + box.width) * (1 - eased); break;
      case 'left': current.dx = (1920 - box.x + box.width) * (1 - eased); break;
      case 'up': current.dy = (1080 - box.y + box.height) * (1 - eased); break;
      case 'down': current.dy = -(box.y + box.height) * (1 - eased); break;
      case 'fade':
      case 'kenburns':
        current.alpha = count === 1 && step > 0 ? 1 : eased;
        var push = count === 1 ? (1 - Math.cos(Math.PI * elapsed / settings.interval)) / 2 : ease(local / settings.interval);
        current.zoom = 1 + (settings.motion === 'fade' ? 0.025 : 0.035) * push;
        break;
      case 'float': current.dx = -140 * (1 - eased); current.dy = -180 * (1 - eased); current.rotation = -0.12 * (1 - eased); current.alpha = eased; break;
      case 'carousel': current.dx = box.width * (1 - eased); current.alpha = eased; break;
    }
    var frames = [];
    if (step > 0 && count > 1 && progress < 1 && (settings.motion === 'fade' || settings.motion === 'kenburns' || settings.motion === 'carousel')) {
      frames.push({ index: (index + count - 1) % count, alpha: 1 - eased,
        dx: settings.motion === 'carousel' ? -box.width * eased : 0, dy: 0, rotation: 0,
        zoom: settings.motion === 'fade' ? 1.025 : settings.motion === 'kenburns' ? 1.035 : 1 });
    }
    frames.push(current);
    return frames;
  }
  function roundedPath(ctx, x, y, width, height, radius) {
    ctx.beginPath(); ctx.moveTo(x + radius, y);
    ctx.lineTo(x + width - radius, y); ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
    ctx.lineTo(x + width, y + height - radius); ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    ctx.lineTo(x + radius, y + height); ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
    ctx.lineTo(x, y + radius); ctx.quadraticCurveTo(x, y, x + radius, y); ctx.closePath();
  }
  var tiles = new WeakMap(), blends = new WeakMap();
  function photoTile(image, settings, box) {
    var key = JSON.stringify([box.width, box.height, settings.frame, settings.rounded, settings.shadow, settings.fit, image.width, image.height]);
    var cached = tiles.get(image);
    if (cached && cached.key === key) return cached.canvas;
    var tile = cached ? cached.canvas : document.createElement('canvas');
    var margin = 64;
    tile.width = Math.ceil(box.width + margin * 2); tile.height = Math.ceil(box.height + margin * 2);
    var ctx = tile.getContext('2d');
    ctx.translate(margin + box.width / 2, margin + box.height / 2);
    var padding = settings.frame ? 3 : 0;
    var width = box.width - padding * 2, height = box.height - padding * 2;
    if (settings.shadow) { ctx.shadowColor = 'rgba(0,0,0,0.28)'; ctx.shadowOffsetY = 12; ctx.shadowBlur = 24; }
    roundedPath(ctx, -box.width / 2, -box.height / 2, box.width, box.height, settings.rounded ? 18 : 0);
    ctx.fillStyle = '#151922'; ctx.fill(); ctx.shadowColor = 'transparent';
    if (settings.frame) { ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 1.5; ctx.stroke(); }
    roundedPath(ctx, -width / 2, -height / 2, width, height, settings.rounded ? 15 : 0); ctx.clip();
    var ratio = settings.fit === 'cover' ? Math.max(width / image.width, height / image.height) : Math.min(width / image.width, height / image.height);
    var drawWidth = image.width * ratio, drawHeight = image.height * ratio;
    ctx.drawImage(image, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
    tiles.set(image, { key: key, canvas: tile });
    return tile;
  }

  function drawCover(ctx, image, x, y, w, h, radius) {
    ctx.save();
    if (radius > 0) { roundedPath(ctx, x, y, w, h, radius); ctx.clip(); }
    else { ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip(); }
    var r = Math.max(w / image.width, h / image.height);
    var dw = image.width * r, dh = image.height * r;
    ctx.drawImage(image, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    ctx.restore();
  }

  function drawBokeh(ctx, elapsed, count) {
    ctx.save();
    for (var i = 0; i < count; i++) {
      var seed = i * 1.6180339;
      var px = ((Math.sin(seed * 7.3 + elapsed * 0.14) * 0.5 + 0.5) * 1920);
      var py = ((Math.cos(seed * 5.1 + elapsed * 0.11) * 0.5 + 0.5) * 1080);
      var rad = 18 + (i % 5) * 14;
      var a = 0.06 + 0.07 * (Math.sin(elapsed * 1.1 + i * 2.1) * 0.5 + 0.5);
      var grad = ctx.createRadialGradient(px, py, 0, px, py, rad);
      grad.addColorStop(0, 'rgba(255,224,140,' + a.toFixed(3) + ')');
      grad.addColorStop(1, 'rgba(255,224,140,0)');
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.arc(px, py, rad, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  function drawPolaroidCard(ctx, image, cx, cy, w, h, rot, scale, alpha, accent) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    ctx.scale(scale, scale);
    ctx.globalAlpha = alpha;
    var padX = 20, padTop = 20, padBottom = 64;
    var fw = w + padX * 2, fh = h + padTop + padBottom;
    ctx.shadowColor = 'rgba(0,0,0,0.48)';
    ctx.shadowOffsetY = 22;
    ctx.shadowBlur = 42;
    roundedPath(ctx, -fw / 2, -fh / 2, fw, fh, 14);
    ctx.fillStyle = '#fbfaf6';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    if (accent) {
      ctx.strokeStyle = 'rgba(255,213,118,0.75)';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
    drawCover(ctx, image, -w / 2, -fh / 2 + padTop, w, h, 8);
    ctx.restore();
  }

  function paintJianyingAlbum(ctx, photos, settings, elapsed) {
    var count = photos.length;
    if (!count) return;
    var step = Math.floor(elapsed / settings.interval);
    var local = elapsed % settings.interval;
    var index = step % count;
    var progress = count === 1 && step > 0 ? 1 : Math.min(1, local / settings.transition);
    var eOut = easeOutCubic(progress);
    var slowDrift = local / settings.interval;
    var getImg = function (idx) {
      var p = photos[(idx % count + count) % count];
      var im = p && (p.image || p);
      return (im && im.width > 0 && im.height > 0) ? im : null;
    };
    var curImg = getImg(index);
    if (!curImg) return;

    // 柔焦暗场流光衬底（让照片相册更有剪映电影氛围感）
    ctx.save();
    ctx.globalAlpha = 0.28;
    drawCover(ctx, curImg, -40, -40, 2000, 1160, 0);
    ctx.fillStyle = 'rgba(8,12,24,0.68)';
    ctx.fillRect(0, 0, 1920, 1080);
    ctx.restore();
    drawBokeh(ctx, elapsed, 14);

    var sizeScale = Math.max(0.75, Math.min(1.65, (Number(settings.width) || 52) / 52));

    if (settings.motion === 'polaroid') {
      var cardW = Math.min(1320, Math.round(680 * sizeScale));
      var cardH = Math.min(820, Math.round(510 * sizeScale));
      var angles = [-0.085, 0.065, -0.045, 0.075, -0.06, 0.04];
      var offsets = [[-130, 18], [135, -14], [-85, -24], [105, 26]];
      var stackCount = Math.min(count, 3);
      for (var s = stackCount - 1; s >= 1; s--) {
        if (step < s && count > 1) continue;
        var prevIdx = (index - s + count) % count;
        var prevImg = getImg(prevIdx);
        if (!prevImg) continue;
        var off = offsets[(step - s + 16) % offsets.length];
        var rot = angles[(step - s + 18) % angles.length];
        drawPolaroidCard(ctx, prevImg, 960 + off[0], 545 + off[1], cardW, cardH, rot, 0.92 - s * 0.04, 0.72 - s * 0.14, false);
      }
      var targetRot = angles[step % angles.length] * 0.45;
      var enterSide = (step % 2 === 0 ? 1 : -1);
      var cx = 960 + enterSide * 560 * (1 - eOut);
      var cy = 535 - 120 * (1 - eOut);
      var rotNow = targetRot + enterSide * 0.24 * (1 - eOut);
      var sc = (1.06 - 0.06 * eOut) * (1 + 0.03 * slowDrift);
      drawPolaroidCard(ctx, curImg, cx, cy, cardW, cardH, rotNow, sc, Math.min(1, eOut * 1.4), true);
      return;
    }

    if (settings.motion === 'cinema') {
      var heroW = Math.min(1760, Math.round(1040 * sizeScale));
      var heroH = Math.min(960, Math.round(660 * sizeScale));
      if (count > 1) {
        var leftImg = getImg(index - 1), rightImg = getImg(index + 1);
        if (leftImg) {
          ctx.save(); ctx.globalAlpha = 0.34;
          drawCover(ctx, leftImg, 70, 270, 420, 540, 18);
          ctx.restore();
        }
        if (rightImg) {
          ctx.save(); ctx.globalAlpha = 0.34;
          drawCover(ctx, rightImg, 1430, 270, 420, 540, 18);
          ctx.restore();
        }
      }
      ctx.save();
      ctx.translate(960, 540);
      var zoom = 1 + 0.065 * slowDrift;
      ctx.scale(zoom, zoom);
      ctx.globalAlpha = Math.min(1, eOut * 1.25);
      ctx.shadowColor = 'rgba(0,0,0,0.58)';
      ctx.shadowOffsetY = 24;
      ctx.shadowBlur = 48;
      roundedPath(ctx, -heroW / 2, -heroH / 2, heroW, heroH, 22);
      ctx.fillStyle = '#0e1320'; ctx.fill();
      ctx.shadowColor = 'transparent';
      drawCover(ctx, curImg, -heroW / 2, -heroH / 2, heroW, heroH, 22);
      roundedPath(ctx, -heroW / 2, -heroH / 2, heroW, heroH, 22);
      ctx.strokeStyle = 'rgba(255,216,120,0.7)'; ctx.lineWidth = 3; ctx.stroke();
      // 流光斜扫
      var sweepX = -heroW + (heroW * 2.4) * ((elapsed * 0.28) % 1);
      roundedPath(ctx, -heroW / 2, -heroH / 2, heroW, heroH, 22); ctx.clip();
      var sheen = ctx.createLinearGradient(sweepX - 120, -heroH / 2, sweepX + 120, heroH / 2);
      sheen.addColorStop(0, 'rgba(255,255,255,0)');
      sheen.addColorStop(0.5, 'rgba(255,244,210,0.16)');
      sheen.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = sheen;
      ctx.fillRect(-heroW / 2, -heroH / 2, heroW, heroH);
      ctx.restore();
      return;
    }

    if (settings.motion === 'carousel3d') {
      var slots = count === 1 ? [0] : [-1, 1, 0];
      var baseW3d = Math.min(1340, Math.round(780 * sizeScale));
      var baseH3d = Math.min(860, Math.round(540 * sizeScale));
      var stepX3d = Math.min(680, Math.round(560 * Math.min(1.22, sizeScale)));
      for (var k = 0; k < slots.length; k++) {
        var rel = slots[k];
        var im = getImg(index + rel);
        if (!im) continue;
        var shift = (1 - eOut);
        var pos = rel + shift;
        var x = 960 + pos * stepX3d;
        var dist = Math.abs(pos);
        var scale = Math.max(0.62, 1.0 - dist * 0.28);
        var alpha = Math.max(0.35, 1.0 - dist * 0.48);
        var w = baseW3d * scale, h = baseH3d * scale;
        ctx.save();
        ctx.translate(x, 540 + dist * 24);
        ctx.rotate(pos * 0.045);
        ctx.globalAlpha = alpha;
        ctx.shadowColor = 'rgba(0,0,0,0.52)'; ctx.shadowOffsetY = 18; ctx.shadowBlur = 36;
        roundedPath(ctx, -w / 2, -h / 2, w, h, 20);
        ctx.fillStyle = '#111827'; ctx.fill();
        ctx.shadowColor = 'transparent';
        drawCover(ctx, im, -w / 2, -h / 2, w, h, 20);
        roundedPath(ctx, -w / 2, -h / 2, w, h, 20);
        ctx.strokeStyle = rel === 0 ? 'rgba(255,220,130,0.88)' : 'rgba(255,255,255,0.28)';
        ctx.lineWidth = rel === 0 ? 3.5 : 1.5;
        ctx.stroke();
        ctx.restore();
      }
      return;
    }

    if (settings.motion === 'collage') {
      var im1 = curImg;
      var im2 = getImg(index + 1) || curImg;
      var im3 = getImg(index + 2) || curImg;
      var collageScale = sizeScale > 1 ? Math.min(1.2, 1 + (sizeScale - 1) * 0.32) : 1;
      var cards = [
        { img: im1, x: 180 - 90 * (1 - eOut), y: 155, w: 940, h: 770, alpha: eOut, gold: true },
        { img: im2, x: 1150 + 80 * (1 - eOut), y: 155, w: 590, h: 370, alpha: Math.min(1, eOut * 1.15), gold: false },
        { img: im3, x: 1150, y: 555 + 70 * (1 - eOut), w: 590, h: 370, alpha: Math.min(1, eOut * 1.1), gold: false }
      ];
      ctx.save();
      if (collageScale !== 1) {
        ctx.translate(960, 540);
        ctx.scale(collageScale, collageScale);
        ctx.translate(-960, -540);
      }
      for (var c = 0; c < cards.length; c++) {
        var it = cards[c];
        ctx.save();
        ctx.globalAlpha = it.alpha;
        ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowOffsetY = 14; ctx.shadowBlur = 28;
        roundedPath(ctx, it.x, it.y, it.w, it.h, 20);
        ctx.fillStyle = '#0f172a'; ctx.fill();
        ctx.shadowColor = 'transparent';
        drawCover(ctx, it.img, it.x, it.y, it.w, it.h, 20);
        roundedPath(ctx, it.x, it.y, it.w, it.h, 20);
        ctx.strokeStyle = it.gold ? 'rgba(255,216,118,0.85)' : 'rgba(255,255,255,0.45)';
        ctx.lineWidth = it.gold ? 3 : 2;
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
      return;
    }
  }

  function paint(ctx, photos, settings, elapsed) {
    if (settings && (settings.motion === 'polaroid' || settings.motion === 'cinema' || settings.motion === 'carousel3d' || settings.motion === 'collage')) {
      paintJianyingAlbum(ctx, photos, settings, elapsed);
      return;
    }
    var bounds = layout(settings);
    var frames = frameAt(settings, elapsed, photos.length), target = ctx, blend;
    if (frames.length > 1 && (settings.motion === 'fade' || settings.motion === 'kenburns')) {
      blend = blends.get(ctx);
      if (!blend) { blend = document.createElement('canvas'); blend.width = 1920; blend.height = 1080; blends.set(ctx, blend); }
      target = blend.getContext('2d'); target.clearRect(0, 0, 1920, 1080);
      target.globalCompositeOperation = 'lighter';
    }
    frames.forEach(function (frame) {
      var photo = photos[frame.index];
      var image = photo && (photo.image || photo);
      if (!image || !(image.width > 0 && image.height > 0)) return;
      var box = bounds;
      if (settings.fit === 'contain') {
        var padding = settings.frame ? 6 : 0;
        var ratio = Math.min((bounds.width - padding) / image.width, (bounds.height - padding) / image.height);
        box = { x: bounds.x, y: bounds.y, width: image.width * ratio + padding, height: image.height * ratio + padding };
      }
      var tile = photoTile(image, settings, box);
      target.save();
      target.translate(box.x + frame.dx, box.y + frame.dy); target.rotate(frame.rotation); target.globalAlpha = frame.alpha;
      target.scale(frame.zoom, frame.zoom);
      target.drawImage(tile, -box.width / 2 - 64, -box.height / 2 - 64);
      target.restore();
    });
    if (blend) ctx.drawImage(blend, 0, 0);
  }
  function loadFile(file, convertHeic) {
    return new Promise(function (resolve, reject) {
      if (!file || !/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)) { reject(Error('仅接收 JPG、PNG、WEBP、HEIC 照片')); return; }
      if (file.size > 20 * 1024 * 1024) { reject(Error('单张照片请控制在20MB以内')); return; }
      var url = URL.createObjectURL(file), image = new Image(), converted = false;
      var timer = setTimeout(function () { finish(Error('读取超时，请改用 JPG/PNG 重试')); }, 15000);
      function finish(error) {
        clearTimeout(timer); image.onload = null; image.onerror = null;
        URL.revokeObjectURL(url);
        if (error) { image.src = ''; reject(error); return; }
        try {
          if (!image.naturalWidth || image.naturalWidth * image.naturalHeight > 40000000) throw Error('照片超过4000万像素，请先缩小');
          var ratio = Math.min(1, 1920 / Math.max(image.naturalWidth, image.naturalHeight));
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio)); canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
          canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
          image.src = '';
          resolve({ name: file.name, image: canvas });
        } catch (caught) { image.src = ''; reject(caught); }
      }
      image.onload = function () { finish(); };
      image.onerror = function () {
        if (!converted && /\.hei[cf]$/i.test(file.name) && typeof convertHeic === 'function') { converted = true; Promise.resolve().then(function () { return convertHeic(file); }).then(function (data) { image.src = data; }, finish); return; }
        finish(Error(/\.hei[cf]$/i.test(file.name) ? '此系统无法读取 HEIC/HEIF，请在 iPhone 导出为 JPEG 后重试' : '照片损坏或格式不受支持，请转为 JPG/PNG'));
      };
      image.src = url;
    });
  }
  async function loadFiles(files, options) {
    var input = Array.from(files);
    if (input.length > 20) throw Error('一次最多选择20张照片');
    var items = [], errors = [];
    for (var i = 0; i < input.length; i++) {
      try { items.push(await loadFile(input[i], options && options.convertHeic)); }
      catch (error) { errors.push(input[i].name + '：' + error.message); }
    }
    return { items: items, errors: errors };
  }
  function dispose(photos) {
    photos.forEach(function (photo) {
      if (photo.image) tiles.delete(photo.image);
      if (photo.image && typeof photo.image.getContext === 'function') { photo.image.width = 1; photo.image.height = 1; }
    });
  }
  return { albumElapsed: albumElapsed, motions: motions, defaults: defaults, normalize: normalize, layout: layout, frameAt: frameAt, paint: paint, loadFiles: loadFiles, dispose: dispose };
});

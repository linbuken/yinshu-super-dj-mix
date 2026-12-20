(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./blessing'), require('./photo-layer'));
  else root.FanyuOverlayCompositor = factory(root.FanyuBlessing, root.FanyuPhotoLayer);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (blessing, photoLayer) {
  'use strict';
  function create(options) {
    var canvas = options.canvas, ctx = canvas.getContext('2d');
    var active = null, photos = [], photoSettings = photoLayer.normalize();
    var visible = false, cleared = false, order = 'above';
    function setOrder(value) {
      if (value !== 'above' && value !== 'below') throw Error('图层顺序须为 above 或 below');
      order = value;
    }
    function show(input, now) {
      if (!Number.isFinite(now)) throw Error('上屏时间须为毫秒数');
      var settings = blessing.normalize(input.settings);
      ctx.save();
      try { blessing.layout(ctx, settings); } finally { ctx.restore(); }
      var checkedPhoto = photoLayer.normalize(input.photoSettings);
      if (input.album) { checkedPhoto.x = 50; checkedPhoto.y = 50; }
      var nextPhotos = input.photos || [];
      if (!Array.isArray(nextPhotos) || nextPhotos.length > 20) throw Error('照片列表无效');
      if (!settings.text && !nextPhotos.length) throw Error('请填写祝福词或选择照片');
      var nextOrder = input.order === undefined ? order : input.order;
      setOrder(nextOrder);
      active = { settings: settings, startedAt: now, repeat: !!input.repeat, album: input.album };
      photos = nextPhotos.slice(); photoSettings = checkedPhoto; visible = true; cleared = false;
    }
    function renderOverlay(now) {
      if (!visible || !active) return;
      var timing = blessing.phase({ active: active }, now);
      if (!timing.visible && !active.album) return;
      var boxes = options.lyricBounds ? options.lyricBounds() : [];
      ctx.save();
      if (options.lyricBounds && photos.length && !(photoSettings && photoSettings.width > 60)) {
        var top = boxes.length ? Math.min.apply(null, boxes.map(function (box) { return box.y; })) : 1080;
        var bottom = boxes.length ? Math.max.apply(null, boxes.map(function (box) { return box.y + box.height; })) : 0;
        var above = Math.max(0, Math.min(1056, top - 16) - 24);
        var below = Math.max(0, 1056 - Math.max(24, bottom + 16));
        var height = Math.max(above, below), y = above >= below ? 24 : 1056 - height;
        var box = photoLayer.layout(photoSettings);
        // Include tile shadows and zoom; the clip also keeps moving transitions out of the lyrics.
        var scale = Math.min(1, 1872 / (box.width * 1.035 + 128), height / (box.height * 1.035 + 128));
        ctx.beginPath(); ctx.rect(24, y, 1872, height); ctx.clip();
        ctx.translate(960, y + height / 2); ctx.scale(scale, scale); ctx.translate(-box.x, -box.y);
      }
      photoLayer.paint(ctx, photos, photoSettings, active.album ? photoLayer.albumElapsed(active.album, now) : timing.elapsed);
      ctx.restore();
      blessing.paint(ctx, { active: active }, now);
    }
    function render(now) {
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.scale(canvas.width / 1920, canvas.height / 1080);
      if (!cleared) {
        if (options.paintBackground) { ctx.save(); options.paintBackground(ctx, now); ctx.restore(); }
        renderOverlay(now);
        if (options.paintLyrics) { ctx.save(); options.paintLyrics(ctx, now); ctx.restore(); }
      }
      ctx.restore();
    }
    function hide() { visible = false; }
    function toggle() { if (cleared || !active) return false; visible = !visible; return visible; }
    function clear() {
      visible = false; active = null; photos = []; cleared = true;
      render(0);
    }
    function onKeyDown(event) {
      var target = event.target;
      if (event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
        (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)))) return;
      if (event.key && event.key.toLowerCase() === 'b') { event.preventDefault(); toggle(); }
    }
    return { show: show, hide: hide, toggle: toggle, clear: clear, setOrder: setOrder, render: render, onKeyDown: onKeyDown,
      restoreScene: function () { cleared = false; },
      state: function () { return { visible: visible, cleared: cleared, order: order, hasContent: !!active }; } };
  }
  return { create: create };
});

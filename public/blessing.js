(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FanyuBlessing = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var own = function (object, key) { return Object.prototype.hasOwnProperty.call(object, key); };
  var fonts = ['PingFang SC', 'Microsoft YaHei', 'SimHei', 'sans-serif', 'serif'];
  var motions = { fade: '淡入淡出', still: '静态展示', right: '从左往右', left: '从右往左', down: '从上往下', up: '从下往上' };
  var defaults = { text: '', font: 'sans-serif', size: 88, color: '#ffd576', motion: 'fade', duration: 30, interval: 30, x: 50, y: 30, width: 88 };
  var storageKey = 'fanyu.blessing.templates.v1';
  function object(value, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(label + '格式无效');
  }
  function text(value, maximum, label, allowEmpty) {
    if (typeof value !== 'string' || Array.from(value).length > maximum) throw Error(label + '最多' + maximum + '字');
    var result = value.replace(/\r\n?/g, '\n').trim();
    if (!allowEmpty && !result) throw Error('请填写' + label);
    return result;
  }
  function number(value, min, max, label) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw Error(label + '须为' + min + '至' + max);
    return value;
  }
  function normalize(input) {
    if (input === undefined) input = {};
    object(input, '祝福设置');
    var result = {};
    Object.keys(defaults).forEach(function (key) { result[key] = own(input, key) ? input[key] : defaults[key]; });
    result.text = text(result.text, 280, '祝福文字', true);
    if (fonts.indexOf(result.font) < 0) throw Error('请选择系统字体');
    if (typeof result.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(result.color)) throw Error('文字颜色须为六位十六进制颜色');
    if (typeof result.motion !== 'string' || !own(motions, result.motion)) throw Error('请选择可用文字动画');
    [['size', 32, 160], ['duration', 0, 120], ['interval', 10, 600], ['x', 0, 100], ['y', 10, 90], ['width', 10, 96]].forEach(function (range) {
      number(result[range[0]], range[1], range[2], range[0]);
    });
    if(result.duration!==0&&result.duration<3)throw Error('显示时长至少3秒');
    return result;
  }
  function substitute(pattern, values) {
    pattern = text(pattern, 280, '模板文字', false);
    object(values, '名字与称呼');
    var result = pattern.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, function (_, key) {
      if (!own(values, key)) throw Error('请填写占位内容 {' + key + '}');
      return text(values[key], 60, '占位内容 {' + key + '}', false);
    });
    if (/[{}]/.test(result)) throw Error('占位符格式有误，请使用 {name}');
    return text(result, 280, '替换后文字', false);
  }
  // Milliseconds from one caller-owned clock. Seeking backwards recomputes the same frame.
  function phase(state, now) {
    if (!state || !state.active || !Number.isFinite(now)) return { visible: false, elapsed: 0, remaining: 0 };
    var active = state.active;
    if (!Number.isFinite(active.startedAt) || now < active.startedAt) return { visible: false, elapsed: 0, remaining: 0 };
    var settings = active.settings;
    var elapsed = (now - active.startedAt) / 1000;
    var local = active.repeat ? elapsed % settings.interval : elapsed;
    return { visible: settings.duration === 0 || local < settings.duration, elapsed: local,
      remaining: Math.max(0, Math.ceil((active.repeat ? settings.interval : settings.duration) - local)) };
  }
  function balanceBlock(ctx, paragraph, maxWidth) {
    var clean = String(paragraph || '').trim();
    if (!clean) return [''];
    if (ctx.measureText(clean).width <= maxWidth) return [clean];
    var clauses = clean.match(/[^，。！？；,;!?\n]+[，。！？；,;!?]*|[，。！？；,;!?]+/g) || [clean];
    var allFit = clauses.length >= 2 && clauses.every(function (c) { return ctx.measureText(c).width <= maxWidth; });
    if (allFit) {
      var n = clauses.length, totalW = ctx.measureText(clean).width;
      var minLines = Math.max(2, Math.ceil(totalW / maxWidth)), targetW = totalW / minLines;
      var dp = new Array(n + 1), next = new Array(n + 1);
      for (var k = 0; k <= n; k++) { dp[k] = Infinity; next[k] = n; }
      dp[n] = 0;
      for (var i = n - 1; i >= 0; i--) {
        var joined = '';
        for (var j = i; j < n; j++) {
          joined += clauses[j];
          var w = ctx.measureText(joined).width;
          if (w > maxWidth && j > i) break;
          var diff = w - targetW;
          var orphan = (j === n - 1 && w < targetW * 0.45) ? targetW * targetW * 0.6 : 0;
          var cost = diff * diff + orphan + dp[j + 1];
          if (cost < dp[i]) { dp[i] = cost; next[i] = j + 1; }
        }
      }
      if (Number.isFinite(dp[0])) {
        var res = [];
        for (var p = 0; p < n; p = next[p]) res.push(clauses.slice(p, next[p]).join(''));
        return res;
      }
    }
    var chars = Array.from(clean), tw = ctx.measureText(clean).width;
    var linesCount = Math.max(2, Math.ceil(tw / maxWidth)), target = tw / linesCount;
    var out = [], row = '';
    for (var idx = 0; idx < chars.length; idx++) {
      var ch = chars[idx], candidate = row + ch, cw = ctx.measureText(candidate).width;
      var rem = linesCount - out.length;
      if (row && (cw > maxWidth || (rem > 1 && cw >= target && (chars.length - idx) >= rem))) {
        out.push(row); row = ch;
      } else { row = candidate; }
    }
    if (row) out.push(row);
    return out;
  }
  function layout(ctx, settings) {
    var size = settings.size;
    var rows;
    var horizontal = settings.motion === 'left' || settings.motion === 'right';
    var maxWidth = 1920 * settings.width / 100;
    do {
      ctx.font = '700 ' + size + 'px "' + settings.font + '"';
      rows = [];
      if (horizontal) rows.push(settings.text.replace(/\s+/g, ' '));
      else settings.text.split('\n').forEach(function (paragraph) {
        balanceBlock(ctx, paragraph, maxWidth).forEach(function (r) { rows.push(r); });
      });
      if (rows.length * size * 1.35 <= 800 || size <= 24) break;
      size -= 2;
    } while (true);
    if (rows.length * size * 1.35 > 800) throw Error('文字换行过多或区域过窄，请减少换行或增大文字宽度');
    return { size: size, rows: rows, height: rows.length * size * 1.35,
      width: Math.max.apply(null, rows.map(function (row) { return ctx.measureText(row).width; })) };
  }
  function paint(ctx, state, now) {
    var timing = phase(state, now);
    if (!timing.visible) return;
    var settings = state.active.settings;
    if (!settings.text) return;
    ctx.save();
    var box = layout(ctx, settings);
    var progress = settings.duration === 0 ? 0.5 : timing.elapsed / settings.duration;
    var half = box.width / 2 + 32;
    var x = Math.max(half, Math.min(1920 - half, settings.x * 19.2));
    var y = Math.max(box.height / 2 + 32, Math.min(1048 - box.height / 2, settings.y * 10.8));
    if (settings.motion === 'right') x = -box.width / 2 + (1920 + box.width) * progress;
    if (settings.motion === 'left') x = 1920 + box.width / 2 - (1920 + box.width) * progress;
    if (settings.motion === 'down') y = -box.height / 2 + (1080 + box.height) * progress;
    if (settings.motion === 'up') y = 1080 + box.height / 2 - (1080 + box.height) * progress;
    ctx.globalAlpha = settings.motion === 'fade' && settings.duration !== 0 ? Math.max(0, Math.min(1, timing.elapsed / 0.35, (settings.duration - timing.elapsed) / 0.35)) : 1;
    ctx.font = '700 ' + box.size + 'px "' + settings.font + '"';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = settings.color; ctx.strokeStyle = '#12151d'; ctx.lineWidth = Math.max(2, box.size / 18); ctx.lineJoin = 'round';
    ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowOffsetY = 4; ctx.shadowBlur = 12;
    box.rows.forEach(function (row, index) {
      var yy = y + (index - (box.rows.length - 1) / 2) * box.size * 1.35;
      ctx.strokeText(row, x, yy); ctx.fillText(row, x, yy);
    });
    ctx.restore();
  }
  function template(input) {
    object(input, '模板');
    if (typeof input.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(input.id)) throw Error('模板 ID 无效');
    var settings = normalize(input.settings);
    return { id: input.id, title: text(input.title, 40, '模板名称', false),
      text: text(input.text, 280, '模板文字', false), settings: settings };
  }
  function documentValue(input) {
    object(input, '模板文件');
    if (input.version !== 1 || !Array.isArray(input.templates) || input.templates.length > 100) throw Error('模板文件版本无效或超过100个');
    var ids = Object.create(null);
    var templates = input.templates.map(function (value) {
      var item = template(value);
      if (own(ids, item.id)) throw Error('模板 ID 重复');
      ids[item.id] = true;
      return item;
    });
    return { version: 1, templates: templates };
  }
  function parse(raw) {
    if (typeof raw !== 'string' || raw.length > 1024 * 1024) throw Error('模板 JSON 须小于1MB');
    var value;
    try { value = JSON.parse(raw); } catch (_) { throw Error('模板 JSON 无法读取，请检查文件'); }
    return documentValue(value);
  }
  function createStore(storage) {
    function load() {
      var raw = storage.getItem(storageKey);
      return raw === null ? { version: 1, templates: [] } : parse(raw);
    }
    function save(value) {
      var checked = documentValue(value);
      // Write only after complete validation. Quota failures preserve the previous stored value.
      storage.setItem(storageKey, JSON.stringify(checked));
      return checked.templates;
    }
    function change(update) {
      var value = load();
      update(value.templates);
      return save(value);
    }
    function indexOf(items, id) {
      var index = items.findIndex(function (item) { return item.id === id; });
      if (index < 0) throw Error('未找到自定义模板');
      return index;
    }
    return {
      list: function () { return load().templates; },
      put: function (input) {
        var item = template(input);
        return change(function (items) {
          var index = items.findIndex(function (entry) { return entry.id === item.id; });
          if (index < 0) items.push(item); else items[index] = item;
        });
      },
      rename: function (id, title) { return change(function (items) { items[indexOf(items, id)].title = title; }); },
      remove: function (id) { return change(function (items) { items.splice(indexOf(items, id), 1); }); },
      move: function (id, offset) {
        if (offset !== -1 && offset !== 1) throw Error('排序方向无效');
        return change(function (items) {
          var index = indexOf(items, id), target = index + offset;
          if (target < 0 || target >= items.length) return;
          var item = items.splice(index, 1)[0]; items.splice(target, 0, item);
        });
      },
      exportJSON: function () { return JSON.stringify(load(), null, 2); },
      importJSON: function (raw) {
        var incoming = parse(raw).templates;
        return change(function (items) {
          incoming.forEach(function (item) {
            var old = items.find(function (existing) { return existing.id === item.id; });
            if (old) {
              if (JSON.stringify(old) !== JSON.stringify(item)) throw Error('模板 ID 冲突，请重命名文件中的 ID 后重试');
            } else items.push(item);
          });
        });
      }
    };
  }
  return { defaults: defaults, fonts: fonts, motions: motions, normalize: normalize, substitute: substitute,
    phase: phase, layout: layout, paint: paint, template: template, parse: parse, createStore: createStore, storageKey: storageKey };
});

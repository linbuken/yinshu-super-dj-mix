(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YinshuTimeline = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MIN = 0.04;

  function offsetOf(clip, delta) {
    const length = (Number(clip.sourceOut) || 0) - (Number(clip.sourceIn) || 0);
    if (!(length > 0)) return 0;
    const value = (Number(clip.sourceOffset) || 0) + delta;
    return ((value % length) + length) % length;
  }

  function validate(input, assets, duration = Infinity) {
    if (!Array.isArray(input) || input.length > 2000) throw new Error('时间轴片段数量无效');
    const ids = new Set();
    let previousEnd = 0;
    return input.map(c => {
      const asset = assets.find(a => a.id === c.assetId);
      if (!asset) throw new Error('时间轴里有素材已被删除');
      if (typeof c.id !== 'string' || !c.id || ids.has(c.id)) throw new Error('时间轴片段编号无效');
      if (![c.start, c.end].every(Number.isFinite)) throw new Error('时间轴片段位置无效');
      if (c.start < previousEnd - 0.000001) throw new Error('时间轴片段重叠');
      if (c.end - c.start < MIN) throw new Error('片段至少保留 0.04 秒');
      if (c.end > duration + 0.05) throw new Error('时间轴片段超出歌曲范围');
      const isImage = asset.kind === 'image';
      const sourceIn = isImage ? 0 : Math.max(0, Number(c.sourceIn) || 0);
      const sourceOut = isImage ? null : Math.min(asset.duration, Number(c.sourceOut) || asset.duration);
      if (!isImage && sourceOut - sourceIn < MIN) throw new Error('片段源视频范围无效');
      const length = isImage ? 0 : sourceOut - sourceIn;
      const sourceOffset = length > 0
        ? Math.min(length - MIN, Math.max(0, Number(c.sourceOffset) || 0))
        : 0;
      ids.add(c.id);
      previousEnd = c.end;
      return {
        id: c.id,
        assetId: c.assetId,
        start: Math.max(0, c.start),
        end: c.end,
        sourceIn,
        sourceOut,
        sourceOffset,
        speed: 1
      };
    });
  }

  function split(clips, id, at, newId) {
    const i = clips.findIndex(c => c.id === id), c = clips[i];
    if (!c) throw new Error('请先选中一个片段');
    if (!Number.isFinite(at) || at - c.start < MIN || c.end - at < MIN) {
      throw new Error('请把播放头放在选中片段内部，左右各至少 0.04 秒');
    }
    return [
      ...clips.slice(0, i),
      { ...c, end: at },
      { ...c, id: newId, start: at, sourceOffset: offsetOf(c, at - c.start) },
      ...clips.slice(i + 1)
    ];
  }

  function resize(clips, id, edge, time, duration) {
    const i = clips.findIndex(c => c.id === id), c = clips[i];
    if (!c || !Number.isFinite(time)) throw new Error('未选中片段');
    if (!['start', 'end'].includes(edge)) throw new Error('裁剪方向无效');
    const next = clips.map(x => ({ ...x })), n = next[i];
    if (edge === 'start') {
      n.start = Math.max(next[i - 1] ? next[i - 1].end : 0, Math.min(c.end - MIN, time));
      n.sourceOffset = offsetOf(c, n.start - c.start);
    } else {
      n.end = Math.min(next[i + 1] ? next[i + 1].start : duration, Math.max(c.start + MIN, time));
    }
    return next;
  }

  function gaps(clips, duration) {
    const result = [];
    let at = 0;
    for (const c of clips) {
      if (c.start > at + 0.000001) result.push({ start: at, end: c.start });
      at = Math.max(at, c.end);
    }
    if (duration > at + 0.000001) result.push({ start: at, end: duration });
    return result;
  }

  /** 在时间点放入新片段；重叠部分被替换，其他片段自动让位。 */
  function place(clips, asset, at, length, duration, newId) {
    if (!asset) throw new Error('请选择素材');
    if (!Number.isFinite(at) || at < 0 || !Number.isFinite(length) || length < MIN) throw new Error('片段位置无效');
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('请先导入歌曲');
    const end = Math.min(duration, at + length);
    if (end - at < MIN) throw new Error('没有可放置的空间');
    const next = [];
    for (const clip of clips) {
      if (clip.end <= at + 0.000001 || clip.start >= end - 0.000001) {
        next.push({ ...clip });
        continue;
      }
      if (at - clip.start >= MIN) next.push({ ...clip, end: at });
      if (clip.end - end >= MIN) next.push({ ...clip, id: newId(), start: end, sourceOffset: offsetOf(clip, end - clip.start) });
    }
    next.push({
      id: newId(), assetId: asset.id, start: at, end,
      sourceIn: 0, sourceOut: asset.kind === 'image' ? null : asset.duration,
      sourceOffset: 0, speed: 1
    });
    return next.sort((a, b) => a.start - b.start);
  }

  function fill(clips, asset, duration, newId, max = 500) {
    if (!asset || !Number.isFinite(duration) || duration <= 0) return clips;
    const list = clips.slice();
    let at = list.length ? list[list.length - 1].end : 0;
    while (at < duration - 0.000001 && list.length < max) {
      const length = Math.min(asset.duration || duration, duration - at);
      if (length < MIN) break;
      list.push({
        id: newId(), assetId: asset.id, start: at, end: at + length,
        sourceIn: 0, sourceOut: asset.kind === 'image' ? null : asset.duration,
        sourceOffset: 0, speed: 1
      });
      at += length;
    }
    return list;
  }

  /**
   * 用多个素材重排整首背景。
   * mode=equal：每个素材各占一段，均分歌曲时长；mode=fixed：按 interval 秒轮换素材。
   */
  function arrange(assets, duration, mode, interval, newId, max = 2000) {
    const list = (assets || []).filter(a => a && a.duration > 0);
    if (!list.length || !Number.isFinite(duration) || duration <= 0) return [];
    const out = [];
    if (mode === 'equal') {
      const each = duration / list.length;
      for (const asset of list) {
        if (out.length >= max) break;
        const start = out.length ? out[out.length - 1].end : 0;
        const end = out.length === list.length - 1 ? duration : start + each;
        if (end - start < MIN) continue;
        out.push({
          id: newId(), assetId: asset.id, start, end,
          sourceIn: 0, sourceOut: asset.kind === 'image' ? null : asset.duration,
          sourceOffset: 0, speed: 1
        });
      }
      return out;
    }
    const step = Math.max(MIN, Number(interval) || 10);
    let at = 0, i = 0;
    while (at < duration - 0.000001 && out.length < max) {
      const asset = list[i % list.length];
      const end = Math.min(duration, at + step);
      if (end - at < MIN) break;
      out.push({
        id: newId(), assetId: asset.id, start: at, end,
        sourceIn: 0, sourceOut: asset.kind === 'image' ? null : asset.duration,
        sourceOffset: 0, speed: 1
      });
      at = end;
      i++;
    }
    return out;
  }

  return { validate, split, resize, gaps, place, fill, arrange, MIN, offsetOf };
});
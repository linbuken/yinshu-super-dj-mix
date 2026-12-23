'use strict';
/**
 * 工程（项目）存储：把「音频 + 时间轴 + 样式」落盘，重启后仍可打开继续编辑/导出。
 *
 * 文件：<DATA_DIR>/projects/<id>.json
 * 音频：<DATA_DIR>/audio/<audioId><ext>（沿用现有目录）
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SCHEMA = 1;

function makeStore(dataDir) {
  const ROOT = path.resolve(dataDir);
  const DIR = path.join(ROOT, 'projects');
  const AUDIO_DIR = path.join(ROOT, 'audio');
  fs.mkdirSync(DIR, { recursive: true });
  fs.mkdirSync(AUDIO_DIR, { recursive: true });

  const file = id => path.join(DIR, id + '.json');
  const safeId = id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
  const AUDIO_PATHS = path.join(ROOT, 'audio-paths.json');
  let audioPaths = {};
  try {
    const j = JSON.parse(fs.readFileSync(AUDIO_PATHS, 'utf8'));
    if (j && j.version === 1 && j.entries && typeof j.entries === 'object') audioPaths = j.entries;
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[project] 音频路径映射读取失败：', e.message);
  }
  function saveAudioPaths() {
    try {
      const tmp = AUDIO_PATHS + '.' + crypto.randomUUID().slice(0, 8) + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries: audioPaths }, null, 0), 'utf8');
      fs.renameSync(tmp, AUDIO_PATHS);
    } catch (e) { console.warn('[project] 音频路径映射写入失败：', e.message); }
  }
  function rememberAudio(audioId, filePath) {
    if (!safeId(audioId) || !filePath) return;
    let abs;
    try { abs = path.resolve(String(filePath)); } catch { return; }
    audioPaths[audioId] = { path: abs, at: Date.now() };
    saveAudioPaths();
  }
  function forgetAudio(audioId) {
    if (!audioId || !audioPaths[audioId]) return;
    delete audioPaths[audioId];
    saveAudioPaths();
  }
  function managedAudio(filePath) {
    try {
      const rel = path.relative(path.resolve(AUDIO_DIR), path.resolve(String(filePath || '')));
      return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
    } catch { return false; }
  }

  /** 背景时间轴片段：只保留位置/源裁剪等纯数据，素材文件另行校验 */
  function normalizeClips(input) {
    if (!Array.isArray(input)) return [];
    const out = [];
    let previousEnd = 0;
    for (const c of input.slice(0, 2000)) {
      if (!c || typeof c.assetId !== 'string' || !c.assetId) continue;
      const start = Number(c.start), end = Number(c.end);
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      if (start < previousEnd - 0.000001 || end - start < 0.04 || start < 0) continue;
      out.push({
        id: typeof c.id === 'string' && c.id ? c.id.slice(0, 80) : crypto.randomUUID(),
        assetId: c.assetId.slice(0, 80),
        start,
        end,
        sourceIn: Math.max(0, Number(c.sourceIn) || 0),
        sourceOut: Number.isFinite(Number(c.sourceOut)) ? Math.max(0, Number(c.sourceOut)) : null,
        sourceOffset: Math.max(0, Number(c.sourceOffset) || 0)
      });
      previousEnd = end;
    }
    return out;
  }

  /**
   * 找到该 audioId 对应的音频文件：
   *  - 优先用 audio-paths.json 里记录的原文件路径（识别时直接引用，不再整首复制到 data/audio）；
   *  - 原文件不在了再回退旧的 data/audio/<audioId>.<ext> 副本（兼容历史数据/上传文件）。
   */
  function findAudio(audioId) {
    if (!safeId(audioId)) return null;
    const mapped = audioPaths[audioId] && audioPaths[audioId].path;
    if (mapped) {
      try { if (fs.statSync(mapped).isFile()) return mapped; } catch {}
    }
    if (!fs.existsSync(AUDIO_DIR)) return null;
    const hit = fs.readdirSync(AUDIO_DIR).find(f => f.startsWith(audioId + '.'));
    return hit ? path.join(AUDIO_DIR, hit) : null;
  }

  function list() {
    if (!fs.existsSync(DIR)) return [];
    const out = [];
    for (const f of fs.readdirSync(DIR)) {
      if (!f.endsWith('.json')) continue;
      try {
        const p = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
        out.push({
          id: p.id,
          name: p.name,
          updatedAt: p.updatedAt,
          createdAt: p.createdAt,
          lineCount: (p.timeline && p.timeline.segments ? p.timeline.segments.length : 0),
          durationMs: (p.timeline && p.timeline.durationMs) || 0,
          audioId: p.audioId || null,
          audioName: (p.audio && p.audio.name) || '',
          hasAudio: !!(p.audio && (p.audio.remoteUrl || findAudio(p.audioId))),
          source: p.source || 'asr'
        });
      } catch { /* 坏文件忽略 */ }
    }
    return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function load(id) {
    if (!safeId(id)) return null;
    try {
      const p = JSON.parse(fs.readFileSync(file(id), 'utf8'));
      if (!p || p.schema !== SCHEMA) return null;
      return p;
    } catch {
      return null;
    }
  }

  /** 保存/更新工程；id 缺省时新建 */
  function save(input) {
    const id = safeId(input.id) ? input.id : crypto.randomUUID();
    const now = Date.now();
    const prev = load(id);
    const timeline = input.timeline && typeof input.timeline === 'object' ? input.timeline : null;
    if (!timeline || !Array.isArray(timeline.segments)) throw new Error('缺少时间轴');

    const audio = input.audio || {};
    const keepRef = !!(prev && prev.meta && prev.meta.referenceCalibration);
    const inputRef = input.meta && input.meta.referenceCalibration;
    const meta = {
        model: (input.meta && input.meta.model) || null,
        taskId: (input.meta && input.meta.taskId) || null
      };
    if (inputRef) meta.referenceCalibration = inputRef;
    else if (keepRef) meta.referenceCalibration = prev.meta.referenceCalibration;
    // 没有显式携带 style 时沿用上一次保存的 style
    const p = {
      schema: SCHEMA,
      id,
      name: String(input.name || prev?.name || '未命名工程').slice(0, 120),
      audioId: input.audioId || prev?.audioId || null,
      audio: {
        name: String(audio.name || '').slice(0, 240),
        mime: audio.mime || null,
        durationMs: Number(audio.durationMs) || (timeline.durationMs || 0),
        remoteUrl: typeof audio.remoteUrl === 'string' ? audio.remoteUrl.slice(0, 2000) : null
      },
      timeline,
      backgroundClips: normalizeClips(input.backgroundClips),
      style: input.style || (prev && prev.style) || null,
      source: input.source || (prev && prev.source) || 'asr',
      meta,
      createdAt: prev ? prev.createdAt : now,
      updatedAt: now
    };
    const tmp = file(id) + '.' + crypto.randomUUID().slice(0, 8) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(p), 'utf8');
    fs.renameSync(tmp, file(id));
    return p;
  }

  /** 删除工程；purgeAudio=true 时只清理 data/audio 里我们自己的副本，绝不删除用户的原音频 */
  function remove(id, purgeAudio) {
    if (!safeId(id)) return false;
    const p = load(id);
    try { fs.unlinkSync(file(id)); } catch {}
    if (purgeAudio && p && p.audioId) {
      const mapped = audioPaths[p.audioId] && audioPaths[p.audioId].path;
      if (mapped && managedAudio(mapped)) { try { fs.unlinkSync(mapped); } catch {} }
      try {
        if (fs.existsSync(AUDIO_DIR)) {
          for (const f of fs.readdirSync(AUDIO_DIR)) {
            if (f.startsWith(p.audioId + '.')) { try { fs.unlinkSync(path.join(AUDIO_DIR, f)); } catch {} }
          }
        }
      } catch {}
      forgetAudio(p.audioId);
    }
    return true;
  }

  return { DIR, AUDIO_DIR, list, load, save, remove, findAudio, rememberAudio, forgetAudio, managedAudio, safeId, SCHEMA };
}

module.exports = { makeStore, SCHEMA };

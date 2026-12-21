#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""音术 Super DJ Mix · 本地 AI 串烧分析 worker（纯本机离线）

能力：
  1. Beat This! 节拍/强拍跟踪，校正 BPM 与网格落点（MIT）
  2. All-In-One 结构分析，识别人声/前奏/主歌/副歌/间奏/尾奏边界（MIT，CPU 纯 PyTorch 前向）
  3. 复用已有本地 AI 分轨结果（或按需本地分轨），分析人声区间、鼓点能量与推荐 Drop 点

只通过 stdout 的 @@EVENT JSON 行与 Node 通信。
"""
import argparse
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import numpy as np

VERSION = '1.0.0'
FPS = 100
SAMPLE_RATE = 44100
HOP = 441
FRAME = 2048
FMIN = 30.0
FMAX = 17000.0
FREF = 440.0
BANDS_PER_OCTAVE = 12

LABEL_ZH = {
    'intro': '前奏', 'outro': '尾奏', 'verse': '主歌', 'chorus': '副歌',
    'break': '空拍', 'bridge': '桥段', 'inst': '间奏', 'solo': '独奏',
    'start': '开头', 'end': '结尾',
}
LABEL_KIND = {
    'intro': 'intro', 'outro': 'outro', 'verse': 'verse', 'chorus': 'chorus',
    'break': 'inst', 'bridge': 'inst', 'inst': 'inst', 'solo': 'inst',
}


def setup_stdio():
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
        sys.stderr.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass


def emit(event):
    print('@@EVENT ' + json.dumps(event, ensure_ascii=False), flush=True)


def run_ffmpeg(ffmpeg, args):
    cmd = [ffmpeg, '-y', '-hide_banner', '-v', 'error', '-nostdin'] + list(args)
    p = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    if p.returncode != 0:
        err = p.stderr.decode('utf-8', 'replace').strip().splitlines()
        raise RuntimeError('ffmpeg 处理失败：' + (' | '.join(err[-2:]) if err else ('退出码 ' + str(p.returncode))))


def decode_mono(ffmpeg, src, dst, sr=44100):
    run_ffmpeg(ffmpeg, ['-i', str(src), '-vn', '-ac', '1', '-ar', str(sr), '-c:a', 'pcm_f32le', str(dst)])
    import soundfile as sf
    data, _ = sf.read(str(dst), dtype='float32', always_2d=False)
    if data.ndim > 1:
        data = data.mean(axis=1)
    return np.asarray(data, dtype=np.float32)


def build_madmom_log_filterbank():
    """与 madmom LogarithmicFilterbank(12, 30, 17000, 440, norm=True, unique=True) 一致。"""
    bin_freq = np.arange(1024, dtype=np.float64) * (SAMPLE_RATE / float(FRAME))
    left = np.floor(np.log2(FMIN / FREF) * BANDS_PER_OCTAVE)
    right = np.ceil(np.log2(FMAX / FREF) * BANDS_PER_OCTAVE)
    freqs = FREF * 2.0 ** (np.arange(left, right) / float(BANDS_PER_OCTAVE))
    freqs = freqs[np.searchsorted(freqs, FMIN):]
    freqs = freqs[:np.searchsorted(freqs, FMAX, 'right')]
    idx = bin_freq.searchsorted(freqs)
    idx = np.clip(idx, 1, len(bin_freq) - 1)
    lf = bin_freq[idx - 1]
    rf = bin_freq[idx]
    idx = idx - (freqs - lf < rf - freqs)
    bins = np.unique(idx.astype(int))
    filters = []
    for i in range(len(bins) - 2):
        start, center, stop = int(bins[i]), int(bins[i + 1]), int(bins[i + 2])
        if not start <= center < stop:
            continue
        if stop - start < 2:
            center = start
            stop = start + 1
        center_rel = center - start
        stop_rel = stop - start
        data = np.zeros(stop_rel, dtype=np.float64)
        if center_rel > 0:
            data[:center_rel] = np.linspace(0, 1, center_rel, endpoint=False)
        data[center_rel:] = np.linspace(1, 0, stop_rel - center_rel, endpoint=False)
        s = data.sum()
        if s > 0:
            data /= s
        filters.append((start, data))
    fb = np.zeros((1024, len(filters)), dtype=np.float32)
    for j, (start, data) in enumerate(filters):
        end = min(1024, start + len(data))
        fb[start:end, j] = data[:end - start]
    return fb


def spectrogram_frames(signal, fb, max_frames=None):
    import torch
    x = torch.from_numpy(np.asarray(signal, dtype=np.float32))
    if max_frames is not None and len(x) > max_frames * HOP + FRAME:
        x = x[:max_frames * HOP + FRAME]
    win = torch.hann_window(FRAME, periodic=False)
    stft = torch.stft(x, n_fft=FRAME, hop_length=HOP, window=win, center=True,
                      pad_mode='constant', return_complex=True)
    mag = stft.abs().transpose(0, 1).contiguous().numpy()
    mag = mag[:, :fb.shape[0]]
    filtered = mag @ fb
    return np.log1p(np.maximum(filtered, 0.0)).astype(np.float32)


def simple_lowpass_bass(x, sr=44100, cutoff=150.0):
    try:
        import torch
        import torchaudio.functional as AF
        t = torch.from_numpy(np.asarray(x, dtype=np.float32))
        y = AF.lowpass(t, sr, cutoff)
        return y.numpy()
    except Exception:
        # 一阶平滑近似
        n = max(1, int(sr / max(1.0, cutoff * 4)))
        kernel = np.ones(n, dtype=np.float32) / float(n)
        return np.convolve(np.asarray(x, dtype=np.float32), kernel, mode='same').astype(np.float32)


def rms_envelope(x, sr=44100, step=0.1):
    hop = max(1, int(sr * step))
    n = max(1, len(x) // hop)
    arr = np.asarray(x[:n * hop], dtype=np.float32).reshape(n, hop)
    return np.sqrt(np.mean(arr * arr, axis=1) + 1e-12)


def normalize_env(env):
    env = np.asarray(env, dtype=np.float32)
    if env.size == 0:
        return env
    k = max(1, env.size // 8)
    ref = float(np.percentile(env, 92))
    if ref < 1e-6:
        ref = float(env.max()) or 1.0
    return np.clip(env / ref, 0.0, 1.5)


def ranges_from_activity(active, step=0.1, min_len=0.5, merge_gap=0.7):
    out = []
    start = None
    for i, flag in enumerate(active):
        if flag and start is None:
            start = i * step
        elif not flag and start is not None:
            end = i * step
            if end - start >= min_len:
                out.append([round(start, 2), round(end, 2)])
            start = None
    if start is not None:
        end = len(active) * step
        if end - start >= min_len:
            out.append([round(start, 2), round(end, 2)])
    merged = []
    for seg in out:
        if merged and seg[0] - merged[-1][1] <= merge_gap:
            merged[-1][1] = seg[1]
        else:
            merged.append(seg)
    return merged


def pick_boundaries(prob, duration, threshold=0.05, min_gap=8.0, max_candidates=16):
    p = np.asarray(prob, dtype=np.float32)
    if p.size == 0:
        return []
    n = p.size
    # 短暂平滑，避免单帧毛刺
    if n > 9:
        ker = np.ones(9, dtype=np.float32) / 9.0
        p = np.convolve(p, ker, mode='same')
    # 贪心选取互不相邻的峰（对应 All-In-One 的 12 秒峰窗与 0.05 门限）
    order = np.argsort(p)[::-1]
    accepted = []
    min_gap_frames = int(min_gap * FPS)
    for idx in order[:20000]:
        if p[idx] < threshold:
            break
        t = float(idx) / FPS
        if t < 2.0 or t > duration - 2.0:
            continue
        if any(abs(idx - a) < min_gap_frames for a in accepted):
            continue
        accepted.append(int(idx))
        if len(accepted) >= max_candidates:
            break
    accepted.sort()
    return [round(float(i) / FPS, 2) for i in accepted]


def main():
    setup_stdio()
    started = time.monotonic()
    ap = argparse.ArgumentParser()
    ap.add_argument('--input', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--ffmpeg', required=True)
    ap.add_argument('--beat-model', required=True)
    ap.add_argument('--aio-model', required=True)
    ap.add_argument('--demucs-model-dir', default='')
    ap.add_argument('--sep-cache-dir', default='')
    ap.add_argument('--cache-version', default='')
    ap.add_argument('--threads', type=int, default=4)
    ap.add_argument('--skip-structure', action='store_true')
    ap.add_argument('--skip-beats', action='store_true')
    args = ap.parse_args()

    threads = max(1, min(args.threads, os.cpu_count() or 2))
    os.environ.setdefault('OMP_NUM_THREADS', str(threads))
    os.environ.setdefault('MKL_NUM_THREADS', str(threads))
    import torch
    torch.set_num_threads(threads)

    input_path = Path(args.input)
    if not input_path.is_file():
        raise RuntimeError('音频文件不存在：' + str(input_path))
    ffmpeg = args.ffmpeg
    if not Path(ffmpeg).is_file():
        raise RuntimeError('找不到 ffmpeg：' + str(ffmpeg))

    tmp = Path(tempfile.mkdtemp(prefix='yinshu-medley-ai-'))
    result = {
        'ok': True,
        'version': VERSION,
        'cacheVersion': args.cache_version or VERSION,
        'input': str(input_path),
        'engines': {'beatReady': False, 'structureReady': False, 'stemsReady': False, 'usedSeparationCache': False},
        'beats': [], 'downbeats': [], 'grid': None, 'sections': [], 'structure': None,
        'stemFeatures': None, 'warnings': [],
    }

    try:
        # ---------- 1. 解码 ----------
        emit({'type': 'stage', 'text': 'AI 音频解码…', 'progress': 4})
        decode_wav = tmp / 'input_44k.wav'
        run_ffmpeg(ffmpeg, ['-i', str(input_path), '-vn', '-ac', '1', '-ar', '44100', '-c:a', 'pcm_f32le', str(decode_wav)])
        import soundfile as sf
        mono44, sr44 = sf.read(str(decode_wav), dtype='float32', always_2d=False)
        if mono44.ndim > 1:
            mono44 = mono44.mean(axis=1)
        duration = float(len(mono44)) / float(sr44 or 44100)
        if duration < 2.0:
            raise RuntimeError('音频过短，无法进行 AI 串烧分析')
        result['duration'] = round(duration, 2)

        # ---------- 2. Beat This! 节拍/强拍 ----------
        if not args.skip_beats:
            try:
                emit({'type': 'stage', 'text': 'AI 节拍与落点校正…', 'progress': 12})
                beat_wav = tmp / 'input_22k.wav'
                run_ffmpeg(ffmpeg, ['-i', str(input_path), '-vn', '-ac', '1', '-ar', '22050', '-c:a', 'pcm_s16le', str(beat_wav)])
                from beat_this.inference import File2Beats
                f2b = File2Beats(checkpoint_path=args.beat_model, device='cpu', dbn=False)
                beats, downbeats = f2b(str(beat_wav))
                beats = [round(float(x), 3) for x in np.asarray(beats, dtype=np.float32).tolist()]
                downbeats = [round(float(x), 3) for x in np.asarray(downbeats, dtype=np.float32).tolist()]
                if len(beats) >= 8:
                    bdiff = np.diff(np.asarray(beats, dtype=np.float64))
                    bdiff = bdiff[(bdiff > 0.22) & (bdiff < 1.2)]
                    if bdiff.size:
                        beat_sec = float(np.median(bdiff))
                        bpm = 60.0 / beat_sec
                        while bpm < 70.0:
                            bpm *= 2.0
                        while bpm > 180.0:
                            bpm /= 2.0
                        beat_sec = 60.0 / bpm
                        bar_sec = beat_sec * 4.0
                        first_beat = downbeats[0] if downbeats else beats[0]
                        # 网格从第一个强拍起算，对齐到全曲首拍之前的强拍
                        if downbeats:
                            first_beat = downbeats[0]
                            while first_beat - bar_sec >= 0:
                                first_beat -= bar_sec
                        jitter = float(np.median(np.abs(np.diff(np.asarray(beats, dtype=np.float64)) - beat_sec))) * 1000.0 if len(beats) > 3 else 0.0
                        stable = jitter < 45.0
                        beats_count = max(1, int(math.floor(max(0.0, duration - first_beat) / beat_sec)) + 1)
                        bars_count = max(1, int(math.ceil(beats_count / 4.0)))
                        result['beats'] = beats
                        result['downbeats'] = downbeats
                        result['bpm'] = round(bpm, 2)
                        result['grid'] = {
                            'bpm': round(bpm, 2),
                            'firstBeat': round(first_beat, 4),
                            'phraseFirstBar': round(first_beat, 4),
                            'phraseOffsetBars': 0,
                            'beatSec': round(beat_sec, 6),
                            'barSec': round(bar_sec, 6),
                            'downbeatPhase': 0,
                            'beatsCount': beats_count,
                            'barsCount': bars_count,
                            'constant': stable,
                            'stable': stable,
                            'jitterMs': round(jitter, 2),
                            'beatConcentration': 0.85 if stable else 0.55,
                            'maxPhaseDriftMs': round(jitter * 2.0, 2),
                            'source': 'ai-beat',
                        }
                        result['engines']['beatReady'] = True
            except Exception as exc:
                result['warnings'].append('节拍校正不可用：' + str(exc)[:200])

        # ---------- 3. 准备分轨（优先复用已有本地 AI 分轨） ----------
        stems = None
        sep_dir = Path(args.sep_cache_dir) if args.sep_cache_dir else None
        if sep_dir and all((sep_dir / n).is_file() for n in ('vocal.mp3', 'drums.mp3', 'instrumental.mp3')):
            emit({'type': 'stage', 'text': '复用已有本地分轨特征…', 'progress': 24})
            dec_dir = tmp / 'sep_dec'
            dec_dir.mkdir(parents=True, exist_ok=True)
            vocal = decode_mono(ffmpeg, sep_dir / 'vocal.mp3', dec_dir / 'v.wav')
            drums = decode_mono(ffmpeg, sep_dir / 'drums.mp3', dec_dir / 'd.wav')
            inst = decode_mono(ffmpeg, sep_dir / 'instrumental.mp3', dec_dir / 'i.wav')
            n = min(len(vocal), len(drums), len(inst), len(mono44))
            vocal, drums, inst = vocal[:n], drums[:n], inst[:n]
            residual = inst - drums
            bass = simple_lowpass_bass(residual)
            other = residual - bass
            stems = {'vocals': vocal, 'drums': drums, 'bass': bass, 'other': other}
            result['engines']['stemsReady'] = True
            result['engines']['usedSeparationCache'] = True
        elif not args.skip_structure and args.demucs_model_dir:
            try:
                emit({'type': 'stage', 'text': '本地 AI 分轨（用于人声/鼓点与结构特征）…', 'progress': 22})
                model_dir = Path(args.demucs_model_dir)
                os.environ['TORCH_HOME'] = str(model_dir)
                try:
                    torch.hub.set_dir(str(model_dir))
                except Exception:
                    pass
                from demucs.pretrained import get_model
                from demucs.apply import apply_model
                dmodel = get_model('htdemucs')
                dmodel.eval()
                d_sr = int(dmodel.samplerate)
                d_wav = tmp / 'input_demucs.wav'
                run_ffmpeg(ffmpeg, ['-i', str(input_path), '-vn', '-ar', str(d_sr), '-ac', str(dmodel.audio_channels), '-c:a', 'pcm_f32le', str(d_wav)])
                arr, _ = sf.read(str(d_wav), dtype='float32', always_2d=True)
                wav = torch.from_numpy(arr.T.copy())
                ref = wav.mean(0)
                mean = ref.mean()
                std = ref.std()
                if float(std) < 1e-7:
                    raise RuntimeError('输入音频为空或接近静音')
                norm = (wav - mean) / std
                with torch.no_grad():
                    out = apply_model(dmodel, norm[None], device='cpu', shifts=1, split=True, overlap=0.25, progress=False)[0]
                out = out * std + mean
                sr_res = d_sr
                stems = {}
                for name in ('vocals', 'drums', 'bass', 'other'):
                    idx = dmodel.sources.index(name)
                    data = out[idx].mean(dim=0).cpu().numpy().astype(np.float32)
                    if sr_res != 44100:
                        import soxr
                        data = soxr.resample(data, sr_res, 44100).astype(np.float32)
                    stems[name] = data
                result['engines']['stemsReady'] = True
            except Exception as exc:
                result['warnings'].append('本地分轨不可用：' + str(exc)[:200])
                stems = None
        else:
            result['warnings'].append('未找到已有分轨缓存，跳过人声/鼓点特征')

        # ---------- 4. 分轨特征（人声区间、鼓点能量、推荐 Drop） ----------
        if stems is not None:
            emit({'type': 'stage', 'text': '分析人声区间与鼓点能量…', 'progress': 34})
            env_v = normalize_env(rms_envelope(stems['vocals']))
            env_d = normalize_env(rms_envelope(stems['drums']))
            env_all = normalize_env(rms_envelope(mono44))
            n_env = min(len(env_v), len(env_d), len(env_all))
            env_v, env_d, env_all = env_v[:n_env], env_d[:n_env], env_all[:n_env]
            # 混合包络与平滑，得到稳健的人声活动区间
            if n_env >= 5:
                kern = np.ones(5, dtype=np.float32) / 5.0
                env_vs = np.convolve(env_v, kern, mode='same')
            else:
                env_vs = env_v
            active = env_vs > 0.16
            voice_segments = ranges_from_activity(active, step=0.1, min_len=0.6, merge_gap=0.8)
            drum_curve = env_d
            result['stemFeatures'] = {
                'voiceSegments': voice_segments,
                'vocalEnergyCurve': [round(float(v), 3) for v in env_vs[::max(1, n_env // 200)]],
                'drumEnergyCurve': [round(float(v), 3) for v in env_d[::max(1, n_env // 200)]],
                'energyCurve': [round(float(v), 3) for v in env_all[::max(1, n_env // 200)]],
                'stepSec': round(max(1, n_env // 200) * 0.1, 2),
            }

        # ---------- 5. All-In-One 结构分析 ----------
        if not args.skip_structure and stems is not None:
            try:
                emit({'type': 'stage', 'text': 'AI 歌曲结构分析中…', 'progress': 42})
                sys.path.insert(0, str(Path(__file__).resolve().parent / 'ai_runtime'))
                from omegaconf import OmegaConf
                from aio_core import AllInOne
                fb = build_madmom_log_filterbank()
                if fb.shape[1] != 81:
                    result['warnings'].append('结构分析频谱维度异常：' + str(fb.shape[1]))
                n = min(len(stems['bass']), len(stems['drums']), len(stems['other']), len(stems['vocals']))
                # 限制最长 10 分钟，防止极端长音频内存/耗时过大
                max_samples = 600 * 44100
                if n > max_samples:
                    n = max_samples
                specs = []
                for name in ('bass', 'drums', 'other', 'vocals'):
                    sig = stems[name][:n]
                    specs.append(spectrogram_frames(sig, fb))
                min_t = min(s.shape[0] for s in specs)
                spec_np = np.stack([s[:min_t] for s in specs], axis=0)  # (4, T, 81)
                emit({'type': 'stage', 'text': 'AI 结构推理中（约 1 分钟）…', 'progress': 52})
                ck = torch.load(args.aio_model, map_location='cpu', weights_only=False)
                cfg = OmegaConf.create(ck['config'])
                model = AllInOne(cfg)
                model.load_state_dict(ck['state_dict'], strict=True)
                model.eval()
                with torch.inference_mode():
                    logits = model(torch.from_numpy(spec_np).unsqueeze(0))
                prob_section = torch.sigmoid(logits.logits_section[0]).cpu().numpy()
                prob_fn = torch.softmax(logits.logits_function[0], dim=0).cpu().numpy()
                labels = ['start', 'end', 'intro', 'outro', 'break', 'bridge', 'inst', 'solo', 'verse', 'chorus']
                real_duration = min(duration, 600.0)
                bounds = [0.0] + pick_boundaries(prob_section, real_duration, threshold=0.05, min_gap=8.0) + [round(real_duration, 2)]
                bounds = sorted(set(bounds))
                sections = []
                for i in range(len(bounds) - 1):
                    a, b = bounds[i], bounds[i + 1]
                    if b - a < 1.2:
                        continue
                    fa = min(prob_fn.shape[1] - 1, int(a * FPS))
                    fb_idx = min(prob_fn.shape[1], max(fa + 1, int(b * FPS)))
                    mean_prob = prob_fn[:, fa:fb_idx].mean(axis=1)
                    # 抑制 start/end 两个边界类，在音乐标签中选最大
                    mean_prob = mean_prob[:2].sum() * 0 + mean_prob
                    best = int(np.argmax(mean_prob[2:])) + 2
                    label = labels[best]
                    sections.append({
                        'start': round(a, 2), 'end': round(b, 2),
                        'label': LABEL_ZH.get(label, label), 'kind': LABEL_KIND.get(label, 'inst'),
                        'rawLabel': label,
                    })
                # 合并相邻同标签
                merged = []
                for sec in sections:
                    if merged and merged[-1]['rawLabel'] == sec['rawLabel']:
                        merged[-1]['end'] = sec['end']
                    else:
                        merged.append(sec)
                result['sections'] = merged
                result['engines']['structureReady'] = len(merged) > 0
            except Exception as exc:
                result['warnings'].append('结构分析不可用：' + str(exc)[:240])

        # ---------- 6. 综合结构信息（交回现有 3.0.4 排歌/DSP 引擎） ----------
        emit({'type': 'stage', 'text': '汇总 AI 落点建议…', 'progress': 90})
        sections = result.get('sections') or []
        stem_feat = result.get('stemFeatures') or {}
        voice_segments = stem_feat.get('voiceSegments') or []
        if voice_segments:
            result['structure'] = {
                'voiceSegments': voice_segments,
                'aiSections': sections,
                'dropCandidates': [],
            }
            # 从 All-In-One 段落中找副歌，用鼓点能量挑最强的 Drop 起点
            chorus_secs = [s for s in sections if s.get('rawLabel') == 'chorus']
            env_d = np.asarray(stem_feat.get('drumEnergyCurve') or [], dtype=np.float32)
            step = float(stem_feat.get('stepSec') or 1.0)
            def energy_between(a, b):
                if env_d.size == 0:
                    return 0.0
                ia = max(0, int(a / step)); ib = min(env_d.size, max(ia + 1, int(b / step)))
                return float(env_d[ia:ib].mean()) if ib > ia else 0.0
            drop_candidates = []
            for sec in chorus_secs:
                val = energy_between(sec['start'], min(sec['end'], sec['start'] + 30.0))
                drop_candidates.append({'sec': round(float(sec['start']), 2), 'label': '副歌 Drop', 'score': round(val, 3)})
            # 也把器乐/桥段中鼓点最强处作为候选
            for sec in sections:
                if sec.get('rawLabel') in ('inst', 'break', 'solo'):
                    val = energy_between(sec['start'], min(sec['end'], sec['start'] + 16.0))
                    drop_candidates.append({'sec': round(float(sec['start']), 2), 'label': '间奏起鼓', 'score': round(val * 0.92, 3)})
            # 额外扫描整曲鼓点能量突变（Drop）
            if env_d.size > 40:
                win = max(5, int(10 / step))
                best = None
                for i in range(win, env_d.size - win, max(1, int(2 / step))):
                    before = float(env_d[i - win:i].mean())
                    after = float(env_d[i:i + win].mean())
                    delta = after - before
                    t = i * step
                    if t > 8 and t < duration - 12 and delta > 0.12:
                        cand = {'sec': round(t, 2), 'label': '鼓点能量突变', 'score': round(delta, 3)}
                        if best is None or delta > best['score']:
                            best = cand
                if best:
                    drop_candidates.append(best)
            drop_candidates.sort(key=lambda x: x['score'], reverse=True)
            # 去重
            top = []
            for c in drop_candidates:
                if not any(abs(c['sec'] - x['sec']) < 4.0 for x in top):
                    top.append(c)
                if len(top) >= 5:
                    break
            result['structure']['dropCandidates'] = top
            result['structure']['dropTime'] = top[0]['sec'] if top else None
            if chorus_secs:
                first_ch = chorus_secs[0]
                usable = [s for s in chorus_secs if 0.2 * real_duration <= s['start'] <= real_duration - 24.0]
                if not usable:
                    usable = [s for s in chorus_secs if s['start'] <= real_duration - 12.0] or chorus_secs
                strongest = max(
                    usable,
                    key=lambda s: energy_between(s['start'], min(s['end'], s['start'] + 30.0))
                    + 0.08 * (1.0 - abs((s['start'] / max(1.0, real_duration)) - 0.55) * 2.0),
                )
                result['structure']['chorusStart'] = round(float(first_ch['start']), 2)
                result['structure']['chorusEnd'] = round(float(strongest['end']), 2)
                result['structure']['dropTime'] = round(float(strongest['start']), 2)
                # 保证推荐主 Drop 位于候选首位
                result['structure']['dropCandidates'].insert(0, {
                    'sec': round(float(strongest['start']), 2), 'label': 'AI 副歌 Drop', 'score': 1.0
                })
            if voice_segments:
                result['structure']['firstVocalStart'] = voice_segments[0][0]
                result['structure']['lastVocalEnd'] = voice_segments[-1][1]
            result['structure']['summary'] = ' · '.join([
                f"AI 识别 {len(sections)} 个段落",
                f"{len(voice_segments)} 段人声",
                (f"BPM {result['bpm']}" if result.get('bpm') else ''),
                (f"Drop {result['structure']['dropTime']}s" if result['structure'].get('dropTime') is not None else '暂无推荐 Drop'),
            ])
            result['structure']['summary'] = result['structure']['summary'].replace(' ·  · ', ' · ')

        if not result['engines']['beatReady'] and not result['engines']['structureReady'] and not result['engines']['stemsReady']:
            raise RuntimeError('本地 AI 辅助暂不可用：' + '；'.join(result['warnings'] or ['模型未就绪']))

        result['seconds'] = round(time.monotonic() - started, 2)
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')
        emit({'type': 'done', 'out': str(out_path), 'seconds': result['seconds'],
              'engines': result['engines'], 'summary': (result.get('structure') or {}).get('summary', '')})
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        msg = str(exc) or exc.__class__.__name__
        emit({'type': 'error', 'error': msg})
        try:
            sys.stderr.write(msg + '\n')
            sys.stderr.flush()
        except Exception:
            pass
        sys.exit(1)
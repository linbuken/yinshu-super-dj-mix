#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
音术 Super DJ Mix · 本地 AI 人声分离 worker
模型：Demucs htdemucs（Hybrid Transformer Demucs，checkpoint 955717e8-8726e21a.th）
输出：人声(vocal) / 伴奏(instrumental) / 鼓点(drums)

只通过 stdout 的 @@EVENT JSON 行与 Node 通信；tqdm 进度条写到 stderr 由 Node 解析。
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

CHECKPOINT = '955717e8-8726e21a.th'
STEM_NAMES = ('vocal', 'instrumental', 'drums')
FORMAT_EXT = {'mp3': 'mp3', 'wav': 'wav', 'flac': 'flac'}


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


def main():
    setup_stdio()
    started = time.monotonic()
    ap = argparse.ArgumentParser()
    ap.add_argument('--input', required=True)
    ap.add_argument('--outdir', required=True)
    ap.add_argument('--ffmpeg', required=True)
    ap.add_argument('--model-dir', required=True, help='Demucs torch hub 目录，其下应有 checkpoints/955717e8-8726e21a.th')
    ap.add_argument('--format', default='mp3', choices=['mp3', 'wav', 'flac'])
    ap.add_argument('--threads', type=int, default=4)
    ap.add_argument('--max-seconds', type=float, default=600)
    args = ap.parse_args()

    input_path = Path(args.input)
    outdir = Path(args.outdir)
    ffmpeg = args.ffmpeg
    model_dir = Path(args.model_dir)
    fmt = args.format
    ext = FORMAT_EXT[fmt]

    if not input_path.is_file():
        raise RuntimeError('音频文件不存在：' + str(input_path))
    if not Path(ffmpeg).is_file():
        raise RuntimeError('找不到 ffmpeg：' + str(ffmpeg))
    ckpt = model_dir / 'checkpoints' / CHECKPOINT
    if not ckpt.is_file():
        raise RuntimeError('找不到本地 Demucs 模型文件：' + str(ckpt))

    # 让 demucs.pretrained.get_model('htdemucs') 只读取本地 checkpoint，绝不联网下载
    os.environ['TORCH_HOME'] = str(model_dir)
    os.environ.setdefault('OMP_NUM_THREADS', str(max(1, min(args.threads, os.cpu_count() or 2))))
    os.environ.setdefault('MKL_NUM_THREADS', os.environ['OMP_NUM_THREADS'])

    emit({'type': 'stage', 'text': '加载 Demucs htdemucs 模型…', 'progress': 3})
    import torch
    import soundfile as sf
    from demucs.pretrained import get_model
    from demucs.apply import apply_model

    torch.set_num_threads(max(1, min(args.threads, os.cpu_count() or 2)))
    try:
        torch.hub.set_dir(str(model_dir))
    except Exception:
        pass
    model = get_model('htdemucs')
    model.eval()

    tmp = Path(tempfile.mkdtemp(prefix='yinshu-sep-'))
    try:
        emit({'type': 'stage', 'text': '解码音频…', 'progress': 10})
        decoded = tmp / 'input.wav'
        run_ffmpeg(ffmpeg, [
            '-i', str(input_path), '-vn',
            '-ar', str(model.samplerate), '-ac', str(model.audio_channels),
            '-c:a', 'pcm_f32le', str(decoded)
        ])
        arr, sr = sf.read(str(decoded), dtype='float32', always_2d=True)
        if arr.ndim != 2 or arr.shape[0] == 0:
            raise RuntimeError('音频解码结果为空')
        duration = float(arr.shape[0]) / float(sr)
        if duration < 1.0:
            raise RuntimeError('当前本地 AI 分离支持 1 秒到 10 分钟音频（该音频过短）')
        if duration > args.max_seconds:
            mins = int(round(args.max_seconds / 60))
            raise RuntimeError(f'当前本地 AI 分离支持 1 秒到 {mins} 分钟音频（该音频 {int(duration)} 秒，可先截取片段）')

        # 与目标软件保持一致：双声道 float32、标准化 → htdemucs CPU 推理（shifts=1, split=True, overlap=0.25）
        wav = torch.from_numpy(arr.T.copy())
        ref = wav.mean(0)
        mean = ref.mean()
        std = ref.std()
        if float(std) < 1e-7:
            raise RuntimeError('输入音频为空或接近静音')
        normalized = (wav - mean) / std
        emit({'type': 'stage', 'text': 'AI 分离中（Demucs htdemucs）…', 'progress': 18})
        # 进度：按 htdemucs 的分段数量估算（segment≈7.8s，overlap=0.25），替换 apply_model 内部 tqdm 的迭代器
        seg = float(getattr(model, 'segment', 7.8) or 7.8)
        step = max(0.5, seg * 0.75)
        total_chunks = max(1, int(math.ceil(max(0.0, duration - seg) / step)) + 1)
        import types
        import demucs.apply as demucs_apply

        def _progress_tqdm(iterable, *a, **kw):
            def _gen():
                for idx, item in enumerate(iterable, 1):
                    yield item
                    pct = max(1, min(100, int(round(idx * 100.0 / total_chunks))))
                    emit({'type': 'progress', 'progress': 18 + round(pct * 0.76), 'text': f'AI 分离中 {pct}%'})
            return _gen()

        demucs_apply.tqdm = types.SimpleNamespace(tqdm=_progress_tqdm)
        with torch.no_grad():
            stems = apply_model(
                model, normalized[None], device='cpu', shifts=1, split=True,
                overlap=0.25, progress=True
            )[0]
        stems = stems * std + mean
        vocal = stems[model.sources.index('vocals')]
        instrumental = stems.sum(0) - vocal
        drums = stems[model.sources.index('drums')]

        # 三轨共用同一增益，避免单独归一化导致相对音量变化；峰值超过 0.98 时整体衰减
        peak = max(float(vocal.abs().max()), float(instrumental.abs().max()), float(drums.abs().max()))
        gain = max(1.0, peak / 0.98) if peak > 0 else 1.0

        emit({'type': 'stage', 'text': '编码输出文件…', 'progress': 96})
        outdir.mkdir(parents=True, exist_ok=True)
        outputs = {}
        for name, data in (('vocal', vocal), ('instrumental', instrumental), ('drums', drums)):
            data = (data / gain).clamp(-1.0, 1.0)
            temp_wav = tmp / (name + '.wav')
            sf.write(str(temp_wav), data.transpose(0, 1).cpu().numpy(), sr, subtype='PCM_24')
            final = outdir / f'{name}.{ext}'
            if fmt == 'mp3':
                codec = ['-c:a', 'libmp3lame', '-b:a', '320k']
            elif fmt == 'flac':
                codec = ['-c:a', 'flac']
            else:
                codec = ['-c:a', 'pcm_s16le']
            run_ffmpeg(ffmpeg, ['-i', str(temp_wav), *codec, str(final)])
            if not final.is_file() or final.stat().st_size < 128:
                raise RuntimeError(f'{name} 输出文件生成失败')
            outputs[name] = final.stat().st_size

        emit({
            'type': 'done',
            'files': outputs,
            'format': fmt,
            'durationSec': round(duration, 2),
            'seconds': round(time.monotonic() - started, 1),
        })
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
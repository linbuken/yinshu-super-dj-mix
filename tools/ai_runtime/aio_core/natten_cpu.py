# -*- coding: utf-8 -*-
"""NATTEN 1D/2D 邻域注意力的纯 PyTorch 前向实现（仅推理，CPU 可用）。

All-In-One 的 Dinat 模块只在前向推理时调用 natten1dqkrpb / natten1dav /
natten2dqkrpb / natten2dav。官方 natten 在 Windows/Python 3.12 上需要本地
编译 CUDA/C++ 扩展，因此这里按相同定义实现纯 PyTorch 版本，输入输出形状与
natten.functional 保持一致：
  q, k, v: (B, H, *spatial, D)
  rpb:     (H, 2K-1[, 2K-1])
  return:  attention (B, H, *spatial, K[^dims]) / context (B, H, *spatial, D)
"""
import torch


def _offsets(kernel_size, dilation):
    half = kernel_size // 2
    return [(i - half) * dilation for i in range(kernel_size)]


def natten1dqkrpb(query, key, rpb, kernel_size, dilation):
    b, h, n, d = query.shape
    k = int(kernel_size)
    offs = _offsets(k, int(dilation))
    out = []
    for idx, off in enumerate(offs):
        src = torch.arange(n, device=query.device) + off
        valid = (src >= 0) & (src < n)
        src_c = src.clamp(0, max(0, n - 1))
        kk = key.index_select(2, src_c)
        score = (query * kk).sum(dim=-1)
        score = torch.where(valid.view(1, 1, n), score, torch.full_like(score, -1e9))
        bias = rpb[:, idx].view(1, h, 1)
        out.append(score + bias)
    return torch.stack(out, dim=-1)


def natten1dav(attention, value, kernel_size, dilation):
    b, h, n, d = value.shape
    k = int(kernel_size)
    offs = _offsets(k, int(dilation))
    out = torch.zeros_like(value)
    for idx, off in enumerate(offs):
        src = torch.arange(n, device=value.device) + off
        valid = (src >= 0) & (src < n)
        src_c = src.clamp(0, max(0, n - 1))
        vv = value.index_select(2, src_c)
        vv = torch.where(valid.view(1, 1, n, 1), vv, torch.zeros_like(vv))
        out = out + attention[..., idx].unsqueeze(-1) * vv
    return out


def natten2dqkrpb(query, key, rpb, kernel_size, dilation):
    b, h, h1, w2, d = query.shape
    k = int(kernel_size)
    offs = _offsets(k, int(dilation))
    out = []
    for oi_idx, oi in enumerate(offs):
        src_i = torch.arange(h1, device=query.device) + oi
        valid_i = (src_i >= 0) & (src_i < h1)
        src_i_c = src_i.clamp(0, max(0, h1 - 1))
        for oj_idx, oj in enumerate(offs):
            src_j = torch.arange(w2, device=query.device) + oj
            valid_j = (src_j >= 0) & (src_j < w2)
            src_j_c = src_j.clamp(0, max(0, w2 - 1))
            kk = key.index_select(2, src_i_c).index_select(3, src_j_c)
            score = (query * kk).sum(dim=-1)
            valid = valid_i.view(1, 1, h1, 1) & valid_j.view(1, 1, 1, w2)
            score = torch.where(valid, score, torch.full_like(score, -1e9))
            bias = rpb[:, oi_idx, oj_idx].view(1, h, 1, 1)
            out.append(score + bias)
    return torch.stack(out, dim=-1)


def natten2dav(attention, value, kernel_size, dilation):
    b, h, h1, w2, d = value.shape
    k = int(kernel_size)
    offs = _offsets(k, int(dilation))
    out = torch.zeros_like(value)
    flat = 0
    for oi in offs:
        src_i = torch.arange(h1, device=value.device) + oi
        valid_i = (src_i >= 0) & (src_i < h1)
        src_i_c = src_i.clamp(0, max(0, h1 - 1))
        for oj in offs:
            src_j = torch.arange(w2, device=value.device) + oj
            valid_j = (src_j >= 0) & (src_j < w2)
            src_j_c = src_j.clamp(0, max(0, w2 - 1))
            vv = value.index_select(2, src_i_c).index_select(3, src_j_c)
            valid = valid_i.view(1, 1, h1, 1) & valid_j.view(1, 1, 1, w2)
            vv = torch.where(valid.unsqueeze(-1), vv, torch.zeros_like(vv))
            out = out + attention[..., flat].unsqueeze(-1) * vv
            flat += 1
    return out
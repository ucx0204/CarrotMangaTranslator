"""Inference for the pinned Hayai OCR v2.7 Supernova checkpoint.

Only tensor data and tokenizer JSON cross the model download boundary. The
encoder and decoder below implement the published SigLIP2 and visual causal
decoder architecture in the managed PyTorch runtime. No Python downloaded
from the model repository, custom kernels or compiled graph cache are used.
See docs/ocr-upgrade-20261226.md for the exact reference and parity tests.
"""

from __future__ import annotations

import ctypes
import math
import sys
from functools import lru_cache
from pathlib import Path
from typing import Sequence

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image
from safetensors import safe_open
from tokenizers import Tokenizer


def _patch_grid(height: int, width: int, budget: int) -> tuple[int, int]:
    """Largest aspect-preserving NaFlex grid of 16px patches under budget."""

    def grid(scale):
        return max(1, math.ceil(height * scale / 16)), max(1, math.ceil(width * scale / 16))

    def fit(lower, upper, limit):
        while upper - lower >= 1e-5:
            mid = (lower + upper) / 2
            rows, cols = grid(mid)
            if rows * cols <= limit:
                lower = mid
            else:
                upper = mid
        return lower

    scale = fit(1e-5, 4, budget)
    h, w = grid(scale)
    if h * w < 64:
        return grid(fit(scale, 100, min(64, budget)))
    return h, w


@lru_cache(maxsize=1)
def _raster():
    """Only the desktop's adjacent CPU library may provide the optional sampler."""
    directory = Path(__file__).resolve().parent
    if directory.name != "ocr" or directory.parent.name != "app-runtime":
        return None
    name = {"win32": "carrot_raster.dll", "darwin": "libcarrot_raster.dylib"}.get(sys.platform)
    if name is None:
        return None
    words = ctypes.POINTER(ctypes.c_uint32)
    size = ctypes.c_size_t
    try:
        lib = ctypes.CDLL(str(directory.parent / name))
        abi = lib.carrot_raster_abi
        abi.argtypes = []
        abi.restype = ctypes.c_uint32
        version = abi()
        if version not in (16, 17, 18):
            return None
        lib.carrot_hayai_grids.argtypes = [size, words, size, words, size]
        lib.carrot_hayai_grids.restype = ctypes.c_int32
        if version >= 18:
            lib.carrot_hayai_tokens.argtypes = [size, words, size, ctypes.c_void_p, size]
            lib.carrot_hayai_tokens.restype = ctypes.c_int32
        for sampler in (lib.carrot_hayai_patches, lib.carrot_hayai_cpu_patches):
            sampler.argtypes = [size, ctypes.c_char_p, size, words, size, ctypes.c_void_p, size]
            sampler.restype = ctypes.c_int32
    except (AttributeError, OSError):
        return None
    return lib


def _candidate_grids(height, width, limits=(128, 192, 256, 384, 512)):
    lib = _raster()
    if lib is not None and 0 < height <= 65535 and 0 < width <= 65535:
        plan = (ctypes.c_uint32 * (1 + len(limits)))(height, *limits)
        out = (ctypes.c_uint32 * (2 * len(limits)))()
        if lib.carrot_hayai_grids(width, plan, len(plan), out, len(out)) == 1:
            return {k: (out[2 * i], out[2 * i + 1]) for i, k in enumerate(limits)}
    return {limit: _patch_grid(height, width, limit) for limit in limits}


@lru_cache(maxsize=2048)
def _auto_grid(height: int, width: int, capped: bool = False) -> tuple[int, int]:
    grids = _candidate_grids(height, width)
    h, w = _select_grid(height, width, grids)
    # Retain the existing full-precision ceiling without repeating the search.
    return grids[256] if capped and h * w > 256 else (h, w)


def _select_grid(height, width, grids):
    """The published 'auto' tiers, including its non-square-only 512 rule."""
    count = {k: h * w for k, (h, w) in grids.items()}
    scale = {k: min(h * 16 / height, w * 16 / width) for k, (h, w) in grids.items()}
    shape = width / height
    aspect = max(height, width) / min(height, width)
    square = 0.77 <= shape <= 1.30
    wide = shape > 1.30
    if count[128] == count[512]:
        return grids[128]
    if not square:
        if scale[128] >= (2.35 if wide else 1.65) and aspect < (3.2 if wide else 3.8):
            return grids[128]
        if (
            scale[384] < 1.05
            or (aspect >= 5.5 and scale[384] < 1.55)
            or (aspect >= 7.5 and scale[384] < 2)
        ):
            return grids[512]
    if count[384] > count[256] and (
        scale[256] < 1.28
        or (square and scale[256] < 2.20)
        or (wide and scale[256] < 1.45)
        or (aspect >= 3.8 and scale[256] < 1.75)
        or (aspect >= 5 and scale[256] < 2.20)
    ):
        return grids[384]
    if count[192] == count[128]:
        return grids[128]
    if count[256] == count[192] or (
        not square and scale[192] >= (1.85 if wide else 1.55) and aspect < (3 if wide else 3.6)
    ):
        return grids[192]
    return grids[256]


def _supported_grid(im, h, w):
    return im.mode == "RGB" and h > 0 and w > 0 and h * w <= 512


def _can_sample(im, h, w):
    return _supported_grid(im, h, w) and im.width <= w * 16 and im.height <= h * 16


def _sample(sampler, im, h, w, row):
    shape = (ctypes.c_uint32 * 2)(w, h)
    rgb = im.tobytes()
    return sampler(im.width, rgb, len(rgb), shape, 2, row.ctypes.data, row.size) == 1


def _cpu_pixels(crops, grids, shape, sampler):
    if len(grids) != len(crops):
        return None
    if not all(_supported_grid(im, h, w) for im, (h, w) in zip(crops, grids)):
        return None
    pixels = np.empty(shape, dtype=np.float32)
    for row, (im, (h, w)) in enumerate(zip(crops, grids)):
        # Keep Pillow's antialiasing for a reduction without making the entire
        # batch allocate a second tensor and normalize it in two torch passes.
        if im.width > w * 16 or im.height > h * 16:
            im = im.resize((16 * w, 16 * h), Image.Resampling.BILINEAR)
        if not _sample(sampler, im, h, w, pixels[row]):
            return None
    return torch.from_numpy(pixels)


def _patches(crops, grids, device):
    longest = max(h * w for h, w in grids)
    shape = len(crops), longest, 16 * 16 * 3
    lib = _raster()
    if lib is not None and getattr(device, "type", None) == "cpu":
        direct = _cpu_pixels(crops, grids, shape, lib.carrot_hayai_cpu_patches)
        if direct is not None:
            return direct
    # Accelerators receive the original uint8 batch, including its zero padding.
    pixels = np.zeros(shape, dtype=np.uint8)
    sampler = lib.carrot_hayai_patches if lib is not None else None
    for row, (im, (h, w)) in enumerate(zip(crops, grids)):
        target = pixels[row, : h * w]
        if sampler is not None and _can_sample(im, h, w) and _sample(sampler, im, h, w, target):
            continue
        resized = im.resize((16 * w, 16 * h), Image.Resampling.BILINEAR)
        arr = np.asarray(resized).reshape(h, 16, w, 16, 3)
        target[:] = arr.transpose(0, 2, 1, 3, 4).reshape(h * w, -1)
    return torch.from_numpy(pixels).to(device).float().mul_(2 / 255).sub_(1)


def _load_weights(path, device, dtype):
    """Pack linear layers once. Drop training/classification heads and redundant tensors."""
    with safe_open(path, framework="pt", device="cpu") as checkpoint:
        weights = {
            key.removeprefix("vision_encoder.vision_model.").removeprefix(
                "decoder."
            ): checkpoint.get_tensor(key)
            for key in checkpoint.keys()
            if not key.startswith(("decoder.ids_", "vision_encoder.vision_model.head."))
        }
    for layer in range(12):
        vision = f"encoder.layers.{layer}.self_attn."
        dec = f"layers.{layer}."
        for suffix in ("weight", "bias"):
            weights[vision + "qkv." + suffix] = torch.cat(
                [weights.pop(vision + q + "_proj." + suffix) for q in "qkv"]
            )
        weights[dec + "qkv"] = torch.cat([weights.pop(dec + "attn.w_" + k + ".weight") for k in "qkv"])
        weights[dec + "qk_norm"] = torch.cat(
            [
                weights.pop(dec + "attn." + name + "_norm.weight").expand(heads, -1)
                for name, heads in (("q", 8), ("k", 2))
            ]
        )
        weights[dec + "gate_up"] = torch.cat(
            [weights.pop(dec + "ffn.w_" + part + ".weight") for part in ("gate", "up")]
        )
        weights[dec + "out"] = (
            weights.pop(dec + "attn.w_o.weight") * weights.pop(dec + "attn_res_scale")[:, None]
        )
        weights[dec + "down"] = (
            weights.pop(dec + "ffn.w_down.weight") * weights.pop(dec + "ffn_res_scale")[:, None]
        )
    weights["projector.flow"] = (
        weights.pop("projector.causal_flow.wo.weight")
        * weights.pop("projector.causal_flow.flow_gate")[:, None]
    )
    weights["depth_mix"] = weights.pop("depth_fusion.depth_logits").softmax(dim=-1)
    for key, tensor in weights.items():
        if key == "embeddings.position_embedding.weight":
            # Keep interpolation on CPU. On accelerators release the whole
            # checkpoint mapping once the other tensors have moved to device.
            if device.type != "cpu":
                weights[key] = tensor.clone()
            continue
        keep_full = key == "depth_fusion.gamma" or (
            "norm" in key and not key.startswith(("encoder.", "post_layernorm", "projector.norm."))
        )
        weights[key] = tensor.to(device, torch.float32 if keep_full else dtype)
    return weights


def _rms(x, weight):
    return F.rms_norm(x.float(), (x.size(-1),), weight, 1e-6)


def _attention(qkv, mask):
    b, n, dim = qkv.shape
    q, k, v = qkv.view(b, n, 3, -1, 64).permute(2, 0, 3, 1, 4).unbind()
    attended = F.scaled_dot_product_attention(q, k, v, attn_mask=mask)
    return attended.transpose(1, 2).reshape(b, n, dim // 3)


def _native_indices(grids, n, m, device):
    """Prepare lengths, pooling and reading positions in one CPU pass."""
    batch = len(grids)
    kind = getattr(device, "type", None)
    if kind != "cpu" and not (kind == "cuda" and torch.version.cuda):
        return None
    if not (0 < batch <= 64 and 0 < m <= n <= 512):
        return None
    build = getattr(_raster(), "carrot_hayai_tokens", None)
    if build is None:
        return None
    shape = (ctypes.c_uint32 * (batch * 2))(*(v for grid in grids for v in grid))
    # Two counts per crop. Each cell has 4 corners, 9 neighbours, 2 coordinates and 2 orders.
    indices = np.empty(batch * (2 + 17 * m), dtype=np.int32)
    if build(n, shape, len(shape), indices.ctypes.data, indices.size) != m:
        return None
    # Do not keep the neighbourhood table on the GPU during the encoder.
    sites = batch * m
    prefix = batch + 4 * sites
    start = torch.from_numpy(indices[:prefix]).to(device, non_blocking=True)
    lengths = start[:batch]
    corners = start[batch:].view(batch, m, 4)

    def spatial():
        tail = torch.from_numpy(indices[prefix:]).to(device, non_blocking=True)
        counts, near, row, col, order = tail.split((batch, 9 * sites, sites, sites, 2 * sites))
        order = order.view(batch, 2, m)
        valid = order[:, 0] < counts[:, None]
        return near, row.view(batch, m), col.view(batch, m), order, valid

    return lengths, corners, spatial


def _visual_indices(grids, n, m, device):
    built = _native_indices(grids, n, m, device)
    if built is not None:
        return built
    h, w = torch.tensor(grids, device=device).T.unsqueeze(-1)
    rows, cols = (h + 1) // 2, (w + 1) // 2
    offset = torch.arange(len(grids), device=device)[:, None]
    idx = torch.arange(m, device=device)[None, :]
    row, col = idx // cols, idx % cols

    def patch(y, x):
        return offset * n + torch.minimum(2 * row + y, h - 1) * w + torch.minimum(2 * col + x, w - 1)

    corners = torch.stack([patch(y, x) for y in range(2) for x in range(2)], dim=2)

    def spatial():
        def neighbor(dy, dx):
            y = torch.minimum((row + dy).clamp_min(0), rows - 1)
            x = torch.minimum((col + dx).clamp_min(0), cols - 1)
            return offset * m + y * cols + x

        near = torch.stack([neighbor(y, x) for y in (-1, 0, 1) for x in (-1, 0, 1)], dim=2)
        valid = idx < rows * cols
        order = torch.stack([idx.expand_as(valid), (cols - 1 - col) * rows + row], dim=1)
        return near.flatten(), row, col, order, valid

    return (h * w).flatten(), corners, spatial


class Supernova:
    def __init__(self, root: Path, device: torch.device):
        self.device = device
        # Supernova supports reduced-precision CUDA matrix products with F32
        # residuals and normalization. Keep CPU, ROCm (also "cuda") and XPU in F32.
        self.dtype = torch.float16 if device.type == "cuda" and torch.version.cuda else torch.float32
        self.tokenizer = Tokenizer.from_file(str(root / "tokenizer.json"))
        self.bos, self.eos, self.pad = [
            self.tokenizer.token_to_id(t) for t in ("<bos>", "<eos>", "<pad>")
        ]
        self.w = _load_weights(root / "model.safetensors", device, self.dtype)
        self.freq = 10000 ** (-torch.arange(16, dtype=torch.float32, device=device) / 16)
        self.pos = lru_cache(maxsize=24)(self._position_grid)

    def _position_grid(self, h, w):
        pos = self.w["embeddings.position_embedding.weight"].T.reshape(1, 768, 16, 16)
        resized = F.interpolate(pos, size=(h, w), mode="bilinear", align_corners=False, antialias=True)
        return resized.reshape(768, h * w).T.contiguous().to(self.device, self.dtype)

    def _linear(self, x, name):
        return F.linear(x, self.w[name + ".weight"], self.w[name + ".bias"])

    def _layer_norm(self, x, name, eps=1e-6):
        return F.layer_norm(x, (x.size(-1),), self.w[name + ".weight"], self.w[name + ".bias"], eps)

    def _encode(self, pixels, grids, gather, lengths):
        """Pool and project each depth immediately to bound retained vision states."""
        x = self._linear(pixels.to(self.dtype), "embeddings.patch_embedding")
        for i, (h, w) in enumerate(grids):
            x[i, : h * w] += self.pos(h, w)
        valid = torch.arange(x.size(1), device=self.device)[None, :] < lengths[:, None]
        depth = []
        for i in range(12):
            cells = x.flatten(0, 1).index_select(0, gather.flatten()).view(*gather.shape, -1)
            pooled = _rms(cells.mean(2), self.w[f"depth_fusion.norms.{i}.weight"])
            depth.append(F.linear(pooled.to(self.dtype), self.w["depth_fusion.wo.weight"]))
            del cells, pooled
            layer = f"encoder.layers.{i}."
            qkv = self._linear(self._layer_norm(x, layer + "layer_norm1"), layer + "self_attn.qkv")
            context = _attention(qkv, valid[:, None, None, :])
            x = x + self._linear(context, layer + "self_attn.out_proj")
            del qkv, context
            hidden = self._linear(self._layer_norm(x, layer + "layer_norm2"), layer + "mlp.fc1")
            x = x + self._linear(F.gelu(hidden, approximate="tanh"), layer + "mlp.fc2")
            del hidden
        mixed = self.w["depth_mix"] @ torch.stack(depth).flatten(1)
        fused = mixed.view(12, *depth[0].shape).float() * self.w["depth_fusion.gamma"][:, None, None, :]
        x = self._layer_norm(x, "post_layernorm")
        merged = x.flatten(0, 1).index_select(0, gather.flatten()).view(*gather.shape, -1)
        return merged.transpose(-1, -2).flatten(-2), fused

    def _visual_tokens(self, pixels, grids):
        """Merge 2×2 patches, mix adjacent cells and attend in both reading orders."""
        device = self.device
        batch, n, _ = pixels.shape
        m = max(((h + 1) // 2) * ((w + 1) // 2) for h, w in grids)
        lengths, corners, spatial = _visual_indices(grids, n, m, device)
        merged, fused = self._encode(pixels, grids, corners, lengths)
        del lengths, corners
        x = self._layer_norm(merged, "projector.norm", 1e-5)
        x = F.linear(
            F.gelu(F.linear(x, self.w["projector.mlp.0.weight"])), self.w["projector.mlp.2.weight"]
        )

        neighbors, row, col, order, valid = spatial()
        window = x.flatten(0, 1).index_select(0, neighbors).view(batch, m, 9, -1)
        x = x + ((window * self.w["projector.dw_weight"]).sum(2) + self.w["projector.dw_bias"])
        flow_mask = (order.unsqueeze(-1) >= order.unsqueeze(-2)) & valid[:, None, None, :]
        h = _rms(x, self.w["projector.causal_flow.norm.weight"])
        qkv = F.linear(h.to(self.dtype), self.w["projector.causal_flow.wqkv.weight"])
        x = x + F.linear(_attention(qkv, flow_mask.repeat_interleave(4, 1)), self.w["projector.flow"])
        angles = torch.cat([row.unsqueeze(-1) * self.freq, col.unsqueeze(-1) * self.freq], dim=2)
        return _rms(x, self.w["projector.out_norm.weight"]), fused, valid, angles

    def _decoder_layer(self, layer, x, position, mask, cache, step):
        """The visual prefix is bidirectional. Text attends to its available prefix only."""
        w = self.w
        b, n = x.shape[:2]
        normalized = _rms(x, w[layer + "attn_norm.weight"]).to(self.dtype)
        qkv = F.linear(normalized, w[layer + "qkv"]).view(b, n, 12, 64)
        qk = _rms(qkv[:, :, :10], None) * w[layer + "qk_norm"]
        even, odd = qk.view(b, n, 10, 32, 2).unbind(-1)
        c, s = position
        rotated = torch.stack([even * c - odd * s, even * s + odd * c], -1).flatten(-2).to(self.dtype)
        q, k = rotated.transpose(1, 2).split((8, 2), dim=1)
        keys, values = cache
        keys[:, :, step : step + n].copy_(k)
        values[:, :, step : step + n].copy_(qkv[:, :, 10:].transpose(1, 2))
        keys, values = keys[:, :, : step + n], values[:, :, : step + n]
        if step:
            q = q.reshape(b, 2, 4, 64)
        else:
            keys = keys.repeat_interleave(4, 1)
            values = values.repeat_interleave(4, 1)
        out = F.scaled_dot_product_attention(q, keys, values, attn_mask=mask)
        out = out.reshape(b, 1, 512) if step else out.transpose(1, 2).reshape(b, n, 512)
        x = x + F.linear(out, w[layer + "out"])
        gate, up = F.linear(
            _rms(x, w[layer + "ffn_norm.weight"]).to(self.dtype), w[layer + "gate_up"]
        ).chunk(2, -1)
        return x + F.linear(F.silu(gate) * up, w[layer + "down"])

    def _decode(self, visual, fused, valid, angles, limit):
        b, m = valid.shape
        length = m + limit
        cache = torch.empty((12, 2, b, 2, length, 64), dtype=self.dtype, device=self.device)
        tokens = torch.full((b, 1), self.bos, device=self.device)
        active = torch.ones_like(tokens, dtype=torch.bool)
        text = (64 + torch.arange(limit, device=self.device))[:, None] * self.freq
        positions = torch.cat([angles, text.repeat(1, 2).expand(b, -1, -1)], dim=1).unsqueeze(2)
        cos, sin = positions.cos(), positions.sin()
        allowed = F.pad(valid, (0, limit), value=True)
        prefix = allowed[:, None, None, : m + 1].expand(b, 1, m + 1, m + 1).clone()
        prefix[:, :, :m, -1] = False
        generated = []
        for t in range(limit):
            step = m + t if t else 0
            end = m + t + 1
            position = cos[:, step:end], sin[:, step:end]
            mask = allowed[:, None, None, :end] if t else prefix
            x = F.embedding(tokens, self.w["token_embeddings.weight"]).float()
            if not t:
                x = torch.cat([visual, x], dim=1)
            for i in range(12):
                if not t:
                    x[:, :m].add_(fused[i])
                x = self._decoder_layer(f"layers.{i}.", x, position, mask, cache[i], step)
            final = _rms(x[:, -1], self.w["final_norm.weight"]).to(self.dtype)
            tokens = F.linear(final, self.w["output_head.weight"]).argmax(-1, keepdim=True)
            tokens.masked_fill_(~active, self.pad)
            generated.append(tokens)
            active &= (tokens != self.eos) & (tokens != self.pad)
            if not active.any():
                break
        return self.tokenizer.decode_batch(torch.cat(generated, dim=1).tolist(), skip_special_tokens=True)

    def _grid(self, im, patches):
        if patches:
            if 0 < patches <= 512:
                return _candidate_grids(im.height, im.width, (patches,))[patches]
            return _patch_grid(im.height, im.width, patches)
        return _auto_grid(im.height, im.width, self.dtype == torch.float32)

    @torch.inference_mode()
    def recognize(self, crops: Sequence[Image.Image], limit: int, patches: int | None):
        grids = [self._grid(im, patches) for im in crops]
        pixels = _patches(crops, grids, self.device)
        return self._decode(*self._visual_tokens(pixels, grids), limit)

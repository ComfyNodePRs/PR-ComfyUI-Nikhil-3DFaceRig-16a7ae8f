"""What each video model wants: frame rate, size step, which frame counts are valid, a good clip length.

  Wan 2.1 / 2.2 VACE  16 fps · sizes ×16 · frames 4n+1 (81 = about 5 s)
  MiniMax H3 (local)  24 fps · sizes ×32 · frames 17k+5 (124 ≈ 5 s … 362 ≈ 15 s) · trained near 1 MP, max 768×1344
  LTX-2.5 / 2.3       24 fps · sizes ×32 · frames 8n+1 (121 ≈ 5 s)
  Custom              the video's own fps and size
"""

import math

PRESETS = {
    "wan_vace": {"label": "Wan 2.1 / 2.2 VACE", "fps": 16.0, "mult": 16, "rule": (4, 1), "clip": 81,
                 "sizes": {"480p": 832 * 480, "720p": 1280 * 720}, "size": "480p"},
    "minimax_h3": {"label": "MiniMax H3", "fps": 24.0, "mult": 32, "rule": (17, 5), "clip": 124,
                   "sizes": {"1 MP": 1344 * 768, "0.4 MP": 864 * 480}, "size": "1 MP", "max_side": 1344, "max_short": 768},
    "ltx": {"label": "LTX-2.5 / 2.3", "fps": 24.0, "mult": 32, "rule": (8, 1), "clip": 121,
            "sizes": {"720p": 1280 * 720, "1080p": 1920 * 1088, "512p": 768 * 512}, "size": "720p"},
    "custom": {"label": "Custom (the video's own fps and size)", "fps": None, "mult": 8, "rule": (1, 0), "clip": 0,
               "sizes": {"video": None}, "size": "video"},
}


def get(key):
    return PRESETS.get(key) or PRESETS["wan_vace"]


def size_for(key, src_w, src_h, size=None):
    """The output size for a preset: the video's shape, about the preset's area, rounded to its step."""
    p = get(key)
    m = p["mult"]
    area = p["sizes"].get(size or p["size"])
    if area is None:  # the video's own size
        w, h = src_w, src_h
    else:
        s = math.sqrt(area / (src_w * src_h))
        w, h = src_w * s, src_h * s
        if p.get("max_side"):
            k = min(1.0, p["max_side"] / max(w, h), p.get("max_short", 1e9) / min(w, h))
            w, h = w * k, h * k
    return max(m, int(round(w / m)) * m), max(m, int(round(h / m)) * m)


def valid_count(key, n, up=False):
    """The nearest valid frame count ≤ n (or ≥ n with up)."""
    a, b = get(key)["rule"]
    if a <= 1:
        return max(1, n)
    k = (n - b) / a
    k = math.ceil(k) if up else math.floor(k)
    return max(a + b if b == 0 else b, k * a + b)


def out_fps(key, src_fps):
    return get(key)["fps"] or float(src_fps)


def times(key, src_fps, src_count):
    """Timeline frame (fractional) for every output frame of the whole video."""
    fps = out_fps(key, src_fps)
    dur = (src_count - 1) / max(src_fps, 1e-6)
    n = int(math.floor(dur * fps + 1e-6)) + 1
    return [min(src_count - 1, i * src_fps / fps) for i in range(n)]


def clips(key, n_total, length=None, overlap=8):
    """[(start, length)] in output frames: clips of a valid length, overlapping by `overlap` frames."""
    L = valid_count(key, length or get(key)["clip"] or n_total)
    if n_total <= L:
        return [(0, valid_count(key, n_total))]
    step = max(1, L - overlap)
    out, s = [], 0
    while s < n_total:
        rest = n_total - s
        out.append((s, L if rest >= L else valid_count(key, rest)))
        if s + L >= n_total:
            break
        s += step
    return out

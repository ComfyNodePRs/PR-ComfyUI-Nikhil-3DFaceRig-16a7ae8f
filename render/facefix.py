"""Face fix: makes expressions combine like a real face and keeps the mouth clean.

Three parts, the same in the editor (web/facefix.js) and here:
  combos(w, c)   combination rules on the shape values (smile + stretch don't pull the corners out twice, a wide pull
                 thins the lips over the teeth and keeps the lower lip near them, a smile lifts the cheeks,
                 lowered brows knit). c = the Face tab's "Combination rules" strength (0 = off, 1 = normal, 2 = strong).
  Limiter        each skin point moves at most about as far as the strongest single shape moves it (soft knee);
                 neighbours share the squeeze so nothing crumples. Shading follows the change smoothly.
  lip map        a clean lip outline (two smooth curves, tapered corners, mirrored) made once per model from its own
                 lip colour, looked up per pixel at the neutral position: no zig-zag along the mesh.
"""

import math
import os

import numpy as np
import torch

from .meshio import srgb_to_linear

COMBO_DEFAULT = 1.0
K_RULES = 1.4       # rule strength at c = 1
CHEEK = 0.45        # cheek lift per smile (gentle)
LD_HOLD = 0.35      # how much a wide pull keeps the lower lip up
KNEE, REACH = 0.87, 1.15
TONGUE_MAX = 1.2
SMOOTH_RATIO, SMOOTH_N = 8, 2

SKIN = srgb_to_linear(np.array([0.82, 0.8, 0.78], np.float32))
LIP = srgb_to_linear(np.array([0.74, 0.5, 0.49], np.float32))
LIP_SOFT = 0.06


def combo_of(state):
    ex = (state or {}).get("expressions") or {}
    try:
        c = float(ex.get("combo", COMBO_DEFAULT))
    except (TypeError, ValueError):
        c = COMBO_DEFAULT
    return min(max(c, 0.0), 2.0)


def combos(w, c=COMBO_DEFAULT):
    """w: {shape name: value} (any case, as given). Returns a new dict with the rules applied (names as in w,
    missing rule targets added in lowerCamel ARKit spelling)."""
    if c <= 0:
        return dict(w)
    k = K_RULES * c
    low = {n.lower(): n for n in w}
    out = dict(w)
    g = lambda n: float(out.get(low.get(n.lower(), n), 0.0))

    def put(n, v):
        out[low.get(n.lower(), n)] = v

    roll = 0.0
    for S in ("Left", "Right"):
        sm, st = g("mouthSmile" + S), g("mouthStretch" + S)
        uu, ld = g("mouthUpperUp" + S), g("mouthLowerDown" + S)
        ov = min(sm, st)
        wide = min(1.0, sm + st)
        if ov > 0:
            put("mouthStretch" + S, max(0.0, st - 0.55 * ov * min(k, 1.0 / 0.55)))
        if sm > 0:
            put("cheekSquint" + S, max(g("cheekSquint" + S), min(1.0, CHEEK * sm * k)))
        if ld > 0 and wide > 0:
            put("mouthLowerDown" + S, ld * max(0.0, 1 - LD_HOLD * wide * k))
        roll += 0.5 * 0.45 * wide * max(uu, ld) * k
    if roll > 0:
        put("mouthRollUpper", max(g("mouthRollUpper"), min(1.0, 0.6 * roll)))
        put("mouthRollLower", max(g("mouthRollLower"), min(1.0, 0.45 * roll)))
    if g("tongueOut") > TONGUE_MAX:  # the tongue shape is made for 0..1: past that it tears
        put("tongueOut", TONGUE_MAX)
    bd = 0.5 * (g("browDownLeft") + g("browDownRight"))
    if bd > 0:
        for S in ("Left", "Right"):
            put("browSqueeze" + S, max(g("browSqueeze" + S), min(1.0, 0.6 * bd * k)))
    return out


# ------------------------------------------------------------------------------------------- the mesh ----
class Shape:
    """Per-mesh helpers: welded neighbours (UV seams share one point), for the limiter and the shading."""

    def __init__(self, V, T, device="cpu"):
        V = np.asarray(V, np.float64)
        key = np.round(V / 1e-6).astype(np.int64)
        _, weld = np.unique(key, axis=0, return_inverse=True)
        weld = weld.reshape(-1)
        Tw = weld[np.asarray(T)]
        E = np.concatenate([Tw[:, [0, 1]], Tw[:, [1, 2]], Tw[:, [2, 0]]])
        E = E[E[:, 0] != E[:, 1]]
        E = np.unique(np.sort(E, 1), axis=0)
        nw = int(weld.max()) + 1
        i = np.concatenate([E[:, 0], E[:, 1]]); j = np.concatenate([E[:, 1], E[:, 0]])
        deg = np.bincount(i, minlength=nw).astype(np.float32)
        D = device
        self.nw = nw
        self.weld = torch.tensor(weld, dtype=torch.int64, device=D)
        self.i = torch.tensor(i, dtype=torch.int64, device=D)
        self.j = torch.tensor(j, dtype=torch.int64, device=D)
        self.deg = torch.tensor(deg, device=D).clamp(min=1)

    def to_w(self, x):  # per vertex -> per welded point (mean)
        s = torch.zeros((self.nw,) + tuple(x.shape[1:]), dtype=x.dtype, device=x.device)
        s.index_add_(0, self.weld, x)
        cnt = torch.zeros(self.nw, dtype=x.dtype, device=x.device).index_add_(0, self.weld, torch.ones_like(self.weld, dtype=x.dtype))
        return s / cnt.clamp(min=1).view(-1, *([1] * (x.dim() - 1)))

    def avg(self, xw):  # neighbour mean on welded points
        s = torch.zeros_like(xw)
        s.index_add_(0, self.i, xw[self.j])
        return s / self.deg.view(-1, *([1] * (xw.dim() - 1)))

    def smooth(self, xw, n, a=0.5):
        for _ in range(n):
            xw = xw + a * (self.avg(xw) - xw)
        return xw


def limit(shape, D, reach):
    """D: (n, 3) summed shape offsets; reach: (n,) the largest single-shape offset at each vertex."""
    m = D.norm(dim=1)
    Rv = (reach * REACH).clamp(min=1e-9)
    x = m / Rv
    y = torch.where(x > KNEE, KNEE + (1 - KNEE) * torch.tanh((x - KNEE) / (1 - KNEE)), x)
    s = torch.where(m > 1e-9, y / x.clamp(min=1e-12), torch.ones_like(x))
    sw = shape.smooth(shape.to_w(s[:, None]), SMOOTH_RATIO)[:, 0]
    return D * sw[shape.weld][:, None]


def face_normals(V, T, shape):
    a, b, c = V[T[:, 0]], V[T[:, 1]], V[T[:, 2]]
    fn = torch.cross(b - a, c - a, dim=1)
    n = torch.zeros((shape.nw, 3), dtype=V.dtype, device=V.device)
    for k in range(3):
        n.index_add_(0, shape.weld[T[:, k]], fn)
    return torch.nn.functional.normalize(n, dim=1)


def smooth_normal_change(shape, N_base, V_rest, V_def, T, cache=None):
    """Base normals + the smoothed change the expression makes (rest stays exactly as before)."""
    if cache is not None and "rest" in cache:
        nr = cache["rest"]
    else:
        nr = torch.nn.functional.normalize(shape.smooth(face_normals(V_rest, T, shape), SMOOTH_N), dim=1)
        if cache is not None:
            cache["rest"] = nr
    nd = torch.nn.functional.normalize(shape.smooth(face_normals(V_def, T, shape), SMOOTH_N), dim=1)
    return torch.nn.functional.normalize(N_base + (nd - nr)[shape.weld], dim=1)


# ------------------------------------------------------------------------------------------ lip map ----
_LIP_CACHE = {}


def lip_map(V, T, C, key=None, res=0.0001):
    """The model's lip outline as a small front-projected map (rest space). None if the model has no lip colour."""
    if key is not None and key in _LIP_CACHE:
        return _LIP_CACHE[key]
    out = None
    try:
        out = _lip_map(np.asarray(V, np.float32), np.asarray(T, np.int64), np.asarray(C, np.float32), res)
    except Exception as e:  # never break a render over the lips
        print(f"[3D Face Rig] lip map skipped: {e}")
    if key is not None:
        _LIP_CACHE[key] = out
    return out


def _lip_w(C):
    d = LIP - SKIN
    w = ((C - SKIN) * d).sum(-1) / float((d * d).sum())
    off = np.linalg.norm(C - (SKIN + w[:, None] * d), axis=-1)
    return w, off


def _lip_map(V, T, C, res):
    from scipy.ndimage import gaussian_filter1d

    from . import raster as RA

    if C is None or len(C) != len(V):
        return None
    w, off = _lip_w(C)
    lipv = (w > 0.5) & (off < 0.03)
    if lipv.sum() < 12:
        return None
    P = V[lipv]
    xc = float(np.abs(P[:, 0]).max() + 0.004)
    y0, y1 = float(P[:, 1].min() - 0.004), float(P[:, 1].max() + 0.004)
    if xc > 0.06 or y1 - y0 > 0.05:  # not a mouth-sized patch (another model's colours): skip
        return None
    Wn = int(round(2 * xc / res)); Hn = int(round((y1 - y0) / res))
    Vt = torch.tensor(V, dtype=torch.float32)
    xy = torch.stack([(Vt[:, 0] + xc) / res, (y1 - Vt[:, 1]) / res], 1)
    z = 1.0 - Vt[:, 2]
    Tt = torch.tensor(T, dtype=torch.int64)
    tri, bary, _ = RA.rasterize(xy, z, Tt, Hn, Wn)
    wi = RA.interpolate(torch.tensor(np.clip(w, 0, 1), dtype=torch.float32)[:, None], Tt, tri, bary)[..., 0]
    m = ((wi * (tri >= 0)).numpy() > 0.5)
    m = m | m[:, ::-1]
    has = m.any(0)
    if has.sum() < 8:
        return None
    xs = np.arange(Wn)
    top = m.argmax(0).astype(np.float64)
    bot = (Hn - 1 - m[::-1].argmax(0)).astype(np.float64)

    def smooth(cv, sig):
        cc = np.interp(xs, xs[has], cv[has])
        s = gaussian_filter1d(cc, sig / res, mode="nearest")
        return 0.5 * (s + s[::-1])

    tops, bots = smooth(top, 0.0012), smooth(bot, 0.003)
    cols = np.where(has)[0]
    c0 = min(cols.min(), Wn - 1 - cols.max()); c1 = Wn - 1 - c0
    span = (xs - (Wn - 1) / 2) / max(1.0, (c1 - c0) / 2)
    a = np.clip((np.abs(span) - 0.62) / 0.38, 0, 1) ** 1.6
    mid = 0.5 * (tops + bots)
    tops = tops + (mid - tops) * a; bots = bots + (mid - bots) * a
    yy = np.arange(Hn)[:, None]
    d = np.minimum(yy - tops[None], bots[None] - yy) * res
    d = np.where(np.abs(span)[None] > 1, -1.0, d)
    img = np.clip(0.5 + d / 0.00025 * 0.5, 0, 1).astype(np.float32)
    z0 = float(P[:, 2].min() - 0.0015)   # only the lips' front surface (never the tongue or teeth behind them)
    return {"map": img, "xc": xc, "y0": y0, "y1": y1, "z0": z0, "skin": SKIN.tolist(), "lip": LIP.tolist(), "soft": LIP_SOFT}


def apply_lips(col, P, lm):
    """col: (H, W, 3) interpolated vertex colour (linear); P: (H, W, 3) neutral position under each pixel."""
    if lm is None:
        return col
    D = col.device
    if "_t" not in lm:
        lm["_t"] = torch.tensor(lm["map"])[None, None]
    M = lm["_t"].to(D)
    S = torch.tensor(lm["skin"], dtype=torch.float32, device=D); L = torch.tensor(lm["lip"], dtype=torch.float32, device=D)
    gx = P[..., 0] / lm["xc"]
    gy = (lm["y1"] - P[..., 1]) / (lm["y1"] - lm["y0"]) * 2 - 1
    v = torch.nn.functional.grid_sample(M, torch.stack([gx, gy], -1)[None], mode="bilinear", padding_mode="zeros", align_corners=False)[0, 0][..., None]
    wl = ((v - 0.5) / lm["soft"] * 0.5 + 0.5).clamp(0, 1)
    d = L - S
    w = ((col - S) * d).sum(-1, keepdim=True) / (d * d).sum()
    off = (col - (S + w * d)).norm(dim=-1, keepdim=True)
    front = P[..., 2] > lm.get("z0", -1e9)
    on = (off < 0.03) & ((gx.abs() < 1) & (gy.abs() < 1) & front)[..., None]
    return torch.where(on, S + wl * d, col)


def lip_map_json(lm):
    """For the editor: the map as 8-bit base64 + its placement."""
    import base64

    if lm is None:
        return {"ok": False}
    img = (np.clip(lm["map"], 0, 1) * 255 + 0.5).astype(np.uint8)
    return {"ok": True, "w": int(img.shape[1]), "h": int(img.shape[0]), "data": base64.b64encode(img.tobytes()).decode("ascii"),
            "xc": lm["xc"], "y0": lm["y0"], "y1": lm["y1"], "z0": lm.get("z0", -1e9), "skin": lm["skin"], "lip": lm["lip"], "soft": lm["soft"]}


def model_key(path):
    try:
        return (os.path.abspath(path), os.path.getmtime(path))
    except OSError:
        return None

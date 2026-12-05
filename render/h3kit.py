"""The H3 kit: what MiniMax H3's Reference to Video node needs, made from the rig.

head-cam video    a steady close-up of the head on every frame: the real face from your video (cropped with the rig's
                  tracking) or the 3D head (your Face tab expressions) on grey  -> ref_video (<Video 1>)
character sheet   front / three-quarter / side views + expression heads of your 3D character, plus your own photos
                                                                                 -> ref_image (<Picture 1>)
clip audio        your video's sound for exactly the rendered frames            -> ref_video_audio (<Audio 1>)
steady mask       the head mask held over a few frames, so its edge doesn't flicker
"""

import math
import os

import numpy as np

from . import facepoints as FP
from . import renderer as R

H3_DEFAULTS = {"route": "replace", "cam": "real", "framing": 45, "views": ["front", "three_quarter", "side"],
               "exprs": ["smile", "open", "frown", "closed"], "photos": [], "audio": True, "faceswap": False}
H3_MASK = {"grow": 36, "soften": 8, "neck": True, "hair": True, "steady": 4}

VIEW_YAW = {"front": 0.0, "three_quarter": 35.0, "side": 80.0}
EXPR_W = {
    "neutral": {},
    "smile": {"mouthSmileLeft": .9, "mouthSmileRight": .9, "cheekSquintLeft": .3, "cheekSquintRight": .3},
    "open": {"jawOpen": .55, "browInnerUp": .5},
    "frown": {"mouthFrownLeft": .8, "mouthFrownRight": .8, "browDownLeft": .7, "browDownRight": .7},
    "closed": {"eyeBlinkLeft": 1.0, "eyeBlinkRight": 1.0},
    "surprise": {"jawOpen": .35, "browInnerUp": .9, "browOuterUpLeft": .8, "browOuterUpRight": .8, "eyeWideLeft": .8, "eyeWideRight": .8},
    "pucker": {"mouthPucker": .8},
}
EXPR_LABEL = {"smile": "Smile", "open": "Open mouth", "frown": "Frown", "closed": "Eyes closed", "surprise": "Surprise", "pucker": "Pucker"}
CAM_SIZE = 512


def h3_settings(state):
    h = dict(H3_DEFAULTS)
    h.update(((state.get("render") or {}).get("h3")) or {})
    # routes: "replace" = repaint the head in your video (Fun ControlNet: your video + mask) then Composite;
    #         "new" = a new shot from the performance (Reference to Video only). Older names map to these.
    h["route"] = {"ref_cn": "replace", "ref": "replace"}.get(h.get("route"), h.get("route"))
    if h["route"] not in ("replace", "new"):
        h["route"] = "replace"
    return h


# ------------------------------------------------------------------------------ head boxes ----
def head_boxes(rig, times, W, H):
    """Per time: (cx, cy, size) of the face in output pixels, from the rig's face points, smoothed over time."""
    import torch

    if rig.points is None:
        return None
    pv, pb = rig.points
    out = []
    for t in times:
        _, Vc, _ = rig.vertices(t)
        P = (Vc[pv] * pb[..., None]).sum(1)
        xy, _ = rig.project(P, W, H)
        xy = xy.cpu().numpy()
        jaw, brows = xy[0:17], xy[17:27]
        cx = float(xy[0:68, 0].mean())
        top = float(brows[:, 1].min()); bot = float(jaw[:, 1].max())
        face_h = max(bot - top, 1.0)
        # brows to chin is about 2/3 of the head: centre between the hairline and the chin
        cy = (top - face_h * 0.45 + bot) / 2
        out.append([cx, cy, face_h * 1.45])
    a = np.asarray(out, np.float64)
    k = 6  # smooth: steady framing that still follows the head
    if len(a) > 2:
        pad = np.pad(a, ((k, k), (0, 0)), mode="edge")
        w = np.hanning(2 * k + 3)[1:-1]
        w /= w.sum()
        a = np.stack([np.convolve(pad[:, j], w, mode="valid") for j in range(3)], 1)
        a[:, 2] = np.median(a[:, 2])  # one size for the clip: the zoom never pumps
    return a


def framing_scale(framing):
    """Render tab Framing 0..100 -> how much room around the head (1.0 = head fills the frame)."""
    return 0.95 + float(framing) / 100.0 * 0.6


def crop_real(frame, box, scale, size=CAM_SIZE, src_wh=None):
    """A square crop around the head from one video frame (RGB uint8), padded with grey outside the frame."""
    from PIL import Image

    if frame is None:
        return np.full((size, size, 3), 128, np.uint8)
    fh, fw = frame.shape[:2]
    sw, sh = src_wh or (fw, fh)
    kx, ky = fw / sw, fh / sh
    cx, cy, s = box[0] * kx, box[1] * ky, box[2] * scale * (kx + ky) / 2
    x0, y0 = cx - s / 2, cy - s / 2
    im = Image.fromarray(frame).crop((int(round(x0)), int(round(y0)), int(round(x0 + s)), int(round(y0 + s))))
    im = im.resize((size, size), Image.LANCZOS)
    a = np.asarray(im).copy()
    # PIL fills outside the frame with black: make it the grey background instead
    xa0, ya0 = max(0, -x0) / s * size, max(0, -y0) / s * size
    xa1, ya1 = min(size, (fw - x0) / s * size), min(size, (fh - y0) / s * size)
    m = np.zeros((size, size), bool)
    m[: int(ya0)] = True; m[int(math.ceil(ya1)):] = True; m[:, : int(xa0)] = True; m[:, int(math.ceil(xa1)):] = True
    a[m] = 128
    return a


def cam3d_rig(mesh, state, framing):
    """A rig that draws the 3D head centred and big on a square frame (same turns and expressions)."""
    import copy

    st = copy.deepcopy(state)
    st["frame"] = [CAM_SIZE, CAM_SIZE]
    sc = 2.25 / framing_scale(framing)
    rows = (st.get("animation") or {}).get("frames") or []
    for r in rows:
        r[0] = 0.0; r[1] = -0.012 * sc; r[2] = 0.0; r[7] = sc
    rg = (st.get("rig") or {})
    rg["position"] = [0, 0, 0]; rg["scale"] = sc
    return R.Rig(mesh, st)


def render_cam3d(rig3, t, size=CAM_SIZE):
    o = rig3.render(t, size, size, ss=2, want=("rgb",))
    a = o["alpha"][..., None]
    rgb = R.to_srgb(o["rgb_premul_linear"], o["alpha"])
    return np.clip(0.5 * (1 - a) + rgb * a, 0, 1)


# --------------------------------------------------------------------------- character sheet ----
def character_sheet(mesh, state, views=None, exprs=None, photos=None, max_w=1536):
    """One image: the chosen views in a row, the chosen expression heads below, your photos at the side. float RGB."""
    import copy

    from PIL import Image, ImageDraw

    views = [v for v in (views if views is not None else H3_DEFAULTS["views"]) if v in VIEW_YAW] or ["front"]
    exprs = [e for e in (exprs if exprs is not None else H3_DEFAULTS["exprs"]) if e in EXPR_W]
    names = sorted({k for w in EXPR_W.values() for k in w})
    poses, rows = [], []
    for v in views:
        a = math.radians(VIEW_YAW[v])
        poses.append([0, -0.006, 0, 0, math.sin(a / 2), 0, math.cos(a / 2), 1.9]); rows.append([0.0] * len(names))
    for e in exprs:
        poses.append([0, -0.006, 0, 0, 0, 0, 1, 1.9]); rows.append([EXPR_W[e].get(n, 0.0) for n in names])
    st = copy.deepcopy(state)
    st["frame"] = [512, 512]
    st["animation"] = dict(st.get("animation") or {}, frames=poses)
    st["expressions"] = {"names_full": names, "frames_full": rows}
    rig = R.Rig(mesh, st)
    BG = (236, 236, 236)
    big, small, pad = 448, 224, 24
    tiles = []
    for i in range(len(poses)):
        sz = big if i < len(views) else small
        o = rig.render(i, sz, sz, ss=2, want=("rgb",))
        a = o["alpha"][..., None]
        im = np.clip(np.array(BG, np.float32) / 255 * (1 - a) + R.to_srgb(o["rgb_premul_linear"], o["alpha"]) * a, 0, 1)
        tiles.append(Image.fromarray((im * 255).astype(np.uint8)))
    ph = []
    for p in photos or []:
        try:
            ph.append(Image.open(p).convert("RGB"))
        except Exception:
            pass
    row1_w = len(views) * (big + pad) - pad
    row2_w = len(exprs) * (small + pad) - pad if exprs else 0
    left_w = max(row1_w, row2_w)
    left_h = big + (pad + small if exprs else 0)
    pw = 0
    if ph:
        pw = int(left_h * 0.75)
    W = pad * 2 + left_w + (pad + pw if ph else 0)
    Hh = pad * 2 + left_h
    sheet = Image.new("RGB", (W, Hh), BG)
    x = pad + (left_w - row1_w) // 2
    for i in range(len(views)):
        sheet.paste(tiles[i], (x, pad)); x += big + pad
    x = pad + (left_w - row2_w) // 2
    for i in range(len(exprs)):
        sheet.paste(tiles[len(views) + i], (x, pad + big + pad)); x += small + pad
    if ph:  # your photos stacked at the right, each fitted in its share of the height
        each = (left_h - pad * (len(ph) - 1)) // len(ph)
        y = pad
        for im in ph:
            im = im.copy(); im.thumbnail((pw, each))
            sheet.paste(im, (pad + left_w + pad + (pw - im.width) // 2, y + (each - im.height) // 2)); y += each + pad
    if W > max_w:
        sheet = sheet.resize((max_w, int(Hh * max_w / W)), Image.LANCZOS)
    return np.asarray(sheet, np.float32) / 255.0


# ------------------------------------------------------------------------------- clip audio ----
def load_audio(path):
    """(samples float32 (C, N), sample_rate) of a video file's sound, or None. PyAV (ComfyUI ships it)."""
    try:
        import av
    except ImportError:
        return None
    try:
        c = av.open(path)
    except Exception:
        return None
    try:
        if not c.streams.audio:
            return None
        st = c.streams.audio[0]
        sr = int(st.codec_context.sample_rate or st.rate or 44100)
        parts = []
        for fr in c.decode(st):
            a = fr.to_ndarray()
            if a.dtype.kind in "iu":
                a = a.astype(np.float32) / float(np.iinfo(a.dtype).max)
            a = a.astype(np.float32)
            if fr.format.is_planar:
                parts.append(a.reshape(len(fr.layout.channels), -1))
            else:
                parts.append(a.reshape(-1, len(fr.layout.channels)).T)
        if not parts:
            return None
        return np.concatenate(parts, 1), sr
    finally:
        c.close()


_AUDIO_FACT = {}


def has_sound(path):
    """Does this video file have real sound (not missing, not silent)? Cached per file version."""
    if not path or not os.path.isfile(path):
        return False
    st = os.stat(path)
    key = (path, st.st_mtime_ns, st.st_size)
    if key not in _AUDIO_FACT:
        got = load_audio(path)
        ok = False
        if got is not None and got[0].size:
            ok = float(np.sqrt(np.mean(got[0].astype(np.float64) ** 2))) > 1e-4
        _AUDIO_FACT[key] = ok
    return _AUDIO_FACT[key]


def audio_dict_has_sound(audio):
    try:
        w = audio["waveform"]
        w = w.detach().cpu().numpy() if hasattr(w, "detach") else np.asarray(w)
        return w.size > 0 and float(np.sqrt(np.mean(w.astype(np.float64) ** 2))) > 1e-4
    except Exception:
        return False


def audio_slice(samples, sr, t0, dur):
    """Seconds t0 .. t0+dur, padded with silence -> ComfyUI AUDIO dict."""
    import torch

    n = max(1, int(round(dur * sr)))
    a0 = int(round(t0 * sr))
    C = samples.shape[0]
    out = np.zeros((C, n), np.float32)
    s0, s1 = max(0, a0), min(samples.shape[1], a0 + n)
    if s1 > s0:
        out[:, s0 - a0: s1 - a0] = samples[:, s0:s1]
    return {"waveform": torch.from_numpy(out)[None], "sample_rate": int(sr)}


def silent_audio(dur, sr=44100):
    import torch

    return {"waveform": torch.zeros((1, 2, max(1, int(round(dur * sr))))), "sample_rate": sr}


def audio_cut(audio, t0, dur):
    """Cut a ComfyUI AUDIO dict to seconds t0 .. t0+dur (the Clip node)."""
    if not audio or "waveform" not in audio:
        return silent_audio(dur)
    w = audio["waveform"]
    w = w.detach().cpu().numpy() if hasattr(w, "detach") else np.asarray(w)
    return audio_slice(w[0], int(audio["sample_rate"]), t0, dur)


# ------------------------------------------------------------------------------ steady mask ----
def steady(m, k):
    """Each frame becomes the max of the frames k before .. k after (in place, keeps k originals)."""
    import torch

    k = int(k or 0)
    n = int(m.shape[0])
    if k <= 0 or n < 2:
        return m
    from collections import deque

    past = deque(maxlen=k)  # originals of the last k frames (already overwritten in m)
    for j in range(n):
        orig = m[j].clone()
        lo = m[j + 1: min(n, j + k + 1)]
        cur = orig
        if len(lo):
            cur = torch.maximum(cur, lo.amax(0))
        for p in past:
            cur = torch.maximum(cur, p)
        past.append(orig)
        m[j] = cur
    return m

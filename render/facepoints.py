"""Face points (68 OpenPose / DWPose points + 2 pupils) on our own heads: Woman, Man and Face morph characters.
Each point = a triangle on the head + weights, from the heads' MediaPipe correspondence (so it moves with every
expression). Characters made from a 3D model (facewrap) have them too: their head is the file's first part.
Other models have no face points (None)."""

import numpy as np

from .renderer import MP68


def for_mesh(mesh):
    """(70, 3) vertex ids + (70, 3) weights, or None when the model isn't one of our heads."""
    try:
        from .. import facemorph as FM
    except Exception:
        return None
    ex = (mesh.extras or {}).get("facerig3d") or {}
    n = len(mesh.V)
    for sex in ([ex["base"]] if ex.get("base") in ("female", "male") else ["female", "male"]):
        try:
            h = FM.head(sex)
        except Exception:
            continue
        corr = h["corr"]
        T = h["T"]
        if n == len(h["V"]):
            remap = None  # same vertices as the base head (Woman / Man / an untextured character)
        else:
            try:
                src = FM.split_mesh(sex)["src"]  # a textured character: vertices split at the UV seams
            except Exception:
                continue
            if len(src) != n and not (ex.get("from_model") and n > len(src)):
                continue          # (a character made from a 3D model: our head comes first, the model's parts after)
            remap = np.full(len(h["V"]), -1, np.int64)
            for i in range(len(src) - 1, -1, -1):
                remap[src[i]] = i
        verts, bary = [], []
        for mp in MP68:
            t = corr["tri"][mp] if mp < len(corr["tri"]) else -1
            if t is None or t < 0:
                verts.append([0, 0, 0]); bary.append([0, 0, 0]); continue
            v = np.asarray(T[t], np.int64)
            b = np.nan_to_num(np.asarray(corr["bary"][mp], np.float64))
            b = b / b.sum() if b.sum() > 0 else np.array([1 / 3] * 3)
            if remap is not None:
                v = remap[v]
                if (v < 0).any():
                    verts.append([0, 0, 0]); bary.append([0, 0, 0]); continue
            verts.append(v.tolist()); bary.append(b.tolist())
        # sanity: the points sit on the face (the nose tip in front of the eyes)
        P = (mesh.V[np.asarray(verts)] * np.asarray(bary)[..., None]).sum(1)
        if np.isfinite(P).all():
            return np.asarray(verts), np.asarray(bary, np.float32)
    return None


def draw(points, W, H, radius=None, canvas=None):
    """White dots on black (DWPose face style). points: (70, 3) x, y, visible."""
    from PIL import Image, ImageDraw

    img = canvas if canvas is not None else Image.new("RGB", (W, H), (0, 0, 0))
    d = ImageDraw.Draw(img)
    r = radius or max(2, round(3 * min(W, H) / 512))
    for x, y, vis in points:
        if vis > 0.5 and 0 <= x < W and 0 <= y < H:
            d.ellipse((x - r, y - r, x + r, y + r), fill=(255, 255, 255))
    return img


# OpenPose body (18 points): limbs and colours, drawn when a pose input is connected
LIMBS = [(1, 2), (1, 5), (2, 3), (3, 4), (5, 6), (6, 7), (1, 8), (8, 9), (9, 10), (1, 11), (11, 12), (12, 13),
         (1, 0), (0, 14), (14, 16), (0, 15), (15, 17)]
COLORS = [(255, 0, 0), (255, 85, 0), (255, 170, 0), (255, 255, 0), (170, 255, 0), (85, 255, 0), (0, 255, 0),
          (0, 255, 85), (0, 255, 170), (0, 255, 255), (0, 170, 255), (0, 85, 255), (0, 0, 255), (85, 0, 255),
          (170, 0, 255), (255, 0, 255), (255, 0, 170), (255, 0, 85)]


def draw_body(img, people, W, H):
    """Bodies from the pose input (normalised x, y, confidence per point), OpenPose colours; faces left out
    (the head's own face points are drawn instead)."""
    from PIL import ImageDraw

    d = ImageDraw.Draw(img)
    lw = max(2, round(4 * min(W, H) / 512))
    for p in people or []:
        b = p.get("body") or []
        pts = [(b[i] * W, b[i + 1] * H, b[i + 2]) for i in range(0, len(b) - 2, 3)]
        for k, (a, c) in enumerate(LIMBS):
            if a < len(pts) and c < len(pts) and pts[a][2] > 0.3 and pts[c][2] > 0.3:
                col = tuple(int(v * 0.6) for v in COLORS[k])
                d.line([pts[a][:2], pts[c][:2]], fill=col, width=lw)
        for k, (x, y, cf) in enumerate(pts[:18]):
            if cf > 0.3:
                d.ellipse((x - lw, y - lw, x + lw, y + lw), fill=COLORS[k % len(COLORS)])
    return img


def sex_of(mesh):
    """'female' / 'male' when the model is one of our heads (Woman, Man, a Face morph character), else None."""
    try:
        from .. import facemorph as FM
    except Exception:
        return None
    ex = (mesh.extras or {}).get("facerig3d") or {}
    if ex.get("base") in ("female", "male"):
        return ex["base"]
    n = len(mesh.V)
    for sex in ("female", "male"):
        try:
            if n == len(FM.head(sex)["V"]) or n == len(FM.split_mesh(sex)["src"]):
                return sex
        except Exception:
            continue
    return None

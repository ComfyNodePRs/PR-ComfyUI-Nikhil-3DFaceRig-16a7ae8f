"""Stage 4.2 helpers for tracking: subject masks, "look" descriptors, and the
built-in face tracker (MediaPipe).

Everything lands in ComfyUI's temp folder next to the frame previews (see
video.py), named by content, and is read by the editor through routes.py.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import urllib.request

import numpy as np
from PIL import Image

from . import video as V

MASK_LONG_SIDE = 160  # masks are kept small: they only say "is this point on your person"


# ------------------------------------------------------------- masks ----
def _mask_frames(mask) -> np.ndarray:
    """MASK (torch or numpy, [N,H,W] / [H,W] / [N,1,H,W]) -> float32 [N,H,W]."""
    arr = mask.detach().cpu().numpy() if hasattr(mask, "detach") else np.asarray(mask)
    arr = arr.astype(np.float32)
    if arr.ndim == 2:
        arr = arr[None]
    if arr.ndim == 4:
        arr = arr[:, 0] if arr.shape[1] == 1 else arr[..., 0]
    return arr


def _rle(bits: np.ndarray) -> list:
    """Flattened 0/1 array -> run lengths, starting with a run of 0s."""
    flat = bits.reshape(-1).astype(np.uint8)
    change = np.flatnonzero(np.diff(flat)) + 1
    bounds = np.concatenate([[0], change, [flat.size]])
    runs = np.diff(bounds).tolist()
    if flat.size and flat[0] == 1:
        runs = [0] + runs
    return runs


def save_mask(mask) -> dict:
    """Store a subject mask (one per frame) small + run-length coded. Returns {id, count, info}."""
    arr = _mask_frames(mask)
    n, H, W = arr.shape
    s = min(1.0, MASK_LONG_SIDE / max(H, W))
    w, h = max(1, round(W * s)), max(1, round(H * s))
    frames, areas = [], []
    for i in range(n):
        m = arr[i]
        if (w, h) != (W, H):
            m = np.asarray(Image.fromarray(m, mode="F").resize((w, h), Image.BOX))
        bits = m > 0.5
        areas.append(float(bits.mean()))
        frames.append(_rle(bits))
    blob = json.dumps({"w": w, "h": h, "src": [W, H], "count": n, "frames": frames}, separators=(",", ":"))
    set_id = "m_" + hashlib.sha1(blob.encode()).hexdigest()[:20]
    d = V.set_dir(set_id)
    os.makedirs(d, exist_ok=True)
    path = os.path.join(d, "mask.json")
    if not os.path.isfile(path):
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(blob)
        os.replace(tmp, path)
    empty = sum(1 for a in areas if a <= 0)
    return {"id": set_id, "count": n, "info": {"count": n, "empty_frames": empty, "size": [W, H]}}


def mask_path(set_id: str) -> str | None:
    d = V.set_dir(set_id)
    p = os.path.join(d, "mask.json") if d else None
    return p if p and os.path.isfile(p) else None


# ------------------------------------------------------------- looks ----
# A small colour description of each head (hair + skin + hat...): what the
# tracker compares to "your person as lined up" to reject someone else's head.
H_BINS, S_BINS, V_BINS = 16, 4, 8


def _head_box(person: dict, W: int, H: int):
    """Square around the head (incl. hair) in pixels, or None."""
    face = person.get("face")
    pts = []
    if face:
        for i in range(0, len(face), 3):
            if face[i + 2] > 0.2:
                pts.append((face[i] * W, face[i + 1] * H))
    if len(pts) >= 8:
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        side = 1.6 * max(max(xs) - min(xs), max(ys) - min(ys))
        cx, cy = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2 - 0.15 * side
    else:
        body = person.get("body") or []
        head = [(body[3 * k] * W, body[3 * k + 1] * H) for k in (0, 14, 15, 16, 17)
                if 3 * k + 2 < len(body) and body[3 * k + 2] > 0.2]
        if len(head) < 2:
            return None
        xs, ys = [p[0] for p in head], [p[1] for p in head]
        span = max(max(xs) - min(xs), max(ys) - min(ys))
        side = max(2.2 * span, 0.06 * max(W, H))
        cx, cy = sum(xs) / len(xs), sum(ys) / len(ys) - 0.1 * side
    if side < 6:
        return None
    x0, y0 = int(max(0, cx - side / 2)), int(max(0, cy - side / 2))
    x1, y1 = int(min(W, cx + side / 2)), int(min(H, cy + side / 2))
    if x1 - x0 < 4 or y1 - y0 < 4:
        return None
    return x0, y0, x1, y1


def _describe(hsv: np.ndarray) -> list:
    """HSV pixels -> colour histogram (hue x saturation for coloured pixels + brightness), sqrt-normalised."""
    h = hsv[..., 0].reshape(-1).astype(np.int32)
    s = hsv[..., 1].reshape(-1).astype(np.int32)
    v = hsv[..., 2].reshape(-1).astype(np.int32)
    col = (s > 40) & (v > 40)
    hs = np.zeros(H_BINS * S_BINS)
    if col.any():
        idx = (h[col] * H_BINS // 256) * S_BINS + (s[col] * S_BINS // 256)
        hs = np.bincount(idx, minlength=H_BINS * S_BINS).astype(np.float64)
    vv = np.bincount(v * V_BINS // 256, minlength=V_BINS).astype(np.float64)
    hs = hs / max(hs.sum(), 1) * (col.mean() if col.size else 0)  # share of coloured pixels
    vv = vv / max(vv.sum(), 1) * 0.5
    out = np.sqrt(np.concatenate([hs, vv]))
    return [round(float(x), 4) for x in out]


def compute_looks(pose_id: str, frames_id: str) -> dict | None:
    """Look descriptor for every person on every frame (from the preview frames). Cached."""
    pp = V.pose_path(pose_id)
    if not pp or not V.set_dir(frames_id):
        return None
    cache = os.path.join(os.path.dirname(pp), f"looks_{frames_id}.json")
    if os.path.isfile(cache):
        with open(cache, encoding="utf-8") as f:
            return json.load(f)
    with open(pp, encoding="utf-8") as f:
        pose = json.load(f)
    looks, missing = [], 0
    for i, people in enumerate(pose.get("frames") or []):
        fp = V.frame_path(frames_id, i)
        if not fp or not people:
            looks.append([None] * len(people or []))
            missing += 0 if not people else 1
            continue
        img = Image.open(fp).convert("RGB")
        W, H = img.size
        hsv = np.asarray(img.convert("HSV"))
        row = []
        for p in people:
            box = _head_box(p, W, H)
            row.append(_describe(hsv[box[1]:box[3], box[0]:box[2]]) if box else None)
        looks.append(row)
    out = {"looks": looks}
    if not missing:  # only cache once every frame was there
        tmp = cache + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(out, f, separators=(",", ":"))
        os.replace(tmp, cache)
    return out


# ---------------------------------------------------- built-in faces ----
# MediaPipe face mesh (468 points) -> the 68 DWPose / dlib face points
MP68 = [127, 234, 93, 132, 58, 136, 150, 176, 152, 400, 379, 365, 288, 361, 323, 454, 356,
        70, 63, 105, 66, 107, 336, 296, 334, 293, 300, 168, 197, 5, 4, 75, 97, 2, 326, 305,
        33, 160, 158, 133, 153, 144, 362, 385, 387, 263, 373, 380,
        61, 39, 37, 0, 267, 269, 291, 405, 314, 17, 84, 181, 78, 82, 13, 312, 308, 317, 14, 87]
MODEL_URL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"
BUILTIN_VERSION = "mp2"  # mp2: people marked src "built-in" (the tracker corrects MediaPipe drift)


class BuiltinUnavailable(RuntimeError):
    pass


def _models_dir() -> str:
    import folder_paths

    base = getattr(folder_paths, "models_dir", None) or os.path.join(os.path.dirname(folder_paths.get_input_directory()), "models")
    d = os.path.join(base, "facerig3d")
    os.makedirs(d, exist_ok=True)
    return d


def _landmarker():
    """A function rgb(uint8 HxWx3) -> list of faces (468 normalised (x, y) each)."""
    try:
        import mediapipe as mp
    except Exception as e:  # noqa: BLE001
        raise BuiltinUnavailable(
            "The built-in face tracker needs MediaPipe: run  pip install mediapipe  in ComfyUI's Python, then restart ComfyUI"
        ) from e
    # the current MediaPipe: FaceLandmarker with a small model file (downloaded once)
    try:
        from mediapipe.tasks import python as mpt
        from mediapipe.tasks.python import vision

        # the face model ships with the node (Apache 2.0, see THIRD_PARTY_NOTICES.md); older installs may have a copy in models/facerig3d
        bundled = os.path.join(os.path.dirname(os.path.abspath(__file__)), "models", "face_landmarker.task")
        model = bundled if os.path.isfile(bundled) else os.path.join(_models_dir(), "face_landmarker.task")
        if not os.path.isfile(model):
            try:
                print("[3D Face Rig] downloading the MediaPipe face model (~4 MB)...")
                tmp = model + ".tmp"
                urllib.request.urlretrieve(MODEL_URL, tmp)
                os.replace(tmp, model)
            except Exception as e:  # noqa: BLE001
                print(f"[3D Face Rig] couldn't download the face model: {e}")
        if os.path.isfile(model):
            opts = vision.FaceLandmarkerOptions(
                base_options=mpt.BaseOptions(model_asset_path=model),
                running_mode=vision.RunningMode.IMAGE, num_faces=4,
                min_face_detection_confidence=0.3, min_face_presence_confidence=0.3)
            lm = vision.FaceLandmarker.create_from_options(opts)

            def run(rgb):
                res = lm.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb)))
                return [[(p.x, p.y) for p in face] for face in (res.face_landmarks or [])]
            return run
    except BuiltinUnavailable:
        raise
    except Exception as e:  # noqa: BLE001
        print(f"[3D Face Rig] MediaPipe FaceLandmarker unavailable ({e}), trying the older face mesh")
    # older MediaPipe (has its model built in)
    if hasattr(mp, "solutions"):
        mesh = mp.solutions.face_mesh.FaceMesh(static_image_mode=True, max_num_faces=4, min_detection_confidence=0.3)

        def run_old(rgb):
            res = mesh.process(np.ascontiguousarray(rgb))
            return [[(p.x, p.y) for p in f.landmark] for f in (res.multi_face_landmarks or [])]
        return run_old
    raise BuiltinUnavailable(
        f"MediaPipe is installed but its face model is missing. Download {MODEL_URL} and put it in "
        f"{os.path.join(_models_dir(), 'face_landmarker.task')}")


def _small(rgb: np.ndarray, long_side: int = 960) -> np.ndarray:
    h, w = rgb.shape[:2]
    s = min(1.0, long_side / max(h, w))
    if s >= 1.0:
        return rgb
    return np.asarray(Image.fromarray(rgb).resize((max(1, round(w * s)), max(1, round(h * s))), Image.BILINEAR))


def builtin_faces(frames_id: str, frame_iter) -> dict:
    """Find faces on every frame with MediaPipe -> a pose set like save_pose(). Cached per frame set."""
    set_id = "p_" + hashlib.sha1(f"{frames_id}|{BUILTIN_VERSION}".encode()).hexdigest()[:20]
    d = V.set_dir(set_id)
    os.makedirs(d, exist_ok=True)
    path = os.path.join(d, "pose.json")
    if os.path.isfile(path):
        with open(path, encoding="utf-8") as f:
            info = json.load(f).get("info", {})
        return {"id": set_id, "count": info.get("count", 0), "info": info}
    detect = _landmarker()
    frames = []
    for rgb in frame_iter:
        people = []
        for face in detect(_small(rgb)):
            pts = []
            for j in MP68:
                x, y = face[j]
                pts += [round(float(x), 5), round(float(y), 5), 0.9]
            people.append({"body": [0] * 54, "face": pts, "src": "built-in"})
        frames.append(people)
    info = {"source": "builtin", "layouts": ["MediaPipe face mesh"], "coords": ["0..1"], "both": False,
            "count": len(frames), "max_people": max((len(f) for f in frames), default=0),
            "face_frames": sum(1 for f in frames if f)}
    blob = json.dumps({"frames": frames, "info": info}, separators=(",", ":"))
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(blob)
    os.replace(tmp, path)
    return {"id": set_id, "count": len(frames), "info": info}


def tensor_frames(images):
    for i in range(int(images.shape[0])):
        yield V._to_uint8(images[i])


def video_frames(name: str):
    path = V.safe_video_path(name)
    if not path:
        return
    _, _, _, _, it = V._open_video(path)
    for rgb in it:
        yield rgb


# ------------------------------------------------------------ face map (4.6) ----
def model_face(png: bytes):
    """'Find it for me': the face on a picture of your model (rendered front-on in the editor).
    Returns 68 face points [x, y] in 0..1 of the picture, or None if no face is found."""
    from PIL import Image
    import io

    detect = _landmarker()
    rgb = np.asarray(Image.open(io.BytesIO(png)).convert("RGB"))
    faces = detect(rgb)
    if not faces:
        # an untextured grey model can be faint: stretch the contrast and try once more
        lo, hi = np.percentile(rgb, 2), np.percentile(rgb, 98)
        rgb2 = np.clip((rgb.astype(np.float32) - lo) * (255.0 / max(hi - lo, 1.0)), 0, 255).astype(np.uint8)
        faces = detect(rgb2)
    if not faces:
        return None
    face = max(faces, key=lambda f: (max(p[0] for p in f) - min(p[0] for p in f)))
    return [[round(float(face[j][0]), 5), round(float(face[j][1]), 5)] for j in MP68]


def _facemap_path(model: str) -> str:
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", model or "")[:120] or "model"
    d = os.path.join(_models_dir(), "facemaps")
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, safe + ".json")


def load_facemap(model: str):
    path = _facemap_path(model)
    if not os.path.isfile(path):
        return None
    try:
        with open(path, encoding="utf-8") as f:
            pts = json.load(f).get("points")
        return pts if isinstance(pts, list) and len(pts) in (6, 10) else None
    except Exception:  # noqa: BLE001
        return None


def save_facemap(model: str, points) -> bool:
    if not isinstance(points, list) or len(points) != 10:
        return False
    clean = []
    for p in points:
        if p is None:
            clean.append(None)
        elif isinstance(p, list) and len(p) == 3 and all(isinstance(v, (int, float)) and v == v for v in p):
            clean.append([round(float(v), 6) for v in p])
        else:
            return False
    path = _facemap_path(model)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"model": model, "points": clean}, f)
    os.replace(tmp, path)
    return True

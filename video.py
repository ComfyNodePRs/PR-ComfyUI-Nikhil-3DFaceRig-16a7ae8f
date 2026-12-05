"""Video frames for the viewer (stage 3).

A "frame set" is a folder of small JPEG previews the browser can show behind
the face, one per frame, plus meta.json. Frame sets come from:
  * an uploaded video  (id "v_...", made in a background thread on request)
  * the node's IMAGE input when the workflow runs  (id "i_...")
They live in ComfyUI's temp folder (cleared when ComfyUI starts), so after a
restart uploaded videos are simply prepared again and connected frames need
one more Run.

Pose keypoints (DWPose, OpenPose, SDPose, ViTPose...) are saved next to them as pose sets (id "p_...") in a compact,
frame-normalised form the browser can draw directly.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image

import folder_paths

VIDEO_EXTENSIONS = {".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v", ".gif"}
PREVIEW_LONG_SIDE = 960
JPEG_QUALITY = 85
_ID_RE = re.compile(r"^[a-z]_[0-9a-f]{8,40}$")

_jobs: dict[str, threading.Thread] = {}
_jobs_lock = threading.Lock()


# --------------------------------------------------------------- places ----
def videos_dir() -> str:
    path = os.path.join(folder_paths.get_input_directory(), "facerig_videos")
    os.makedirs(path, exist_ok=True)
    return path


def list_videos() -> list[str]:
    root = videos_dir()
    names = [n for n in os.listdir(root) if os.path.splitext(n)[1].lower() in VIDEO_EXTENSIONS and os.path.isfile(os.path.join(root, n))]
    return sorted(names, key=str.lower)


def safe_video_path(name: str) -> str | None:
    root = os.path.realpath(videos_dir())
    full = os.path.realpath(os.path.join(root, name))
    if full.startswith(root + os.sep) and os.path.isfile(full):
        return full
    return None


# Frames, pose data, masks and read expressions are kept per video in a cache that survives restarts
# (ComfyUI empties its temp folder every time it starts, which made "Read expressions" and tracking ask for a new Run).
# <ComfyUI>/user/facerig3d_cache, the oldest unused videos cleared past FACERIG3D_CACHE_GB (default 4 GB).
_ROOT = None
CACHE_GB = float(os.environ.get("FACERIG3D_CACHE_GB", "4") or 4)


def cache_root() -> str:
    global _ROOT
    if _ROOT:
        return _ROOT
    path = None
    try:
        path = os.path.join(folder_paths.get_user_directory(), "facerig3d_cache")
        os.makedirs(path, exist_ok=True)
    except Exception:  # noqa: BLE001 (old ComfyUI / read-only user folder)
        path = os.path.join(folder_paths.get_temp_directory(), "facerig3d")
        os.makedirs(path, exist_ok=True)
    _ROOT = path
    return path


def _used(d: str) -> float:
    t = 0.0
    for f in ("meta.json", ".used", "pose.json"):
        try:
            t = max(t, os.path.getmtime(os.path.join(d, f)))
        except OSError:
            pass
    if not t:
        try:
            t = os.path.getmtime(d)
        except OSError:
            pass
    return t


def touch_used(set_id: str) -> None:
    """Mark a set as used (at most every 10 minutes): the cache clears the longest-unused ones first."""
    d = set_dir(set_id)
    if not d or not os.path.isdir(d):
        return
    p = os.path.join(d, ".used")
    try:
        if not os.path.exists(p) or time.time() - os.path.getmtime(p) > 600:
            with open(p, "w"):
                pass
    except OSError:
        pass


def _dir_size(d: str) -> int:
    total = 0
    for root, _dirs, files in os.walk(d):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total


def prune_cache(keep: str | None = None) -> None:
    """In the background: clear the longest-unused videos until the cache is under its size (never one used in the
    last hour, never `keep`)."""
    def work():
        try:
            root = cache_root()
            cap = CACHE_GB * 1024 ** 3
            sets = []
            for e in os.scandir(root):
                if e.is_dir() and _ID_RE.match(e.name):
                    sets.append((_used(e.path), e.path, e.name, _dir_size(e.path)))
            total = sum(x[3] for x in sets)
            now = time.time()
            for used, path, name, size in sorted(sets):
                if total <= cap:
                    break
                if name == keep or now - used < 3600 or name in _jobs:
                    continue
                shutil.rmtree(path, ignore_errors=True)
                total -= size
        except Exception as e:  # noqa: BLE001
            print(f"[3D Face Rig] cache tidy skipped: {e}")

    threading.Thread(target=work, daemon=True).start()


def set_dir(set_id: str) -> str | None:
    if not isinstance(set_id, str) or not _ID_RE.match(set_id):
        return None
    return os.path.join(cache_root(), set_id)


def read_meta(set_id: str) -> dict | None:
    d = set_dir(set_id)
    if not d:
        return None
    try:
        with open(os.path.join(d, "meta.json"), encoding="utf-8") as f:
            m = json.load(f)
        touch_used(set_id)
        return m
    except (OSError, json.JSONDecodeError):
        return None


def _write_meta(d: str, meta: dict) -> None:
    tmp = os.path.join(d, "meta.json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(meta, f)
    os.replace(tmp, os.path.join(d, "meta.json"))


def frame_path(set_id: str, index: int) -> str | None:
    d = set_dir(set_id)
    if not d or index < 0:
        return None
    p = os.path.join(d, f"{index:06d}.jpg")
    return p if os.path.isfile(p) else None


# -------------------------------------------------------------- previews ----
def _preview_size(w: int, h: int) -> tuple[int, int]:
    s = min(1.0, PREVIEW_LONG_SIDE / max(w, h))
    return max(1, round(w * s)), max(1, round(h * s))


def _save_preview(rgb: np.ndarray, path: str) -> None:
    img = Image.fromarray(rgb)
    pw, ph = _preview_size(img.width, img.height)
    if (pw, ph) != (img.width, img.height):
        img = img.resize((pw, ph), Image.BILINEAR)
    tmp = path + ".tmp"
    img.save(tmp, "JPEG", quality=JPEG_QUALITY)
    os.replace(tmp, path)


def _to_uint8(frame) -> np.ndarray:
    """One IMAGE frame (torch or numpy, HxWxC float 0..1) -> HxWx3 uint8."""
    arr = frame.detach().cpu().numpy() if hasattr(frame, "detach") else np.asarray(frame)
    arr = np.clip(arr * 255.0 + 0.5, 0, 255).astype(np.uint8)
    if arr.ndim == 2:
        arr = np.stack([arr] * 3, axis=-1)
    if arr.shape[-1] == 1:
        arr = np.repeat(arr, 3, axis=-1)
    return arr[..., :3]


# ------------------------------------------------------ uploaded videos ----
def _open_video(path: str):
    """(fps, width, height, estimated_count, frame_iterator) using PyAV, else OpenCV."""
    try:
        import av  # ComfyUI ships PyAV for its own video nodes

        container = av.open(path)
        stream = container.streams.video[0]
        rate = stream.average_rate or stream.guessed_rate or stream.base_rate
        fps = float(rate) if rate else 24.0
        est = int(stream.frames or 0)
        if not est and stream.duration and stream.time_base:
            est = int(round(float(stream.duration * stream.time_base) * fps))

        def frames():
            try:
                for frame in container.decode(stream):
                    yield frame.to_ndarray(format="rgb24")
            finally:
                container.close()

        return fps, stream.codec_context.width, stream.codec_context.height, est, frames()
    except ImportError:
        pass
    try:
        import cv2
    except ImportError as e:
        raise RuntimeError("FaceRig3D needs PyAV or OpenCV to read videos: pip install av") from e
    cap = cv2.VideoCapture(path)
    if not cap.isOpened():
        raise RuntimeError(f"could not open video: {os.path.basename(path)}")
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 24.0)
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    est = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)

    def frames():
        try:
            while True:
                ok, bgr = cap.read()
                if not ok:
                    break
                yield cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        finally:
            cap.release()

    return fps, w, h, est, frames()


def video_set_id(path: str) -> str:
    st = os.stat(path)
    key = f"{os.path.basename(path)}|{st.st_size}|{st.st_mtime_ns}|{PREVIEW_LONG_SIDE}"
    return "v_" + hashlib.sha1(key.encode()).hexdigest()[:20]


def _extract(path: str, set_id: str, d: str) -> None:
    meta = {"id": set_id, "source": "upload", "name": os.path.basename(path), "done": False, "ready": 0}
    try:
        fps, w, h, est, frames = _open_video(path)
        pw, ph = _preview_size(w, h)
        meta.update({"fps": fps, "width": w, "height": h, "preview_width": pw, "preview_height": ph, "count": est})
        _write_meta(d, meta)
        n = 0
        for rgb in frames:
            _save_preview(rgb, os.path.join(d, f"{n:06d}.jpg"))
            n += 1
            if n % 12 == 0:
                meta.update({"ready": n, "count": max(est, n)})
                _write_meta(d, meta)
        meta.update({"ready": n, "count": n, "done": True})
        _write_meta(d, meta)
    except Exception as e:  # noqa: BLE001 - report to the browser
        meta.update({"done": True, "error": str(e)})
        _write_meta(d, meta)
    finally:
        with _jobs_lock:
            _jobs.pop(set_id, None)


def prepare_video(name: str) -> dict:
    """Start (or reuse) preview extraction for an uploaded video; returns its meta."""
    path = safe_video_path(name)
    if not path:
        raise FileNotFoundError(name)
    set_id = video_set_id(path)
    d = set_dir(set_id)
    meta = read_meta(set_id)
    if meta and meta.get("done") and not meta.get("error"):
        return meta
    with _jobs_lock:
        if set_id not in _jobs:
            os.makedirs(d, exist_ok=True)
            _write_meta(d, {"id": set_id, "source": "upload", "name": name, "done": False, "ready": 0, "count": 0})
            prune_cache(keep=set_id)
            t = threading.Thread(target=_extract, args=(path, set_id, d), daemon=True, name=f"facerig3d-{set_id}")
            _jobs[set_id] = t
            t.start()
    return read_meta(set_id) or {"id": set_id, "done": False, "ready": 0, "count": 0}


def load_video_tensor(name: str):
    """Full-resolution frames of an uploaded video as an IMAGE tensor [N,H,W,3] (float 0..1)."""
    import torch

    path = safe_video_path(name)
    if not path:
        raise FileNotFoundError(f"FaceRig3D: video not found in input/facerig_videos: {name}")
    fps, _w, _h, _est, frames = _open_video(path)
    arrays = [f for f in frames]
    if not arrays:
        raise RuntimeError(f"FaceRig3D: no frames in {name}")
    batch = np.stack(arrays).astype(np.float32) / 255.0
    return torch.from_numpy(batch), fps


# ----------------------------------------------------- the IMAGE input ----
def images_set_id(images) -> str:
    """Cheap content hash: shape + a sparse sample of up to 32 frames."""
    n = int(images.shape[0])
    step = max(1, n // 32)
    sample = images[::step, ::16, ::16, :]
    arr = sample.detach().cpu().numpy() if hasattr(sample, "detach") else np.asarray(sample)
    h = hashlib.sha1(str(tuple(images.shape)).encode())
    h.update(np.ascontiguousarray(arr, dtype=np.float32).tobytes())
    h.update(str(PREVIEW_LONG_SIDE).encode())
    return "i_" + h.hexdigest()[:20]


def _write_image_previews(images, set_id: str, d: str, meta: dict) -> None:
    try:
        n = int(images.shape[0])
        done = 0

        def one(i):
            _save_preview(_to_uint8(images[i]), os.path.join(d, f"{i:06d}.jpg"))

        # in order, in small chunks, so the first frames show up quickly
        with ThreadPoolExecutor(max_workers=4) as pool:
            for start in range(0, n, 16):
                list(pool.map(one, range(start, min(n, start + 16))))
                done = min(n, start + 16)
                meta["ready"] = done
                _write_meta(d, meta)
        meta.update({"ready": n, "done": True})
        _write_meta(d, meta)
    except Exception as e:  # noqa: BLE001
        meta.update({"done": True, "error": str(e)})
        _write_meta(d, meta)
    finally:
        with _jobs_lock:
            _jobs.pop(set_id, None)


def save_image_previews(images, fps: float) -> dict:
    """Make (in the background) the preview frame set for the node's IMAGE input."""
    set_id = images_set_id(images)
    d = set_dir(set_id)
    meta = read_meta(set_id)
    if meta and meta.get("done") and not meta.get("error"):
        return meta
    n, h, w = int(images.shape[0]), int(images.shape[1]), int(images.shape[2])
    pw, ph = _preview_size(w, h)
    meta = {"id": set_id, "source": "input", "name": "connected frames", "count": n, "ready": 0, "done": False,
            "fps": None, "width": w, "height": h, "preview_width": pw, "preview_height": ph}
    with _jobs_lock:
        if set_id not in _jobs:
            os.makedirs(d, exist_ok=True)
            _write_meta(d, meta)
            prune_cache(keep=set_id)
            t = threading.Thread(target=_write_image_previews, args=(images, set_id, d, dict(meta)), daemon=True)
            _jobs[set_id] = t
            t.start()
    return read_meta(set_id) or meta


# ------------------------------------------------------------- DWPose ----
# ------------------------------------------------------------------ pose ----
# Everything is translated to one internal form: per frame, a list of people,
# each {"body": OpenPose-18 [x,y,c]*18, "face": 68 [x,y,c]*68 or None},
# x/y in 0..1 of the video frame, c = confidence (0 = missing).

# COCO-17 (ViTPose, SDPose...) -> OpenPose-18 order. -1 = neck (mean of shoulders)
_COCO17_TO_OP18 = [0, -1, 6, 8, 10, 5, 7, 9, 12, 14, 16, 11, 13, 15, 2, 1, 4, 3]
# BODY_25 -> OpenPose-18 (BODY_25 adds mid-hip at 8 and feet at 19..24)
_B25_TO_OP18 = [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]


def _triples(flat) -> list:
    """Any [x,y,c,...] flat list or [[x,y(,c)], ...] array -> [[x,y,c], ...] floats."""
    if flat is None:
        return []
    try:
        arr = np.asarray(flat, dtype=np.float64)
    except (TypeError, ValueError):
        # rows that are None (missing point) inside a list
        rows = []
        for r in flat:
            rows.append([0.0, 0.0, 0.0] if r is None else [float(v) for v in list(r)[:3]] + [1.0] * (3 - len(list(r)[:3])))
        return rows
    if arr.size == 0:
        return []
    if arr.ndim == 1:
        n = arr.size // 3
        return arr[: n * 3].reshape(n, 3).tolist()
    if arr.shape[1] == 2:
        arr = np.concatenate([arr, np.ones((arr.shape[0], 1))], axis=1)
    return arr[:, :3].tolist()


def _body_to_op18(pts: list) -> tuple[list, str]:
    """Body points in any known layout -> OpenPose-18 order, plus the layout's name."""
    n = len(pts)
    if n == 17 or n == 133:  # COCO / COCO-WholeBody (body = first 17)
        out = []
        for j in _COCO17_TO_OP18:
            if j >= 0:
                out.append(list(pts[j]))
            else:
                a, b = pts[5], pts[6]
                if a[2] > 0 and b[2] > 0:
                    out.append([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, min(a[2], b[2])])
                else:
                    out.append([0.0, 0.0, 0.0])
        return out, "COCO-WholeBody" if n == 133 else "COCO-17"
    if n == 25:
        return [list(pts[j]) for j in _B25_TO_OP18], "BODY_25"
    if n >= 18:  # OpenPose-18 (or Wan Animate's 20 = OpenPose-18 + 2 feet)
        return [list(p) for p in pts[:18]], "OpenPose-18"
    return [list(p) for p in pts] + [[0.0, 0.0, 0.0]] * (18 - n), f"{n} points"


def _face_68(pts: list) -> list | None:
    """68, 70 (68 + pupils) or 69 (Wan Animate: one stray point + 68) -> 68 points."""
    n = len(pts)
    if n == 69:
        pts = pts[1:]
    elif n == 133:
        pts = pts[23:91]
    if len(pts) < 68:
        return None
    pts = pts[:68]
    return pts if any(p[2] > 0 for p in pts) else None


def _is_normalized(vals: list) -> bool:
    """0..1 coordinates, or pixels? Points just past the frame edge (1.02, -0.01) are still 0..1:
    pixel coordinates of any real canvas sit in the tens or hundreds."""
    if not vals or max(vals) <= 1.0001:
        return True
    vals = sorted(vals)
    return vals[len(vals) // 2] <= 1.0 and vals[-1] <= 3.0


def _to_frame(pts: list, kind: str, cw: float, ch: float, sx: float, sy: float) -> list:
    """kind 'norm' = 0..1 of the pose canvas, 'px' = canvas pixels -> flat [x,y,c] in 0..1 of the video."""
    out = []
    for x, y, c in pts:
        if not c or c <= 0 or (x == 0 and y == 0) or x != x or y != y:
            out += [0, 0, 0]
            continue
        px, py = (x * cw, y * ch) if kind == "norm" else (x, y)
        out += [round(px / sx, 5), round(py / sy, 5), round(min(float(c), 1.0), 3)]
    return out


def _canvas_fit(cw: float, ch: float, frame_w, frame_h):
    """The video sits in the pose canvas' top-left corner at scale s (DWPose pads right/bottom)."""
    fw, fh = float(frame_w or cw), float(frame_h or ch)
    s = min(cw / fw, ch / fh)
    return fw * s, fh * s


def _keypoint_frames(pose_keypoints, frame_w, frame_h, info) -> list:
    """POSE_KEYPOINT: list (one per frame) of {people:[{pose_keypoints_2d, face_keypoints_2d}], canvas_*}."""
    if isinstance(pose_keypoints, dict):  # a single frame
        pose_keypoints = [pose_keypoints]
    frames = []
    for item in pose_keypoints or []:
        if isinstance(item, list):  # some nodes wrap each frame in a list
            item = item[0] if item else {}
        if not isinstance(item, dict):
            frames.append([])
            continue
        raw = []
        for p in item.get("people") or []:
            if not isinstance(p, dict):
                continue
            body = _triples(p.get("pose_keypoints_2d"))
            face = _triples(p.get("face_keypoints_2d"))
            hands = [_triples(p.get("hand_left_keypoints_2d")), _triples(p.get("hand_right_keypoints_2d"))]
            if len(body) == 133 and not face:  # whole-body in one list
                face = body
            if len(body) == 133 and not any(hands):
                hands = [body[91:112], body[112:133]]
            raw.append((body, face, hands))
        vals = [abs(v) for body, face, _ in raw for pts in (body, face) for x, y, c in pts if c > 0 for v in (x, y)]
        normalized = _is_normalized(vals)
        cw = float(item.get("canvas_width") or frame_w or 1)
        ch = float(item.get("canvas_height") or frame_h or 1)
        sx, sy = _canvas_fit(cw, ch, frame_w, frame_h)
        kind = "norm" if normalized else "px"
        if vals:
            info["coords"].add("0..1" if normalized else "pixels")
        people = []
        for body, face, hands in raw:
            op18, layout = _body_to_op18(body) if body else ([[0.0, 0.0, 0.0]] * 18, "none")
            if body:
                info["layouts"].add(layout)
            f68 = _face_68(face)
            person = {"body": _to_frame(op18, kind, cw, ch, sx, sy),
                      "face": _to_frame(f68, kind, cw, ch, sx, sy) if f68 else None}
            hs = [_to_frame(h, kind, cw, ch, sx, sy) for h in hands if len(h) >= 21]
            if any(any(v) for v in hs):                 # hands: points under a hand don't count (facesource)
                person["hands"] = hs
            people.append(person)
        frames.append(people)
    return frames


def _meta_get(m, *names):
    for n in names:
        if isinstance(m, dict) and n in m:
            return m[n]
        if not isinstance(m, dict) and getattr(m, n, None) is not None:
            return getattr(m, n)
    return None


def _with_scores(pts, scores) -> list:
    pts = _triples(pts)
    if scores is not None:
        sc = np.asarray(scores, dtype=np.float64).reshape(-1).tolist()
        for i, p in enumerate(pts):
            if i < len(sc):
                p[2] = sc[i]
    return pts


def _posedata_frames(pose_data, frame_w, frame_h, info) -> list:
    """POSEDATA (Wan Animate ViTPose): {"pose_metas_original": [...], "pose_metas": [...]}.

    The *original* detections are used: "pose_metas" may be retargeted to another
    body's proportions, which would make the head drift."""
    metas = None
    if isinstance(pose_data, dict):
        metas = pose_data.get("pose_metas_original") or pose_data.get("pose_metas")
        info["posedata"] = "original" if pose_data.get("pose_metas_original") else "pose_metas"
    elif isinstance(pose_data, (list, tuple)):
        metas = pose_data
    frames = []
    for m in metas or []:
        if m is None:
            frames.append([])
            continue
        w = float(_meta_get(m, "width") or frame_w or 1)
        h = float(_meta_get(m, "height") or frame_h or 1)
        hands = []
        if isinstance(m, dict):  # frame-normalised dicts
            body = _triples(m.get("keypoints_body"))
            face = _triples(m.get("keypoints_face"))
            hands = [_triples(m.get(k)) for k in ("keypoints_lhand", "keypoints_rhand", "keypoints_left_hand", "keypoints_right_hand") if m.get(k) is not None]
        else:  # AAPoseMeta objects: pixel coordinates + separate scores
            body = _with_scores(m.kps_body, getattr(m, "kps_body_p", None)) if getattr(m, "kps_body", None) is not None else []
            face = _with_scores(m.kps_face, getattr(m, "kps_face_p", None)) if getattr(m, "kps_face", None) is not None else []
            for k in ("kps_lhand", "kps_rhand"):
                if getattr(m, k, None) is not None:
                    hands.append(_with_scores(getattr(m, k), getattr(m, k + "_p", None)))
        vals = [abs(v) for pts in (body, face) for x, y, c in pts if c > 0 for v in (x, y)]
        kind = "norm" if _is_normalized(vals) else "px"
        if vals:
            info["coords"].add("0..1" if kind == "norm" else "pixels")
        sx, sy = _canvas_fit(w, h, frame_w, frame_h)
        op18, layout = _body_to_op18(body) if body else ([[0.0, 0.0, 0.0]] * 18, "none")
        info["layouts"].add("ViTPose " + layout)
        f68 = _face_68(face)
        person = {"body": _to_frame(op18, kind, w, h, sx, sy), "face": _to_frame(f68, kind, w, h, sx, sy) if f68 else None}
        hs = [_to_frame(hp, kind, w, h, sx, sy) for hp in hands if len(hp) >= 21]
        if any(any(v) for v in hs):
            person["hands"] = hs
        frames.append([person])
    return frames


def pose_to_frames(pose_keypoints=None, frame_w: int | None = None, frame_h: int | None = None,
                   pose_data=None) -> tuple[list, dict]:
    """Any supported pose input -> (frames, info). POSE_KEYPOINT wins when both are given."""
    info = {"layouts": set(), "coords": set(), "source": None, "both": False}
    if pose_keypoints:
        info["source"] = "pose_keypoints"
        info["both"] = bool(pose_data)
        frames = _keypoint_frames(pose_keypoints, frame_w, frame_h, info)
    elif pose_data is not None:
        info["source"] = "pose_data"
        frames = _posedata_frames(pose_data, frame_w, frame_h, info)
    else:
        frames = []
    people = [len(f) for f in frames]
    with_face = sum(1 for f in frames if any(p.get("face") for p in f))
    info.update({
        "layouts": sorted(info["layouts"]), "coords": sorted(info["coords"]),
        "count": len(frames), "max_people": max(people) if people else 0,
        "face_frames": with_face,
    })
    return frames, info


def save_pose(pose_keypoints, frame_w: int | None, frame_h: int | None, pose_data=None) -> dict:
    frames, info = pose_to_frames(pose_keypoints, frame_w, frame_h, pose_data)
    blob = json.dumps({"frames": frames, "info": info}, separators=(",", ":"))
    set_id = "p_" + hashlib.sha1(blob.encode()).hexdigest()[:20]
    d = set_dir(set_id)
    os.makedirs(d, exist_ok=True)
    path = os.path.join(d, "pose.json")
    if not os.path.isfile(path):
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(blob)
        os.replace(tmp, path)
    return {"id": set_id, "count": len(frames), "info": info}


def pose_path(set_id: str) -> str | None:
    d = set_dir(set_id)
    p = os.path.join(d, "pose.json") if d else None
    return p if p and os.path.isfile(p) else None

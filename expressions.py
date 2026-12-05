"""Expressions from video (stage B1a).

Reads the 52 standard expression values (ARKit names, MediaPipe's face blendshapes) and the head turn for every
frame of a frame set (the editor's video previews), in a background job with progress, cached per frame set.
The editor does the rest (neutral face, strength, smoothing, holding through hidden frames) and bakes the result.
"""
from __future__ import annotations

import json
import os
import threading
import time

import numpy as np

from . import video as V

VERSION = "e2"
NAMES = ["_neutral", "browDownLeft", "browDownRight", "browInnerUp", "browOuterUpLeft", "browOuterUpRight", "cheekPuff",
         "cheekSquintLeft", "cheekSquintRight", "eyeBlinkLeft", "eyeBlinkRight", "eyeLookDownLeft", "eyeLookDownRight",
         "eyeLookInLeft", "eyeLookInRight", "eyeLookOutLeft", "eyeLookOutRight", "eyeLookUpLeft", "eyeLookUpRight",
         "eyeSquintLeft", "eyeSquintRight", "eyeWideLeft", "eyeWideRight", "jawForward", "jawLeft", "jawOpen", "jawRight",
         "mouthClose", "mouthDimpleLeft", "mouthDimpleRight", "mouthFrownLeft", "mouthFrownRight", "mouthFunnel",
         "mouthLeft", "mouthLowerDownLeft", "mouthLowerDownRight", "mouthPressLeft", "mouthPressRight", "mouthPucker",
         "mouthRight", "mouthRollLower", "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper", "mouthSmileLeft",
         "mouthSmileRight", "mouthStretchLeft", "mouthStretchRight", "mouthUpperUpLeft", "mouthUpperUpRight",
         "noseSneerLeft", "noseSneerRight"]
ARKIT = NAMES[1:] + ["tongueOut"]     # MediaPipe gives no tongue; the editor keeps the slot for hand keys
_JOBS: dict = {}
_LOCK = threading.Lock()


def _model_path() -> str:
    here = os.path.dirname(os.path.abspath(__file__))
    p = os.path.join(here, "models", "face_landmarker.task")
    if os.path.isfile(p):
        return p
    from . import trackdata as TD
    return os.path.join(TD._models_dir(), "face_landmarker.task")


def _reader(fps: float):
    """rgb -> faces [{"bs": {name: value}, "mat": 4x4, "pts": [(x, y)...]}] (VIDEO mode: steadier over time)."""
    from . import trackdata as TD
    try:
        import mediapipe as mp
        from mediapipe.tasks import python as mpt
        from mediapipe.tasks.python import vision
    except Exception as e:  # noqa: BLE001
        raise TD.BuiltinUnavailable("Reading expressions needs MediaPipe: run  pip install mediapipe  in ComfyUI's Python, then restart ComfyUI") from e
    opts = vision.FaceLandmarkerOptions(base_options=mpt.BaseOptions(model_asset_path=_model_path()), running_mode=vision.RunningMode.VIDEO,
                                        num_faces=3, output_face_blendshapes=True, output_facial_transformation_matrixes=True,
                                        min_face_detection_confidence=0.3, min_face_presence_confidence=0.3, min_tracking_confidence=0.3)
    lm = vision.FaceLandmarker.create_from_options(opts)
    state = {"t": -1}

    def run(rgb, i):
        t = int(i * 1000 / max(fps, 1e-3))
        t = max(t, state["t"] + 1)
        state["t"] = t
        r = lm.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb)), t)
        out = []
        for k, face in enumerate(r.face_landmarks or []):
            bs = {c.category_name: float(c.score) for c in r.face_blendshapes[k]} if r.face_blendshapes else {}
            mat = np.array(r.facial_transformation_matrixes[k]).tolist() if r.facial_transformation_matrixes else None
            out.append({"bs": bs, "mat": mat, "pts": [(p.x, p.y, p.z) for p in face]})
        return out
    return run


UP_IN, LO_IN = (82, 13, 312), (87, 14, 317)    # inner edge of the upper / lower lip (left, centre, right)


def lip_gap(pts, W, H):
    """How far apart the lips are (inner edges), as a fraction of the outer eye-corner span (3D, so turning doesn't fool it)."""
    P = np.array([(p[0] * W, p[1] * H, (p[2] if len(p) > 2 else 0) * W) for p in pts])
    span = np.linalg.norm(P[33] - P[263])
    if span < 1:
        return 0.0
    g = np.mean([np.linalg.norm(P[a] - P[b]) for a, b in zip(UP_IN, LO_IN)])
    return float(g / span)


def read_frames(paths, fps, progress=None):
    """All frames in order -> per frame: None (no face) or {"v": 52 values, "yaw", "pitch", "size", "c"}.
    With several faces, keeps following the one it chose (the biggest at first, then the nearest)."""
    from PIL import Image
    run = _reader(fps)
    out, prev = [], None
    for i, p in enumerate(paths):
        rgb = np.asarray(Image.open(p).convert("RGB"))
        H, W = rgb.shape[:2]
        faces = run(rgb, i)
        best = None
        for f in faces:
            P = np.array([q[:2] for q in f["pts"]]) * [W, H]
            c = P.mean(0); size = float(np.ptp(P[:, 0]))
            score = -np.linalg.norm(c - prev) if prev is not None else size
            if best is None or score > best[0]:
                best = (score, f, c, size)
        if best is None:
            out.append(None)
        else:
            _, f, c, size = best
            prev = c
            yaw = pitch = 0.0
            if f["mat"] is not None:
                M = np.array(f["mat"])[:3, :3]
                M = M / np.cbrt(max(abs(np.linalg.det(M)), 1e-9))
                yaw = float(np.degrees(np.arctan2(M[0, 2], M[2, 2])))
                pitch = float(np.degrees(np.arcsin(np.clip(-M[1, 2], -1, 1))))
            vals = [round(float(f["bs"].get(n, 0.0)), 4) for n in ARKIT[:-1]] + [0.0]
            out.append({"v": vals, "yaw": round(yaw, 1), "pitch": round(pitch, 1), "size": round(size, 1), "c": [round(float(c[0]), 1), round(float(c[1]), 1)],
                        "g": round(lip_gap(f["pts"], W, H), 4)})
        if progress:
            progress(i + 1)
    return out


def _cache_path(frames_id: str):
    d = V.set_dir(frames_id)
    return os.path.join(d, f"expressions_{VERSION}.json") if d else None


def status(frames_id: str) -> dict:
    p = _cache_path(frames_id)
    if p is None:
        return {"state": "missing"}
    if os.path.isfile(p):
        with open(p, encoding="utf-8") as f:
            data = json.load(f)
        return {"state": "done", "names": ARKIT, "frames": data["frames"], "fps": data.get("fps"), "count": len(data["frames"])}
    with _LOCK:
        job = _JOBS.get(frames_id)
    if job:
        return {"state": job["state"], "done": job["done"], "count": job["count"], "error": job.get("error")}
    return {"state": "none"}


def start(frames_id: str) -> dict:
    """Start reading (once). Waits for the frame previews to be ready."""
    p = _cache_path(frames_id)
    if p is None:
        return {"state": "missing"}
    if os.path.isfile(p):
        return {"state": "done"}
    with _LOCK:
        job = _JOBS.get(frames_id)
        if job and job["state"] in ("running", "waiting"):
            return {"state": job["state"]}
        job = {"state": "waiting", "done": 0, "count": 0}
        _JOBS[frames_id] = job

    def work():
        try:
            meta = V.read_meta(frames_id) or {}
            t0 = time.time()
            while not meta.get("done") and time.time() - t0 < 600:   # previews still being made
                time.sleep(0.5)
                meta = V.read_meta(frames_id) or {}
            n = int(meta.get("count") or 0)
            paths = [V.frame_path(frames_id, i) for i in range(n)]
            paths = [q for q in paths if q]
            job.update(state="running", count=len(paths))
            fps = float(meta.get("fps") or 24.0)
            frames = read_frames(paths, fps, progress=lambda k: job.update(done=k))
            tmp = p + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"version": VERSION, "fps": fps, "names": ARKIT, "frames": frames}, f, separators=(",", ":"))
            os.replace(tmp, p)
            job.update(state="done")
        except Exception as e:  # noqa: BLE001
            job.update(state="error", error=str(e))
            print(f"[3D Face Rig] reading expressions failed: {e}")

    threading.Thread(target=work, daemon=True).start()
    return {"state": "waiting"}


def decode_baked(state: dict):
    """The editor bakes the final expressions as base64 bytes; the output gets plain numbers.
    baked: the standard 52 (ARKit, 0..1) -> frames / names
    baked_full: every shape of the rig (113, 0..2 so extreme values survive) -> frames_full / names_full"""
    import base64
    ex = state.get("expressions") if isinstance(state, dict) else None
    if not isinstance(ex, dict):
        return
    for key, fk, nk, default in (("baked", "frames", "names", ARKIT), ("baked_full", "frames_full", "names_full", None)):
        bk = ex.get(key)
        if not isinstance(bk, dict) or not bk.get("data"):
            continue
        names = bk.get("names") or default
        if not names:
            continue
        raw = np.frombuffer(base64.b64decode(bk["data"]), np.uint8)
        n = len(names)
        if raw.size % n:
            continue
        lo, hi = float(bk.get("lo", 0.0)), float(bk.get("hi", 1.0))
        frames = (lo + raw.reshape(-1, n).astype(np.float32) / 255.0 * (hi - lo)).round(3).tolist()
        ex[fk] = frames
        ex[nk] = list(names)
        ex.pop(key, None)

"""From the node's state to the render outputs (whole video at the model's fps and size, or one clip).

Rendered frames are kept on disk (temp/facerig3d/render/<key>/) so changing only the mask edge, the clip or
queueing again doesn't render again. Only the pictures whose outputs are connected are made.
"""

import hashlib
import json
import os
import shutil

import numpy as np

from . import facepoints as FP
from . import meshio
from . import presets as P
from . import renderer as R

DEFAULTS = {"model": "wan_vace", "size": None, "mask": {"grow": 24, "soften": 8, "neck": True, "hair": False, "steady": 0},
            "range": {"mode": "whole", "clip": 0, "length": 0, "overlap": 8}, "ss": 2, "body": True,
            "model_body": None}   # a 3D-model character's body (shoulders, clothes): None = off for H3, on otherwise
OUT_NAMES = ("video", "head_over_video", "head_mask", "depth", "normal", "face_points")
H3_OUTS = ("head_cam_video", "character_sheet", "audio")


def settings_of(state: dict) -> dict:
    s = json.loads(json.dumps(DEFAULTS))
    r = (state or {}).get("render") or {}
    for k, v in r.items():
        if isinstance(v, dict) and isinstance(s.get(k), dict):
            s[k].update(v)
        else:
            s[k] = v
    if s["model"] not in P.PRESETS:
        s["model"] = "wan_vace"
    if s.get("model_body") is None:
        s["model_body"] = s["model"] != "minimax_h3"
    if s["model"] == "minimax_h3" and (r.get("mask_preset") or "h3") == "h3":
        from .h3kit import H3_MASK
        s["mask"] = dict(H3_MASK)
    return s


def for_video(mesh, s):
    """The mesh as the video pictures use it: a 3D-model character without its body when "Your model's body" is off
    (its body parts are materials named body_*, see facewrap). Same mesh otherwise. Kept on the mesh (cached)."""
    if s.get("model_body", True) or not mesh.mats:
        return mesh
    body = [i for i, m in enumerate(mesh.mats) if str(m.get("name", "")).startswith("body_")]
    if not body:
        return mesh
    got = getattr(mesh, "_no_body", None)
    if got is None:
        import copy
        keep = ~np.isin(mesh.face_mat, body)
        got = copy.copy(mesh)
        got.T = mesh.T[keep]; got.face_mat = mesh.face_mat[keep]
        for k in ("_facefix",):
            if hasattr(got, k):
                delattr(got, k)
        mesh._no_body = got
    return got


def media_facts(state, model_path=None, upload=None, audio=None, mesh=None):
    """What the prompt writer can't see: the model's sex (our heads know it) and whether the video has sound."""
    from . import facepoints as FP
    from . import h3kit as K

    out = {}
    try:
        m = mesh if mesh is not None else (meshio.load(model_path) if model_path else None)
        out["sex"] = FP.sex_of(m) if m is not None else None
    except Exception:
        out["sex"] = None
    if audio is not None:
        out["has_audio"] = K.audio_dict_has_sound(audio)
    elif upload:
        from .. import video as VV
        out["has_audio"] = K.has_sound(VV.safe_video_path(upload))
    else:
        out["has_audio"] = False  # frames from a loader and no audio connected
    return out


def ref_photo_dir():
    """Your own photos for the character sheet: input/facerig3d/refs/."""
    try:
        import folder_paths

        base = folder_paths.get_input_directory()
    except Exception:
        base = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "input")
    d = os.path.join(base, "facerig3d", "refs")
    os.makedirs(d, exist_ok=True)
    return d


def ref_photo_paths(names):
    d = ref_photo_dir()
    out = []
    for n in names or []:
        p = os.path.realpath(os.path.join(d, os.path.basename(str(n))))
        if p.startswith(os.path.realpath(d) + os.sep) and os.path.isfile(p):
            out.append(p)
    return out


def _temp_root():
    try:
        import folder_paths

        base = folder_paths.get_temp_directory()
    except Exception:
        base = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "temp")
    d = os.path.join(base, "facerig3d", "render")
    os.makedirs(d, exist_ok=True)
    return d


def _render_key(model_path, state, W, H, ss):
    """Everything that changes the rendered pixels (not the mask edge / clip / compositing)."""
    rig = state.get("rig") or {}
    ex = state.get("expressions") or {}
    keep = {
        "model": [model_path, os.path.getmtime(model_path) if os.path.exists(model_path) else 0],
        "frames": (state.get("animation") or {}).get("frames"),
        "rig": [rig.get(k) for k in ("position", "quaternion", "scale", "pivot", "model_center", "model_radius")],
        "expr": [ex.get("names_full"), ex.get("frames_full")],
        "lens": (state.get("video") or {}).get("lens"), "frame": state.get("frame"), "size": [W, H, ss], "v": 3,
    }
    return hashlib.sha256(json.dumps(keep, sort_keys=True, default=str).encode()).hexdigest()[:24]


def _tidy(root, keep_dir):
    """Keep the 3 newest render caches."""
    dirs = sorted((os.path.join(root, d) for d in os.listdir(root)), key=lambda p: os.path.getmtime(p), reverse=True)
    for d in dirs[3:]:
        if d != keep_dir:
            shutil.rmtree(d, ignore_errors=True)


class FrameSource:
    """Video frames (uint8 RGB numpy) by timeline index: from the IMAGE input or the uploaded video, streamed."""

    def __init__(self, images=None, upload=None):
        self.images = images
        self.upload = upload
        self._gen = None
        self._pos = -1
        self._last = None

    def get(self, i):
        if self.images is not None:
            n = int(self.images.shape[0])
            f = self.images[min(max(i, 0), n - 1)]
            f = f.detach().cpu().numpy() if hasattr(f, "detach") else np.asarray(f)
            return (np.clip(f[..., :3], 0, 1) * 255).astype(np.uint8)
        if not self.upload:
            return None
        from .. import video as VV

        if self._gen is None or i < self._pos:
            path = VV.safe_video_path(self.upload)
            self._gen = iter(VV._open_video(path)[4])
            self._pos = -1
        while self._pos < i:
            try:
                self._last = next(self._gen)
                self._pos += 1
            except StopIteration:
                break
        return self._last


def _resize(img, W, H, mode="bilinear"):
    from PIL import Image

    if img.shape[1] == W and img.shape[0] == H:
        return img
    return np.asarray(Image.fromarray(img).resize((W, H), Image.BILINEAR if mode == "bilinear" else Image.NEAREST))


def build(model_path, state, need, images=None, upload=None, src_fps=24.0, src_count=None, pose_frames=None, progress=None,
          audio=None):
    """-> dict with the needed outputs (torch tensors), "fps", "count", "range" (start, length) and "size"."""
    import torch

    s = settings_of(state)
    key = s["model"]
    fw, fh = (state.get("frame") or [1280, 720])[:2]
    W, H = P.size_for(key, int(fw), int(fh), s.get("size"))
    n_src = int(src_count or len((state.get("animation") or {}).get("frames") or []) or 1)
    T = P.times(key, src_fps, n_src)
    fps = P.out_fps(key, src_fps)
    rng = s["range"]
    if rng.get("mode") == "clip":
        cl = P.clips(key, len(T), rng.get("length") or None, int(rng.get("overlap", 8)))
        i = min(max(int(rng.get("clip", 0)), 0), len(cl) - 1)
        start, length = cl[i]
    else:
        start, length = 0, len(T)
    times = T[start: start + length]
    out = {"fps": fps, "count": len(times), "range": [start, length], "size": [W, H], "clips": len(P.clips(key, len(T), rng.get("length") or None, int(rng.get("overlap", 8))))}
    need = set(need)
    if not need:
        return out
    mesh = for_video(meshio.load(model_path), s)
    rig = R.Rig(mesh, state)
    pts = FP.for_mesh(mesh)
    if pts is not None:
        rig.set_face_points(*pts)
    neck = _neck_weights(rig, mesh, pts) if s["mask"].get("neck") is False else None
    kit = need & set(H3_OUTS)
    need = need - set(H3_OUTS)
    want = {"rgb"} if "head_over_video" in need else set()
    if "depth" in need: want.add("depth")
    if "normal" in need: want.add("normal")
    if "face_points" in need: want.add("points")
    ss = int(s.get("ss") or 2)
    root = _temp_root()
    cdir = os.path.join(root, _render_key(model_path, state, W, H, ss))
    os.makedirs(cdir, exist_ok=True)
    os.utime(cdir)
    _tidy(root, cdir)
    src = FrameSource(images, upload)
    n = len(times)
    # the outputs are filled in place (no second copy of the whole batch)
    bufs = {k: (torch.empty((n, H, W), dtype=torch.float32) if k == "head_mask" else torch.empty((n, H, W, 3), dtype=torch.float32)) for k in need}
    for j, t in enumerate(times if need else []):  # only the H3 kit asked for: no frames to draw here
        f = _cached_frame(cdir, rig, t, W, H, ss, want, neck)
        a = f["alpha"]
        if "head_mask" in need:
            bufs["head_mask"][j] = torch.from_numpy(f.get("mask_alpha", a))
        if "video" in need or "head_over_video" in need:
            v = src.get(int(round(t)))
            v = _resize(v, W, H) if v is not None else np.zeros((H, W, 3), np.uint8)
            vf = v.astype(np.float32) / 255.0
            if "video" in need:
                bufs["video"][j] = torch.from_numpy(vf)
            if "head_over_video" in need:
                bufs["head_over_video"][j] = torch.from_numpy(vf * (1 - a[..., None]) + f["rgb"] * a[..., None])
        if "depth" in need:
            bufs["depth"][j] = torch.from_numpy(f["depth"])[..., None]
        if "normal" in need:
            bufs["normal"][j] = torch.from_numpy(f["normal"])
        if "face_points" in need:
            img = None
            if s.get("body", True) and pose_frames:
                from PIL import Image

                img = FP.draw_body(Image.new("RGB", (W, H)), pose_frames[min(int(round(t)), len(pose_frames) - 1)], W, H)
            img = FP.draw(f["points"], W, H, canvas=img) if f.get("points") is not None else (img or __import__("PIL.Image", fromlist=["Image"]).new("RGB", (W, H)))
            bufs["face_points"][j] = torch.from_numpy(np.asarray(img, np.float32) / 255.0)
        if progress:
            progress(j + 1, len(times))
    for k, buf in bufs.items():
        if k == "head_mask":
            buf = _mask_edge(buf, s["mask"], H)
            from .h3kit import steady
            buf = steady(buf, s["mask"].get("steady", 0))
        out[k] = buf
    if kit:
        out.update(_h3_kit(kit, mesh, state, rig, times, W, H, fps, src_fps, images, upload, audio, progress))
    return out


def _h3_kit(kit, mesh, state, rig, times, W, H, fps, src_fps, images, upload, audio, progress):
    """head_cam_video / character_sheet / audio for MiniMax H3's Reference to Video node."""
    import torch

    from . import h3kit as K

    h = K.h3_settings(state)
    res = {}
    if "character_sheet" in kit:
        res["character_sheet"] = torch.from_numpy(K.character_sheet(mesh, state, h.get("views"), h.get("exprs"),
                                                                    ref_photo_paths(h.get("photos"))))[None]
    if "audio" in kit:
        t0 = (times[0] / src_fps) if len(times) else 0.0
        dur = len(times) / fps
        if audio is not None:
            res["audio"] = K.audio_cut(audio, t0, dur)
        else:
            from .. import video as VV
            path = VV.safe_video_path(upload) if upload else None
            got = K.load_audio(path) if path else None
            res["audio"] = K.audio_slice(got[0], got[1], t0, dur) if got else K.silent_audio(dur)
    if "head_cam_video" in kit:
        n = len(times)
        S = K.CAM_SIZE
        buf = torch.empty((n, S, S, 3), dtype=torch.float32)
        if h.get("cam") == "3d":
            r3 = K.cam3d_rig(mesh, state, h.get("framing", 45))
            for j, t in enumerate(times):
                buf[j] = torch.from_numpy(K.render_cam3d(r3, t).astype(np.float32))
                if progress:
                    progress(j + 1, n)
        else:
            boxes = K.head_boxes(rig, times, W, H)
            if boxes is None:
                boxes = _boxes_from_bbox(rig, times, W, H)
            sc = K.framing_scale(h.get("framing", 45))
            src = FrameSource(images, upload)
            for j, t in enumerate(times):
                buf[j] = torch.from_numpy(K.crop_real(src.get(int(round(t))), boxes[j], sc, S, (W, H)).astype(np.float32) / 255.0)
                if progress:
                    progress(j + 1, n)
        res["head_cam_video"] = buf
    return res


def _boxes_from_bbox(rig, times, W, H):
    """A model without face points: the head's screen box from all its vertices."""
    out = []
    for t in times:
        _, Vc, _ = rig.vertices(t)
        xy, _ = rig.project(Vc, W, H)
        xy = xy.cpu().numpy()
        x0, y0 = xy.min(0); x1, y1 = xy.max(0)
        out.append([(x0 + x1) / 2, (y0 + y1) / 2, max(x1 - x0, y1 - y0) * 0.8])
    return np.asarray(out)


def _cached_frame(cdir, rig, t, W, H, ss, want, neck):
    """One rendered frame from the disk cache (or render it now). Stored as uint8 / compressed."""
    name = os.path.join(cdir, f"t{t:.4f}.npz")
    have = {}
    if os.path.exists(name):
        try:
            with np.load(name) as z:
                have = {k: z[k] for k in z.files}
        except Exception:
            have = {}
    keys = {"rgb": "rgb", "depth": "depth", "normal": "normal", "points": "points"}
    missing = [w for w in want if keys[w] not in have]
    if "alpha" not in have or missing or (neck is not None and "mask_alpha" not in have):
        o = rig.render(t, W, H, ss=ss, want=tuple(want), neck=neck)
        a = np.clip(o["alpha"], 0, 1)
        have["alpha"] = (a * 255 + 0.5).astype(np.uint8)
        if "mask_alpha" in o:
            have["mask_alpha"] = (np.clip(o["mask_alpha"], 0, 1) * 255 + 0.5).astype(np.uint8)
        if "rgb_premul_linear" in o:
            have["rgb"] = (np.clip(R.to_srgb(o["rgb_premul_linear"], o["alpha"]), 0, 1) * 255 + 0.5).astype(np.uint8)
        if "depth" in o:
            have["depth"] = (np.clip(o["depth"], 0, 1) * 65535 + 0.5).astype(np.uint16)
        if "normal" in o:
            have["normal"] = (np.clip(o["normal"], 0, 1) * 255 + 0.5).astype(np.uint8)
        if "points" in o:
            have["points"] = o["points"].astype(np.float32)
        tmp = name + ".tmp.npz"
        np.savez_compressed(tmp, **have)
        os.replace(tmp, name)
    f = {"alpha": have["alpha"].astype(np.float32) / 255.0}
    if "mask_alpha" in have:
        f["mask_alpha"] = have["mask_alpha"].astype(np.float32) / 255.0
    if "rgb" in have:
        f["rgb"] = have["rgb"].astype(np.float32) / 255.0
    if "depth" in have:
        f["depth"] = have["depth"].astype(np.float32) / 65535.0
    if "normal" in have:
        f["normal"] = have["normal"].astype(np.float32) / 255.0
    if "points" in have:
        f["points"] = have["points"]
    return f


def _neck_weights(rig, mesh, pts):
    """Per vertex 1 = neck (below the chin, toward the back): left out of the mask when 'Include neck' is off."""
    if pts is None:
        return None
    v, b = pts
    chin = (mesh.V[v[8]] * b[8][:, None]).sum(0)
    jaw_l = (mesh.V[v[3]] * b[3][:, None]).sum(0)
    jaw_r = (mesh.V[v[13]] * b[13][:, None]).sum(0)
    y_cut = min(chin[1], (jaw_l[1] + jaw_r[1]) / 2) - 0.004
    return (mesh.V[:, 1] < y_cut).astype(np.float32)


def _mask_edge(m, opt, H, chunk=16):
    """Grow (px at 720p tall, scaled), soften (blur), and the hair area (grow upward). In chunks of frames."""
    import torch

    for i in range(0, m.shape[0], chunk):  # in place, chunk by chunk
        m[i: i + chunk] = _mask_edge_part(m[i: i + chunk], opt, H)
    return m


def _mask_edge_part(m, opt, H):
    import torch
    import torch.nn.functional as F

    scale = H / 720.0
    x = m[:, None]
    hair = bool(opt.get("hair"))
    if hair:  # the hair area: reach up from the head about a third of its height
        rows = (m.amax(2) > 0.5)
        hh = int(max(1, (rows.float().sum(1).max().item()) * 0.35))
        k = max(1, hh // 2)  # reaches up 2k
        up = F.max_pool2d(F.pad(x, (0, 0, 0, 2 * k), value=0), (2 * k + 1, 1), stride=1)
        x = torch.maximum(x, up[:, :, : x.shape[2]])
    g = int(round(float(opt.get("grow", 24)) * scale))
    if g > 0:  # a square grow, done as rows then columns (much cheaper)
        x = F.max_pool2d(x, (1, 2 * g + 1), stride=1, padding=(0, g))
        x = F.max_pool2d(x, (2 * g + 1, 1), stride=1, padding=(g, 0))
    s = float(opt.get("soften", 8)) * scale
    if s > 0.3:
        r = int(max(1, round(s * 2)))
        k = torch.exp(-((torch.arange(-r, r + 1, dtype=torch.float32)) ** 2) / (2 * (s / 1.5) ** 2))
        k = (k / k.sum())
        x = F.conv2d(F.pad(x, (r, r, 0, 0), mode="replicate"), k.view(1, 1, 1, -1))
        x = F.conv2d(F.pad(x, (0, 0, r, r), mode="replicate"), k.view(1, 1, -1, 1))
    return x[:, 0].clamp(0, 1)

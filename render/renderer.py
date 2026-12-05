"""Render the rig the way the editor's 2D view shows it: same model centring, pivot, pose per frame, lens,
expressions (113 shapes + the blink correctives) and lights. One frame at a time, in torch.

Passes (numpy, float 0..1, at the asked size):
  rgb + alpha   the head (sRGB), alpha = coverage (soft edges from supersampling)
  depth         white = near, black = far / empty (normalised to the head, so it doesn't flicker)
  normal        camera-space normals as RGB (x right, y up, z toward the camera); empty = (0.5, 0.5, 1)
  points        the head's face points (68 + 2 pupils), only where visible, in pixels
"""

import math

import numpy as np
import torch

from . import facefix as FF
from . import raster
from .meshio import linear_to_srgb, srgb_to_linear

# lights of the editor's scene (viewer.js buildScene): hemisphere + key + rim, physically based (three.js r155+)
HEMI = 1.6
SKY = np.array([1.0, 1.0, 1.0], np.float32)
GROUND = srgb_to_linear(np.array([0x44, 0x44, 0x44], np.float32) / 255.0)
DIRS = [(np.array([1, 1.5, 2.5], np.float32), 1.8), (np.array([-2, 1, -2], np.float32), 0.6)]

# MediaPipe face mesh -> the 68 face points (OpenPose / DWPose order) + the 2 pupils
MP68 = [162, 234, 93, 58, 172, 136, 149, 148, 152, 377, 378, 365, 397, 288, 323, 454, 389,  # jaw
        71, 63, 105, 66, 107, 336, 296, 334, 293, 301,                                       # brows
        168, 197, 5, 4, 75, 97, 2, 326, 305,                                                 # nose
        33, 160, 158, 133, 153, 144, 362, 385, 387, 263, 373, 380,                           # eyes
        61, 39, 37, 0, 267, 269, 291, 405, 314, 17, 84, 181,                                 # outer lips
        78, 82, 13, 312, 308, 317, 14, 87,                                                   # inner lips
        468, 473]                                                                            # pupils
CORRECTIVE = [(f"eyeBlinkLook{d}{s}", f"eyeBlink{s}", f"eyeLook{d}{s}") for s in ("Left", "Right") for d in ("Up", "Down")]


def _device():
    try:
        import comfy.model_management as mm  # inside ComfyUI: its GPU

        return mm.get_torch_device()
    except Exception:
        return torch.device("cuda" if torch.cuda.is_available() else "cpu")


def quat_to_mat(q):
    x, y, z, w = [float(v) for v in q]
    n = math.sqrt(x * x + y * y + z * z + w * w) or 1.0
    x, y, z, w = x / n, y / n, z / n, w / n
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]], np.float64)


def slerp(a, b, t):
    a = np.asarray(a, np.float64); b = np.asarray(b, np.float64)
    d = float(np.dot(a, b))
    if d < 0:
        b, d = -b, -d
    if d > 0.9995:
        q = a + (b - a) * t
    else:
        th = math.acos(d)
        q = (math.sin((1 - t) * th) * a + math.sin(t * th) * b) / math.sin(th)
    return q / np.linalg.norm(q)


class Camera:
    """The editor's 2D camera (fit2DCamera): long side of the frame = 36 mm of film, at (0, 0, dist) looking at −z."""

    def __init__(self, out_w, out_h, lens, radius):
        aspect = out_w / out_h
        long_fov = 2 * math.atan(18 / max(lens or 35, 1))
        vfov = 2 * math.atan(math.tan(long_fov / 2) / aspect) if aspect >= 1 else long_fov
        hfov = 2 * math.atan(math.tan(vfov / 2) * aspect)
        self.aspect = aspect
        self.tan_v = math.tan(vfov / 2)
        self.dist = (radius / math.sin(min(vfov, hfov) / 2)) * 1.1


class Rig:
    """Everything needed to pose and draw one model from a rig_state."""

    def __init__(self, mesh, state: dict, device=None):
        self.dev = device or _device()
        self.mesh = mesh
        rig = state.get("rig") or {}
        c, r = mesh.center_radius()
        self.center = np.array(rig.get("model_center", c), np.float64)
        self.radius = float(rig.get("model_radius", r))
        self.pivot = np.array(rig.get("pivot", [0, 0, 0]), np.float64)
        frame = state.get("frame") or [1280, 720]
        self.out_w, self.out_h = int(frame[0]), int(frame[1])
        self.cam = Camera(self.out_w, self.out_h, (state.get("video") or {}).get("lens", 35), self.radius)
        anim = state.get("animation") or {}
        self.frames = anim.get("frames") or []
        cur = [*rig.get("position", [0, 0, 0]), *rig.get("quaternion", [0, 0, 0, 1]), rig.get("scale", 1)]
        self.rest = cur
        ex = state.get("expressions") or {}
        self.names = ex.get("names_full") or []
        self.wframes = ex.get("frames_full") or []
        D = self.dev
        self.V0 = torch.tensor(mesh.V - self.center - self.pivot, dtype=torch.float32, device=D)  # model space, centred
        self.T = torch.tensor(mesh.T, dtype=torch.int64, device=D)
        self.C = torch.tensor(mesh.C if mesh.C is not None else np.ones((len(mesh.V), 3), np.float32), device=D)
        self.UV = torch.tensor(mesh.UV, device=D) if mesh.UV is not None else None
        self.fmat = torch.tensor(mesh.face_mat, device=D)
        self.mat_col = torch.tensor(np.stack([m["color"] for m in mesh.mats]), dtype=torch.float32, device=D)
        tt = lambda im: torch.tensor(im, device=D).permute(2, 0, 1)[None] if im is not None else None
        self.mats = [{"tex": tt(m.get("image")), "repeat": m.get("repeat", True), "metal": float(m.get("metal", 0.0)),
                      "metal_tex": tt(m.get("metal_image")), "emi": torch.tensor(m.get("emissive", np.zeros(3)), dtype=torch.float32, device=D),
                      "emi_tex": tt(m.get("emissive_image"))} for m in mesh.mats]
        # shapes by name (case-insensitive, after the last . : |)
        self.morph = {}
        self.mnorm = {}
        for name, (idx, d) in mesh.morphs.items():
            key = str(name).split(".")[-1].split(":")[-1].split("|")[-1].lower()
            self.morph[key] = (torch.tensor(idx, dtype=torch.int64, device=D), torch.tensor(d, device=D))
            self.mnorm[key] = self.morph[key][1].norm(dim=1)
        self.points = None  # (70, 3 verts), (70, 3 weights): set by set_face_points
        # face fix (render/facefix.py): combination rules, smooth limiter + shading, clean lip outline
        self.combo = FF.combo_of(state) if self.morph else 0.0
        self.fix = None
        if self.combo > 0:
            fx = getattr(mesh, "_facefix", None)
            if fx is None:
                fx = {"shape": FF.Shape(mesh.V, mesh.T), "lips": FF.lip_map(mesh.V, mesh.T, mesh.C) if mesh.C is not None else None}
                mesh._facefix = fx
            sh = fx["shape"]
            if str(sh.weld.device) != str(D):
                sh = FF.Shape(mesh.V, mesh.T, device=D)
            self.fix = {"shape": sh, "lips": fx["lips"], "ncache": {}, "Vraw": torch.tensor(mesh.V, dtype=torch.float32, device=D)}
        self._local = None

    # ---------------------------------------------------------------- per frame ----
    def pose_at(self, t: float):
        """Pose at a (fractional) timeline frame: [p(3), q(4), s]."""
        F = self.frames
        if not F:
            return self.rest
        t = min(max(t, 0.0), len(F) - 1)
        i = int(math.floor(t)); f = t - i
        a = F[i]; b = F[min(i + 1, len(F) - 1)]
        if f < 1e-6:
            return a
        p = [a[k] + (b[k] - a[k]) * f for k in range(3)]
        q = slerp(a[3:7], b[3:7], f).tolist()
        s = a[7] + (b[7] - a[7]) * f
        return [*p, *q, s]

    def weights_at(self, t: float) -> dict:
        W = self.wframes
        if not W or not self.names:
            return {}
        t = min(max(t, 0.0), len(W) - 1)
        i = int(math.floor(t)); f = t - i
        a = W[i]; b = W[min(i + 1, len(W) - 1)]
        w = {n.lower(): a[k] + (b[k] - a[k]) * f for k, n in enumerate(self.names)}
        for c, bl, lk in CORRECTIVE:  # the editor's lid correctives (blink while looking up / down)
            w[c.lower()] = min(1.0, w.get(bl.lower(), 0.0), w.get(lk.lower(), 0.0))
        if self.combo > 0:
            w = {k.lower(): v for k, v in FF.combos(w, self.combo).items()}
        return w

    def vertices(self, t: float):
        """Shaped + posed vertices in camera space (camera at the origin, looking down −z)."""
        V = self.V0.clone()
        if self.fix is not None:
            Dsum = torch.zeros_like(V)
            reach = torch.zeros(len(V), device=self.dev)
            for name, val in self.weights_at(t).items():
                if abs(val) < 1e-4 or name not in self.morph:
                    continue
                idx, d = self.morph[name]
                Dsum.index_add_(0, idx, d * float(val))
                reach[idx] = torch.maximum(reach[idx], self.mnorm[name] * max(1.0, abs(float(val))))
            V = V + FF.limit(self.fix["shape"], Dsum, reach)
        else:
            for name, val in self.weights_at(t).items():
                if abs(val) < 1e-4 or name not in self.morph:
                    continue
                idx, d = self.morph[name]
                V.index_add_(0, idx, d * float(val))
        self._local = V
        pose = self.pose_at(t)
        self._pose = pose
        R = torch.tensor(quat_to_mat(pose[3:7]), dtype=torch.float32, device=self.dev)
        P = torch.tensor(pose[0:3], dtype=torch.float32, device=self.dev)
        Vw = (V * float(pose[7])) @ R.T + P
        Vc = Vw - torch.tensor([0, 0, self.cam.dist], dtype=torch.float32, device=self.dev)
        return Vw, Vc, pose

    def project(self, Vc, W, H):
        zc = -Vc[:, 2]
        ndc_x = Vc[:, 0] / zc.clamp(min=1e-9) / (self.cam.tan_v * self.cam.aspect)
        ndc_y = Vc[:, 1] / zc.clamp(min=1e-9) / self.cam.tan_v
        xy = torch.stack([(ndc_x + 1) * 0.5 * W, (1 - ndc_y) * 0.5 * H], 1)
        return xy, zc

    def _plain_normals(self, Vw):
        T = self.T
        a, b, c = Vw[T[:, 0]], Vw[T[:, 1]], Vw[T[:, 2]]
        fn = torch.cross(b - a, c - a, dim=1)
        n = torch.zeros_like(Vw)
        for k in range(3):
            n.index_add_(0, T[:, k], fn)
        return torch.nn.functional.normalize(n, dim=1)

    def normals(self, Vw):
        if self.fix is None or self._local is None:
            return self._plain_normals(Vw)
        # rest shading exactly as before + the expression's change, smoothed (no faceted creases)
        fx = self.fix
        if "base" not in fx["ncache"]:
            fx["ncache"]["base"] = self._plain_normals(self.V0)
        Nm = FF.smooth_normal_change(fx["shape"], fx["ncache"]["base"], self.V0, self._local, self.T, fx["ncache"])
        Rm = torch.tensor(quat_to_mat(self._pose[3:7]), dtype=torch.float32, device=self.dev)
        return Nm @ Rm.T

    # ------------------------------------------------------------------- render ----
    def render(self, t: float, W: int, H: int, ss: int = 2, want=("rgb", "depth", "normal", "points"), neck=None):
        """One frame at timeline time t (frames, may be fractional) -> dict of numpy arrays (H, W, ...)."""
        D = self.dev
        Vw, Vc, pose = self.vertices(t)
        Ws, Hs = W * ss, H * ss
        xy, zc = self.project(Vc, Ws, Hs)
        tri, bary, depth = raster.rasterize(xy, zc, self.T, Hs, Ws)
        hit = (tri >= 0)
        out = {"alpha": _down(hit.float()[..., None], ss)[..., 0]}
        if neck is not None:  # the mask without the neck (per-vertex weight 1 = neck)
            nw = raster.interpolate(torch.as_tensor(neck, device=D).float()[:, None], self.T, tri, bary)[..., 0]
            out["mask_alpha"] = _down((hit & (nw < 0.5)).float()[..., None], ss)[..., 0]
        need_n = "rgb" in want or "normal" in want
        if need_n:
            N = raster.interpolate(self.normals(Vw), self.T, tri, bary)
            N = torch.nn.functional.normalize(N, dim=2)
            # two-sided: a normal facing away from the camera is flipped (as three.js DoubleSide does)
            P = raster.interpolate(Vc, self.T, tri, bary)
            Rw = torch.tensor(quat_to_mat(pose[3:7]), dtype=torch.float32, device=D)
            view = torch.nn.functional.normalize(-P, dim=2)                      # camera space, point -> camera
            Nc = N  # world normals; camera only translates, so they are camera-space normals too
            flip = (Nc * view).sum(2, keepdim=True) < 0
            Nc = torch.where(flip, -Nc, Nc)
        if "rgb" in want:
            col = raster.interpolate(self.C, self.T, tri, bary)
            if self.fix is not None and self.fix["lips"] is not None:
                col = FF.apply_lips(col, raster.interpolate(self.fix["Vraw"], self.T, tri, bary), self.fix["lips"])
            fm = torch.where(hit, self.fmat[tri.clamp(min=0)], torch.zeros_like(tri))
            alb = col * self.mat_col[fm]
            emit = torch.zeros_like(alb)
            uv = raster.interpolate(self.UV, self.T, tri, bary) if self.UV is not None else None
            for mi, M in enumerate(self.mats):
                m = hit & (fm == mi)
                if not m.any():
                    continue
                metal = torch.full((int(m.sum()), 1), M["metal"], device=D)
                if uv is not None:
                    u = uv[m] % 1.0 if M["repeat"] else uv[m]
                    g = u * 2 - 1  # u, v (v = 0 at the image top) -> grid_sample's (x, y)
                    samp = lambda tex: torch.nn.functional.grid_sample(tex, g[None, None], mode="bilinear", padding_mode="border", align_corners=False)[0, :, 0].T
                    if M["tex"] is not None:
                        alb[m] = alb[m] * samp(M["tex"])
                    if M["metal_tex"] is not None:
                        metal = metal * samp(M["metal_tex"])[:, 2:3]  # glTF: metalness in blue
                    if M["emi_tex"] is not None:
                        emit[m] = M["emi"] * samp(M["emi_tex"])
                    elif M["emi"].abs().sum() > 0:
                        emit[m] = M["emi"]
                elif M["emi"].abs().sum() > 0:
                    emit[m] = M["emi"]
                # no reflections in the editor's scene: metal only keeps its (small) diffuse part
                alb[m] = alb[m] * (1 - metal)
            irr = HEMI * (torch.tensor(GROUND, device=D) + (torch.tensor(SKY - GROUND, device=D)) * (0.5 * Nc[..., 1:2] + 0.5))
            for d, inten in DIRS:
                L = torch.tensor(d / np.linalg.norm(d), dtype=torch.float32, device=D)
                irr = irr + inten * (Nc * L).sum(2, keepdim=True).clamp(min=0)
            lin = alb * irr / math.pi + emit
            lin = torch.where(hit[..., None], lin, torch.zeros_like(lin))
            out["rgb_premul_linear"] = _down(lin, ss)
        if "normal" in want:
            nrm = torch.where(hit[..., None], Nc * 0.5 + 0.5, torch.tensor([0.5, 0.5, 1.0], device=D).expand(Hs, Ws, 3))
            out["normal"] = _down(nrm, ss)
        if "depth" in want:
            zc0 = self.cam.dist - float(pose[2])  # the head centre's distance
            R = self.radius * float(pose[7])
            near, far = zc0 - 0.62 * R, zc0 + 0.38 * R  # the face side of the head gets most of the range
            dn = (1 - (depth - near) / (far - near)).clamp(0.04, 1)
            dn = torch.where(hit, dn, torch.zeros_like(dn))
            out["depth"] = _down(dn[..., None], ss)[..., 0]
        if "points" in want and self.points is not None:
            pv, pb = self.points
            Pp = (Vc[pv] * pb[..., None]).sum(1)
            pxy, pz = self.project(Pp, Ws, Hs)
            # visible = in front of what was drawn at that pixel (small tolerance for the surface itself)
            ix = pxy[:, 0].long().clamp(0, Ws - 1); iy = pxy[:, 1].long().clamp(0, Hs - 1)
            inside = (pxy[:, 0] >= 0) & (pxy[:, 0] < Ws) & (pxy[:, 1] >= 0) & (pxy[:, 1] < Hs)
            dz = depth[iy, ix]
            vis = inside & ((dz == 0) | (pz <= dz + self.radius * float(pose[7]) * 0.04))
            out["points"] = np.concatenate([(pxy / ss).cpu().numpy(), vis.cpu().numpy()[:, None]], 1)
        return {k: (v.cpu().numpy() if torch.is_tensor(v) else v) for k, v in out.items()}

    def set_face_points(self, tri_verts, bary):
        """Face points as (70, 3) vertex ids + (70, 3) weights on this mesh."""
        self.points = (torch.tensor(np.asarray(tri_verts), dtype=torch.int64, device=self.dev),
                       torch.tensor(np.asarray(bary), dtype=torch.float32, device=self.dev))


def _down(x, ss):
    """(H*ss, W*ss, C) -> (H, W, C) by averaging."""
    if ss == 1:
        return x
    H, W, C = x.shape
    return x.view(H // ss, ss, W // ss, ss, C).mean((1, 3))


def to_srgb(rgb_premul_linear, alpha):
    """Premultiplied linear colour -> straight sRGB (for compositing with the video)."""
    a = np.clip(alpha, 1e-6, 1)[..., None]
    return linear_to_srgb(rgb_premul_linear / a)

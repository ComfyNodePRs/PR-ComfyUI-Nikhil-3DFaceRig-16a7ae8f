"""Face points from every source we have, the best per frame (stage T2.1: "Face from: best of all").

Sources, per frame and person:
  * the pose input's face (ViTPose / DWPose / OpenPose), if it has one
  * MediaPipe on the whole frame (the built-in finder)
  * MediaPipe again on a zoomed crop around where the head is (from the pose input's head points, or from nearby
    frames), plus mirrored and turned (±25°) copies of that crop: face finders do much better on a close, upright face

Trust check: every candidate is fitted to a rigid 3D head. Points that don't fit (guesses on a hidden face, a misplaced
outline) are scored down or dropped, the hidden side of a profile counts less, points under a hand don't count, and a
frame whose face disagrees with its neighbours (a flipped or misplaced face) is dropped rather than letting it pull the
head. Dropped frames become gaps (filled by the tracker).

Our own code (GPL-3.0-or-later). MediaPipe: Apache 2.0. OpenCV: Apache 2.0.
"""
from __future__ import annotations

import hashlib
import io
import json
import math
import os
import re

import numpy as np

from . import trackdata as TD
from . import video as V

VERSION = "fs10"  # fs10: restart only after a stretch with no face at all; fs9:  # fs9: after a long gap, the same person (by place); fs8:  # fs8: MediaPipe preferred over the pose node; fs7:  # fs6: the face path keeps faces before a long gap; fs5:  # fs5: reframe_at (the frames themselves) for the smoother; fs4:  # fs4: reframes (black band jumps) listed for the tracker;  # fs3: gaps bridged by following the skin (optical flow) from both sides

# ---------------------------------------------------------------- the head ----
def _face3d():
    """Our 68-point average head (mm; x right, y down, z away), from web/tracker.js: one source for both sides."""
    src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "web", "tracker.js"), encoding="utf-8").read()
    raw = np.array([float(x) for x in re.search(r"const RAW = \[([^\]]+)\]", src).group(1).split(",")]).reshape(68, 3)
    return raw - raw[17:48].mean(0)


F3 = _face3d()
W_FIT = np.zeros(68); W_FIT[17:48] = 1.0; W_FIT[0:17] = 0.25        # brows, eyes, nose; the jaw outline a little
# 68-point left/right swap (a mirrored picture's face labels its own left as right)
MIRROR68 = (list(range(16, -1, -1)) + list(range(26, 16, -1)) + [27, 28, 29, 30] + [35, 34, 33, 32, 31]
            + [45, 44, 43, 42, 47, 46] + [39, 38, 37, 36, 41, 40] + [54, 53, 52, 51, 50, 49, 48] + [59, 58, 57, 56, 55]
            + [64, 63, 62, 61, 60] + [67, 66, 65])
GOOD, BAD = 0.055, 0.10          # fit scores ("face widths" of typical point error): clean faces sit near 0.03-0.05


def fit(xy, conf=None, iters=6):
    """Robust scaled-orthographic fit of 68 points (pixels) to our head.
    -> score (median error of brows/eyes/nose, in face widths), angles, size, centre, per-point errors, rotation."""
    w0 = W_FIT * (np.ones(68) if conf is None else np.clip(np.asarray(conf, float), 0, 1))
    ok = w0 > 0
    if ok[17:48].sum() < 12:
        return None
    w = w0.copy()
    Xh = np.c_[F3[ok], np.ones(ok.sum())]
    for _ in range(iters):
        sw = np.sqrt(w[ok])[:, None]
        sol, *_ = np.linalg.lstsq(Xh * sw, xy[ok] * sw, rcond=None)
        U, S, Vt = np.linalg.svd(sol[:3].T)
        s = S.mean()
        R2 = U @ Vt[:2]
        t = (w[ok][:, None] * (xy[ok] - s * F3[ok] @ R2.T)).sum(0) / max(w[ok].sum(), 1e-9)
        pred = s * F3 @ R2.T + t
        res = np.linalg.norm(pred - xy, axis=1) / max(s * 60.0, 1e-9)
        w = w0 / (1 + (res / 0.06) ** 2)
    R = np.vstack([R2, np.cross(R2[0], R2[1])])
    core = np.arange(17, 48)
    good = core[ok[core]]
    return {"score": float(np.median(res[good])), "yaw": math.degrees(math.asin(float(np.clip(R[0, 2], -1, 1)))),
            "pitch": math.degrees(math.atan2(-R[1, 2], R[2, 2])), "roll": math.degrees(math.atan2(R[1, 0], R[0, 0])),
            "size": float(s * 60.0), "centre": t, "res": res, "R": R}


def look(rgb, xy):
    """Does the picture agree these are eyes and lips? eye: the lash line is darker than the lid above and the cheek
    below; lip: the lips are redder than the cheeks. (A face placed on the forehead and hair fails both.)"""
    import cv2
    H, W = rgb.shape[:2]
    g = cv2.GaussianBlur(cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32), (0, 0), 1.0)
    r = rgb.astype(np.float32)
    red = (r[..., 0] - r[..., 1]) / (r.sum(2) + 1)

    def at(img, pts):
        pts = np.asarray(pts, float)
        return img[np.clip(pts[:, 1], 0, H - 1).astype(int), np.clip(pts[:, 0], 0, W - 1).astype(int)]
    eyes = []
    for a, b in ((36, 39), (42, 45)):
        p0, p1 = xy[a], xy[b]
        w = np.linalg.norm(p1 - p0) + 1e-6
        u = (p1 - p0) / w
        nrm = np.array([-u[1], u[0]])
        if nrm[1] < 0:
            nrm = -nrm
        line = np.array([p0 + t * (p1 - p0) for t in np.linspace(0.15, 0.85, 9)])
        line = line + (xy[[a + 1, a + 2, a + 4, a + 5]].mean(0) - line.mean(0))
        side = (at(g, line - nrm * 0.45 * w).mean() + at(g, line + nrm * 0.45 * w).mean()) / 2
        eyes.append((side - at(g, line).mean()) / max(1.0, side))
    mw = np.linalg.norm(xy[54] - xy[48]) + 1e-6
    cheeks = np.r_[xy[[48, 54]] + [[-0.45 * mw, -0.3 * mw], [0.45 * mw, -0.3 * mw]], xy[[33]] + [[0, -0.05 * mw]]]
    return {"eye": float(np.mean(eyes)), "lip": float(at(red, xy[48:60]).mean() - at(red, cheeks).mean())}


def _look_cost(lk, base):
    """Compared with this person's own eyes and lips on clean frames (lips aren't always redder than skin: a grimace,
    pale lips, warm light): only a face whose eyes / lips look clearly unlike theirs costs."""
    if lk is None or base is None:
        return 0.0
    c = max(0.0, (base["lip"] - 0.03 - lk["lip"]) / 0.03) ** 2 + 0.5 * max(0.0, (base["eye"] - 0.08 - lk["eye"]) / 0.08) ** 2
    return min(c, 2.5)


POSE_INPUT_COST = 1.0    # the pose node's face (DWPose / ViTPose): used where MediaPipe has none or a poor one


def _cost(c):
    """How doubtful one candidate is on its own (0 = a clean, real-looking face). The pose node's face points cost a
    little extra: their outline is guessed on turned and bowed heads, and the tracker's angle correction is measured
    for MediaPipe's points, so MediaPipe's face wins whenever it has a good one."""
    extra = POSE_INPUT_COST if str(c.get("src", "")).startswith("pose input") else 0.0
    return max(0.0, (c["fit"]["score"] - 0.045) / 0.025) ** 2 + c.get("lookcost", 0.0) + extra


def _rot_diff(a, b):
    """Angle (degrees) between two fitted rotations."""
    M = a["R"] @ b["R"].T
    return math.degrees(math.acos(float(np.clip((np.trace(M) - 1) / 2, -1, 1))))


# ---------------------------------------------------------------- frames ----
class _Frames:
    """The video's frames, kept small (JPEG in memory) so long clips fit; decoded when a crop is needed."""

    def __init__(self, it, long_side=1280):
        from PIL import Image
        self.jpgs, self.size = [], None
        for rgb in it:
            h, w = rgb.shape[:2]
            if self.size is None:
                self.size = (w, h)
            im = Image.fromarray(rgb)
            s = min(1.0, long_side / max(h, w))
            if s < 1:
                im = im.resize((max(1, round(w * s)), max(1, round(h * s))), Image.BILINEAR)
            b = io.BytesIO(); im.save(b, "JPEG", quality=93)
            self.jpgs.append(b.getvalue())

    def __len__(self):
        return len(self.jpgs)

    def get(self, i):
        from PIL import Image
        return np.asarray(Image.open(io.BytesIO(self.jpgs[i])).convert("RGB"))


def _to68(face478):
    return np.array([face478[j] for j in TD.MP68], float)


def _crop_faces(detect, rgb, box, mirror=False, rot=0.0, scale=2.4, out=512, dy=0.0):
    """MediaPipe on a square crop around box = (cx, cy, size) in pixels of rgb -> faces as 68x2 (0..1 of rgb).
    dy: move the crop down (in face sizes): a bowed face sits low on the head."""
    import cv2
    H, W = rgb.shape[:2]
    cx, cy, sz = box
    cy = cy + dy * sz
    S = max(8.0, sz * scale)
    M = cv2.getRotationMatrix2D((float(cx), float(cy)), rot, out / S)
    M[:, 2] += [out / 2 - cx, out / 2 - cy]
    im = cv2.warpAffine(rgb, M, (out, out), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    if mirror:
        im = np.ascontiguousarray(im[:, ::-1])
    found = []
    Mi = cv2.invertAffineTransform(M)
    for f in detect(im):
        p = _to68(f) * out
        if mirror:
            p[:, 0] = out - p[:, 0]
            p = p[MIRROR68]                       # the mirrored face's left is the real face's right
        q = np.c_[p, np.ones(68)] @ Mi.T
        found.append(q / [W, H])
    return found


# ----------------------------------------------------------- head guesses ----
def _body_head(body, W, H):
    """A pose person's head from its body points (OpenPose-18: nose 0, neck 1, eyes 14 15, ears 16 17) ->
    (cx, cy, size) in pixels, or None. Size ~ the face's width."""
    if not body or len(body) < 54:
        return None
    P = np.array(body, float).reshape(18, 3)
    have = {k: P[k, :2] * [W, H] for k in (0, 1, 14, 15, 16, 17) if P[k, 2] >= 0.3}
    head = [have[k] for k in (0, 14, 15, 16, 17) if k in have]
    if len(head) < 2:
        return None
    c = np.mean(head, 0)
    sizes = []
    if 16 in have and 17 in have:
        sizes.append(1.15 * np.linalg.norm(have[16] - have[17]))
    if 14 in have and 15 in have:
        sizes.append(2.6 * np.linalg.norm(have[14] - have[15]))
    if 0 in have and 1 in have:
        sizes.append(1.1 * np.linalg.norm(have[0] - have[1]))
    if not sizes:
        return None
    return np.array([c[0], c[1], max(sizes)])


def _face_box(xy):
    """68 points (pixels) -> (cx, cy, size)."""
    lo, hi = xy[17:48].min(0), xy[17:48].max(0)
    lo2, hi2 = xy.min(0), xy.max(0)
    c = (lo2 + hi2) / 2
    return np.array([c[0], c[1], max(hi2[0] - lo2[0], (hi[1] - lo[1]) * 1.6, 1.0)])


def _hand_hulls(person, W, H):
    out = []
    for hp in (person.get("hands") or []):
        P = np.array(hp, float).reshape(-1, 3)
        P = P[P[:, 2] >= 0.3]
        if len(P) >= 5:
            out.append(P[:, :2] * [W, H])
    return out


def _inside_hand(xy, hulls, pad):
    import cv2
    hidden = np.zeros(len(xy), bool)
    for pts in hulls:
        hull = cv2.convexHull(pts.astype(np.float32))
        for i, (x, y) in enumerate(xy):
            if cv2.pointPolygonTest(hull, (float(x), float(y)), True) > -pad:
                hidden[i] = True
    return hidden


# ---------------------------------------------------------------- the run ----
def best_faces(frames_id, frame_iter, pose_id=None, log=print, progress=None) -> dict:
    """progress(done, total): called as frames are looked at (the first pass, then the harder frames again)."""
    """Best face points per frame from all sources -> a pose set like video.save_pose() (cached)."""
    set_id = "p_" + hashlib.sha1(f"{frames_id}|{pose_id}|{VERSION}|{TD.BUILTIN_VERSION}".encode()).hexdigest()[:20]
    d = V.set_dir(set_id)
    path = os.path.join(d, "pose.json")
    if os.path.isfile(path):
        with open(path, encoding="utf-8") as f:
            info = json.load(f).get("info", {})
        return {"id": set_id, "count": info.get("count", 0), "info": info}
    detect = TD._landmarker()
    frames = _Frames(frame_iter)
    n = len(frames)
    W, H = frames.size or (1, 1)
    pose = []
    if pose_id and V.pose_path(pose_id):
        with open(V.pose_path(pose_id), encoding="utf-8") as f:
            pose = json.load(f).get("frames", [])
    pose = (pose + [[]] * n)[:n]

    # pass 1: MediaPipe on whole frames
    full, looks, bands = [], [], []
    tick = progress or (lambda d, t: None)
    for i in range(n):
        tick(i, 2 * n)
        if log and i and i % 50 == 0:
            log(f"best of all: looked at {i}/{n} frames")
        rgb = frames.get(i)
        bands.append(_bands(rgb))
        found = [_to68(f) for f in detect(TD._small(rgb))]
        full.append(found)
        looks.append([look(rgb, xy * [rgb.shape[1], rgb.shape[0]]) for xy in found])

    base_look = [None]

    def cand(xy01, conf, src, rgb=None):
        xy = np.asarray(xy01, float) * [W, H]
        f = fit(xy, conf)
        if f is None:
            return None
        c = {"xy": xy, "conf": np.asarray(conf, float), "src": src, "fit": f}
        if rgb is not None:
            c["look"] = look(rgb, xy * (rgb.shape[1] / W))
            c["lookcost"] = _look_cost(c["look"], base_look[0])
        return c

    # people per frame: the pose input's (with their own face if any) + whole-frame faces matched to them
    people = []
    for i in range(n):
        ps = []
        for p in pose[i]:
            q = {"body": p.get("body") or [0] * 54, "hands": p.get("hands"), "cands": [],
                 "guess": _body_head(p.get("body"), W, H)}
            fc = p.get("face")
            if fc and len(fc) >= 204:
                F = np.array(fc, float).reshape(68, 3)
                if (F[:, 2] > 0.2).sum() >= 20:
                    c = cand(F[:, :2], F[:, 2], "pose input", frames.get(i))
                    if c:
                        q["cands"].append(c)
            ps.append(q)
        for xy, lk in zip(full[i], looks[i]):
            c = cand(xy, np.full(68, 0.9), "built-in")
            if c is None:
                continue
            c["look"] = lk
            fb = _face_box(c["xy"])
            best, bd = None, 1e9
            for q in ps:
                g = q["guess"] if q["guess"] is not None else (_face_box(q["cands"][0]["xy"]) if q["cands"] else None)
                if g is None:
                    continue
                dd = np.linalg.norm(g[:2] - fb[:2]) / max(g[2], fb[2])
                if dd < 0.8 and dd < bd:
                    best, bd = q, dd
            if best is None:
                best = {"body": [0] * 54, "hands": None, "cands": [], "guess": None}
                ps.append(best)
            best["cands"].append(c)
        people.append(ps)

    # this person's own eyes and lips, on clean front-ish frames (the yardstick for the look check)
    clean = [c["look"] for ps in people for q in ps for c in q["cands"]
             if c.get("look") and c["fit"]["score"] < 0.045 and abs(c["fit"]["yaw"]) < 30 and abs(c["fit"]["pitch"]) < 15]
    if len(clean) >= 5:
        base_look[0] = {k: float(np.median([lk[k] for lk in clean])) for k in ("eye", "lip")}
    for ps in people:
        for q in ps:
            for c in q["cands"]:
                c["lookcost"] = _look_cost(c.get("look"), base_look[0])

    # where each person's head should be: its body points, its own faces, else the same person nearby in time
    def guess_of(i, q):
        if q["guess"] is not None:
            return q["guess"]
        if q["cands"]:
            return _face_box(min(q["cands"], key=_cost)["xy"])
        return None

    def nearby_guess(i, g0=None):
        for d_ in range(1, 13):
            for j in (i - d_, i + d_):
                if 0 <= j < n:
                    for q in people[j]:
                        g = guess_of(j, q)
                        if g is not None and (g0 is None or np.linalg.norm(g[:2] - g0[:2]) < 1.5 * g0[2]):
                            return g
        return None

    # pass 2: zoomed / mirrored / turned retries where a person has no good face
    tries = [("zoomed", {}), ("mirrored", {"mirror": True}), ("turned", {"rot": 25}), ("turned", {"rot": -25}),
             ("lower", {"dy": 0.3, "scale": 1.8}), ("lower", {"dy": 0.3, "scale": 1.8, "mirror": True}),
             ("wide", {"scale": 3.4}), ("mirrored", {"mirror": True, "rot": 25}), ("mirrored", {"mirror": True, "rot": -25}),
             ("higher", {"dy": -0.25, "scale": 1.8})]
    retried = 0
    for i in range(n):
        targets = [(q, guess_of(i, q)) for q in people[i]]
        if not people[i]:
            g = nearby_guess(i)
            if g is not None:
                q = {"body": [0] * 54, "hands": None, "cands": [], "guess": None}
                people[i].append(q)
                targets = [(q, g)]
        rgb = None
        for q, g in targets:
            if g is None:
                g = nearby_guess(i)
            if g is None:
                continue
            if min((_cost(c) for c in q["cands"]), default=9) <= 0.5:
                continue
            if rgb is None:
                rgb = frames.get(i)
            sc = rgb.shape[1] / W
            for tag, kw in tries:
                for xy in _crop_faces(detect, rgb, g * [sc, sc, sc], **kw):
                    c = cand(xy, np.full(68, 0.9), "built-in, " + tag, rgb)
                    if c is None:
                        continue
                    fb = _face_box(c["xy"])
                    if np.linalg.norm(fb[:2] - g[:2]) > 0.8 * g[2] or not (0.35 < fb[2] / g[2] < 2.2):
                        continue                    # a face, but not this person's
                    q["cands"].append(c)
                    retried += 1
                if min((_cost(c) for c in q["cands"]), default=9) <= 0.5:
                    break

    # pick: one smooth path through every frame's candidates (Viterbi): good fit, and no jumps in place, size or
    # angle from the frames before. A face that only fits by jumping (a flipped, shrunk or misplaced face) loses to
    # "no face here" (a gap, filled by the tracker). Frames where the path breaks get every retry, then it's redone.
    for q in (q for ps in people for q in ps):
        q["pick"] = min(q["cands"], key=_cost) if q["cands"] else None
    route = _smooth_path(people)
    weak = [i for i in range(n) if route[i] is None or route[i][1] > 2.0]
    extra = 0
    for k_, i in enumerate(weak):
        tick(n + int(n * k_ / max(1, len(weak))), 2 * n)
        q = route[i][0] if route[i] is not None else (people[i][0] if people[i] else None)
        g = None
        if q is not None:
            g = guess_of(i, q)
        if g is None:
            g = nearby_guess(i)
        if g is None:
            continue
        if q is None:
            q = {"body": [0] * 54, "hands": None, "cands": [], "guess": None}
            people[i].append(q)
        rgb = frames.get(i)
        sc = rgb.shape[1] / W
        done = {c["src"] for c in q["cands"]}
        for tag, kw in tries:
            for xy in _crop_faces(detect, rgb, g * [sc, sc, sc], **kw):
                c = cand(xy, np.full(68, 0.9), "built-in, " + tag, rgb)
                if c is None:
                    continue
                fb = _face_box(c["xy"])
                if np.linalg.norm(fb[:2] - g[:2]) > 0.8 * g[2] or not (0.35 < fb[2] / g[2] < 2.2):
                    continue
                q["cands"].append(c)
                extra += 1
    retried += extra
    if extra:
        route = _smooth_path(people)
    for ps in people:
        for q in ps:
            q["pick"] = None
    for i in range(n):
        if route[i] is not None:
            q, _, c = route[i]
            q["pick"] = c
    shown = [i for i in range(n) if route[i] is not None]

    def main_box(i):               # where the main person's face is (this frame, or the nearest shown one)
        if not shown:
            return None
        j = min(shown, key=lambda k: abs(k - i))
        return _face_box(route[j][2]["xy"]) if abs(j - i) <= 12 else None
    for i in range(n):              # other people keep their best fit; the main person off the path gets no face
        mb = main_box(i)
        for q in people[i]:
            if q["pick"] is not None or not q["cands"]:
                continue
            best = min(q["cands"], key=_cost)
            fb = _face_box(best["xy"])
            if mb is None and not shown:
                q["pick"] = best if _cost(best) < 3 else None
            elif mb is not None and np.linalg.norm(fb[:2] - mb[:2]) > 1.5 * max(mb[2], fb[2]):
                q["pick"] = best
            if q["pick"] is None:
                q["dropped"] = "doesn't fit with the frames around it"

    bridged = _bridge(route, people, frames, cand, n, W, H, log) if route else 0

    # write: chosen face with trust-adjusted confidence per point
    out_frames, srcs, dropped = [], {}, 0
    for i in range(n):
        ps = []
        for q in people[i]:
            c = q.get("pick")
            face = None
            if c is not None and c["fit"]["score"] > BAD:
                q["dropped"] = "doesn't fit a head"
                c = None
            if q.get("dropped") and q.get("pick") is None:
                dropped += 1
            if c is not None:
                conf = _trust(c, _hand_hulls(q, W, H))
                face = []
                for (x, y), cf in zip(c["xy"] / [W, H], conf):
                    face += [round(float(x), 5), round(float(y), 5), round(float(cf), 3)]
                srcs[c["src"]] = srcs.get(c["src"], 0) + 1
            if face is None and not any(q["body"]):
                continue
            ps.append({"body": q["body"], "face": face, "src": c["src"] if c else None,
                       "fit": round(c["fit"]["score"], 4) if c else None, **({"hands": q["hands"]} if q.get("hands") else {})})
        out_frames.append(ps)
    info = {"source": "best", "layouts": ["best of all"], "coords": ["0..1"], "both": False, "count": n,
            "max_people": max((len(f) for f in out_frames), default=0),
            "face_frames": sum(1 for f in out_frames if any(p.get("face") for p in f)),
            "from": srcs, "dropped": dropped, "retried": retried, "bridged": bridged, "reframes": _reframes(bands), "reframe_at": _reframe_hits(bands), "pose_input": pose_id, "look_base": base_look[0]}
    os.makedirs(d, exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(json.dumps({"frames": out_frames, "info": info}, separators=(",", ":")))
    os.replace(tmp, path)
    log(f"[3D Face Rig] face points: {info['face_frames']} of {n} frames ({', '.join(f'{v} {k}' for k, v in srcs.items())}; "
        f"{dropped} dropped by the trust check)")
    return {"id": set_id, "count": n, "info": info}


def _smooth_path(people, hide=3.0, skip=6):
    """The main person's face through the clip: per frame one candidate or none, cheapest overall.
    Cost: fit (score above a clean face's), plus jumps from the last shown frame (place in face sizes, size, angle;
    more slack across a gap), plus a price per frame with no face. -> per frame (person, step cost, candidate) or None."""
    n = len(people)
    C = [[(q, c) for q in ps for c in q["cands"]] for ps in people]

    def unary(c):
        return _cost(c)

    def pair(a, b, gap):
        fa, fb = a["fit"], b["fit"]
        sl = 1 + 0.5 * gap
        d = np.linalg.norm(fa["centre"] - fb["centre"]) / max(fa["size"], 1e-6)
        ds = math.log(max(fb["size"], 1e-6) / max(fa["size"], 1e-6))
        # switching between MediaPipe and the pose node's points makes the head jump (they read angles differently)
        switch = 0.5 if str(a.get("src", "")).startswith("pose input") != str(b.get("src", "")).startswith("pose input") else 0.0
        return (d / (0.35 * sl)) ** 2 + (ds / (0.12 * sl)) ** 2 + (_rot_diff(fa, fb) / (18 * sl)) ** 2 + switch

    def place(a, b, gap):
        """Only where on screen: the same person may turn or change size a lot over a long gap, not jump across."""
        fa, fb = a["fit"], b["fit"]
        d = np.linalg.norm(fa["centre"] - fb["centre"]) / max(fa["size"], fb["size"], 1e-6)
        return (d / (0.35 * (1 + 0.25 * min(gap, 40)))) ** 2

    # best[i][k] = (cost, prev (i', k') or None) for candidate k at frame i shown; frames with none just cost "hide"
    best = []
    # after a long stretch with no face (longer than skip) the path starts again, keeping what came before:
    # far[t] = cheapest path whose last shown frame is <= t, as best - hide * frame (hides after it added later)
    far = []
    empty = 0                                                    # frames right before i with no face at all
    for i in range(n):
        j0 = i - empty - 1 if empty > skip else -1               # only across a stretch with nothing to show
        row = []
        for k, (q, c) in enumerate(C[i]):
            u = unary(c)
            cost, prev = hide * i + u, None                      # start here (all frames before hidden)
            if j0 >= 0 and far[j0][1] is not None:
                jf, kf = far[j0][1]
                rc = far[j0][0] + hide * (i - 1) + u + 2 * hide + place(C[jf][kf][1], c, i - jf - 1)
                # a new stretch after a long gap: only a loose check that it's the same person (place on screen),
                # plus a price to start one, so a lone face after a gap (often a wrong one) isn't worth it
                if rc < cost:
                    cost, prev = rc, far[j0][1]
            for j in range(max(0, i - skip - 1), i):
                for k2, (q2, c2) in enumerate(C[j]):
                    pc = best[j][k2][0] + hide * (i - j - 1) + pair(c2, c, i - j - 1) + u
                    if pc < cost:
                        cost, prev = pc, (j, k2)
            row.append((cost, prev, u))
        best.append(row)
        m = far[-1] if far else (np.inf, None)
        for k, r in enumerate(row):
            if r[0] - hide * i < m[0]:
                m = (r[0] - hide * i, (i, k))
        far.append(m)
        empty = empty + 1 if not C[i] else 0
    # end: the cheapest last shown frame (frames after it hidden)
    end, ec = None, hide * n
    for i in range(n):
        for k in range(len(C[i])):
            c_ = best[i][k][0] + hide * (n - 1 - i)
            if c_ < ec:
                ec, end = c_, (i, k)
    path = [None] * n
    node = end
    while node is not None:
        i, k = node
        prev = best[i][k][1]
        step = best[i][k][0] - (best[prev[0]][prev[1]][0] + hide * (i - prev[0] - 1) if prev else hide * i)
        q, c = C[i][k]
        path[i] = (q, float(step), c)
        node = prev
    return path


def _trust(c, hands):
    """Per-point confidence: points that don't fit the head, the hidden side of a turned face, and points under a hand
    count less (below 0.3 the tracker ignores them)."""
    f = c["fit"]
    conf = np.clip(c["conf"], 0, 1).copy()
    res = f["res"]
    # only points far off compared with the rest of this face (a face that simply isn't our average shape keeps its points)
    typical = max(float(np.median(res)), 0.02)
    conf[res > max(0.07, 3 * typical)] *= 0.5
    conf[res > max(0.12, 5 * typical)] *= 0.3
    yaw = f["yaw"]
    if abs(yaw) > 35:
        z = (F3 @ f["R"].T)[:, 2]                  # depth after turning: bigger = further from the camera
        far = z > np.median(z[27:31])
        k = np.zeros(68, bool); k[0:17] = True     # the far side's jaw outline is a guess on a turned face
        conf[far & k] *= 0.2 if abs(yaw) > 50 else 0.5
        if abs(yaw) > 60:
            conf[far & ~k] *= 0.6
    if hands:
        pad = 0.08 * f["size"]
        conf[_inside_hand(c["xy"], hands, pad)] = 0.05
    return conf


# --------------------------------------------------------------- gaps ----
BRIDGE_MAX = 30          # longest gap (frames) followed into from both sides
BRIDGE_ONE_SIDE = 8      # at the start / end of the clip (one side only): this many frames


def _bridge(route, people, frames, cand, n, W_, H_, log=None):
    """Frames where the main person's face wasn't found: follow her skin into the gap with optical flow from the last
    good frame before it and the first good one after it (each point checked by tracking it back). The two runs are
    blended across the gap. Bridged faces are marked src '... bridged' with lower confidence. Returns frames filled."""
    try:
        import cv2
    except Exception:
        return 0
    good = [i for i in range(n) if route[i] is not None]
    if not good:
        return 0
    gaps, i = [], 0
    while i < n:
        if route[i] is None:
            j = i
            while j + 1 < n and route[j + 1] is None:
                j += 1
            gaps.append((i, j))
            i = j + 1
        else:
            i += 1
    gray_cache = {}

    def gray(k):
        if k not in gray_cache:
            rgb = frames.get(k)
            gray_cache[k] = None if rgb is None else cv2.cvtColor(np.ascontiguousarray(rgb), cv2.COLOR_RGB2GRAY)
            if len(gray_cache) > 80:
                gray_cache.pop(next(iter(gray_cache)))
        return gray_cache[k]
    lk = dict(winSize=(21, 21), maxLevel=3, criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 30, 0.01))

    def follow(k0, steps, direction):
        """From good frame k0, follow its 68 points `steps` frames in `direction`: list of (xy01, ok mask)."""
        g0 = gray(k0)
        if g0 is None:
            return []
        h, w = g0.shape
        c = route[k0][2]
        pts = (np.asarray(c["xy"], float) / [W_, H_] * [w, h]).astype(np.float32).reshape(-1, 1, 2)
        size = float(np.ptp(pts[:, 0, 0]) + 1e-6)
        ok = np.ones(68, bool)
        out, prev = [], g0
        for s_ in range(1, steps + 1):
            g1 = gray(k0 + direction * s_)
            if g1 is None:
                break
            nxt, st, _ = cv2.calcOpticalFlowPyrLK(prev, g1, pts, None, **lk)
            back, st2, _ = cv2.calcOpticalFlowPyrLK(g1, prev, nxt, None, **lk)
            fb = np.linalg.norm((back - pts).reshape(-1, 2), axis=1)
            ok &= (st.ravel() == 1) & (st2.ravel() == 1) & (fb < max(1.0, 0.03 * size))
            if ok.sum() < 25:          # lost her: stop this side
                break
            pts, prev = nxt, g1
            out.append(((pts.reshape(-1, 2) / [w, h]).copy(), ok.copy()))
        return out

    filled = 0
    for a, b in gaps:
        L = b - a + 1
        before = a - 1 if a > 0 else None
        after = b + 1 if b + 1 < n else None
        if before is None and after is None:
            continue
        if before is None or after is None:
            if L > BRIDGE_ONE_SIDE and (before is None) == (after is None):
                continue
        if before is not None and after is not None and L > BRIDGE_MAX:
            continue
        fw = follow(before, min(L, BRIDGE_MAX if after is not None else BRIDGE_ONE_SIDE), +1) if before is not None else []
        bw = follow(after, min(L, BRIDGE_MAX if before is not None else BRIDGE_ONE_SIDE), -1) if after is not None else []
        for k in range(a, b + 1):
            f = fw[k - a] if k - a < len(fw) else None
            bk = bw[b - k] if b - k < len(bw) else None
            if f is None and bk is None:
                continue
            if f is not None and bk is not None:
                wf = (b + 1 - k) / (L + 1)
                wv_f = wf * f[1]
                wv_b = (1 - wf) * bk[1]
                tot = wv_f + wv_b
                use = tot > 0
                xy = np.where(use[:, None], (f[0] * wv_f[:, None] + bk[0] * wv_b[:, None]) / np.maximum(tot, 1e-9)[:, None],
                              0.5 * (f[0] + bk[0]))
                both = f[1] & bk[1]
                gap_d = np.linalg.norm(f[0] - bk[0], axis=1) / (np.ptp(xy[:, 0]) + 1e-6)
                conf = np.where(use, 0.55, 0.05) * np.where(both, np.clip(1 - gap_d, 0.3, 1), 0.8)
            else:
                xy, okm = (f if f is not None else bk)
                far = (k - a + 1) if f is not None else (b - k + 1)
                conf = np.where(okm, 0.5 * max(0.3, 1 - far / 12), 0.05)
            c = cand(xy, conf, None)
            if c is None or c["fit"]["score"] > BAD:
                continue
            side = route[before if f is not None and before is not None else after][2]["src"]
            c["src"] = ("built-in" if str(side).startswith("built-in") else "pose input") + ", bridged"
            q = _person_near(people[k], xy * [W_, H_])
            if q is None:
                q = {"body": [0] * 54, "hands": None, "cands": [], "guess": None}
                people[k].append(q)
            q["pick"] = c
            q.pop("dropped", None)
            filled += 1
    if log and filled:
        log(f"bridged {filled} frames")
    return filled


def _person_near(ps, xy01):
    """The person in this frame whose body head is near the face at xy01 (pixels), else None."""
    cx, cy = np.mean(xy01, axis=0)
    size = float(np.ptp(xy01[:, 0]) + 1e-6)
    best, bd = None, 1e9
    for q in ps:
        if q.get("pick") is not None:
            continue
        g = q.get("guess")
        if g is None:
            continue
        gx, gy = g[0], g[1]
        d = np.hypot(gx - cx, gy - cy)
        if d < bd:
            best, bd = q, d
    return best if best is not None and bd < 2.5 * size else None


def _bands(rgb):
    """How much of the picture is black band at the top, bottom, left, right (fractions)."""
    if rgb is None:
        return (0.0, 0.0, 0.0, 0.0)
    g = np.asarray(rgb, float).mean(axis=2)
    rows, cols = g.mean(axis=1) < 14, g.mean(axis=0) < 14

    def run(m):
        k = 0
        while k < len(m) and m[k]:
            k += 1
        return k / len(m)
    return (run(rows), run(rows[::-1]), run(cols), run(cols[::-1]))


def _reframe_hits(bands, jump=0.03):
    """Frames where a black band appears, goes or moves (the picture was reframed between this frame and the last)."""
    return [i for i in range(1, len(bands)) if max(abs(a - b) for a, b in zip(bands[i], bands[i - 1])) > jump]


def _reframes(bands, jump=0.03):
    """Frames where the picture was reframed (a black band appears, goes or moves): the head may jump there."""
    hit = _reframe_hits(bands, jump)
    # the face found on the frames right around a reframe is often a step behind: give it two frames either side
    return sorted({j for i in hit for j in range(i - 2, i + 3) if 0 < j < len(bands)})

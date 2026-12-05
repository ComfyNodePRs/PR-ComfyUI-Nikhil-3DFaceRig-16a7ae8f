"""Prompts for the video models, written from your character (Render tab) and your animation:
head turns / nods / tilts (from the baked pose) and expressions (from the final face values), as timed events.

Styles follow each model's own prompt guide:
  Wan VACE   one descriptive paragraph (subject, look, action in order, camera, style) + Wan's default negative
  MiniMax H3 integrated_multimodal_description / overall_soundscape / non_diegetic_music (one continuous shot)
  LTX        one flowing present-tense paragraph, 4-8 sentences: shot + scene, character, actions in order, camera, audio
"""

import math

from . import presets as P

# Wan's own default negative prompt (Wan2.1 / 2.2 code, Apache 2.0)
WAN_NEGATIVE = ("色调艳丽，过曝，静态，细节模糊不清，字幕，风格，作品，画作，画面，静止，整体发灰，最差质量，低质量，JPEG压缩残留，"
                "丑陋的，残缺的，多余的手指，画得不好的手部，画得不好的脸部，畸形的，毁容的，形态畸形的肢体，手指融合，静止不动的画面，"
                "杂乱的背景，三条腿，背景人很多，倒着走")
NEGATIVE = ("blurry face, distorted face, warped features, mismatched eyes, extra teeth, morphing, flicker, jitter, "
            "identity change, low quality, watermark, text, subtitles")


def _euler_yxz(q):
    """(yaw, pitch, roll) in degrees from a quaternion, the editor's rotation order YXZ."""
    x, y, z, w = q
    m11 = 1 - 2 * (y * y + z * z); m12 = 2 * (x * y - z * w); m13 = 2 * (x * z + y * w)
    m21 = 2 * (x * y + z * w); m22 = 1 - 2 * (x * x + z * z); m23 = 2 * (y * z - x * w)
    m31 = 2 * (x * z - y * w); m32 = 2 * (y * z + x * w); m33 = 1 - 2 * (x * x + y * y)
    pitch = math.asin(max(-1.0, min(1.0, -m23)))
    if abs(m23) < 0.9999999:
        yaw = math.atan2(m13, m33); roll = math.atan2(m21, m22)
    else:
        yaw = math.atan2(-m31, m11); roll = 0.0
    return math.degrees(yaw), math.degrees(pitch), math.degrees(roll)


def _pron(state, text):
    t = f" {(text or '').lower()} "
    if any(w in t for w in (" woman ", " girl ", " lady ", " she ", " her ", " female ")):
        return "she", "her"
    if any(w in t for w in (" man ", " boy ", " guy ", " he ", " his ", " male ")):
        return "he", "his"
    sex = (state.get("render_out") or {}).get("sex")  # from the 3D model itself (our heads know it)
    if sex == "female":
        return "she", "her"
    if sex == "male":
        return "he", "his"
    name = str(state.get("model") or "").lower()
    if "woman" in name:
        return "she", "her"
    if name.endswith("man.glb") or "/man." in name:
        return "he", "his"
    return "the person", "their"  # "they holds" would read wrong


def _series(state, fps_src, times):
    """Per output frame: yaw, pitch, roll, and the face values we care about."""
    frames = (state.get("animation") or {}).get("frames") or []
    ex = state.get("expressions") or {}
    names = ex.get("names_full") or ex.get("names") or []
    vals = ex.get("frames_full") or ex.get("frames") or []
    ix = {n: i for i, n in enumerate(names)}
    qual = ex.get("quality") or []  # per video frame: 1 no face, 2 good, 3 unsure, 4 turned away
    fa = ex.get("face_angles") or []  # per video frame [yaw, pitch] of the face as read from the video, or None
    # a rig that doesn't move (not tracked) says nothing about the head: use the face's own angles then
    rig_moves = False
    if frames:
        e0 = _euler_yxz(frames[0][3:7])
        rig_moves = any(max(abs(a - b) for a, b in zip(_euler_yxz(fr[3:7]), e0)) > 3 for fr in frames[:: max(1, len(frames) // 60)])
    use_face = bool(fa) and not rig_moves

    def g(row, *ns):
        return sum(row[ix[n]] for n in ns if n in ix) / max(1, sum(1 for n in ns if n in ix))

    out = []
    for t in times:
        i = int(round(t))
        ang = _euler_yxz(frames[min(i, len(frames) - 1)][3:7]) if frames else (0.0, 0.0, 0.0)
        if use_face:
            a = fa[min(i, len(fa) - 1)]
            ang = (float(a[0]), float(a[1]), 0.0) if a else (None, None, 0.0)
        row = vals[min(i, len(vals) - 1)] if vals else None
        f = {}
        if row is not None:
            f = {
                "smile": g(row, "mouthSmileLeft", "mouthSmileRight"),
                "open": g(row, "jawOpen"),
                "frown": g(row, "mouthFrownLeft", "mouthFrownRight"),
                "brows_up": g(row, "browInnerUp"),
                "brows_down": g(row, "browDownLeft", "browDownRight"),
                "wide": g(row, "eyeWideLeft", "eyeWideRight"),
                "squint": g(row, "eyeSquintLeft", "eyeSquintRight"),
                "blink": g(row, "eyeBlinkLeft", "eyeBlinkRight"),
                "sneer": g(row, "noseSneerLeft", "noseSneerRight"),
                "pucker": g(row, "mouthPucker"),
                "look_l": g(row, "eyeLookOutLeft", "eyeLookInRight"),   # toward the person's left
                "look_r": g(row, "eyeLookInLeft", "eyeLookOutRight"),
                "look_up": g(row, "eyeLookUpLeft", "eyeLookUpRight"),
                "look_down": g(row, "eyeLookDownLeft", "eyeLookDownRight"),
                "stretch": g(row, "mouthStretchLeft", "mouthStretchRight"),
                "upper_up": g(row, "mouthUpperUpLeft", "mouthUpperUpRight"),
                "lower_down": g(row, "mouthLowerDownLeft", "mouthLowerDownRight"),
            }
            # a smile and a grimace both pull the lip corners: a grimace also pulls the brows down, squints,
            # wrinkles the nose or bares the teeth
            # (a big real smile also bunches the nose and lifts the upper lip; what it doesn't do is pull the brows
            # down or stretch the mouth sideways)
            tense = max(f["brows_down"], f["stretch"])
            pull = max(f["smile"], f["stretch"], f["upper_up"])
            f["grimace"] = min(tense, pull)
            f["real_smile"] = f["smile"] if (f["brows_down"] < 0.35 and f["stretch"] < 0.4) else 0.0
        qi = qual[min(i, len(qual) - 1)] if qual else 2
        out.append({"yaw": ang[0], "pitch": ang[1], "roll": ang[2], "q": int(qi or 1), **f})
    if use_face:  # the face reader's angles jitter a few degrees: a running median over ~0.3 s
        k = max(1, int(round(0.15 * fps_src)))
        for key in ("yaw", "pitch"):
            xs = [f[key] for f in out]
            for i in range(len(out)):
                win = [x for x in xs[max(0, i - k): i + k + 1] if x is not None]
                if xs[i] is not None and win:
                    out[i][key] = sorted(win)[len(win) // 2]
    _mark_hidden(out, fps_src, times)
    return out


def _mark_hidden(S, fps_src, times):
    """f["hidden"]: the face can't be read there (no face found, or turned away) for at least ~0.3 s.
    Short glimpses (< 0.4 s) inside a hidden stretch count as hidden too: often another face, or a blur."""
    if not S:
        return
    step = (times[1] - times[0]) / fps_src if len(times) > 1 else 1 / 24
    n = len(S)
    bad = [f["q"] in (1, 4) for f in S]
    runs, i = [], 0
    while i < n:  # (start, end, bad?)
        j = i
        while j < n and bad[j] == bad[i]:
            j += 1
        runs.append([i, j, bad[i]])
        i = j
    for r in runs:  # short glimpses between hidden stretches -> hidden
        k = runs.index(r)
        if not r[2] and (r[1] - r[0]) * step < 0.4 and 0 < k < len(runs) - 1:
            r[2] = True
    hid = [False] * n
    merged = []
    for r in runs:
        if merged and merged[-1][2] == r[2]:
            merged[-1][1] = r[1]
        else:
            merged.append(list(r))
    for a, b, h in merged:
        if h and (b - a) * step >= 0.3:
            for x in range(a, b):
                hid[x] = True
    for f, h in zip(S, hid):
        f["hidden"] = h


def _segments(xs, on, off, min_len):
    """[(start, end, peak)] where xs goes above `on` (until below `off`), at least min_len samples."""
    segs, s, peak = [], None, 0.0
    for i, x in enumerate(xs):
        if s is None and x >= on:
            s, peak = i, x
        elif s is not None:
            peak = max(peak, x)
            if x < off:
                if i - s >= min_len:
                    segs.append((s, i, peak))
                s = None
    if s is not None and len(xs) - s >= min_len:
        segs.append((s, len(xs), peak))
    return segs


def _segs(xs, on, off, min_len):
    """Like _segments, plus where the peak is: [(start, end, peak, peak_index)]."""
    out, s_, pk, pi = [], None, 0.0, 0
    for i, x in enumerate(xs + [-1.0]):
        if s_ is None and x >= on:
            s_, pk, pi = i, x, i
        elif s_ is not None:
            if x > pk:
                pk, pi = x, i
            if x < off:
                if i - s_ >= min_len:
                    out.append((s_, i, pk, pi))
                s_ = None
    return out


def events(state, fps_src, times, fps_out):
    """Timed things that happen: [(t_seconds, text)] using {s} / {p} for the pronouns."""
    S = _series(state, fps_src, times)
    if not S:
        return [], S
    sec = lambda i: i / fps_out
    ev = []
    m = max(2, int(0.25 * fps_out))
    has = "smile" in S[0]
    val = lambda f, k: 0.0 if f.get("hidden") else f.get(k, 0.0)
    col = lambda k: [val(f, k) for f in S]
    grim = []
    PHASE = {"shut": "{s} squeezes {p} eyes shut, teeth bared",
             "wide": "{s} bares {p} teeth wide in a pained grimace",
             "teeth": "{s} clenches {p} teeth in a strained grimace",
             "press": "{s} presses {p} lips together, straining"}

    def phase(f):
        if f["blink"] > 0.55:
            return "shut"
        if f["open"] > 0.28 or f["lower_down"] > 0.6:
            return "wide"
        if f["upper_up"] > 0.35 or f["lower_down"] > 0.35:
            return "teeth"
        return "press"
    if has:
        for a, b, pk, pi in _segs(col("grimace"), 0.45, 0.3, m):
            grim.append((a - m, b))
            # a long grimace changes: lips pressed, teeth clenched, bared wide, eyes squeezed. Say each change
            # that lasts at least ~0.3 s.
            raw = [phase(S[i]) for i in range(a, b)]
            w = max(1, int(0.15 * fps_out))  # the most common phase over ~0.3 s: no flicker between two
            sm = []
            for i in range(len(raw)):
                win = raw[max(0, i - w): i + w + 1]
                sm.append(max(set(win), key=win.count))
            cur, start, said = None, a, None
            for i in range(a, b + 1):
                ph = sm[i - a] if i < b else None
                if ph != cur:
                    if cur is not None and (i - start) >= max(2, int(0.3 * fps_out)) and cur != said:
                        ev.append((sec(start), PHASE[cur]))
                        said = cur
                    cur, start = ph, i
    in_grim = lambda a: any(g0 <= a < g1 for g0, g1 in grim)
    face = [("real_smile", 0.45, 0.3, lambda pk: "{s} smiles broadly" if pk > 0.75 else "{s} smiles"),
            ("open", 0.5, 0.3, lambda pk: "{s} opens {p} mouth wide" if pk > 0.8 else "{s} opens {p} mouth"),
            ("frown", 0.45, 0.3, lambda pk: "the corners of {p} mouth turn down"),
            ("brows_down", 0.5, 0.35, lambda pk: "{s} knits {p} brows"),
            ("sneer", 0.5, 0.35, lambda pk: "{s} wrinkles {p} nose in disgust"),
            ("pucker", 0.55, 0.35, lambda pk: "{s} purses {p} lips"),
            ("squint", 0.55, 0.35, lambda pk: "{s} narrows {p} eyes")]
    for key, on, off, txt in face:
        if not has:
            continue
        for a, b, pk, _ in _segs(col(key), on, off, m):
            if not in_grim(a):  # a grimace already says it
                ev.append((sec(a), txt(pk)))
    if has:
        sur = [min(val(f, "wide"), val(f, "brows_up")) for f in S]
        for a, b, pk, _ in _segs(sur, 0.4, 0.25, m):
            ev.append((sec(a), "{s} raises {p} eyebrows, eyes wide"))
        bl = _segs(col("blink"), 0.7, 0.4, 1)
        long = [x for x in bl if (x[1] - x[0]) / fps_out > 0.6 and not in_grim(x[0])]
        for a, b, pk, _ in long:
            ev.append((sec(a), "{s} closes {p} eyes for a moment"))
        if len(bl) - len(long) >= 2:
            ev.append((sec(bl[0][0]), "{s} blinks naturally"))
        for key, word in (("look_l", "to {p} left"), ("look_r", "to {p} right"), ("look_up", "up"), ("look_down", "down")):
            for a, b, pk, _ in _segs(col(key), 0.5, 0.3, m * 2):
                ev.append((sec(a), "{s} glances " + word))
    # the face out of view
    was = False
    for i, f in enumerate(S):
        h = bool(f.get("hidden"))
        if h and not was:
            ev.append((sec(i), "{p} face is hidden from view"))
        elif was and not h:
            ev.append((sec(i), "{p} face comes back into view"))
        was = h
    # head: turns / nods / tilts against where it was (not while the face is hidden: the tracking guesses there)
    ref = None
    for i, f in enumerate(S):
        if f.get("hidden"):
            ref = None
            continue
        if f["yaw"] is None:
            continue
        if ref is None:
            ref = f
            continue
        dy, dp, dr = f["yaw"] - ref["yaw"], f["pitch"] - ref["pitch"], f["roll"] - ref["roll"]
        if abs(dy) >= 14:
            ev.append((sec(i), "{s} turns {p} head to {p} " + ("left" if dy > 0 else "right")))
            ref = f
        elif abs(dp) >= 10:
            ev.append((sec(i), "{s} " + ("lowers {p} head" if dp > 0 else "lifts {p} chin")))
            ref = f
        elif abs(dr) >= 10:
            ev.append((sec(i), "{s} tilts {p} head to {p} " + ("right" if dr > 0 else "left")))
            ref = f
    ev.sort(key=lambda e: e[0])
    # keep it readable: at most 8, not two things within 0.4 s that say the same
    out, last = [], {}
    for t, txt in ev:  # the same words again within 0.6 s add nothing (a phase that comes back later does)
        if txt in last and t - last[txt] < 0.6:
            continue
        last[txt] = t
        out.append((t, txt))
    keep = out[:9]
    keep += [e for e in out[9:] if _kind(e[1]) == "view"]  # always say when the face goes out of view
    return keep, S


def _start_pose(S, s, p):
    if not S:
        return f"facing the camera"
    f0 = next((f for f in S if f["yaw"] is not None and not f.get("hidden")), None)
    if f0 is None:
        return "facing the camera"
    y, pi = f0["yaw"], f0["pitch"]
    side = f"turned to {p} left" if y > 15 else f"turned to {p} right" if y < -15 else "facing the camera"
    if pi > 12:
        side += f", {p} head lowered"
    elif pi < -12:
        side += ", chin raised"
    return side


def _mood(S, s, p):
    """The clip's overall look, from the average face values (frames where the face is seen)."""
    S = [f for f in S if not f.get("hidden")]
    if not S or "smile" not in S[0]:
        return "a calm, natural expression"
    avg = lambda k: sum(f.get(k, 0.0) for f in S) / len(S)
    if avg("grimace") > 0.3:
        return "a strained, distressed expression"
    if avg("real_smile") > 0.25:
        return "a soft smile"
    if avg("brows_down") > 0.25 or avg("sneer") > 0.25:
        return "a tense look"
    if avg("frown") > 0.2:
        return "a sad look"
    if avg("brows_up") > 0.18 and avg("smile") < 0.1:
        return "a slightly worried look"
    if avg("wide") > 0.25:
        return "a surprised look"
    return "a calm, natural expression"


def _when(t):
    return "at first" if t < 0.3 else f"after about {round(t)} second{'s' if round(t) != 1 else ''}" if t >= 1.5 else "a moment later"


def _kind(x):
    if "hidden" in x or "into view" in x:
        return "view"
    if "head" in x or "chin" in x:
        return "head"
    if "glances" in x:
        return "gaze"
    return "face"


def _merge_same_time(ev, window=0.25):
    """Things within `window` seconds become one moment, with at most one face change, one glance and one head move
    ('she lifts her chin and lowers her head' can't happen). When the face goes out of view, that's all we say."""
    out = []
    for t, x in ev:
        k = _kind(x)
        if out and t - out[-1][0] <= window:
            t0, parts = out[-1]
            if any(_kind(p) == "view" for p in parts):
                continue
            if k == "view":  # the face leaves view: that is the moment, the rest can't be seen
                if t - t0 <= 0.15:
                    out[-1] = (t0, [x])
                else:
                    out.append((t, [x]))
                continue
            if k in {_kind(p) for p in parts}:
                continue
            parts.append(x)
        else:
            out.append((t, [x]))
    res = []
    for t, parts in out:
        txt = parts[0]
        for x in parts[1:]:
            txt += " and " + (x[4:] if x.startswith("{s} ") else x)
        res.append((t, txt))
    return res


def build(state, fps_src, times=None):
    """(positive, negative) for the Render tab's video model, for the frames being rendered."""
    r = (state.get("render") or {})
    key = r.get("model") or "wan_vace"
    who = (r.get("character") or "").strip()
    scene = (r.get("scene") or "").strip()
    n_src = len((state.get("animation") or {}).get("frames") or []) or 1
    fps_out = P.out_fps(key, fps_src)
    if times is None:
        T = P.times(key, fps_src, n_src)
        out = state.get("render_out") or {}
        st, ln = (out.get("range") or [0, len(T)])
        times = T[st: st + ln] or T
    s, p = _pron(state, who)
    who_txt = who or {"she": "a woman", "he": "a man"}.get(s, "a person")
    ev, S = events(state, fps_src, times, fps_out)
    ev = _merge_same_time(ev)
    start = _start_pose(S, s, p)
    mood = _mood(S, s, p)
    cap = lambda x: x[:1].upper() + x[1:]
    fill = lambda x: x.replace("{s}", s).replace("{p}", p)
    dur = len(times) / fps_out
    if key == "minimax_h3":
        acts = " ".join(cap(fill(f"{_when(t)}, {x}")) + "." for t, x in ev) or cap(fill("{s} holds still, breathing calmly."))
        body = (f"Live-action, realistic, a single continuous {dur:.0f}-second shot. A static medium close-up of {who_txt}"
                f"{', ' + scene if scene else ''}, {start}, with {mood}. {acts} The camera stays still the whole time; "
                f"{fill('{p}')} face stays sharp and consistent from the first frame to the last.")
        pos = (f"integrated_multimodal_description: {body}\n\n"
               f"overall_soundscape: Quiet room tone with soft, natural breathing.\n\n"
               f"non_diegetic_music: N/A")
        return pos, NEGATIVE
    if key == "ltx":
        acts = " ".join(cap(fill(f"{_when(t)}, {x}" if i else x)) + "." for i, (t, x) in enumerate(ev))
        pos = (f"A static medium close-up{', ' + scene if scene else ''}, soft natural light. "
               f"{cap(who_txt)} is {start}, with {mood}. "
               f"{acts or cap(fill('{s} holds still, breathing calmly.'))} "
               f"The camera stays still and {fill('{p}')} face stays in sharp focus. Soft room tone, no music.")
        return pos, NEGATIVE
    # Wan VACE / custom: one descriptive paragraph, things in order
    acts = "; ".join(fill(f"{_when(t)} {x}") for t, x in ev)
    pos = (f"{cap(who_txt)}, {start}, with {mood}{', ' + scene if scene else ''}. "
           f"{cap(acts) + '.' if acts else cap(fill('{s} holds still, breathing calmly.'))} "
           f"Realistic, natural skin texture, the same face in every frame, steady camera, sharp focus on the face.")
    return pos, (WAN_NEGATIVE if key == "wan_vace" else NEGATIVE)


# ------------------------------------------------------------------ MiniMax H3 Reference to Video ----
def _ts(sec):
    return f"{int(sec // 60):02d}:{sec % 60:06.3f}"


def build_h3_reference(state, fps_src, times=None):
    """The prompt for H3's Reference to Video node, in the six sections of MiniMax's reference prompt guide.

    The references, in the order the node presents them: <Picture 1> = the character sheet, then the head-cam
    video with its soundtrack (<Audio 1> before <Video 1>)."""
    from .h3kit import h3_settings

    r = (state.get("render") or {})
    h = h3_settings(state)
    key = "minimax_h3"
    who = (r.get("character") or "").strip()
    scene = (r.get("scene") or "").strip()
    n_src = len((state.get("animation") or {}).get("frames") or []) or 1
    fps_out = P.out_fps(key, fps_src)
    if times is None:
        T = P.times(key, fps_src, n_src)
        out = state.get("render_out") or {}
        st, ln = (out.get("range") or [0, len(T)])
        times = T[st: st + ln] or T
    s, p = _pron(state, who)
    who_txt = who or {"she": "a woman", "he": "a man"}.get(s, "a person")
    ev, S = events(state, fps_src, times, fps_out)
    ev = _merge_same_time(ev)
    start = _start_pose(S, s, p)
    mood = _mood(S, s, p)
    cap = lambda x: x[:1].upper() + x[1:]
    fill = lambda x: x.replace("{s}", s).replace("{p}", p)
    dur = len(times) / fps_out
    ro = state.get("render_out") or {}
    audio = bool(h.get("audio", True)) and ro.get("has_audio") is not False  # a silent clip: no <Audio 1>
    cam3d = h.get("cam") == "3d"
    replace = h.get("route") == "replace"
    spk = " (S1)" if audio else ""
    where = f", {scene}" if scene else ""

    defs = [f"<Subject 1>{spk} is {who_txt}, whose appearance (face, hair, skin and proportions) comes from <Picture 1> "
            f"and whose facial performance (expressions, mouth movements, blinks, eye direction and head motion) comes from <Video 1>."]
    if audio:
        defs.append(f"<Audio 1> is the voice and timing reference for <Subject 1> (S1).")
    tasks = "reference generation + audio reuse" if audio else "reference generation"
    follow = ("The identity follows <Picture 1> in every frame, while every expression, mouth shape, glance and head turn "
              "follows <Video 1> with the same timing" + (", and the sound is <Audio 1>." if audio else "."))
    if replace:
        summary = (f"[{tasks}] The head of the person in the source video is replaced by <Subject 1>, in one continuous "
                   f"{dur:.1f}-second shot{where}. {follow} The framing, camera movement, lighting, body, hands and everything "
                   f"around <Subject 1> stay exactly as in the source video.")
    else:
        summary = f"[{tasks}] One continuous {dur:.1f}-second shot of <Subject 1>{where}. {follow}"
    look = "the grey 3D head's look" if cam3d else "the face and look of the person in it"
    ret = [f"<Subject 1> (appears in [Shot 1]): fully_preserved - the identity from <Picture 1> and the performance from <Video 1>.",
           f"<Picture 1> (character sheet): fully_preserved - face shape, features, hair, skin tone and proportions of <Subject 1>.",
           f"<Video 1> (facial performance): fully_preserved - expressions, mouth shapes, blinks, eye direction, head turns and their "
           f"timing; not {look}, its framing or its background."]
    if audio:
        ret.append("<Audio 1>: fully_copy - the speech, breathing and timing are reused as the sound of the target video.")
    acts = []
    for t, x in ev:
        acts.append(("As the shot opens, " if t < 0.3 else f"At about {t:.1f} seconds, ") + fill(x) + ".")
    if not acts:
        acts.append(cap(fill("{s} holds still, breathing calmly, with small natural movements.")))
    speak = (f" Wherever <Audio 1> carries {fill('{p}')} voice, {fill('{p}')} lips and breathing follow it exactly."
             if audio else "")
    shot = "The source video's own shot" if replace else "A close-up"
    camera = " The framing and camera movement stay exactly as in the source video." if replace else ""
    hidden = any(f.get("hidden") for f in S)
    keep = ("whenever it is visible" if hidden else "from the first frame to the last")
    desc = (f"Live-action, photorealistic, natural light, shallow depth of field.\n"
            f"[Shot 1] {shot} of <Subject 1>, {who_txt}{where}, {start}, with {mood}. "
            + " ".join(cap(a) for a in acts) + speak +
            f" {cap(fill('{p}'))} face keeps the exact identity of <Picture 1> {keep}, with natural skin "
            f"texture and consistent lighting; every expression change happens at the same moment as in <Video 1>.{camera}")
    sound = ("The room tone, breaths and small physical sounds of <Audio 1>; nothing added." if audio
             else "Quiet room tone with soft, natural breathing.")
    pos = ("subject_definitions:\n" + "\n".join(defs) + "\n\n"
           "summary:\n" + summary + "\n\n"
           "retention_analysis:\n" + "\n".join(ret) + "\n\n"
           "detailed_description:\n" + desc + "\n\n"
           "overall_soundscape:\n" + sound + "\n\n"
           "non_diegetic_music:\nN/A")
    if h.get("faceswap"):
        pos = "Faceswap\n" + pos
    return pos, NEGATIVE

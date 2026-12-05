// Face tab (stages B1a + B1b): expressions from the video, plus your fixes on top.
//   ✦ Read expressions → MediaPipe reads 52 expression values per frame on the server (cached)
//   Simple mode: expression tiles, 12 sliders, where the eyes look · Advanced: face board, big board, all 113 shapes
//   your edits are keys in a "face fixes" layer added on top of the video (mute / strength), Auto-key on
//   Neutral → the person's resting face counts as zero (auto, or a frame you pick)
//   per group: Strength and Smoothing · frames with no face (or turned too far) hold, then ease
//   the model's expression shapes (ARKit names, as on Woman / Man) follow as you scrub
//   timeline strip: green sure · yellow unsure · red turned too far (held) · grey no face (held)

import { ARKIT, ALL, IDX as AIDX, BOARD, BOARD_TEXT, SIMPLE, PRESETS, CORRECTIVE, niceName, GROUP_OF } from "./rigdef.js";
import { combos, COMBO_DEFAULT, Deformer, setupLips } from "./facefix.js";
import { videoState, VIDEO_SAY } from "./card.js";
import { THREE } from "./lib/facerig_three.js";
const ALL_LOW = ALL.map((n) => n.toLowerCase());
// what the slider search looks in: the plain name, the technical name, and the technical name in words ("cheek puff l")
const SEARCH = {};
const searchText = (n) => (SEARCH[n] ??= [n, niceName(n), n.replace(/(Left|Right)$/, (m) => ` ${m === "Left" ? "l" : "r"} ${m}`).replace(/([a-z])([A-Z])/g, "$1 $2")].join(" | ").toLowerCase());
const GROUPS = ["Brows", "Eyes", "Gaze", "Cheeks", "Nose", "Jaw", "Mouth", "Tongue"];
const groupOf = (n) => (n.startsWith("brow") ? "Brows" : n.startsWith("eyeLook") ? "Gaze" : n.startsWith("eye") ? "Eyes" : n.startsWith("cheek") ? "Cheeks"
  : n.startsWith("nose") ? "Nose" : n.startsWith("jaw") ? "Jaw" : n.startsWith("tongue") ? "Tongue" : "Mouth");
const GROUP_IDX = ARKIT.map((n) => GROUPS.indexOf(groupOf(n)));
const DEF_STRENGTH = { Brows: 1, Eyes: 1, Gaze: 1, Cheeks: 1, Nose: 1, Jaw: 1, Mouth: 1, Tongue: 1 };
// MediaPipe under-reads a few expressions (seen on real footage: brows down ≤ 0.2, eyes wide ≤ 0.05, jaw open ≤ 0.15
// on a clearly frowning / wide-eyed / open-mouthed face): they get a built-in boost before the group strength
const BOOST = { browDownLeft: 2.5, browDownRight: 2.5, eyeWideLeft: 3, eyeWideRight: 3, jawOpen: 1.6, mouthFrownLeft: 1.8, mouthFrownRight: 1.8 };
// where the eyes look: MediaPipe reads it weakly (a full side look rarely passes 0.5), so it gets its own boost
export const GAZE_BOOST = 2;
const BLINK_PER_DOWN = 0.4;
const BOOST_ARR = ARKIT.map((n) => BOOST[n] || 1);
// MediaPipe almost never reports a nose sneer; in real faces it comes with the upper lip lifting
const IDX = Object.fromEntries(ARKIT.map((n, j) => [n, j]));
// lip gap (inner lips apart, as a fraction of the eye-corner span) on the Woman / Man heads, measured by MediaPipe:
// each unit of upper lip up / lower lip down, and the jaw's curve (gap -> jawOpen)
const GAP = { upper: 0.08, lower: 0.075, dead: 0.015 };
const JAW_CURVE = [[0, 0], [0.125, 0.25], [0.222, 0.5], [0.306, 0.75], [0.378, 1]];
function jawFromGap(g) {
  for (let k = 1; k < JAW_CURVE.length; k++) {
    const [g1, j1] = JAW_CURVE[k], [g0, j0] = JAW_CURVE[k - 1];
    if (g <= g1) return j0 + ((g - g0) / (g1 - g0)) * (j1 - j0);
  }
  return 1;
}
const SNEER_FROM = ARKIT.map((n) => (n === "noseSneerLeft" ? ARKIT.indexOf("mouthUpperUpLeft") : n === "noseSneerRight" ? ARKIT.indexOf("mouthUpperUpRight") : -1));
// frames of smoothing; blinks stay sharp
const DEF_SMOOTH = { Brows: 2, Eyes: 0.7, Gaze: 1, Cheeks: 1.5, Nose: 1.5, Jaw: 1, Mouth: 1, Tongue: 1 };
export const EXPR_QUALITY = { NONE: 1, GOOD: 2, UNSURE: 3, TURNED: 4 };
const N = ARKIT.length;
const LOOK = ARKIT.map((n) => n.startsWith("eyeLook"));

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function button(label, title, fn, cls = "") {
  const b = el("button", `fr3d-btn ${cls}`.trim(), label);
  b.type = "button";
  b.title = title;
  b.onclick = fn;
  return b;
}

function gaussian(src, sigma) {
  if (!(sigma > 0.05)) return src.slice();
  const r = Math.ceil(sigma * 3), w = [];
  let ws = 0;
  for (let k = -r; k <= r; k++) { const v = Math.exp(-(k * k) / (2 * sigma * sigma)); w.push(v); ws += v; }
  const n = src.length, out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += w[k + r] * src[Math.min(n - 1, Math.max(0, i + k))];
    out[i] = s / ws;
  }
  return out;
}

/** raw frames (from the server) + settings -> {values: Float32Array(frames*N), quality: Uint8Array}. Pure, for tests. */
export function processExpressions(frames, settings) {
  const F = frames.length;
  const q = new Uint8Array(F);
  const ok = new Uint8Array(F);
  frames.forEach((f, i) => {
    if (!f) { q[i] = EXPR_QUALITY.NONE; return; }
    const turn = Math.max(Math.abs(f.yaw || 0), Math.abs(f.pitch || 0) * 1.2);
    if (turn > 50) { q[i] = EXPR_QUALITY.TURNED; return; }
    ok[i] = 1;
    q[i] = turn <= 30 && (f.size || 0) >= 90 ? EXPR_QUALITY.GOOD : EXPR_QUALITY.UNSURE;
  });
  // neutral: a frame you picked (average of the frames around it), or each value's usual low (5th percentile)
  const neutral = new Float32Array(N);
  const nf = settings.neutral;
  if (Number.isInteger(nf) && nf >= 0) {
    let cnt = 0;
    for (let i = Math.max(0, nf - 2); i <= Math.min(F - 1, nf + 2); i++) {
      if (!ok[i]) continue;
      cnt++;
      for (let j = 0; j < N; j++) neutral[j] += frames[i].v[j];
    }
    if (cnt) for (let j = 0; j < N; j++) neutral[j] /= cnt;
  } else {
    for (let j = 0; j < N; j++) {
      const col = [];
      for (let i = 0; i < F; i++) if (ok[i]) col.push(frames[i].v[j]);
      col.sort((a, b) => a - b);
      neutral[j] = col.length ? col[Math.floor(col.length * 0.05)] : 0;
    }
  }
  for (let j = 0; j < N; j++) if (LOOK[j]) neutral[j] = 0; // where the eyes look isn't an expression to remove
  const values = new Float32Array(F * N);
  const cols = [];
  const cal = (i, k) => Math.max(0, (frames[i].v[k] - neutral[k]) / Math.max(1e-3, 1 - neutral[k]));
  for (let j = 0; j < N; j++) {
    const col = new Float32Array(F);
    for (let i = 0; i < F; i++) {
      if (!ok[i]) continue;
      let v = cal(i, j) * BOOST_ARR[j]; // (gaze is redone below)
      if (SNEER_FROM[j] >= 0) v = Math.max(v, 0.45 * cal(i, SNEER_FROM[j]));
      col[i] = Math.min(1, v);
    }
    cols.push(col);
  }
  // where the eyes look: a signed axis per eye (out − in, up − down), centred on the resting look (the Neutral frame,
  // or the usual look: the median), then boosted (MediaPipe reads gaze weakly) and split back into the two shapes
  const gb = settings.gazeBoost ?? GAZE_BOOST;
  for (const S of ["Left", "Right"]) {
    for (const [p, n] of [["eyeLookOut", "eyeLookIn"], ["eyeLookUp", "eyeLookDown"]]) {
      const jp = IDX[p + S], jn = IDX[n + S];
      const ax = (i) => frames[i].v[jp] - frames[i].v[jn];
      let c = 0;
      if (Number.isInteger(nf) && nf >= 0) {
        let cnt = 0;
        for (let i = Math.max(0, nf - 2); i <= Math.min(F - 1, nf + 2); i++) if (ok[i]) { c += ax(i); cnt++; }
        c = cnt ? c / cnt : 0;
      } else {
        const a = [];
        for (let i = 0; i < F; i++) if (ok[i]) a.push(ax(i));
        a.sort((x, y) => x - y);
        c = a.length ? a[a.length >> 1] : 0;
      }
      for (let i = 0; i < F; i++) {
        if (!ok[i]) continue;
        const t = (ax(i) - c) * gb;
        cols[jp][i] = Math.min(1, Math.max(0, t));
        cols[jn][i] = Math.min(1, Math.max(0, -t));
      }
    }
  }
  // looking down: MediaPipe also reads the lid as half-closed (blink ≈ 0.4), but the head's lid already follows the eye
  // down, so that part of the blink is taken out (a real blink, near 1, still comes through)
  for (const S of ["Left", "Right"]) {
    const b = cols[IDX["eyeBlink" + S]], dn = cols[IDX["eyeLookDown" + S]];
    for (let i = 0; i < F; i++) if (ok[i]) b[i] = Math.max(0, b[i] - BLINK_PER_DOWN * dn[i]);
  }
  // the jaw from how far apart the lips really are (MediaPipe's jawOpen misses bared-teeth and wide-open mouths):
  // gap the lips themselves explain (upper lip up, lower lip down) is taken off; the rest opens the jaw
  const hasGap = frames.some((f) => f && typeof f.g === "number");
  if (hasGap && settings.jawFromLips !== false) {
    let g0;
    if (Number.isInteger(nf) && nf >= 0 && frames[nf]?.g != null) g0 = frames[nf].g;
    else {
      const gs = [];
      for (let i = 0; i < F; i++) if (ok[i] && frames[i].g != null) gs.push(frames[i].g);
      gs.sort((a, b) => a - b);
      g0 = gs.length ? gs[Math.floor(gs.length * 0.05)] : 0;
    }
    const J = IDX.jawOpen;
    for (let i = 0; i < F; i++) {
      if (!ok[i] || frames[i].g == null) continue;
      const uu = (cols[IDX.mouthUpperUpLeft][i] + cols[IDX.mouthUpperUpRight][i]) / 2;
      const ld = (cols[IDX.mouthLowerDownLeft][i] + cols[IDX.mouthLowerDownRight][i]) / 2;
      const rest = frames[i].g - g0 - GAP.upper * uu - GAP.lower * ld - GAP.dead;
      if (rest > 0) cols[J][i] = Math.max(cols[J][i], jawFromGap(rest));
    }
  }
  const first = ok.indexOf(1);
  for (let j = 0; j < N; j++) {
    const col = cols[j];
    // gaps: short ones are bridged smoothly; long ones hold the last expression and ease into the next over 8 frames
    let last = first;
    for (let i = 0; i < F; i++) {
      if (ok[i]) { last = i; continue; }
      let next = i;
      while (next < F && !ok[next]) next++;
      const a = last >= 0 && ok[last] ? col[last] : next < F ? col[next] : 0;
      const b = next < F ? col[next] : a;
      const gap = next - (last >= 0 ? last : -1);
      for (let k = i; k < next; k++) {
        let t;
        if (last < 0) t = 1;
        else if (gap <= 12) t = (k - last) / gap;
        else t = Math.max(0, (k - (next - 8)) / 8);
        col[k] = a + (b - a) * Math.min(1, Math.max(0, t));
      }
      i = next - 1;
    }
    const g = GROUPS[GROUP_IDX[j]];
    const sm = gaussian(col, settings.smooth?.[g] ?? DEF_SMOOTH[g]);
    const st = settings.strength?.[g] ?? DEF_STRENGTH[g];
    const top = settings.limit || 1;
    for (let i = 0; i < F; i++) values[i * N + j] = Math.min(top, Math.max(0, sm[i] * st));
  }
  return { values, quality: q, neutral };
}

// ------------------------------------------------------------------------------------------------------------------
// Face fixes (stage B1b): your edits, added on top of the video, as keys per shape (like the rotation Fixes).
//   a channel is one of the 113 shapes, a Simple slider ("simple:smile") or an expression preset ("preset:happy")
//   keys: [frame, value, auto]; auto keys (value 0) sit EASE frames before the first and after the last of your keys
//   final = clamp(video × (1 − neutral preset) + strength × (fixes + sliders + presets), 0, limit)
const NA = ALL.length;
const EASE = 12;
const SIMPLE_BY = Object.fromEntries(SIMPLE.map((m) => [m.id, m]));
const PRESET_BY = Object.fromEntries(PRESETS.map((m) => [m.id, m]));
const BOARD_BY = Object.fromEntries(BOARD.map((b) => [b.id, b]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r3 = (v) => Math.round(v * 1000) / 1000;

export function evalKeys(k, f) {
  if (!k || !k.length) return 0;
  if (f <= k[0][0]) return k[0][1];
  const n = k.length - 1;
  if (f >= k[n][0]) return k[n][1];
  let lo = 0, hi = n;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (k[m][0] <= f) lo = m; else hi = m; }
  const [f0, v0] = k[lo], [f1, v1] = k[hi];
  const t = (f - f0) / (f1 - f0);
  return v0 + (v1 - v0) * t * t * (3 - 2 * t); // eases in and out of every key
}

/** The weights a fix channel adds to the 113 shapes. */
function channelWeights(name) {
  if (name.startsWith("simple:")) return SIMPLE_BY[name.slice(7)]?.w || null;
  if (name.startsWith("preset:")) return PRESET_BY[name.slice(7)]?.w || null;
  return name in AIDX ? { [name]: 1 } : null;
}

/** Mix one frame. video: Float32Array(52) or null; fixVal(name) -> value. Pure, for tests. */
export function mixFrame(video, names, fixVal, s, limit) {
  const base = new Float32Array(NA), add = new Float32Array(NA), final = new Float32Array(NA);
  if (video) base.set(video.subarray ? video.subarray(0, ARKIT.length) : video);
  let neutral = 0;
  for (const n of names) {
    const v = fixVal(n);
    if (!v) continue;
    if (n === "preset:neutral") { neutral = v; continue; }
    const w = channelWeights(n);
    if (w) for (const m in w) add[AIDX[m]] += s * v * w[m];
  }
  const keep = 1 - clamp(neutral * s, 0, 1);
  for (let j = 0; j < NA; j++) {
    base[j] *= keep;
    final[j] = clamp(base[j] + add[j], 0, limit);
  }
  return { base, add, final, s };
}

export class ExpressionController {
  constructor(viewer) {
    this.v = viewer;
    this.raw = null; // [{v, yaw, pitch, size}|null] per frame, from the server
    this.framesId = null;
    this.settings = { neutral: null, strength: { ...DEF_STRENGTH }, smooth: { ...DEF_SMOOTH }, show: true, gazeBoost: GAZE_BOOST, limit: 1, combo: COMBO_DEFAULT };
    this.result = null;
    this.targets = []; // [{mesh, idx: Int16Array(113)}]
    this.fix = { keys: {}, strength: 1, mute: false };
    this.pending = new Map(); // edits not keyed yet (Auto-key off): only on this.pendingFrame
    this.pendingFrame = -1;
    this.ui = { mode: "simple", view: "board", autoKey: true, mirror: false, linkEyes: true, filter: "moving", search: "", sel: null, preset: "happy", videoOpen: true };
    this.pads = [];
    this.buildControls();
    this.buildPanel();
  }

  api(p) { return this.v.opts.apiURL(p); }
  get limit() { return this.settings.limit || 1; }
  get combo() { const c = this.settings.combo; return Number.isFinite(c) ? Math.min(2, Math.max(0, c)) : COMBO_DEFAULT; }
  get lastFrame() { return Math.max(0, (this.v.frameCount || 1) - 1); }

  // ------------------------------------------------------------------ mixing ----
  fixVal(name, f) {
    if (f === this.pendingFrame && this.pending.has(name)) return this.pending.get(name);
    return evalKeys(this.fix.keys[name], f);
  }

  parts(f = this.v.frame) {
    const R = this.result;
    const video = this.settings.show && R && f < R.quality.length ? R.values.subarray(f * N, f * N + N) : null;
    const names = new Set(Object.keys(this.fix.keys));
    if (f === this.pendingFrame) for (const n of this.pending.keys()) names.add(n);
    return mixFrame(video, names, (n) => this.fixVal(n, f), this.fix.mute ? 0 : this.fix.strength, this.limit);
  }

  /** Recompute the auto ease keys around your keys. */
  tidy(name) {
    const k = (this.fix.keys[name] || []).filter((e) => !e[2]);
    if (!k.length) { delete this.fix.keys[name]; return; }
    k.sort((a, b) => a[0] - b[0]);
    const a = k[0][0] - EASE, b = k[k.length - 1][0] + EASE;
    if (a >= 0) k.unshift([a, 0, 1]);
    if (b <= this.lastFrame) k.push([b, 0, 1]);
    this.fix.keys[name] = k;
  }

  setKey(name, f, v) {
    const k = (this.fix.keys[name] ||= []);
    const i = k.findIndex((e) => e[0] === f && !e[2]);
    if (i >= 0) k[i] = [f, r3(v), 0];
    else { const j = k.findIndex((e) => e[0] === f); if (j >= 0) k.splice(j, 1); k.push([f, r3(v), 0]); }
    this.tidy(name);
  }

  /** Write a fix value on this frame: a key (Auto-key) or a pending edit. */
  writeFix(name, v, f = this.v.frame) {
    if (this.ui.autoKey) { this.setKey(name, f, v); return; }
    if (this.pendingFrame !== f) { this.pending.clear(); this.pendingFrame = f; }
    this.pending.set(name, r3(v));
  }

  /** Make these shapes' final values the given targets on this frame (by changing their own fixes). */
  setTargets(pairs) {
    const f = this.v.frame;
    const P = this.parts(f);
    if (P.s < 0.02) { this.v.setStatus(this.fix.mute ? "Face fixes are muted: press Fixes on to edit" : "Face fixes strength is 0%", "warn"); return false; }
    for (const [name, T] of pairs) {
      const j = AIDX[name];
      if (j === undefined) continue;
      const d = this.fixVal(name, f) + (T - (P.base[j] + P.add[j])) / P.s;
      this.writeFix(name, d, f);
    }
    return true;
  }

  /** A Simple slider: its value is the weighted mix of its shapes. */
  macroValue(m, P, which = "final") {
    let a = 0, b = 0;
    for (const [n, w] of Object.entries(m.w)) {
      const j = AIDX[n];
      a += (which === "video" ? P.base[j] : P.base[j] + P.add[j]) * w;
      b += w * w;
    }
    return a / b;
  }

  setMacro(m, T) {
    const f = this.v.frame, P = this.parts(f);
    if (P.s < 0.02) { this.v.setStatus("Face fixes are muted or at 0%", "warn"); return; }
    const name = `simple:${m.id}`;
    this.writeFix(name, this.fixVal(name, f) + (T - this.macroValue(m, P)) / P.s, f);
  }

  /** Frames that have your face keys (not the auto ease keys). */
  keyFrames() {
    const s = new Set();
    for (const k of Object.values(this.fix.keys)) for (const e of k) if (!e[2]) s.add(e[0]);
    return [...s].sort((a, b) => a - b);
  }

  setKeyNow() {
    const f = this.v.frame;
    this.v.pushUndo();
    if (this.pendingFrame === f && this.pending.size) {
      for (const [n, v] of this.pending) this.setKey(n, f, v);
      this.pending.clear();
      this.v.setStatus(`Face key set on frame ${f}`);
    } else {
      // pin what the fixes do here (the selected control's shapes, or every fixed shape)
      const names = this.selNames() || Object.keys(this.fix.keys);
      if (!names.length) { this.v.setStatus("Nothing to key: move a control first", "warn"); return; }
      for (const n of names) this.setKey(n, f, this.fixVal(n, f));
      this.v.setStatus(`Face key set on frame ${f} (${names.length} shape${names.length > 1 ? "s" : ""})`);
    }
    this.edited(true);
  }

  deleteKeyNow() {
    const f = this.v.frame;
    const sel = this.selNames();
    const names = sel || Object.keys(this.fix.keys);
    let n = 0;
    this.v.pushUndo();
    for (const name of names) {
      const k = this.fix.keys[name];
      if (!k) continue;
      const i = k.findIndex((e) => e[0] === f && !e[2]);
      if (i < 0) continue;
      k.splice(i, 1);
      this.tidy(name);
      n++;
    }
    this.pending.clear();
    this.v.setStatus(n ? `Deleted ${n} face key${n > 1 ? "s" : ""} on frame ${f}` : "No face key on this frame" + (sel ? " for the selected control" : ""), n ? "" : "warn");
    this.edited(true);
  }

  clearFixes() {
    if (!Object.keys(this.fix.keys).length) return;
    this.v.pushUndo();
    this.fix.keys = {};
    this.pending.clear();
    this.v.setStatus("All face fixes cleared (Ctrl+Z brings them back)");
    this.edited(true);
  }

  jumpKey(dir) {
    const ks = this.keyFrames(), f = this.v.frame;
    const t = dir > 0 ? ks.find((k) => k > f) : [...ks].reverse().find((k) => k < f);
    if (t === undefined) { this.v.setStatus(dir > 0 ? "No face key after this frame" : "No face key before this frame"); return; }
    this.v.setFrame(t);
  }

  /** The shapes of the selected control (board box / slider), or null. */
  selNames() {
    const s = this.ui.sel;
    if (!s) return null;
    if (s in AIDX) return [s];
    const b = BOARD_BY[s];
    if (!b) return null;
    return [b.ax?.pos, b.ax?.neg, b.ay?.pos, b.ay?.neg].filter(Boolean);
  }

  snapshotFix() { return JSON.parse(JSON.stringify(this.fix)); }
  restoreFix(s) {
    this.fix = { keys: {}, strength: 1, mute: false, ...JSON.parse(JSON.stringify(s)) };
    this.pending.clear();
    this.refresh();
  }

  /** After an edit: model, panel; with `done` also the timeline and saving. */
  edited(done = false) {
    this.apply();
    this.updatePanel();
    this.v.requestRender?.();
    if (done) { this.v.syncTimeline?.(); this.changed(); }
  }

  // ------------------------------------------------------------------ UI ----
  buildControls() {
    this.readBtn = button("✦ Read expressions", "Read the face's expressions on every frame of the video (MediaPipe, about a minute per 1000 frames; done once per video)", () => this.read(), "fe-big");
    this.neutralBtn = button("Neutral = this frame", "This frame shows the person's relaxed face: it counts as zero for every expression", () => this.setNeutral(this.v.frame));
    this.autoBtn = button("Auto neutral", "Find the relaxed face automatically (each expression's usual low)", () => this.setNeutral(null));
    this.showBtn = button("Video on model", "Show the video's expressions on the model (off: only your fixes)", () => { this.settings.show = !this.settings.show; this.refresh(); this.changed(); });
    this.progress = el("span", "fr3d-numlabel", "");
    this.controls = [this.readBtn, this.progress, this.neutralBtn, this.autoBtn, this.showBtn];
  }

  buildPanel() {
    injectCSS();
    const p = (this.panel = el("div", "fe-panel"));
    for (const t of ["pointerdown", "mousedown", "wheel", "contextmenu", "keydown"]) p.addEventListener(t, (e) => e.stopPropagation());

    // --- top: mode + limit
    const top = el("div", "fe-row fe-top");
    this.modeSeg = seg([["simple", "Simple", "Big sliders and expressions: quick and easy"], ["advanced", "Advanced", "Every part of the face (113 shapes)"]], (k) => this.setMode(k));
    this.limitSeg = seg([["1", "100%", "Controls stop at 100%"], ["2", "200%", "Controls go to 200% for extreme expressions"]], (k) => this.setLimit(Number(k)));
    top.append(this.modeSeg.el, el("span", "fe-grow"), el("span", "fe-dim", "Limit"), this.limitSeg.el);
    p.append(top);

    // --- combination rules: expressions combine like a real face (render/facefix.py, web/facefix.js)
    const cr = el("div", "fe-row fe-comborow");
    const crl = el("span", "fe-dim", "Combination rules");
    crl.title = "Makes expressions combine like a real face: smile + stretch don't pull the corners twice, a wide mouth thins the lips over the teeth, a smile lifts the cheeks, lowered brows knit. 0% = off (plain shapes)";
    this.comboSl = el("input"); this.comboSl.type = "range"; this.comboSl.min = "0"; this.comboSl.max = "200"; this.comboSl.step = "5";
    this.comboSl.title = crl.title + ". Double-click: 100%";
    this.comboVal = el("span", "fe-val");
    this.comboSl.onpointerdown = () => this.v.pushUndo?.();
    this.comboSl.oninput = () => this.setCombo(this.comboSl.value / 100, false);
    this.comboSl.onchange = () => this.setCombo(this.comboSl.value / 100, true);
    this.comboSl.ondblclick = () => this.setCombo(1, true);
    cr.append(crl, this.comboSl, this.comboVal);
    this.comboRow = cr; // shown at the bottom of the panel (a set-and-forget setting)

    // --- keys
    const keys = el("div", "fe-row");
    this.setKeyBtn = button("◆ Set key", "Key the face fixes on this frame (with Auto-key off, this keeps your unkeyed changes)", () => this.setKeyNow());
    this.autoKeyBtn = button("Auto-key", "On: every change keys this frame right away", () => { this.ui.autoKey = !this.ui.autoKey; if (this.ui.autoKey && this.pending.size) this.setKeyNow(); this.updatePanel(); this.changed(); });
    this.delKeyBtn = button("✕ Key", "Delete the face keys on this frame (only the selected control's, if one is selected)", () => this.deleteKeyNow());
    const prev = button("◀", "Previous face key", () => this.jumpKey(-1));
    const next = button("▶", "Next face key", () => this.jumpKey(1));
    this.keyInfo = el("span", "fe-dim", "");
    keys.append(this.setKeyBtn, this.autoKeyBtn, this.delKeyBtn, prev, next, this.keyInfo);
    p.append(keys);

    // --- the fixes layer
    const fx = el("div", "fe-row fe-fixrow");
    this.muteBtn = button("Fixes on", "Your face fixes, added on top of the video. Click to mute them and see the video alone", () => { this.fix.mute = !this.fix.mute; this.edited(true); });
    this.fixStr = el("input"); this.fixStr.type = "range"; this.fixStr.min = "0"; this.fixStr.max = "200"; this.fixStr.step = "5";
    this.fixStr.title = "How strong your face fixes are (100% = as you set them). Double-click: 100%";
    this.fixStrVal = el("span", "fe-val");
    this.fixStr.onpointerdown = () => this.v.pushUndo();
    this.fixStr.oninput = () => { this.fix.strength = this.fixStr.value / 100; this.edited(); };
    this.fixStr.onchange = () => this.edited(true);
    this.fixStr.ondblclick = () => { this.v.pushUndo(); this.fix.strength = 1; this.edited(true); };
    const clr = button("Clear", "Remove every face fix (Ctrl+Z brings them back)", () => this.clearFixes());
    fx.append(this.muteBtn, this.fixStr, this.fixStrVal, clr);
    p.append(fx);
    this.pendingNote = el("div", "fe-note", "");
    p.append(this.pendingNote);

    // --- Simple
    this.simpleBox = el("div", "fe-simple");
    this.buildSimple(this.simpleBox);
    p.append(this.simpleBox);
    // --- Advanced
    this.advBox = el("div", "fe-adv");
    this.buildAdvanced(this.advBox);
    p.append(this.advBox);

    // --- the video's reading
    const det = el("details", "fe-video");
    det.open = this.ui.videoOpen;
    det.ontoggle = () => { this.ui.videoOpen = det.open; };
    const sum = el("summary", "fe-h", "From the video");
    det.append(sum);
    this.info = el("div", "fe-info", "Press ✦ Read expressions");
    det.append(this.info);
    const tbl = el("div", "fe-groups");
    tbl.append(el("span", "fe-dim", ""), el("span", "fe-dim", "Strength"), el("span", "fe-dim", "Smoothing"));
    this.groupEls = {};
    for (const g of GROUPS) {
      const st = el("input"); st.type = "range"; st.min = "0"; st.max = "250"; st.step = "5";
      const sm = el("input"); sm.type = "range"; sm.min = "0"; sm.max = "60"; sm.step = "1";
      const stv = el("span", "fe-val"), smv = el("span", "fe-val");
      st.title = g === "Gaze" ? "Where the eyes look, from the video (100% already includes a ×2 boost: MediaPipe reads it weakly). Blinks are not affected. Double-click to reset"
        : `${g}: how strong (100% = as read from the video). Double-click to reset`;
      sm.title = `${g}: smoothing in frames (0 = none). Double-click to reset`;
      st.oninput = () => { this.settings.strength[g] = st.value / 100; this.recompute(); };
      sm.oninput = () => { this.settings.smooth[g] = sm.value / 10; this.recompute(); };
      st.onchange = sm.onchange = () => this.changed();
      st.ondblclick = () => { this.settings.strength[g] = DEF_STRENGTH[g]; this.recompute(); this.changed(); };
      sm.ondblclick = () => { this.settings.smooth[g] = DEF_SMOOTH[g]; this.recompute(); this.changed(); };
      const a = el("div", "fe-cell"); a.append(st, stv);
      const b = el("div", "fe-cell"); b.append(sm, smv);
      tbl.append(el("span", "fe-gname", g), a, b);
      this.groupEls[g] = { st, sm, stv, smv };
    }
    det.append(tbl);
    this.modelNote = el("div", "fe-note", "");
    det.append(this.modelNote);
    p.append(this.comboRow, det);
    p.style.display = "none";
  }

  buildSimple(box) {
    box.append(el("div", "fe-h", "Expressions"));
    const tiles = el("div", "fe-tiles");
    this.tileEls = {};
    for (const pr of PRESETS) {
      const t = el("button", "fe-tile");
      t.title = pr.neutral ? "Neutral: cancels the video's expression on this frame (click again to remove)" : `${pr.label}: adds this expression on this frame, easing in and out (click again to remove)`;
      const ic = el("span", "fe-ticon", pr.icon), lb = el("span", "fe-tlabel", pr.label), am = el("span", "fe-tamt", "");
      t.append(ic, lb, am);
      t.onclick = () => this.togglePreset(pr.id);
      tiles.append(t);
      this.tileEls[pr.id] = { t, am };
    }
    box.append(tiles);
    const amt = el("div", "fe-row");
    this.presetAmtLabel = el("span", "fe-dim fe-amtl", "");
    this.presetAmt = el("input"); this.presetAmt.type = "range"; this.presetAmt.min = "0"; this.presetAmt.step = "1";
    this.presetAmt.onpointerdown = () => this.v.pushUndo();
    this.presetAmt.oninput = () => { this.writeFix(`preset:${this.ui.preset}`, this.presetAmt.value / 100); this.edited(); };
    this.presetAmt.onchange = () => this.edited(true);
    this.presetAmtVal = el("span", "fe-val");
    amt.append(this.presetAmtLabel, this.presetAmt, this.presetAmtVal);
    box.append(amt);

    box.append(el("div", "fe-h", "Sliders"));
    const leg = el("div", "fe-legend");
    leg.innerHTML = `<span><i class="fe-lv"></i>video</span><span><i class="fe-lf"></i>final</span><span class="fe-dim">drag = set · double-click = back to video</span>`;
    box.append(leg);
    this.simpleRows = [];
    for (const m of SIMPLE) {
      const row = this.sliderRow(m.label, {
        title: `${m.label}: drag to set it on this frame`,
        get: (P) => [this.macroValue(m, P, "video"), this.macroValue(m, P)],
        set: (T) => this.setMacro(m, T),
        reset: () => { this.writeFix(`simple:${m.id}`, 0); },
        keyed: () => this.keyState(`simple:${m.id}`),
      });
      box.append(row.el);
      this.simpleRows.push(row);
    }

    const lh = el("div", "fe-row");
    lh.append(el("span", "fe-h", "Look"), el("span", "fe-grow"));
    const sepLab = el("label", "fe-check");
    this.sepEyes = el("input"); this.sepEyes.type = "checkbox";
    this.sepEyes.onchange = () => { this.ui.linkEyes = !this.sepEyes.checked; this.buildLook(); this.updatePanel(); this.changed(); };
    sepLab.append(this.sepEyes, document.createTextNode(" Each eye separately"));
    lh.append(sepLab);
    box.append(lh);
    this.lookBox = el("div", "fe-look");
    box.append(this.lookBox);
    this.buildLook();
  }

  buildLook() {
    this.lookBox.innerHTML = "";
    this.lookPads = [];
    const gl = BOARD_BY.gazeLeft, gr = BOARD_BY.gazeRight;
    if (this.ui.linkEyes) {
      const pad = this.makePad({ ...gl, label: "both eyes", hint: "Where the eyes look (drag) · double-click = back to the video" }, { w: 150, h: 96, binds: () => [{ c: gl }, { c: gr }] });
      this.lookBox.append(pad.el);
      this.lookPads.push(pad);
    } else {
      for (const [c, lab] of [[gr, "right eye"], [gl, "left eye"]]) {
        const pad = this.makePad({ ...c, label: lab, hint: `Where the ${lab} looks · double-click = back to the video` }, { w: 110, h: 80, binds: () => [{ c }] });
        this.lookBox.append(pad.el);
        this.lookPads.push(pad);
      }
    }
  }

  buildAdvanced(box) {
    const r = el("div", "fe-row");
    this.viewSeg = seg([["board", "Face board", "Controls placed on a face"], ["big", "Big board", "A bigger board with numbers; the video and the head are stacked"], ["list", "Sliders", "Every shape as a slider, with search"]], (k) => this.setView(k));
    r.append(this.viewSeg.el);
    box.append(r);
    const r2 = el("div", "fe-row");
    this.mirrorBtn = button("Mirror L↔R", "Moving a control on one side moves the other side too", () => { this.ui.mirror = !this.ui.mirror; this.updatePanel(); this.changed(); });
    this.linkBtn = button("Link eyes", "Both eyes look the same way", () => { this.ui.linkEyes = !this.ui.linkEyes; this.buildLook(); this.updatePanel(); this.changed(); });
    this.advHint = el("span", "fe-dim", "");
    r2.append(this.mirrorBtn, this.linkBtn, this.advHint);
    box.append(r2);

    // face board
    this.boardWrap = el("div", "fe-boardwrap");
    box.append(this.boardWrap);
    this.numbers = el("div", "fe-numbers");
    box.append(this.numbers);

    // slider list
    this.listBox = el("div", "fe-list");
    const lr = el("div", "fe-row");
    this.filterSeg = seg([["moving", "Moving now", "Shapes that move on this frame"], ["keyed", "Keyed", "Shapes you fixed"], ["all", "All 113", "Every shape"]], (k) => { this.ui.filter = k; this.updatePanel(); });
    this.searchIn = el("input", "fe-search");
    this.searchIn.placeholder = "Search…";
    this.searchIn.oninput = () => { this.ui.search = this.searchIn.value.trim().toLowerCase(); this.updatePanel(); };
    lr.append(this.filterSeg.el, this.searchIn);
    this.listBox.append(lr);
    this.listRows = {};
    this.listInner = el("div", "fe-listinner");
    let grp = null;
    const ORDER = ["Brows", "Eyes", "Gaze", "Cheeks", "Nose", "Mouth", "Jaw", "Tongue"];
    // by group, then each shape with its left / right twin next to it
    const base = (n) => n.replace(/(Left|Right)$/, "");
    const first = {};
    ALL.forEach((n, i) => { const k = base(n); if (!(k in first)) first[k] = i; });
    const sideOf = (n) => (n.endsWith("Left") ? 1 : n.endsWith("Right") ? 2 : 0);
    const sorted = [...ALL].sort((a, b) => ORDER.indexOf(GROUP_OF(a)) - ORDER.indexOf(GROUP_OF(b)) || first[base(a)] - first[base(b)] || sideOf(a) - sideOf(b));
    for (const n of sorted) {
      const g = GROUP_OF(n);
      if (g !== grp) { grp = g; const h = el("div", "fe-lgroup", g); h.dataset.group = g; this.listInner.append(h); }
      const row = this.sliderRow(niceName(n), {
        title: `${n}: drag to set it on this frame`,
        get: (P) => [P.base[AIDX[n]], P.base[AIDX[n]] + P.add[AIDX[n]]],
        set: (T) => this.setTargets([[n, T]]),
        reset: () => this.writeFix(n, 0),
        keyed: () => this.keyState(n),
        select: () => { this.ui.sel = n; this.updatePanel(); },
      });
      row.el.dataset.group = g;
      this.listRows[n] = row;
      this.listInner.append(row.el);
    }
    this.listBox.append(this.listInner);
    box.append(this.listBox);
    this.buildBoard();
  }

  buildBoard() {
    const big = this.ui.view === "big";
    const S = big ? 1.5 : 1;
    this.boardWrap.innerHTML = "";
    const b = el("div", "fe-board");
    b.style.width = `${340 * S}px`;
    b.style.height = `${470 * S}px`;
    b.innerHTML = `<svg width="${340 * S}" height="${470 * S}" viewBox="0 0 340 470" class="fe-face">
      <ellipse cx="170" cy="228" rx="158" ry="236" />
      <ellipse cx="100" cy="120" rx="30" ry="13" /><ellipse cx="240" cy="120" rx="30" ry="13" />
      <path d="M150 150 L142 205 Q170 222 198 205 L190 150" />
      <path d="M118 278 Q170 250 222 278 Q170 304 118 278 Z" />
      <path d="M70 70 Q100 52 140 66 M200 66 Q240 52 270 70" /></svg>`;
    for (const t of BOARD_TEXT) {
      const h = el("span", "fe-btext", t.text);
      h.style.left = `${t.x * S}px`; h.style.top = `${t.y * S}px`;
      b.append(h);
    }
    this.pads = [];
    for (const c of BOARD) {
      const pad = this.makePad(c, { scale: S, binds: () => this.boardBinds(c) });
      pad.el.style.left = `${c.x * S}px`;
      pad.el.style.top = `${c.y * S}px`;
      b.append(pad.el);
      this.pads.push(pad);
    }
    this.boardWrap.append(b);
  }

  /** A control and the controls that move with it (Mirror / Link eyes). */
  boardBinds(c) {
    const out = [{ c }];
    const twin = c.pair && BOARD_BY[c.pair];
    if (!twin) return out;
    if (c.gaze ? this.ui.linkEyes : this.ui.mirror) out.push({ c: twin, flipX: !c.gaze });
    return out;
  }

  /** A box you drag: its x / y axes each push one shape (+) or another (−). */
  makePad(c, { scale = 1, w, h, binds }) {
    const W = w || Math.max(10, c.w * scale), H = h || Math.max(10, c.h * scale);
    const e = el("div", "fe-pad" + (c.ax && c.ay ? " fe-pad2" : c.ax ? " fe-padx" : " fe-pady"));
    e.style.width = `${W}px`;
    e.style.height = `${H}px`;
    e.title = c.hint || "";
    if (c.label) { const l = el("span", "fe-plabel" + (c.lpos ? ` fe-pl-${c.lpos}` : ""), c.label); e.append(l); }
    const ghost = el("i", "fe-ghost"), dot = el("i", "fe-dot");
    e.append(ghost, dot);
    const L = () => this.limit;
    const range = (a) => [a.neg ? -L() : 0, a.pos ? L() : 0];
    const val = (a, arr) => (a.pos ? arr[AIDX[a.pos]] : 0) - (a.neg ? arr[AIDX[a.neg]] : 0);
    const frac = (a, v) => { const [lo, hi] = range(a); return hi > lo ? clamp((v - lo) / (hi - lo), 0, 1) : 0.5; };
    const pad = { el: e, c };
    pad.update = (P) => {
      const fx = c.ax ? frac(c.ax, val(c.ax, P.final)) : 0.5, fy = c.ay ? frac(c.ay, val(c.ay, P.final)) : 0.5;
      const gx = c.ax ? frac(c.ax, val(c.ax, P.base)) : 0.5, gy = c.ay ? frac(c.ay, val(c.ay, P.base)) : 0.5;
      dot.style.left = `${fx * 100}%`; dot.style.top = `${(1 - fy) * 100}%`;
      ghost.style.left = `${gx * 100}%`; ghost.style.top = `${(1 - gy) * 100}%`;
      const names = [c.ax?.pos, c.ax?.neg, c.ay?.pos, c.ay?.neg].filter(Boolean);
      const ks = names.map((n) => this.keyState(n));
      e.classList.toggle("fe-keyed", ks.includes(2));
      e.classList.toggle("fe-fixed", ks.includes(1));
      e.classList.toggle("fe-sel", this.ui.sel === c.id);
    };
    let drag = null;
    e.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      this.v.pushUndo();
      this.ui.sel = c.id || null;
      const P = this.parts();
      drag = { x: ev.clientX, y: ev.clientY, sx: c.ax ? val(c.ax, P.final) : 0, sy: c.ay ? val(c.ay, P.final) : 0, ex: false, ey: false };
      e.setPointerCapture(ev.pointerId);
      e.classList.add("fe-drag");
      this.updatePanel();
    });
    e.addEventListener("pointermove", (ev) => {
      if (!drag) return;
      const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
      // an axis joins the drag once you move along it (so a sideways drag doesn't key the up/down shapes)
      if (Math.abs(dx) > 3) drag.ex = true;
      if (Math.abs(dy) > 3) drag.ey = true;
      const sens = (a, size) => { const [lo, hi] = range(a); return (hi - lo) / Math.max(size, 90); };
      const tx = c.ax && drag.ex ? clamp(drag.sx + dx * sens(c.ax, W), ...range(c.ax)) : null;
      const ty = c.ay && drag.ey ? clamp(drag.sy - dy * sens(c.ay, H), ...range(c.ay)) : null;
      const pairs = [];
      const push = (a, t) => { if (!a || t === null) return; if (a.pos) pairs.push([a.pos, Math.max(0, t)]); if (a.neg) pairs.push([a.neg, Math.max(0, -t)]); };
      for (const { c: b, flipX } of binds()) {
        push(b.ax, tx === null ? null : flipX ? -tx : tx);
        push(b.ay, ty);
      }
      if (pairs.length && this.setTargets(pairs)) this.edited();
    });
    const end = (ev) => {
      if (!drag) return;
      drag = null;
      e.classList.remove("fe-drag");
      try { e.releasePointerCapture(ev.pointerId); } catch { /* gone */ }
      this.edited(true);
    };
    e.addEventListener("pointerup", end);
    e.addEventListener("pointercancel", end);
    e.addEventListener("dblclick", () => {
      this.v.pushUndo();
      for (const { c: b } of binds()) for (const n of [b.ax?.pos, b.ax?.neg, b.ay?.pos, b.ay?.neg]) if (n && (this.fix.keys[n] || this.pending.has(n))) this.writeFix(n, 0);
      this.edited(true);
    });
    return pad;
  }

  /** 0 = no fix · 1 = fixed (keys elsewhere) · 2 = a key on this frame. */
  keyState(name) {
    const k = this.fix.keys[name];
    const f = this.v.frame;
    if (f === this.pendingFrame && this.pending.has(name)) return 2;
    if (!k) return 0;
    return k.some((e) => e[0] === f && !e[2]) ? 2 : 1;
  }

  /** A slider row: purple tick = video · yellow bar = final. */
  sliderRow(label, { title, get, set, reset, keyed, select }) {
    const row = el("div", "fe-srow");
    const kd = el("span", "fe-kdot", "");
    const name = el("span", "fe-sname", label);
    const track = el("div", "fe-strack");
    const fill = el("i", "fe-sfill"), tick = el("i", "fe-stick"), mark = el("i", "fe-s100");
    track.append(fill, tick, mark);
    const val = el("span", "fe-val");
    row.append(kd, name, track, val);
    row.title = title;
    const L = () => this.limit;
    const at = (ev) => { const r = track.getBoundingClientRect(); return clamp((ev.clientX - r.left) / Math.max(1, r.width), 0, 1) * L(); };
    let dragging = false;
    track.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      this.v.pushUndo();
      select?.();
      dragging = true;
      track.setPointerCapture(ev.pointerId);
      set(at(ev));
      this.edited();
    });
    track.addEventListener("pointermove", (ev) => { if (dragging) { set(at(ev)); this.edited(); } });
    const end = () => { if (dragging) { dragging = false; this.edited(true); } };
    track.addEventListener("pointerup", end);
    track.addEventListener("pointercancel", end);
    track.addEventListener("dblclick", () => { this.v.pushUndo(); reset(); this.edited(true); });
    name.onclick = () => select?.();
    kd.title = "◆ key on this frame · ◇ fixed elsewhere";
    const out = { el: row };
    out.update = (P) => {
      const [vid, fin] = get(P);
      const l = L();
      fill.style.width = `${clamp(fin / l, 0, 1) * 100}%`;
      tick.style.left = `${clamp(vid / l, 0, 1) * 100}%`;
      mark.style.display = l > 1 ? "" : "none";
      mark.style.left = `${100 / l}%`;
      val.textContent = `${Math.round(clamp(fin, 0, l) * 100)}%`;
      const k = keyed();
      kd.textContent = k === 2 ? "◆" : k === 1 ? "◇" : "";
      return { vid, fin, k };
    };
    return out;
  }

  togglePreset(id) {
    const name = `preset:${id}`;
    this.v.pushUndo();
    this.ui.preset = id;
    const cur = this.fixVal(name, this.v.frame);
    this.writeFix(name, cur > 0.5 ? 0 : 1);
    const pr = PRESET_BY[id];
    this.v.setStatus(cur > 0.5 ? `${pr.label} removed on this frame` : `${pr.label} on frame ${this.v.frame}: eases in and out over ${EASE} frames. Set its amount below`);
    this.edited(true);
  }

  setMode(k) {
    this.ui.mode = k === "advanced" ? "advanced" : "simple";
    this.layoutPanel();
    this.updatePanel();
    this.changed();
  }

  setView(k) {
    const was = this.ui.view;
    this.ui.view = ["board", "big", "list"].includes(k) ? k : "board";
    if ((was === "big") !== (this.ui.view === "big")) this.buildBoard();
    this.layoutPanel();
    this.updatePanel();
    this.changed();
  }

  setCombo(c, done = true) {
    this.settings.combo = Math.round(Math.min(2, Math.max(0, c)) * 100) / 100;
    this.syncLips();
    this.apply();
    this.updatePanel();
    this.v.requestRender?.();
    if (done) this.changed();
  }

  setLimit(L) {
    this.settings.limit = L === 2 ? 2 : 1;
    this.recompute();
    this.changed();
  }

  /** The panel is a column on the right of the views (wider for the big board, which stacks video and head). */
  layoutPanel() {
    const adv = this.ui.mode === "advanced";
    const w = adv && this.ui.view === "big" ? 560 : adv ? 384 : 344;
    this.panel.style.width = `${w}px`;
    this.v.sidePanel = this.panel.style.display === "none" ? null : { w, stack: adv && this.ui.view === "big" };
    this.v.applyLayoutStyles?.();
    this.v.onResize?.();
  }

  updatePanel() {
    if (!this.panel || this.panel.style.display === "none") return;
    const adv = this.ui.mode === "advanced";
    this.modeSeg.set(this.ui.mode);
    this.limitSeg.set(String(this.limit));
    if (this.comboSl) { this.comboSl.value = String(Math.round(this.combo * 100)); this.comboVal.textContent = `${Math.round(this.combo * 100)}%`; }
    this.viewSeg.set(this.ui.view);
    this.filterSeg.set(this.ui.filter);
    this.simpleBox.style.display = adv ? "none" : "";
    this.advBox.style.display = adv ? "" : "none";
    this.autoKeyBtn.classList.toggle("fr3d-on", this.ui.autoKey);
    this.mirrorBtn.classList.toggle("fr3d-on", this.ui.mirror);
    this.linkBtn.classList.toggle("fr3d-on", this.ui.linkEyes);
    this.advHint.textContent = this.ui.view === "list" ? "drag a slider · double-click = back to video" : "drag a box · double-click = back to video";
    this.sepEyes.checked = !this.ui.linkEyes;
    this.muteBtn.textContent = this.fix.mute ? "Fixes muted" : "Fixes on";
    this.muteBtn.classList.toggle("fr3d-on", !this.fix.mute);
    this.fixStr.value = String(Math.round(this.fix.strength * 100));
    this.fixStrVal.textContent = `${Math.round(this.fix.strength * 100)}%`;
    const ks = this.keyFrames();
    this.keyInfo.textContent = ks.length ? `${ks.length} key frame${ks.length > 1 ? "s" : ""}` : "no face keys yet";
    const f = this.v.frame;
    this.pendingNote.textContent = !this.ui.autoKey && this.pendingFrame === f && this.pending.size
      ? `${this.pending.size} change${this.pending.size > 1 ? "s" : ""} not keyed: press ◆ Set key (they go away on another frame)` : "";
    const P = this.parts(f);
    if (!adv) {
      for (const pr of PRESETS) {
        const v = this.fixVal(`preset:${pr.id}`, f);
        const t = this.tileEls[pr.id];
        t.t.classList.toggle("fr3d-on", v > 0.01);
        t.t.classList.toggle("fe-tsel", this.ui.preset === pr.id);
        t.am.textContent = v > 0.01 ? `${Math.round(v * 100)}%` : "";
      }
      const pr = PRESET_BY[this.ui.preset];
      this.presetAmtLabel.textContent = pr ? `${pr.label}` : "";
      this.presetAmt.max = String(this.limit * 100);
      const pv = this.fixVal(`preset:${this.ui.preset}`, f);
      this.presetAmt.value = String(Math.round(pv * 100));
      this.presetAmtVal.textContent = `${Math.round(pv * 100)}%`;
      for (const r of this.simpleRows) r.update(P);
      for (const pd of this.lookPads) pd.update(P);
    } else if (this.ui.view === "list") {
      this.boardWrap.style.display = "none";
      this.numbers.style.display = "none";
      this.listBox.style.display = "";
      const q = this.ui.search;
      const shown = new Set();
      for (const n of ALL) {
        const r = this.listRows[n];
        const { fin, k } = r.update(P);
        let on = !q || searchText(n).includes(q);
        if (on && this.ui.filter === "moving") on = fin > 0.03 || k === 2;
        else if (on && this.ui.filter === "keyed") on = k > 0;
        r.el.style.display = on ? "" : "none";
        r.el.classList.toggle("fe-sel", this.ui.sel === n);
        if (on) shown.add(GROUP_OF(n));
      }
      for (const h of this.listInner.querySelectorAll(".fe-lgroup")) h.style.display = shown.has(h.dataset.group) ? "" : "none";
      if (!shown.size) this.listInner.dataset.empty = this.ui.filter === "keyed" ? "No fixes yet" : "Nothing moving on this frame";
      else delete this.listInner.dataset.empty;
    } else {
      this.boardWrap.style.display = "";
      this.listBox.style.display = "none";
      for (const pd of this.pads) pd.update(P);
      this.renderNumbers(P);
    }
    this.syncVideoPanel();
  }

  /** Big board: the selected control's numbers (video · fix · final), editable. */
  renderNumbers(P) {
    const box = this.numbers;
    const big = this.ui.view === "big";
    box.style.display = big ? "" : "none";
    if (!big) return;
    const names = this.selNames();
    box.innerHTML = "";
    if (!names) { box.append(el("div", "fe-dim", "Click a box on the board to see its numbers here")); return; }
    const c = BOARD_BY[this.ui.sel];
    box.append(el("div", "fe-h", c ? `${c.label || c.id} · ${c.hint || ""}` : niceName(names[0])));
    const g = el("div", "fe-numgrid");
    g.append(el("span", "fe-dim", "shape"), el("span", "fe-dim", "video"), el("span", "fe-dim", "fix"), el("span", "fe-dim", "final"));
    for (const n of names) {
      const j = AIDX[n];
      const inp = el("input", "fe-numin");
      inp.type = "number"; inp.step = "1"; inp.min = "0"; inp.max = String(this.limit * 100);
      inp.value = String(Math.round(P.final[j] * 100));
      inp.title = "Type the final value (%) for this frame";
      inp.onchange = () => { this.v.pushUndo(); this.setTargets([[n, clamp(Number(inp.value) / 100 || 0, 0, this.limit)]]); this.edited(true); };
      g.append(el("span", "fe-sname", niceName(n)), el("span", "fe-val", `${Math.round(P.base[j] * 100)}`), el("span", "fe-val", `${P.add[j] >= 0 ? "+" : ""}${Math.round(P.add[j] * 100)}`), inp);
    }
    box.append(g);
  }

  syncVideoPanel() {
    for (const g of GROUPS) {
      const e = this.groupEls[g];
      const s = this.settings.strength[g] ?? DEF_STRENGTH[g], m = this.settings.smooth[g] ?? DEF_SMOOTH[g];
      e.st.value = String(Math.round(s * 100)); e.stv.textContent = `${Math.round(s * 100)}%`;
      e.sm.value = String(Math.round(m * 10)); e.smv.textContent = m.toFixed(1);
    }
    this.showBtn.classList.toggle("fr3d-on", !!this.settings.show);
    const n = this.settings.neutral;
    this.neutralBtn.classList.toggle("fr3d-on", Number.isInteger(n) && n === this.v.frame);
    this.autoBtn.classList.toggle("fr3d-on", !Number.isInteger(n));
  }

  syncPanel() { this.updatePanel(); this.syncVideoPanel(); }

  show(on) {
    this.panel.style.display = on ? "" : "none";
    if (on) {
      if (this.panel.parentNode !== this.v.stage) this.v.stage.append(this.panel);
      this.ensureLoaded();
    }
    this.layoutPanel();
    if (on) this.updatePanel();
  }

  // ------------------------------------------------------------- reading ----
  currentFramesId() {
    const m = this.v.frames?.meta;
    return m && !m.gone ? m.id : null;
  }

  /** On opening the tab / reloading: pick up expressions already read for this video. */
  async ensureLoaded() {
    const fid = this.currentFramesId();
    if (!fid || (this.raw && this.framesId === fid)) { this.updateInfo(); return; }
    try {
      const s = await (await fetch(this.api(`/facerig3d/expressions/${fid}`))).json();
      if (s.state === "done") this.setRaw(fid, s.frames);
      else if (s.state === "running" || s.state === "waiting") this.poll(fid);
    } catch { /* offline */ }
    this.updateInfo();
  }

  async read() {
    const fid = this.currentFramesId();
    if (!fid) {
      const vs = videoState(this.v);
      this.v.setStatus(vs === "none" ? "Add a video in Setup first (or connect one to images and press Run)" : `${VIDEO_SAY[vs]}, then Read again`, "warn");
      return;
    }
    if (this.raw && this.framesId === fid) { this.v.setStatus("Expressions already read for this video"); return; }
    try {
      const r = await (await fetch(this.api("/facerig3d/expressions/read"), { method: "POST", body: JSON.stringify({ frames: fid }) })).json();
      if (r.error) throw new Error(r.error);
      this.poll(fid);
    } catch (err) {
      this.v.setStatus(`Couldn't read expressions: ${err.message || err}`, "error");
    }
  }

  poll(fid) {
    clearTimeout(this.pollTimer);
    this.reading = true;
    this.readBtn.disabled = true;
    const tick = async () => {
      if (this.v.disposed) return;
      let s;
      try { s = await (await fetch(this.api(`/facerig3d/expressions/${fid}`))).json(); } catch { s = { state: "running" }; }
      if (s.state === "done") {
        this.reading = false;
        this.readBtn.disabled = false;
        this.progress.textContent = "";
        this.setRaw(fid, s.frames);
        this.changed();
        this.v.setStatus(`Expressions read on ${s.frames.filter(Boolean).length} of ${s.frames.length} frames. Scrub or play to check them; set Neutral on a relaxed frame`);
        return;
      }
      if (s.state === "error" || s.state === "missing" || s.state === "none") {
        this.reading = false;
        this.readBtn.disabled = false;
        this.progress.textContent = "";
        this.v.setStatus(`Reading expressions failed: ${s.error || s.state}`, "error");
        return;
      }
      this.progress.textContent = s.state === "waiting" ? "waiting for the video frames…" : `reading ${s.done || 0} / ${s.count || "?"}`;
      this.pollTimer = setTimeout(tick, 1000);
    };
    tick();
  }

  setRaw(fid, frames) {
    this.framesId = fid;
    this.raw = frames;
    this.recompute(false);
  }

  setNeutral(f) {
    this.settings.neutral = Number.isInteger(f) ? f : null;
    if (Number.isInteger(f) && this.raw && !this.raw[f]) this.v.setStatus("No face on this frame: pick a frame where the face is clear", "warn");
    this.recompute();
    this.changed();
  }

  recompute() {
    this.result = this.raw ? processExpressions(this.raw, this.settings) : null;
    this.refresh();
  }

  changed() { this.v.opts.onStateChanged?.(); this.v.updateSteps?.(); }

  // --------------------------------------------------------- the model ----
  onModelLoaded() {
    this.targets = [];
    const want = new Map(ALL.map((n, j) => [n.toLowerCase(), j]));
    const corr = new Map(CORRECTIVE.map((c, j) => [c.name.toLowerCase(), j]));
    let full = 0;
    this.v.modelRoot?.traverse((o) => {
      if (!o.isMesh || !o.morphTargetDictionary) return;
      const idx = new Int16Array(NA).fill(-1), cidx = new Int16Array(CORRECTIVE.length).fill(-1);
      let hit = 0;
      for (const [name, k] of Object.entries(o.morphTargetDictionary)) {
        const key = String(name).split(/[.:|]/).pop().toLowerCase();
        const j = want.get(key);
        if (j !== undefined) { idx[j] = k; hit++; }
        const c = corr.get(key);
        if (c !== undefined) cidx[c] = k;
      }
      if (hit) {
        const base = Float32Array.from(o.morphTargetInfluences || []);
        this.targets.push({ mesh: o, idx, cidx, base, def: null });
        full = Math.max(full, hit);
      }
    });
    this.modelShapes = full;
    this.lips = [];
    this.loadLips();
    this.updateInfo();
    this.refresh();
  }

  /** Put this frame's expression on the model (with the combination rules + the CPU shapes when on). */
  apply(frame = this.v.frame) {
    if (!this.targets.length) return;
    const P = this.parts(frame);
    const c = this.combo;
    let W = null;
    if (c > 0) {
      W = {};
      for (let j = 0; j < NA; j++) W[ALL_LOW[j]] = P.final[j];
      combos(W, c);
    }
    for (const t of this.targets) {
      const inf = t.mesh.morphTargetInfluences;
      if (!inf) continue;
      for (let k = 0; k < inf.length; k++) inf[k] = t.base[k] || 0;
      for (let j = 0; j < NA; j++) {
        const k = t.idx[j];
        if (k >= 0) inf[k] = W ? W[ALL_LOW[j]] : P.final[j];
      }
      CORRECTIVE.forEach((cr, j) => {
        const k = t.cidx[j];
        if (k >= 0) inf[k] = Math.min(1, P.final[AIDX[cr.a]], P.final[AIDX[cr.b]]);
      });
      t.weights = Float32Array.from(inf);
      if (W) { // the values before the rules (what the controls set)
        t.plain = Float32Array.from(inf);
        for (let j = 0; j < NA; j++) { const k = t.idx[j]; if (k >= 0) t.plain[k] = P.final[j]; }
      } else t.plain = t.weights;
      const def = c > 0 ? this.deformerOf(t) : null;
      if (def) {
        def.update(t.weights);
        inf.fill(0); // the CPU did the shapes
      } else if (t.def?.active) {
        t.def.restore();
      }
    }
  }

  /** CPU shapes for a mesh (made on first use; very big meshes keep the plain GPU shapes). */
  deformerOf(t) {
    if (t.def === undefined || t.def === null) {
      const g = t.mesh.geometry;
      const n = g.getAttribute("position")?.count || 0;
      try {
        t.def = n && n <= 120000 && g.morphAttributes?.position?.length ? new Deformer(t.mesh) : false;
      } catch (e) {
        console.warn("[3D Face Rig] face fix off for this mesh", e);
        t.def = false;
      }
    }
    return t.def || null;
  }

  /** Back to the file's shapes with the plain values (exports read the model as it is in the file). */
  async withRest(fn) {
    for (const t of this.targets) {
      if (t.def) t.def.restore();
      const inf = t.mesh.morphTargetInfluences;
      if (inf && t.weights) for (let k = 0; k < inf.length; k++) inf[k] = t.weights[k] || 0;
    }
    try { return await fn(); } finally { this.apply(); this.v.requestRender?.(); }
  }

  /** The model's clean lip outline (from the server), drawn per pixel. */
  async loadLips() {
    const name = this.v.modelName, root = this.v.modelRoot;
    if (!name || !root) return;
    try {
      const r = await fetch(this.v.opts.apiURL(`/facerig3d/lipmap?model=${encodeURIComponent(name)}`));
      const lm = r.ok ? await r.json() : null;
      if (!lm?.ok || this.v.modelRoot !== root) return;
      root.updateMatrixWorld(true);
      const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
      const seen = new Set();
      root.traverse((o) => {
        if (!o.isMesh || seen.has(o) || !o.geometry?.getAttribute("color")) return;
        seen.add(o);
        const rel = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
        const L = setupLips(o, lm, rel);
        if (L) this.lips.push(L);
      });
      this.syncLips();
      this.v.requestRender?.();
    } catch (e) {
      console.warn("[3D Face Rig] lip outline skipped", e);
    }
  }

  syncLips() { for (const L of this.lips || []) L.setOn(this.combo > 0); }

  refresh() {
    this.apply();
    this.updateInfo();
    this.updatePanel();
    this.syncVideoPanel();
    this.v.requestRender?.();
    this.v.syncTimeline?.();
  }

  onFrameChanged(f) {
    if (this.pendingFrame !== f && this.pending.size) { this.pending.clear(); this.pendingFrame = -1; }
    this.apply(f);
    if (this.panel.style.display !== "none") this.updatePanel();
  }

  get quality() { return this.result?.quality || null; }

  updateInfo() {
    if (!this.info) return;
    const fid = this.currentFramesId();
    let t;
    if (!fid) {
      const vs = videoState(this.v);
      t = vs === "none" ? "Add a video in Setup, then press ✦ Read expressions (or just use the controls above)"
        : `${VIDEO_SAY[vs]}, then press ✦ Read expressions`;
    }
    else if (!this.raw || this.framesId !== fid) t = this.reading ? "Reading… you can keep working" : "Press ✦ Read expressions";
    else {
      const n = this.settings.neutral;
      const found = this.raw.filter(Boolean).length;
      t = `${found} / ${this.raw.length} frames have a face · neutral: ${Number.isInteger(n) ? `frame ${n}` : "auto"}`;
    }
    this.info.textContent = t;
    this.modelNote.textContent = this.v.modelRoot && !this.targets.length
      ? "This model has no expression shapes (ARKit names). Use Woman or Man to see them."
      : this.v.modelRoot && this.modelShapes < NA
        ? `This model has ${this.modelShapes} of the ${NA} shapes: the others still go to the full output, but you won't see them here.`
        : "";
  }

  steps() {
    const has = !!(this.raw && this.framesId === this.currentFramesId());
    return [
      { label: "Read expressions", done: has, hint: "Press ✦ Read expressions (needs a video in Setup)" },
      { label: "Neutral", done: has && Number.isInteger(this.settings.neutral), optional: true, hint: "Go to a frame with a relaxed face and press Neutral = this frame (or keep Auto)" },
      { label: "Fix by hand", done: this.keyFrames().length > 0, optional: true, hint: "Simple: expressions and sliders · Advanced: every part of the face. Your fixes add on top of the video" },
    ];
  }

  // ----------------------------------------------------------- saving ----
  toJSON(bake = false) {
    const out = {
      version: 2,
      frames_id: this.framesId,
      neutral: Number.isInteger(this.settings.neutral) ? this.settings.neutral : null,
      strength: { ...this.settings.strength },
      smooth: { ...this.settings.smooth },
      show: !!this.settings.show,
      gaze_boost: this.settings.gazeBoost,
      limit: this.limit,
      combo: this.combo,
      fixes: this.snapshotFix(),
      ui: { mode: this.ui.mode, view: this.ui.view, autoKey: this.ui.autoKey, mirror: this.ui.mirror, linkEyes: this.ui.linkEyes, videoOpen: this.ui.videoOpen },
    };
    if (bake) {
      // one byte per value, base64: small enough for the workflow; the node unpacks them for the output
      //   baked: the standard 52 (0..1) · baked_full: all 113 shapes (0..2, so extreme values survive)
      const F = Math.max(this.result ? this.result.quality.length : 0, Object.keys(this.fix.keys).length ? this.v.frameCount || 0 : 0);
      if (F > 0) {
        const std = new Uint8Array(F * N), full = new Uint8Array(F * NA);
        for (let f = 0; f < F; f++) {
          const fin = this.parts(f).final;
          for (let j = 0; j < N; j++) std[f * N + j] = Math.round(clamp(fin[j], 0, 1) * 255);
          for (let j = 0; j < NA; j++) full[f * NA + j] = Math.round(clamp(fin[j] / 2, 0, 1) * 255);
        }
        out.baked = { names: ARKIT, count: F, data: b64(std) };
        out.baked_full = { names: ALL, count: F, data: b64(full), lo: 0, hi: 2 };
        if (this.result) out.quality = Array.from(this.result.quality);
        // the face's own turn and nod as read from the video (degrees): the prompt uses them when the rig isn't tracked
        if (this.raw) out.face_angles = this.raw.map((f) => (f ? [Math.round(f.yaw || 0), Math.round(f.pitch || 0)] : null));
      }
    }
    return out;
  }

  fromJSON(s) {
    if (!s || typeof s !== "object") return;
    this.settings.neutral = Number.isInteger(s.neutral) ? s.neutral : null;
    this.settings.strength = { ...DEF_STRENGTH, ...(s.strength || {}) };
    this.settings.smooth = { ...DEF_SMOOTH, ...(s.smooth || {}) };
    this.settings.show = s.show !== false;
    this.settings.gazeBoost = Number.isFinite(s.gaze_boost) ? s.gaze_boost : GAZE_BOOST;
    this.settings.limit = s.limit === 2 ? 2 : 1;
    this.settings.combo = Number.isFinite(s.combo) ? Math.min(2, Math.max(0, s.combo)) : COMBO_DEFAULT;
    this.syncLips?.();
    const fx = s.fixes && typeof s.fixes === "object" ? s.fixes : {};
    this.fix = { keys: fx.keys && typeof fx.keys === "object" ? fx.keys : {}, strength: Number.isFinite(fx.strength) ? fx.strength : 1, mute: !!fx.mute };
    if (s.ui && typeof s.ui === "object") Object.assign(this.ui, s.ui);
    this.buildLook();
    this.buildBoard();
    this.layoutPanel();
    this.recompute();
    setTimeout(() => this.ensureLoaded(), 0);
  }
}

function b64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function seg(items, onPick) {
  const e = el("div", "fr3d-seg fe-seg");
  const btns = {};
  for (const [k, label, title] of items) {
    const b = button(label, title, () => onPick(k));
    btns[k] = b;
    e.append(b);
  }
  return { el: e, set: (k) => { for (const [kk, b] of Object.entries(btns)) b.classList.toggle("fr3d-on", kk === k); } };
}

let cssDone = false;
function injectCSS() {
  if (cssDone) return;
  cssDone = true;
  const s = document.createElement("style");
  s.textContent = `
.fe-panel{position:absolute;right:0;top:0;bottom:0;box-sizing:border-box;overflow:auto;background:#1c1d21;border-left:1px solid #34363c;padding:8px 10px;z-index:6;font-size:12px;color:#d8dade}
.fe-row{display:flex;align-items:center;gap:5px;margin:0 0 6px;flex-wrap:wrap}
.fe-top{margin-bottom:8px}
.fe-grow{flex:1}
.fe-seg button{padding:3px 9px}
.fe-h{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#9aa0ab;margin:8px 0 5px}
.fe-info{color:#c4c7ce;margin-bottom:6px}
.fe-fixrow input[type=range],.fe-comborow input[type=range]{flex:1;min-width:60px}
.fe-groups{display:grid;grid-template-columns:54px minmax(0,1fr) minmax(0,1fr);gap:4px 8px;align-items:center}
.fe-gname{font-weight:600}
.fe-cell{display:flex;align-items:center;gap:4px}
.fe-cell input{flex:1;min-width:40px}
.fe-val{width:34px;flex:0 0 auto;text-align:right;color:#8a8d96;font-variant-numeric:tabular-nums}
.fe-dim{color:#8a8d96;font-size:11px}
.fe-note{color:#e8c46a;font-size:11px;margin:2px 0 4px}
.fe-note:empty{display:none}
.fe-big{font-weight:600}
.fe-video{margin-top:10px;border-top:1px solid #2e3036;padding-top:2px}
.fe-video summary{cursor:pointer}
.fe-tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:5px;margin-bottom:6px}
.fe-tile{display:flex;flex-direction:column;align-items:center;gap:1px;padding:5px 2px 3px;background:#26282d;border:1px solid #393b42;border-radius:7px;color:#d8dade;cursor:pointer;font:inherit}
.fe-tile:hover{border-color:#5b82bb}
.fe-tile.fr3d-on{background:#3a3220;border-color:#e8c547}
.fe-tile.fe-tsel{box-shadow:0 0 0 1px #6ea8ff inset}
.fe-ticon{font-size:20px;line-height:24px}
.fe-tlabel{font-size:11px}
.fe-tamt{font-size:10px;color:#e8c547;min-height:12px}
.fe-amtl{width:64px}
.fe-row input[type=range]{flex:1}
.fe-legend{display:flex;gap:10px;align-items:center;margin-bottom:4px;font-size:11px;color:#b9bcc4}
.fe-legend i{display:inline-block;width:10px;height:8px;border-radius:2px;margin-right:4px;vertical-align:middle}
.fe-lv{background:#b07cff}.fe-lf{background:#e8c547}
.fe-srow{display:flex;align-items:center;gap:6px;margin:3px 0;padding:1px 2px;border-radius:5px}
.fe-srow.fe-sel{background:#262f3d}
.fe-kdot{width:10px;color:#e8c547;font-size:10px;flex:0 0 auto}
.fe-sname{width:104px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;flex:0 0 auto}
.fe-list .fe-sname{width:150px}
.fe-strack{flex:1;height:14px;background:#33353c;border-radius:7px;position:relative;cursor:ew-resize;touch-action:none;min-width:60px}
.fe-sfill{position:absolute;left:0;top:3px;bottom:3px;border-radius:4px;background:#e8c547}
.fe-stick{position:absolute;top:-1px;bottom:-1px;width:3px;margin-left:-1px;border-radius:2px;background:#b07cff}
.fe-s100{position:absolute;top:0;bottom:0;width:1px;background:#777b85}
.fe-check{display:flex;align-items:center;gap:3px;color:#c4c7ce;font-size:11px;cursor:pointer}
.fe-look{display:flex;gap:10px;justify-content:center;padding:6px 0 18px}
.fe-look .fe-pad{position:relative}
.fe-boardwrap{display:flex;justify-content:center;margin:4px 0}
.fe-board{position:relative;flex:0 0 auto}
.fe-face{position:absolute;inset:0}
.fe-face *{fill:none;stroke:#34363d;stroke-width:2}
.fe-face ellipse:first-child{fill:#202126;stroke:#2c2e34}
.fe-pad{position:absolute;box-sizing:border-box;background:rgba(40,42,48,.92);border:1px solid #4a4d56;border-radius:4px;cursor:move;touch-action:none}
.fe-padx{cursor:ew-resize}.fe-pady{cursor:ns-resize}
.fe-pad:hover{border-color:#6ea8ff}
.fe-pad.fe-fixed{border-color:#8a7a3a}
.fe-pad.fe-keyed{border-color:#e8c547}
.fe-pad.fe-sel{box-shadow:0 0 0 2px #6ea8ff}
.fe-pad.fe-drag{border-color:#fff}
.fe-dot,.fe-ghost{position:absolute;width:9px;height:9px;margin:-5px 0 0 -5px;border-radius:50%;pointer-events:none}
.fe-dot{background:#e8c547;box-shadow:0 0 0 1px #000}
.fe-ghost{background:#b07cff;opacity:.85;width:7px;height:7px;margin:-4px 0 0 -4px}
.fe-plabel{position:absolute;bottom:100%;left:50%;transform:translateX(-50%);font-size:9px;color:#8a8d96;white-space:nowrap;pointer-events:none;margin-bottom:1px}
.fe-look .fe-plabel{top:100%;bottom:auto;margin-top:2px;font-size:11px}
.fe-plabel.fe-pl-below{top:100%;bottom:auto;margin:1px 0 0}
.fe-plabel.fe-pl-left{right:100%;left:auto;top:50%;bottom:auto;transform:translateY(-50%);margin:0 3px 0 0}
.fe-plabel.fe-pl-right{left:100%;top:50%;bottom:auto;transform:translateY(-50%);margin:0 0 0 3px}
.fe-plabel.fe-pl-inside{top:50%;bottom:auto;transform:translate(-50%,-50%);font-size:8px;color:#6f727b}
.fe-btext{position:absolute;transform:translateX(-50%);font-size:8px;letter-spacing:.08em;color:#6f727b;pointer-events:none;white-space:nowrap}
.fe-numbers{margin-top:6px}
.fe-numgrid{display:grid;grid-template-columns:minmax(0,1fr) 44px 44px 64px;gap:3px 8px;align-items:center}
.fe-numgrid .fe-sname{width:auto}
.fe-numin{width:58px;background:#26282d;border:1px solid #444;border-radius:4px;color:#e8c547;padding:1px 4px}
.fe-search{flex:1;min-width:80px;background:#26282d;border:1px solid #444;border-radius:5px;color:#ddd;padding:3px 6px}
.fe-lgroup{font-size:10px;letter-spacing:.06em;text-transform:uppercase;color:#7d8290;margin:8px 0 2px}
.fe-listinner[data-empty]::after{content:attr(data-empty);color:#8a8d96;display:block;padding:10px 0}
`;
  document.head.append(s);
}

// Track tab (stage 4): follow the head with the pose points from DWPose /
// OpenPose / SDPose / ViTPose.
//
//   Anchors  - frames where you lined the face up by hand. The tracking keeps
//              the model exactly there and follows the head's *change* from
//              them everywhere else (several anchors: bent through each).
//   Tracking - a layer made by Track: one pose per tracked frame.
//   Fixes    - an additive layer above it for touch-ups; re-tracking keeps it.
//
// The maths lives in tracker.js; this file is the UI and the glue to the
// viewer (camera, layers, overlay, undo, saving).

import { THREE } from "./lib/facerig_three.js";
import * as TR from "./tracker.js";
import { Layer, TrackAnim, poseFrom, poseToArrays } from "./layers.js";
import * as CV from "./curves.js";

const TRACK_COLOR = "#3de0ff";
const FIX_COLOR = "#ff7a59";
const Q_FLIP = new THREE.Quaternion(1, 0, 0, 0); // 180° about x: three.js camera <-> camera maths (y down, z forward)
const BAD = new Set([TR.QUALITY.BAD, TR.QUALITY.MISSING]);
const r6 = (n) => +(+n).toFixed(6);

/** A person made from the points you marked on a frame (Mark face): face + ear dots, and the marks themselves. */
function markedPerson(m) {
  const face = new Array(68 * 3).fill(0), body = new Array(18 * 3).fill(0);
  TR.MAP_POINTS.forEach((d, k) => {
    const p = m[k];
    if (!p) return;
    const arr = d.i !== undefined ? face : body, j = d.i !== undefined ? d.i : d.ear;
    arr[3 * j] = p[0]; arr[3 * j + 1] = p[1]; arr[3 * j + 2] = 1;
  });
  if (m[4]) { body[0] = m[4][0]; body[1] = m[4][1]; body[2] = 1; } // nose
  return { face, body, manual: m, look: null };
}

/** The panel of the 10 points (Map face on the model, Mark face on a frame). */
export function renderPointPanel(p, S, o) {
  const spots = [[0.24, 0.43], [0.43, 0.43], [0.57, 0.43], [0.76, 0.43], [0.5, 0.63], [0.37, 0.73], [0.63, 0.73], [0.5, 0.97], [0.07, 0.5], [0.93, 0.5]];
  const st = (k) => (k === S.at ? "now" : S.pts[k] ? "done" : S.skip.has(k) ? "skip" : "todo");
  const col = { now: "#ff2d78", done: "#3de0ff", skip: "#55575f", todo: "#8a8c95" };
  const dots = spots.map(([x, y], k) => `<circle cx="${x * 120}" cy="${y * 142}" r="${st(k) === "now" ? 9 : 7.5}" fill="${col[st(k)]}" stroke="#141418" stroke-width="1.5"/><text x="${x * 120}" y="${y * 142 + 3.6}" text-anchor="middle" font-size="${k < 9 ? 10 : 8}" font-weight="700" fill="#101014">${k + 1}</text>`).join("");
  const face = `<svg viewBox="-4 -4 128 152" width="118" height="140"><ellipse cx="60" cy="70" rx="46" ry="69" fill="none" stroke="#c8c8d2" stroke-width="2"/><ellipse cx="8" cy="71" rx="6" ry="14" fill="none" stroke="#c8c8d2" stroke-width="2"/><ellipse cx="112" cy="71" rx="6" ry="14" fill="none" stroke="#c8c8d2" stroke-width="2"/><path d="M60 64 L55 88 L64 89" fill="none" stroke="#c8c8d2" stroke-width="2"/><path d="M44 102 Q60 110 76 102" fill="none" stroke="#c8c8d2" stroke-width="2"/>${dots}</svg>`;
  const rows = TR.MAP_POINTS.map((m, k) => {
    const s2 = st(k);
    const mark = s2 === "done" ? "✓" : s2 === "now" ? "▶" : s2 === "skip" ? "–" : "";
    return `<button type="button" class="fr3d-maprow fr3d-map-${s2}" data-k="${k}"><span class="fr3d-mapmark">${mark}</span><b>${k + 1}</b> ${m.label}${m.optional ? "<i>optional</i>" : ""}</button>`;
  }).join("");
  const btns = o.rows.map((row) => `<div class="fr3d-mapbtns">${row.map(([a, label, primary, disabled]) => `<button type="button" class="fr3d-btn${primary ? " fr3d-primary" : ""}" data-a="${a}"${disabled ? " disabled" : ""}>${label}</button>`).join("")}</div>`).join("");
  p.innerHTML = `<div class="fr3d-maphead"><b>${o.title}</b><span>${o.sub}</span></div>
    <div class="fr3d-maptop">${face}<div class="fr3d-mapnote">${o.note}</div></div>
    <div class="fr3d-maprows">${rows}</div>${btns}`;
  p.querySelectorAll("[data-k]").forEach((b) => (b.onclick = () => o.goto(Number(b.dataset.k))));
  p.querySelectorAll("[data-a]").forEach((b) => (b.onclick = o.actions[b.dataset.a]));
}

/** Frames of a "move with" stretch where the other head was really found (the rest is guessed). */
function carriedFrames(c) {
  const out = [];
  if (!c.raw?.rows) return out;
  for (let f = c.from; f <= c.to; f++) if (c.raw.rows[f - c.raw.start]?.ok) out.push(f);
  return out;
}

export class TrackController {
  constructor(viewer) {
    this.v = viewer;
    this.anchors = []; // {frame, pose: {position[], quaternion[], scale}} - what the Tracking layer holds there
    this.curveEdits = {}; // graph editor: {turn|bow|tilt|x|y|z: {frame: offset}} on top of the tracked head
    this.picks = []; // {frame, x, y}: "follow this person from here"
    this.hiddenRanges = []; // [[first, last]]: frames you marked hidden (no head is used there)
    this.hideStart = null;
    this.carries = []; // {from, to, frame, x, y, raw}: hidden stretches where her head moves with another head
    this.turnWith = 0.5; // how much of that head's turning she follows
    this.range = null; // {start, end} or null = whole clip
    this.turn = 2.5;
    this.move = 3;
    this.depth = 6; // Depth smooth (closer / further)
    this.keepDepth = false; // Keep distance
    this.learn = true;
    this.lookCheck = true; // compare the colours around each head with your person's
    this.faceSource = "best"; // "best" (all sources, at Run) | "pose" (pose node input) | "builtin" (MediaPipe, at Run)
    this.fit = null; // the face map: {points: 10 slots [x,y,z] in model space (null = skipped), stretch, shape}
    this.fitCheck = false;
    this.raw = null; // tracker.trackRaw() result
    this.shape = null; // face used for the track (learned / fitted / average)
    this.learned = false;
    this.camKey = null;
    this.poseId = null;
    this.trackId = null; // ids of the Tracking / Fixes layers
    this.fixesId = null;
    this.mode = null; // "pick" | "map" | "vmark" | "carry"
    this.marks = new Map(); // frame -> 10 slots [x, y] (0..1 of the video) you marked on her face, null = not marked
    this._quality = [];
    this.attached = null; // per tracked frame: attach() output (for the fit check)
    this.buildUI();
  }

  // ---------------------------------------------------------------- UI ----
  buildUI() {
    const el = (tag, cls, text) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text) e.textContent = text;
      return e;
    };
    const btn = (label, title, fn) => {
      const b = el("button", "fr3d-btn", label);
      b.type = "button";
      b.title = title;
      b.onclick = fn;
      return b;
    };
    const group = (...c) => { const g = el("div", "fr3d-group"); g.append(...c); return g; };

    this.markBtn = btn("Mark face", "Mark her face on this frame (same 10 points as Map face): where the pose node got it wrong, or her face is half hidden. Tracking then uses your points here", () => (this.mode === "vmark" ? this.setMode(null) : this.openMarks()));
    this.autoBtn = btn("✦ Auto line-up", "Put the model on her head on this frame: place, size and angle (from her face dots, or her tracked head). Check it, nudge if needed, then ⦿ Set anchor", () => this.autoLineUp());
    this.anchorBtn = btn("⦿ Set anchor", "Use what you see on this frame as a lined-up frame for tracking (line the face up first). Any fix key on this frame becomes part of it.", () => this.setAnchor());
    this.unanchorBtn = btn("✕", "Remove the anchor on this frame", () => this.removeAnchor());
    this.anchorList = el("span", "fr3d-anchors");
    this.trackBtn = btn("▶ Track", "Follow the head on every frame of the range, using the pose points", () => this.track());
    this.trackBtn.classList.add("fr3d-primary");

    const num = (title, onChange) => {
      const i = el("input", "fr3d-rangein");
      i.type = "number";
      i.min = "0";
      i.step = "1";
      i.title = title;
      i.addEventListener("change", () => onChange(i.value));
      i.addEventListener("keydown", (e) => { if (e.key === "Enter") i.blur(); });
      return i;
    };
    this.fromIn = num("First frame to track", () => this.setRange());
    this.toIn = num("Last frame to track", () => this.setRange());
    this.allBtn = btn("All", "Track the whole clip", () => { this.range = null; this.syncUI(); this.hint("Range: the whole clip. Press ▶ Track"); this.v.opts.onStateChanged?.(); });

    const slider = (label, title, key, max) => {
      const wrap = el("label", "fr3d-slider");
      wrap.title = title;
      const r = el("input");
      r.type = "range";
      r.min = "0";
      r.max = String(max);
      r.step = "0.5";
      const val = el("span", "fr3d-sliderval");
      let pushed = false;
      r.addEventListener("input", () => {
        if (!pushed && this.raw) { this.v.pushUndo(); pushed = true; }
        this[key] = Number(r.value);
        val.textContent = r.value;
        this.scheduleApply();
      });
      r.addEventListener("change", () => { pushed = false; this.v.opts.onStateChanged?.(); });
      wrap.append(el("span", "fr3d-numlabel", label), r, val);
      return { wrap, r, val };
    };
    this.turnCtl = slider("Turn smooth", "Smooths the head's turning. Raise it if the face shakes; lower it if it lags on fast turns.", "turn", 10);
    this.moveCtl = slider("Move smooth", "Smooths the head's position on the screen.", "move", 10);
    this.depthCtl = slider("Depth smooth", "Smooths how near / far the head is (its size). Raise it if the model swells and shrinks, e.g. when she opens her mouth.", "depth", 20);
    this.keepBtn = btn("Keep distance", "Keep the head at one distance (her usual one in this shot): only its place and turn follow the video. For shots where she doesn't really come closer or go further.", () => { this.keepDepth = !this.keepDepth; this.syncUI(); this.scheduleApply(); this.v.opts.onStateChanged?.(); });

    this.learnBtn = btn("Learn face", "Learn this person's face shape from the video (more accurate when the head turns). On by default.", () => { this.learn = !this.learn; this.syncUI(); this.hint(`Learn face ${this.learn ? "on" : "off"}. Press ▶ Track`); });
    this.lookBtn = btn("Look check", "When a head is picked up anew (after being hidden, or a different head), it must look like your person: hair, skin, hat colours around the head. Stops the tracking jumping to someone else.", () => { this.lookCheck = !this.lookCheck; this.syncUI(); this.hint(`Look check ${this.lookCheck ? "on" : "off"}. Press ▶ Track`); this.v.opts.onStateChanged?.(); });
    this.sourceSel = el("select", "fr3d-select");
    this.sourceSel.title = "Where the face points come from.\nBest of all (recommended): at Run the node looks at every frame several ways (MediaPipe on the frame, zoomed, mirrored, turned, plus your pose input's face) and keeps the points that fit a real head and match your person.\nPose input: only the pose node's face points.\nBuilt-in: MediaPipe on whole frames only.\nBest of all and Built-in need  pip install mediapipe.";
    for (const [v, t] of [["best", "Face from: best of all (recommended)"], ["pose", "Face from: pose input"], ["builtin", "Face from: built-in (MediaPipe)"]]) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = t;
      this.sourceSel.append(o);
    }
    this.sourceSel.addEventListener("change", () => {
      this.faceSource = this.sourceSel.value;
      this.hint({ best: "Best of all: press Run (the node checks every frame several ways), then ▶ Track", builtin: "Built-in face tracker: press Run (the node finds the faces), then ▶ Track" }[this.faceSource] || "Using the pose input: press Run, then ▶ Track");
      this.v.opts.onStateChanged?.();
    });
    this.checkBtn = btn("Fit check", "Show where the tracked face points land on your model (rings) against the detected points", () => { this.fitCheck = !this.fitCheck; this.syncUI(); this.v.requestRender(); });
    this.pickBtn = btn("Pick person", "Then click a person in the 2D view: follow them from this frame on", () => this.setMode(this.mode === "pick" ? null : "pick"));
    this.fitBtn = btn("Map face", "Mark the eyes, nose, mouth, chin (and ears) on your model once, so Auto line-up and tracking know where its face is", () => (this.mode === "map" ? this.setMode(null) : this.openMap()));
    this.clearFitBtn = btn("✕", "Forget the face map (use the guess / average face again)", () => this.clearFit());
    this.hideBtn = btn("⊘ Hidden", "Mark frames where your person's head is hidden: click on the first hidden frame, then on the last one. No head is used there; anchors you set there are your guesses.", () => this.markHidden());
    this.hiddenList = el("span", "fr3d-anchors");
    this.carryBtn = btn("⇄ Move with", "On a grey (hidden) frame: click this, then click the head your person is leaning on / hidden behind (2D view). Over that hidden stretch her head moves with that head.", () => this.setMode(this.mode === "carry" ? null : "carry"));
    this.carryList = el("span", "fr3d-anchors");
    this.turnWithCtl = (() => {
      const wrap = el("label", "fr3d-slider");
      wrap.title = "How much of the other head's turning your person's head follows in ⇄ Move with stretches (turns read from the back of a head are rough; 100% = they turn as one)";
      const r = el("input");
      r.type = "range"; r.min = "0"; r.max = "100"; r.step = "5";
      const val = el("span", "fr3d-sliderval");
      let pushed = false;
      r.addEventListener("input", () => {
        if (!pushed && this.raw) { this.v.pushUndo(); pushed = true; }
        this.turnWith = Number(r.value) / 100;
        val.textContent = `${r.value}%`;
        if (this.carries.length) this.scheduleApply();
      });
      r.addEventListener("change", () => { pushed = false; this.v.opts.onStateChanged?.(); });
      wrap.append(el("span", "fr3d-numlabel", "Turn with"), r, val);
      return { wrap, r, val };
    })();
    this.prevBadBtn = btn("◀ Check", "Previous frame to check (red or no face found)", () => this.jumpBad(-1));
    this.nextBadBtn = btn("Check ▶", "Next frame to check (red or no face found)", () => this.jumpBad(1));
    this.summary = el("span", "fr3d-hint");

    this.controls = [
      group(this.autoBtn, this.markBtn, this.anchorBtn, this.unanchorBtn, this.anchorList),
      group(this.trackBtn, el("span", "fr3d-numlabel", "Frames"), this.fromIn, el("span", "fr3d-numlabel", "–"), this.toIn, this.allBtn),
      group(this.turnCtl.wrap, this.moveCtl.wrap, this.depthCtl.wrap, this.keepBtn),
      group(this.sourceSel, this.lookBtn, this.learnBtn),
      group(this.fitBtn, this.clearFitBtn, this.pickBtn, this.checkBtn),
      group(this.hideBtn, this.hiddenList),
      group(this.carryBtn, this.carryList, this.turnWithCtl.wrap),
      group(this.prevBadBtn, this.nextBadBtn, this.summary),
    ];
    this.syncUI();
  }

  /** After the 3D scene exists: clicks for "Fit to my model" in the 3D view. */
  init() {
    const pane = this.v.pane3d;
    pane.addEventListener("pointerdown", (e) => {
      if (this.mode !== "map" || e.button !== 0) return;
      this.down3d = { x: e.clientX, y: e.clientY };
    }, true);
    pane.addEventListener("pointerup", (e) => {
      const d = this.down3d;
      this.down3d = null;
      if (this.mode !== "map" || !d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return; // a drag = orbit
      this.mapClick(e);
    }, true);
  }

  syncUI() {
    const n = Math.max(1, this.v.frameCount);
    const r = this.rangeNow();
    if (document.activeElement !== this.fromIn) this.fromIn.value = String(r.start);
    if (document.activeElement !== this.toIn) this.toIn.value = String(r.end);
    this.fromIn.max = this.toIn.max = String(n - 1);
    this.allBtn.classList.toggle("fr3d-on", !this.range);
    this.keepBtn.classList.toggle("fr3d-on", this.keepDepth);
    for (const [c, key] of [[this.turnCtl, "turn"], [this.moveCtl, "move"], [this.depthCtl, "depth"]]) {
      c.r.value = String(this[key]);
      c.val.textContent = String(this[key]);
    }
    this.learnBtn.classList.toggle("fr3d-on", this.learn);
    this.lookBtn.classList.toggle("fr3d-on", this.lookCheck);
    if (this.sourceSel.value !== this.faceSource) this.sourceSel.value = this.faceSource;
    this.checkBtn.classList.toggle("fr3d-on", this.fitCheck);
    this.pickBtn.classList.toggle("fr3d-on", this.mode === "pick");
    this.fitBtn.classList.toggle("fr3d-on", this.mode === "map" || !!this.fit);
    const W = (t) => this.v.ux?.plain(t) ?? t; // Beginner: plainer words
    this.fitBtn.textContent = W(this.mode === "map" ? "Mapping…" : this.fit ? "Map face ✓" : "Map face");
    this.clearFitBtn.disabled = !this.fit;
    if (this.v.mapFaceBtn) {
      this.v.mapFaceBtn.classList.toggle("fr3d-on", this.mode === "map" || !!this.fit);
      this.v.mapFaceBtn.textContent = W(this.fit ? "Map face ✓" : "Map face");
    }
    const here = this.anchors.some((a) => a.frame === this.v.frame);
    this.unanchorBtn.disabled = !here;
    this.anchorBtn.classList.toggle("fr3d-on", here);
    const hasPose = !!this.v.videoLayer?.pose?.frames?.length;
    this.trackBtn.disabled = !hasPose || !this.v.modelRoot;
    this.trackBtn.title = hasPose
      ? "Follow the head on every frame of the range, using the pose points"
      : "Connect a pose node (DWPose / OpenPose / SDPose → pose_keypoints, or ViTPose → pose_data) and press Run first";
    this.anchorList.innerHTML = "";
    if (!this.anchors.length) this.anchorList.append(Object.assign(document.createElement("span"), { className: "fr3d-hint", textContent: "no anchors yet" }));
    for (const a of this.anchors) {
      const c = document.createElement("button");
      c.type = "button";
      c.className = `fr3d-chip${a.frame === this.v.frame ? " fr3d-on" : ""}`;
      c.textContent = String(a.frame);
      c.title = `Go to anchor frame ${a.frame}`;
      c.onclick = () => this.v.setFrame(a.frame);
      this.anchorList.append(c);
    }
    this.hideBtn.classList.toggle("fr3d-on", this.hideStart !== null);
    this.hideBtn.textContent = this.hideStart !== null ? `⊘ …to here (from ${this.hideStart})` : "⊘ Hidden";
    this.hiddenList.innerHTML = "";
    for (const [a, b] of this.hiddenRanges) {
      const c = document.createElement("button");
      c.type = "button";
      c.className = "fr3d-chip fr3d-chip-hidden";
      c.textContent = `${a}–${b} ✕`;
      c.title = `Frames ${a}–${b} are marked hidden. Click to un-mark them.`;
      c.onclick = () => this.unmarkHidden(a, b);
      this.hiddenList.append(c);
    }
    this.carryBtn.classList.toggle("fr3d-on", this.mode === "carry");
    this.carryList.innerHTML = "";
    for (const c of this.carries) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "fr3d-chip fr3d-chip-carry";
      b.textContent = `${c.from}–${c.to} ⇄ ✕`;
      b.title = `Frames ${c.from}–${c.to}: her head moves with another head. Click to remove.`;
      b.onclick = () => this.removeCarry(c);
      this.carryList.append(b);
    }
    this.turnWithCtl.wrap.style.display = this.carries.length ? "" : "none";
    this.turnWithCtl.r.value = String(Math.round(this.turnWith * 100));
    this.turnWithCtl.val.textContent = `${Math.round(this.turnWith * 100)}%`;
    this.summary.textContent = this.summaryText();
    const q = this.quality;
    this.prevBadBtn.disabled = this.nextBadBtn.disabled = !q.some((x) => BAD.has(x));
  }

  summaryText() {
    if (!this.raw) return this.v.videoLayer?.pose ? "Line up a frame, then ▶ Track" : "Needs pose data: connect a pose node and Run";
    const c = { 1: 0, 2: 0, 3: 0, 4: 0 };
    for (const r of this.raw.rows) c[TR.qualityOf(r)]++;
    const parts = [`${this.raw.start}–${this.raw.end}`, `${c[2]} good`];
    if (c[3]) parts.push(`${c[3]} so-so`);
    if (c[4]) parts.push(`${c[4]} check`);
    if (c[1]) parts.push(`${c[1]} hidden`);
    if (this.learned) parts.push("face learned");
    else if (this.keptFace === "mediapipe") parts.push("MediaPipe-calibrated face");
    const nc = this.carries.reduce((n, c) => n + c.to - c.from + 1, 0);
    if (nc) parts.push(`${nc} frames move with another head`);
    if (this.v.maskSet) {
      parts.push(this.maskMode === "head" ? "face/head mask" : "mask");
      const nb = this.v.maskSet.analyse().reduce((n, x) => n + x, 0);
      if (nb) parts.push(`${nb} broken mask frame${nb === 1 ? "" : "s"} ignored`);
    }
    if (this.stale()) parts.push("⚠ out of date: ▶ Track");
    return parts.join(" · ");
  }

  hint(text, kind = "") { this.v.setStatus(text, kind); }

  // ----------------------------------------------------------- helpers ----
  get quality() { return this.trackLayer() ? this._quality : []; }

  rangeNow() {
    const n = Math.max(1, Math.min(this.v.frameCount, this.v.videoLayer?.pose?.frames?.length || this.v.frameCount));
    const s = Math.min(Math.max(this.range?.start ?? 0, 0), n - 1);
    const e = Math.min(Math.max(this.range?.end ?? n - 1, s), n - 1);
    return { start: s, end: e };
  }

  setRange() {
    const a = Math.round(Number(this.fromIn.value));
    const b = Math.round(Number(this.toIn.value));
    if (!Number.isFinite(a) || !Number.isFinite(b)) return;
    this.range = { start: Math.min(a, b), end: Math.max(a, b) };
    this.syncUI();
    this.hint(`Range ${this.rangeNow().start}–${this.rangeNow().end}. Press ▶ Track`);
    this.v.opts.onStateChanged?.();
  }

  trackLayer() { return this.v.layers.layers.find((l) => l.isTrack && (!this.trackId || l.id === this.trackId)) || this.v.layers.layers.find((l) => l.isTrack) || null; }
  fixesLayer() { return this.v.layers.layers.find((l) => l.id === this.fixesId) || null; }
  /** Index of the Fixes layer (made if `make`), for hand edits on tracked frames. */
  fixesIndex(make = false) {
    const st = this.v.layers;
    let i = st.layers.findIndex((l) => l.id === this.fixesId);
    if (i < 0 && make) {
      const ti = st.layers.indexOf(this.trackLayer());
      const l = new Layer({ name: "Fixes", mode: "additive", color: FIX_COLOR });
      st.layers.splice(ti + 1, 0, l);
      this.fixesId = l.id;
      i = ti + 1;
      if (st.active >= i) st.active++;
    }
    return i;
  }

  camInfo() {
    const cam = this.v.cam2d;
    cam.updateMatrixWorld(true);
    const tanY = Math.tan((cam.fov * Math.PI) / 360);
    const tanX = tanY * cam.aspect;
    const key = `${tanX.toFixed(5)}|${tanY.toFixed(5)}|${cam.position.toArray().map((n) => n.toPrecision(6)).join(",")}`;
    return { cam, tanX, tanY, key };
  }

  /** The tracked data no longer matches the camera / pose data. */
  stale() {
    if (!this.raw) return false;
    return this.camKey !== this.camInfo().key || (this.poseId && this.v.video.pose && this.poseId !== this.v.video.pose);
  }

  toCV(pose, cam) {
    const p = pose.position.clone().applyMatrix4(cam.matrixWorldInverse);
    const q = Q_FLIP.clone().multiply(cam.quaternion.clone().invert()).multiply(pose.quaternion);
    return { P: [p.x, -p.y, -p.z], Q: q.toArray() };
  }
  pointToCV(w, cam) { const p = w.clone().applyMatrix4(cam.matrixWorldInverse); return [p.x, -p.y, -p.z]; }
  fromCV(P, Q, cam) {
    return {
      position: new THREE.Vector3(P[0], -P[1], -P[2]).applyMatrix4(cam.matrixWorld),
      quaternion: cam.quaternion.clone().multiply(Q_FLIP).multiply(new THREE.Quaternion().fromArray(Q)).normalize(),
    };
  }

  /** Where the model's reference point is in the world for a pose (its centre, or the fitted points' centre). */
  refWorld(pose) {
    const local = this.fit ? new THREE.Vector3().fromArray(TR.mapRef(this.fit.points).local) : new THREE.Vector3();
    local.sub(this.v.pivot).multiplyScalar(pose.scale).applyQuaternion(pose.quaternion);
    return local.add(pose.position);
  }
  /** The matching point on the face (face millimetres). */
  faceRef(shape = this.shape || TR.FACE3D) {
    return this.fit ? TR.mapRef(this.fit.points, shape).face : TR.HEAD_CENTER;
  }

  /** The pose the Tracking layer must hold on `frame` so the final pose is `shown`. */
  anchorTarget(frame, shown) {
    const st = this.v.layers;
    const ti = st.layers.indexOf(this.trackLayer());
    if (ti < 0) return poseToArrays(shown);
    const r = st.solve(ti, frame, shown, { ignoreLock: true });
    return r.value || poseToArrays(shown);
  }

  shownPose(frame) {
    return frame === this.v.frame ? poseFrom(this.v.currentPose()) : this.v.layers.evaluate(frame);
  }

  /** The head your person moves with on a frame (⇄ Move with), or -1 - its dots are drawn blue. */
  carrierAt(frame) {
    for (const c of this.carries) {
      if (frame < c.from || frame > c.to || !c.raw) continue;
      const r = c.raw.rows[frame - c.raw.start];
      return r?.ok ? r.person : -1;
    }
    return -1;
  }

  /** The person followed on a frame (for the dot colours), or -1. */
  followedAt(frame) {
    if (!this.raw || frame < this.raw.start || frame > this.raw.end) return -1;
    return this.raw.rows[frame - this.raw.start]?.person ?? -1;
  }

  // ------------------------------------------------------------ anchors ----
  // --------------------------------------------------------- face map (4.6) ----
  /** Map face: mark the eyes, nose, mouth, chin (and ears) on the model, once per model. 3D view only. */
  openMap() {
    const v = this.v;
    if (!v.modelRoot) { this.hint("Load a model first (Setup)", "error"); return; }
    if (this.mode === "map") return;
    this.setMode(null);
    this.mapPrev = {
      layout: v.layout,
      video3d: !!v.video?.video3d,
      cam: { position: v.cam3d.position.clone(), target: v.controls.target.clone(), up: v.cam3d.up.clone() },
    };
    this.mapPts = TR.toMap(this.fit?.points) || new Array(10).fill(null);
    this.mapSkip = new Set();
    this.mapHist = [];
    this.mapAt = this.mapNextSlot(0);
    const h = this.modelHead();
    this.mapSize = h?.width || v.modelRadius;
    if (v.layout !== "3d") v.setLayout("3d", false);
    if (v.video?.video3d) { v.video.video3d = false; v.syncVideoControls?.(); }
    this.mode = "map";
    for (const t of [v.transform, v.transform2]) if (t) t.enabled = false;
    v.attachGizmo?.();
    v.updatePivotMarker?.();
    v.pane3d?.classList.add("fr3d-picking");
    this.frontView();
    this.buildMapPanel();
    this.mapPanel.style.display = "";
    this.renderMapPanel();
    this.updateMarkers();
    this.syncUI();
    this.mapHint();
  }

  /** Leave map mode (Done has already saved; anything else = cancel). */
  leaveMap() {
    const v = this.v;
    const p = this.mapPrev;
    this.mapPrev = null;
    if (this.mapPanel) this.mapPanel.style.display = "none";
    if (p) {
      if (v.layout !== p.layout) v.setLayout(p.layout, false);
      if (p.video3d && v.video) { v.video.video3d = true; v.syncVideoControls?.(); }
      v.cam3d.position.copy(p.cam.position);
      v.cam3d.up.copy(p.cam.up);
      v.controls.target.copy(p.cam.target);
      v.controls.update?.();
    }
    this.mapPts = null;
    this.mode = null;
    v.attachGizmo?.();
    v.updatePivotMarker?.();
    this.updateMarkers();
    v.requestRender();
  }

  /** Look at the model's face, front-on (from the map if there is one, else +Z). */
  frontView() {
    const v = this.v;
    v.scene.updateMatrixWorld(true);
    let centre, front;
    const pts = TR.toMap(this.fit?.points);
    const h = this.modelHead();
    if (pts && TR.mapUsable(pts)) {
      const f = TR.faceOnModel(pts, this.fit.shape);
      centre = TR.mapRef(pts).local;
      front = TR.qrot(f.q, [0, 0, -1]); // the face looks along -z of the face (z points into the head)
    } else {
      centre = h ? [h.center[0], h.center[1] - 0.05 * h.width, h.center[2]] : [0, 0, 0];
      front = [0, 0, 1];
    }
    const c = v.offset.localToWorld(new THREE.Vector3(...centre));
    const dir = new THREE.Vector3(...front).applyQuaternion(v.rig.quaternion).normalize();
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(v.rig.quaternion);
    const d = (h?.width || v.modelRadius) * v.rig.scale.x * 2.4;
    v.cam3d.up.copy(Math.abs(up.dot(dir)) > 0.95 ? new THREE.Vector3(0, 1, 0) : up);
    v.controls.target.copy(c);
    v.cam3d.position.copy(c).addScaledVector(dir, d);
    v.cam3d.near = Math.max(d / 1000, 1e-4);
    v.cam3d.far = d * 100;
    v.cam3d.updateProjectionMatrix();
    v.cam3d.lookAt(c);
    v.controls.update?.();
    v.requestRender();
  }

  mapNextSlot(from) {
    for (let i = 0; i < 10; i++) {
      const k = (from + i) % 10;
      if (!this.mapPts[k] && !this.mapSkip.has(k)) return k;
    }
    return -1;
  }

  mapHint() {
    const k = this.mapAt;
    if (k < 0) this.hint("All marked. Press Done (or click a point in the list to redo it)");
    else this.hint(`Face map ${k + 1}/10: click the ${TR.MAP_POINTS[k].name} in the 3D view. Drag to turn the model · Esc cancels`);
  }

  mapClick(e) {
    const v = this.v;
    if (this.mapPanel?.contains(e.target) || this.mapAt < 0) return;
    const rect = v.pane3d.getBoundingClientRect();
    const hit = this.rayModel((e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height, v.cam3d);
    if (!hit) { this.hint("Missed the model: click right on its surface", "error"); return; }
    this.mapSet([[this.mapAt, hit]]);
  }

  /** Point on the model's surface under a screen point (0..1 of the view), in model space. */
  rayModel(x, y, camera) {
    const v = this.v;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(x * 2 - 1, -(y * 2 - 1)), camera);
    ray.layers.enableAll();
    const hit = ray.intersectObject(v.modelRoot, true).find((h) => h.object.visible !== false && !h.object.isSprite);
    if (!hit) return null;
    v.offset.updateMatrixWorld(true);
    return v.offset.worldToLocal(hit.point.clone()).toArray().map(r6);
  }

  /** Set map points ([slot, point] pairs) as one undo step. */
  mapSet(pairs) {
    this.mapHist.push(pairs.map(([k]) => [k, this.mapPts[k], this.mapSkip.has(k)]));
    let last = this.mapAt;
    for (const [k, p] of pairs) { this.mapPts[k] = p; this.mapSkip.delete(k); last = k; }
    this.mapAt = this.mapNextSlot(last + 1);
    this.afterMapChange();
  }

  mapSkipNow() {
    if (this.mapAt < 0) return;
    const k = this.mapAt;
    this.mapHist.push([[k, this.mapPts[k], this.mapSkip.has(k)]]);
    this.mapPts[k] = null;
    this.mapSkip.add(k);
    this.mapAt = this.mapNextSlot(k + 1);
    this.afterMapChange();
  }

  mapUndo() {
    const step = this.mapHist.pop();
    if (!step) return;
    for (const [k, p, skipped] of step) { this.mapPts[k] = p; if (skipped) this.mapSkip.add(k); else this.mapSkip.delete(k); this.mapAt = k; }
    this.afterMapChange();
  }

  mapGoTo(k) {
    this.mapAt = k;
    this.mapSkip.delete(k);
    this.afterMapChange();
  }

  afterMapChange() {
    this.renderMapPanel();
    this.updateMarkers();
    this.mapHint();
  }

  mapDone() {
    const v = this.v;
    const pts = this.mapPts;
    if (!TR.mapUsable(pts)) {
      this.hint("Mark at least 5 of the face points (1–8) first: eyes, nose, mouth, chin", "error");
      return;
    }
    const fit = TR.fitShape(pts);
    if (fit.mirrored) {
      this.hint("Left and right look swapped: the model's RIGHT eye / mouth corner is on YOUR left when it faces you. Click those again", "error");
      return;
    }
    v.pushUndo();
    this.fit = { points: pts.map((p) => (p ? p.map(r6) : null)), stretch: fit.stretch, shape: fit.shape, model: v.modelName };
    this.saveMap(this.fit.points);
    this.setMode(null);
    const n = pts.filter(Boolean).length;
    const ears = pts[8] && pts[9] ? " incl. both ears" : pts[8] || pts[9] ? " incl. one ear" : "";
    const odd = this.oddMapPoints(this.fit);
    // impossible as a face (e.g. the nose above the eyes): saved as you asked, but not loaded next time (see onModelLoaded)
    const bad = TR.mapProblem(pts);
    if (bad && !odd.includes(4) && /nose/.test(bad)) odd.push(4);
    if (bad && !odd.includes(7) && /chin/.test(bad)) odd.push(7);
    const warn = odd.length ? `Face map saved (${n} points), but ${odd.map((k) => `${k + 1} (${TR.MAP_POINTS[k].label})`).join(", ")} look${odd.length === 1 ? "s" : ""} out of place for a face: Map face again and check ${odd.length === 1 ? "it" : "them"}` : null;
    if (warn) this.hint(warn, "warn");
    else this.hint(`Face map saved: ${n} points${ears}. Auto line-up and tracking now use it${this.raw ? " · tracking again…" : ""}`);
    if (this.raw) this.track({ undo: false }).then(() => { if (warn) this.hint(warn, "warn"); });
    v.opts.onStateChanged?.();
  }

  /** Map points far from where a face (stretched to your model) would have them: probably clicked wrong. */
  oddMapPoints(fit) {
    const pts = fit?.points;
    if (!pts) return [];
    const f = TR.faceOnModel(pts, fit.shape);
    const eye = pts[0] && pts[3] ? Math.hypot(...pts[0].map((x, i) => x - pts[3][i])) : f.sigma * 90;
    const odd = [];
    pts.forEach((p, k) => {
      if (!p) return;
      const g = TR.qrot(f.q, TR.mapTarget(k, fit.shape)).map((x, i) => f.origin[i] + f.sigma * x);
      if (Math.hypot(...p.map((x, i) => x - g[i])) > (k >= 8 ? 0.45 : 0.25) * eye) odd.push(k);
    });
    return odd;
  }

  /** Remember the map for this model file (next time it's already mapped). */
  async saveMap(points) {
    const name = this.v.modelName;
    if (!name) return;
    try {
      await fetch(this.v.opts.apiURL("/facerig3d/facemap"), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: name, points: points || new Array(10).fill(null) }),
      });
    } catch { /* not saved: still in the node */ }
  }

  /** A model was loaded: drop a map made for another model, pick up a saved one for this model. */
  async onModelLoaded(name) {
    this._head = null;
    if (this.mode === "map") this.setMode(null);
    if (this.fit?.model && this.fit.model !== name) { this.fit = null; this.syncUI(); }
    if (this.fit) return;
    try {
      const res = await fetch(this.v.opts.apiURL(`/facerig3d/facemap/${encodeURIComponent(name)}`));
      const j = await res.json();
      if (this.v.modelName !== name || this.fit || !TR.mapUsable(j.points)) return;
      const bad = TR.mapProblem(j.points);
      if (bad) { this.hint(`${name}: its saved face map was skipped (${bad}). Make it again with Face map`, "error"); return; }
      const pts = TR.toMap(j.points);
      const f = TR.fitShape(pts);
      this.fit = { points: pts, stretch: f.stretch, shape: f.shape, model: name };
      this.syncUI();
      this.v.updateSteps?.();
      this.hint(`${name}: its face map is loaded (mapped before)`);
    } catch { /* no saved map */ }
  }

  /** "Find it for me": show the model's face to the built-in face finder, then put the points on the model. */
  async mapFind() {
    const v = this.v;
    if (this.mode !== "map" || this.mapBusy) return;
    this.mapBusy = true;
    this.renderMapPanel();
    this.hint("Looking for the face on your model…");
    try {
      const S = 640;
      const cam = v.cam3d.clone();
      cam.aspect = 1;
      cam.updateProjectionMatrix();
      // only the model, front-on, plain background
      const hidden = [];
      for (const o of v.scene.children) if (o !== v.rig && !o.isLight && o.visible) { hidden.push(o); o.visible = false; }
      const markersWere = this.markers?.visible;
      if (this.markers) this.markers.visible = false;
      const r = v.renderer;
      const rt = new THREE.WebGLRenderTarget(S, S);
      const oldClear = r.getClearColor(new THREE.Color()), oldAlpha = r.getClearAlpha();
      r.setRenderTarget(rt);
      r.setClearColor(0x25262b, 1);
      r.clear();
      r.render(v.scene, cam);
      const buf = new Uint8Array(S * S * 4);
      r.readRenderTargetPixels(rt, 0, 0, S, S, buf);
      r.setRenderTarget(null);
      r.setClearColor(oldClear, oldAlpha);
      rt.dispose();
      for (const o of hidden) o.visible = true;
      if (this.markers) this.markers.visible = markersWere;
      const c = document.createElement("canvas");
      c.width = c.height = S;
      const g = c.getContext("2d");
      const img = g.createImageData(S, S);
      for (let y = 0; y < S; y++) img.data.set(buf.subarray((S - 1 - y) * S * 4, (S - y) * S * 4), y * S * 4); // flip
      g.putImageData(img, 0, 0);
      this.lastMapImage = c.toDataURL("image/png");
      const res = await fetch(v.opts.apiURL("/facerig3d/mapface"), {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ image: this.lastMapImage }),
      });
      const j = await res.json();
      if (j.error) { this.hint(j.unavailable ? `Find it for me needs MediaPipe (pip install mediapipe in ComfyUI's Python, then restart). Or click the points by hand` : j.error, "error"); return; }
      if (!j.points) { this.hint("No face found on the model from this side: turn it to face you (or click the points by hand)", "error"); return; }
      const pairs = [];
      TR.MAP_POINTS.forEach((m, k) => {
        if (m.i === undefined) return; // ears: by hand
        const [x, y] = j.points[m.i];
        const p = this.rayModel(x, y, cam);
        if (p) pairs.push([k, p]);
      });
      if (!pairs.length) { this.hint("Found a face but couldn't put the points on the model: click them by hand", "error"); return; }
      this.mapSet(pairs);
      const missing = 8 - pairs.length;
      this.hint(`Placed ${pairs.length} of 8 face points${missing ? ` (${missing} missed: click them)` : ""}. Check them (click one in the list to redo it), then the ears (optional) and Done`);
    } catch (err) {
      this.hint(`Find it for me failed: ${err?.message || err}`, "error");
    } finally {
      this.mapBusy = false;
      this.renderMapPanel();
      v.requestRender();
    }
  }

  buildMapPanel() {
    if (this.mapPanel) { if (this.mapPanel.parentNode !== this.v.pane3d) this.v.pane3d.append(this.mapPanel); return; }
    const p = document.createElement("div");
    p.className = "fr3d-mappanel";
    for (const t of ["pointerdown", "mousedown", "wheel", "contextmenu"]) p.addEventListener(t, (e) => e.stopPropagation());
    this.mapPanel = p;
    this.v.pane3d.append(p);
  }

  renderMapPanel() {
    const p = this.mapPanel;
    if (!p || !this.mapPts) return;
    const S = { pts: this.mapPts, at: this.mapAt, skip: this.mapSkip, hist: this.mapHist };
    const n = this.mapPts.filter(Boolean).length;
    renderPointPanel(p, S, {
      title: "Map the face", sub: "once per model · saved with it",
      note: "Click each point on the model, in order. <b>Right</b> = the model's right (on your left).<br><br>Drag to turn the model; turn it sideways for the ears.",
      rows: [
        [["find", this.mapBusy ? "Looking…" : "Find it for me", true, this.mapBusy], ["undo", "Undo", false, !this.mapHist.length], ["skip", "Skip", false, this.mapAt < 0], ["front", "Front view"]],
        [["done", `Done (${n}/10)`, true, !TR.mapUsable(this.mapPts)], ["cancel", "Cancel"]],
      ],
      actions: { find: () => this.mapFind(), undo: () => this.mapUndo(), skip: () => this.mapSkipNow(), front: () => this.frontView(), done: () => this.mapDone(), cancel: () => { this.setMode(null); this.hint("Face map: cancelled (nothing changed)"); } },
      goto: (k) => this.mapGoTo(k),
    });
  }

  // ------------------------------------------------- mark face on a frame (4.7) ----
  /** The pose frames as tracking sees them: on frames you marked, your points are her face (and the only head). */
  framesWithMarks(frames) {
    if (!this.marks.size) return frames;
    const out = frames.slice();
    for (const [f, m] of this.marks) {
      if (f < 0 || f >= out.length || m.filter(Boolean).length < 3) continue;
      out[f] = [markedPerson(m)];
    }
    return out;
  }

  openMarks() {
    const v = this.v;
    if (!v.videoLayer?.pose && !v.frames?.meta) { this.hint("Add the video first (connect frames / pose and press Run)", "error"); return; }
    if (this.mode === "vmark") return;
    this.setMode(null);
    this.vmPrev = { layout: v.layout };
    if (v.layout !== "2d") v.setLayout("2d", false); // the frame alone, the panel beside it
    this.vmChanged = false;
    this.mode = "vmark";
    for (const t of [v.transform, v.transform2]) if (t) t.enabled = false;
    v.pane2d?.classList.add("fr3d-picking");
    this.loadMarks(v.frame);
    this.buildMarkPanel();
    this.markPanel.style.display = "";
    this.renderMarkPanel();
    this.syncUI();
    this.markHint();
    v.requestRender();
  }

  loadMarks(f) {
    const m = this.marks.get(f);
    this.vm = { frame: f, pts: m ? m.map((p) => (p ? p.slice() : null)) : new Array(10).fill(null), skip: new Set(), hist: [], at: 0 };
    this.vm.at = this.vmNext(0);
  }

  /** Keep what's marked on the current frame (3+ points), or drop it (fewer). */
  commitMarks() {
    const S = this.vm;
    if (!S) return;
    const n = S.pts.filter(Boolean).length;
    const before = JSON.stringify(this.marks.get(S.frame) || null);
    if (n >= 3) this.marks.set(S.frame, S.pts.map((p) => (p ? p.map(r6) : null)));
    else this.marks.delete(S.frame);
    if (JSON.stringify(this.marks.get(S.frame) || null) !== before) this.vmChanged = true;
  }

  leaveMarks() {
    const v = this.v;
    if (this.markPanel) this.markPanel.style.display = "none";
    if (this.vmPrev && v.layout !== this.vmPrev.layout) v.setLayout(this.vmPrev.layout, false);
    this.vmPrev = null;
    this.vm = null;
    this.mode = null;
    v.pane2d?.classList.remove("fr3d-picking");
    v.requestRender();
  }

  /** Done: keep this frame's points, leave, and track again so they count. */
  marksDone() {
    const S = this.vm;
    if (S && S.pts.filter(Boolean).length && S.pts.filter(Boolean).length < 3) { this.hint("Mark at least 3 points you can see (or Clear frame)", "error"); return; }
    this.v.pushUndo();
    this.commitMarks();
    const changed = this.vmChanged;
    const nFrames = this.marks.size;
    this.setMode(null);
    this.syncUI();
    this.v.opts.onStateChanged?.();
    if (changed && this.raw) { this.hint("Face marks saved · tracking again…"); this.track({ undo: false }); }
    else this.hint(`Face marks: ${nFrames} frame${nFrames === 1 ? "" : "s"} marked${changed && !this.raw ? ". Press ▶ Track to use them" : ""}`);
    this.v.afterKeysChanged?.();
  }

  marksCancel() {
    const changed = this.vmChanged; // earlier frames you marked in this session stay
    this.setMode(null);
    if (changed && this.raw) this.track({ undo: false });
    else this.hint("Mark face: cancelled (this frame unchanged)");
  }

  /** The frame changed while marking: keep this frame's points, load the new frame's. */
  onFrameChanged(f) {
    if (this.mode !== "vmark" || !this.vm || this.vm.frame === f) return;
    this.commitMarks();
    this.loadMarks(f);
    this.renderMarkPanel();
    this.markHint();
  }

  vmNext(from) {
    const S = this.vm;
    for (let i = 0; i < 10; i++) {
      const k = (from + i) % 10;
      if (!S.pts[k] && !S.skip.has(k)) return k;
    }
    return -1;
  }

  markHint() {
    const S = this.vm;
    if (!S) return;
    const n = S.pts.filter(Boolean).length;
    if (S.at < 0) this.hint(`Frame ${S.frame}: ${n} points marked. Press Done, or go to another frame to mark it too`);
    else this.hint(`Frame ${S.frame} · ${S.at + 1}/10: click the ${TR.MAP_POINTS[S.at].name.replace("the model's", "her").replace("turn the model to see it", "if you can see it")} in the 2D view. Skip what you can't see · drag a point to move it · Esc cancels`);
  }

  /** Pointer down in the 2D view while marking: grab a point to drag it, or place the next one. */
  markPointer(e) {
    const v = this.v;
    if (e.button !== 0 || !this.vm) return true;
    if (this.markPanel?.contains(e.target)) return false;
    e.preventDefault();
    const rect = v.frameBox.getBoundingClientRect();
    const at = (ev) => [Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width)), Math.min(1, Math.max(0, (ev.clientY - rect.top) / rect.height))];
    const S = this.vm;
    const [x, y] = at(e);
    // near an existing point: drag it
    let grab = -1, bd = 14 / Math.max(rect.width, 1);
    S.pts.forEach((p, k) => { if (p) { const d = Math.hypot((p[0] - x) * rect.width, (p[1] - y) * rect.height) / rect.width; if (d < bd) { bd = d; grab = k; } } });
    if (grab >= 0) {
      S.hist.push([[grab, S.pts[grab].slice(), false]]);
      const move = (ev) => { S.pts[grab] = at(ev); v.requestRender(); };
      const up = () => { window.removeEventListener("pointermove", move, true); window.removeEventListener("pointerup", up, true); this.renderMarkPanel(); };
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", up, true);
      return true;
    }
    if (x <= 0 || x >= 1 || y <= 0 || y >= 1) return true; // outside the frame
    if (S.at < 0) { this.hint("All points are marked: drag one to move it, or click a row to redo it"); return true; }
    this.markSet([[S.at, [x, y]]]);
    return true;
  }

  markSet(pairs) {
    const S = this.vm;
    S.hist.push(pairs.map(([k]) => [k, S.pts[k], S.skip.has(k)]));
    let last = S.at;
    for (const [k, p] of pairs) { S.pts[k] = p; S.skip.delete(k); last = k; }
    S.at = this.vmNext(last + 1);
    this.afterMarkChange();
  }

  afterMarkChange() {
    this.renderMarkPanel();
    this.markHint();
    this.v.requestRender();
  }

  /** Start from the pose node's dots on this frame (then fix the wrong ones). */
  marksFromDots() {
    const v = this.v, S = this.vm;
    const people = v.videoLayer?.pose?.frames?.[S.frame] || [];
    let i = this.followedAt(S.frame);
    if (!(i >= 0)) {
      let best = -1;
      people.forEach((p, k) => { const n = (p.face || []).filter((_, j) => j % 3 === 2).filter((c) => c > 0.3).length; if (n > best) { best = n; i = k; } });
    }
    const p = people[i];
    if (!p) { this.hint("No pose dots on this frame: click the points by hand, or try Find it for me", "error"); return; }
    const pairs = [];
    TR.MAP_POINTS.forEach((m, k) => {
      const arr = m.i !== undefined ? p.face : p.body;
      const j = m.i !== undefined ? m.i : m.ear;
      if (arr && arr[3 * j + 2] > 0.3) pairs.push([k, [arr[3 * j], arr[3 * j + 1]]]);
    });
    if (!pairs.length) { this.hint("The pose dots here have no face points: click them by hand, or try Find it for me", "error"); return; }
    this.markSet(pairs);
    this.hint(`Took ${pairs.length} points from the pose dots. Drag any that are wrong, add the missing ones, then Done`);
  }

  /** "Find it for me" on the video frame: the built-in face finder. */
  async marksFind() {
    const v = this.v, S = this.vm;
    if (this.vmBusy) return;
    if (!v.frames?.meta) { this.hint("No video frames to look at", "error"); return; }
    this.vmBusy = true;
    this.renderMarkPanel();
    this.hint(`Looking for her face on frame ${S.frame}…`);
    try {
      const blob = await (await fetch(v.frames.url(S.frame))).blob();
      const data = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); });
      const res = await fetch(v.opts.apiURL("/facerig3d/mapface"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ image: data }) });
      const j = await res.json();
      if (j.error) { this.hint(j.unavailable ? "Find it for me needs MediaPipe (pip install mediapipe in ComfyUI's Python, then restart). Or click the points by hand" : j.error, "error"); return; }
      if (!j.points) { this.hint("No face found on this frame: click the points you can see by hand", "error"); return; }
      const pairs = [];
      TR.MAP_POINTS.forEach((m, k) => { if (m.i !== undefined) pairs.push([k, j.points[m.i]]); });
      this.markSet(pairs);
      this.hint("Placed 8 face points. Check they're on HER face (drag any that are off), add an ear if you see it, then Done");
    } catch (err) {
      this.hint(`Find it for me failed: ${err?.message || err}`, "error");
    } finally {
      this.vmBusy = false;
      this.renderMarkPanel();
    }
  }

  buildMarkPanel() {
    if (!this.markPanel) {
      const p = document.createElement("div");
      p.className = "fr3d-mappanel";
      p.style.top = "40px";
      for (const t of ["pointerdown", "mousedown", "wheel", "contextmenu"]) p.addEventListener(t, (e) => e.stopPropagation());
      this.markPanel = p;
    }
    if (this.markPanel.parentNode !== this.v.pane2d) this.v.pane2d.append(this.markPanel);
  }

  renderMarkPanel() {
    const p = this.markPanel, S = this.vm;
    if (!p || !S) return;
    const n = S.pts.filter(Boolean).length;
    const others = [...this.marks.keys()].filter((f) => f !== S.frame).sort((a, b) => a - b);
    renderPointPanel(p, S, {
      title: `Mark her face · frame ${S.frame}`,
      sub: others.length ? `also marked: ${others.slice(0, 8).join(", ")}${others.length > 8 ? "…" : ""}` : "only the points you can see",
      note: "Click each point you can see on HER face, in order; <b>Skip</b> the hidden ones. Right = her right (on your left).<br><br>Drag a point to move it. Change frame to mark another one.",
      busy: this.vmBusy,
      rows: [
        [["find", this.vmBusy ? "Looking…" : "Find it for me", true, this.vmBusy], ["dots", "Use pose dots"], ["undo", "Undo", false, !S.hist.length], ["skip", "Skip", false, S.at < 0]],
        [["done", `Done (${n})`, true, n > 0 && n < 3], ["clear", "Clear frame", false, !n], ["cancel", "Cancel"]],
      ],
      actions: {
        find: () => this.marksFind(), dots: () => this.marksFromDots(), undo: () => this.markUndo(), skip: () => this.markSkip(),
        done: () => this.marksDone(), clear: () => { S.hist.push(S.pts.map((q, k) => [k, q, S.skip.has(k)])); S.pts.fill(null); S.skip.clear(); S.at = 0; this.afterMarkChange(); },
        cancel: () => this.marksCancel(),
      },
      goto: (k) => { S.at = k; S.skip.delete(k); this.afterMarkChange(); },
    });
  }

  markUndo() {
    const S = this.vm;
    const step = S.hist.pop();
    if (!step) return;
    for (const [k, q, skipped] of step) { S.pts[k] = q; if (skipped) S.skip.add(k); else S.skip.delete(k); S.at = k; }
    this.afterMarkChange();
  }

  markSkip() {
    const S = this.vm;
    if (S.at < 0) return;
    const k = S.at;
    S.hist.push([[k, S.pts[k], S.skip.has(k)]]);
    S.pts[k] = null;
    S.skip.add(k);
    S.at = this.vmNext(k + 1);
    this.afterMarkChange();
  }

  /** Your marks on the 2D view (white dots with numbers; the next one pink). */
  drawMarks(g, rect, frame) {
    const pts = this.mode === "vmark" && this.vm?.frame === frame ? this.vm.pts : this.marks.get(frame);
    if (!pts) return;
    const live = this.mode === "vmark";
    const r = live ? 9 : 6;
    g.save();
    pts.forEach((p, k) => {
      if (!p) return;
      const x = p[0] * rect.w, y = p[1] * rect.h;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2);
      g.fillStyle = live && k === this.vm.at ? "#ff2d78" : "#ffffff"; g.fill();
      g.lineWidth = 2.5; g.strokeStyle = "#b07cff"; g.stroke();
      if (live) { g.fillStyle = "#15151a"; g.font = `bold ${k < 9 ? 11 : 9}px system-ui, sans-serif`; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(String(k + 1), x, y + 0.5); }
    });
    g.restore();
  }

  // ------------------------------------------------------ auto line-up ----
  /**
   * Where the head is on the model (model units), guessed from its shape: a bust or body is cut at the
   * neck (the narrow part between head and shoulders); a head on its own is used whole. The face is
   * taken to look along +Z (most glTF / FBX / OBJ heads); Fit to my model removes that guess.
   */
  modelHead() {
    const v = this.v;
    if (this._head?.key === v.modelRoot.uuid) return this._head;
    v.offset.updateMatrixWorld(true);
    const inv = v.offset.matrixWorld.clone().invert();
    const P = [];
    const tmp = new THREE.Vector3();
    v.modelRoot.traverse((o) => {
      const g = o.isMesh && o.geometry?.attributes?.position;
      if (!g || o.visible === false) return;
      const M = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
      const step = Math.max(1, Math.floor(g.count / 30000));
      for (let i = 0; i < g.count; i += step) { tmp.fromBufferAttribute(g, i).applyMatrix4(M); P.push([tmp.x, tmp.y, tmp.z]); }
    });
    if (P.length < 10) return null;
    let top = -Infinity, bot = Infinity;
    for (const p of P) { if (p[1] > top) top = p[1]; if (p[1] < bot) bot = p[1]; }
    const H = top - bot || 1;
    const N = 60;
    const lo = new Array(N).fill(Infinity), hi = new Array(N).fill(-Infinity);
    for (const p of P) {
      const b = Math.min(N - 1, Math.floor(((top - p[1]) / H) * N));
      if (p[0] < lo[b]) lo[b] = p[0];
      if (p[0] > hi[b]) hi[b] = p[0];
    }
    const w0 = lo.map((l, b) => (hi[b] > l ? hi[b] - l : 0));
    // outline: widest of each slice and its neighbours (low-poly models leave gaps between rings)
    const w = w0.map((_, b) => Math.max(w0[b - 1] || 0, w0[b], w0[b + 1] || 0));
    // the neck: after the widest part of the head the outline narrows, then widens a lot (shoulders)
    let neck = N, widest = 0, j = -1;
    for (let b = 0; b < N; b++) {
      if (!w[b]) continue;
      if (j < 0) {
        widest = Math.max(widest, w[b]);
        if (w[b] < 0.8 * widest && b > 2) j = b;
      } else if (w[b] < w[j]) j = b;
      else if (w[b] > 1.3 * w[j] && w[b] > 1.1 * widest) { neck = j; break; }
    }
    const neckY = neck < N ? top - ((neck + 1) / N) * H : bot;
    const head = P.filter((p) => p[1] >= neckY);
    const ext = [0, 1, 2].map((a) => [Math.min(...head.map((p) => p[a])), Math.max(...head.map((p) => p[a]))]);
    const hh = top - neckY;
    this._head = {
      key: v.modelRoot.uuid,
      center: [(ext[0][0] + ext[0][1]) / 2, top - (neck < N ? 0.58 : 0.5) * hh, (ext[2][0] + ext[2][1]) / 2],
      width: ext[0][1] - ext[0][0],
      front: 1, // assumed: the face looks along +Z (Fit to my model removes the guess)
      cut: neck < N,
    };
    return this._head;
  }

  /** The face on the model: from Fit to my model if done, else the guess above. */
  modelFace(shape = this.fit?.shape) {
    if (this.fit) return { ...TR.faceOnModel(this.fit.points, shape || this.fit.shape), how: "your face map" };
    const h = this.modelHead();
    if (!h) return null;
    const q = h.front > 0 ? [1, 0, 0, 0] : [0, 0, 1, 0]; // face (y down, z into the head) -> model (y up, face along ±z)
    const sigma = h.width / 152; // a head is about 15 cm ear to ear
    const hc = TR.qrot(q, TR.HEAD_CENTER);
    return { q, sigma, origin: h.center.map((v, i) => v - sigma * hc[i]), how: h.cut ? "the head above the model's neck" : "the whole model as the head" };
  }

  /** The pose dots of the person followed (or the biggest face) on a frame, as the 10 map slots. */
  dotsAsMarks(f) {
    const people = this.v.videoLayer?.pose?.frames?.[f] || [];
    let i = this.followedAt(f);
    if (!(i >= 0)) {
      let best = -1;
      people.forEach((p, k) => { const n = (p.face || []).filter((_, j) => j % 3 === 2 && p.face[j] > 0.3).length; if (n > best) { best = n; i = k; } });
    }
    const p = people[i];
    if (!p) return null;
    // face points only: the pose node's "ears" are rough body points (your own ear marks are used)
    const m = TR.MAP_POINTS.map((d) => (d.i !== undefined && p.face && p.face[3 * d.i + 2] > 0.3 ? [p.face[3 * d.i], p.face[3 * d.i + 1]] : null));
    return m.filter(Boolean).length >= 3 ? m : null;
  }

  autoLineUp() {
    const v = this.v;
    if (!v.modelRoot) return false;
    const f = v.frame;
    const pose = v.videoLayer?.pose;
    if (!pose?.frames?.[f]) { this.hint("No pose data on this frame: connect a pose node and press Run", "error"); return false; }
    const cam = this.camInfo();
    const shape = this.shape || this.fit?.shape || TR.FACE3D;
    // her head here: tracked if we can, else from this frame's face dots
    let head = null, from = "";
    if (this.marks.has(f) && this.marks.get(f).filter(Boolean).length >= 3) {
      const r = TR.solveOne(markedPerson(this.marks.get(f)), cam, shape);
      if (r) { head = r; from = "your marks"; }
    }
    if (!head && this.raw && !this.stale() && f >= this.raw.start && f <= this.raw.end && this.raw.rows[f - this.raw.start]?.ok) {
      head = TR.smoothTrack(this.raw, { turn: this.turn, move: this.move, depth: this.depth, keepDepth: this.keepDepth })[f - this.raw.start];
      from = "her tracked head";
    } else if (!head) {
      const people = pose.frames[f];
      let i = this.followedAt(f);
      if (!(i >= 0)) {
        // the biggest face on the frame
        let best = -1;
        people.forEach((p, k) => {
          const o = TR.observations(p, cam, shape);
          if (o && !o.sparse && o.size > best) { best = o.size; i = k; }
        });
      }
      const r = i >= 0 ? TR.solveOne(people[i], cam, shape) : null;
      if (r && !r.sparse && r.err < 0.25) { head = r; from = "her face dots"; }
    }
    if (!head) { this.hint("No clear face on this frame: go to a frame where her face dots show (green on the strip)", "error"); return false; }
    const face = this.modelFace(shape); // the same face shape the head was solved with
    if (!face) { this.hint("Couldn't read the model's shape", "error"); return false; }
    // keep the model about as far away as it is now (a video can't tell big-and-far from small-and-near):
    // measured at the model's head centre, the same point lineUpPose places, so pressing it twice changes nothing
    const hcLocal = TR.qrot(face.q, TR.HEAD_CENTER).map((x, i) => face.origin[i] + face.sigma * x);
    v.offset.updateMatrixWorld(true);
    let depth = this.pointToCV(v.offset.localToWorld(new THREE.Vector3(...hcLocal)), cam.cam)[2];
    if (!(depth > 1e-3)) depth = cam.cam.position.length() || 5;
    const L = TR.lineUpPose(head, face, v.pivot.toArray(), depth);
    // then fine-tune: your model's own mapped points onto her points on this frame (your marks, or the face dots)
    let refined = "";
    if (this.fit) {
      const target = this.marks.get(f) || this.dotsAsMarks(f);
      const r = target && this.fitModelAt(target, { P: L.P, Q: L.Q, s: L.s }, v.pivot.toArray(), cam);
      if (r) { L.P = r.P; L.Q = r.Q; refined = this.marks.has(f) ? ", fitted to your marks" : ", fitted to her face dots"; }
    }
    const w = this.fromCV(L.P, L.Q, cam.cam);
    v.pushUndo();
    v.applyPose({ position: w.position, quaternion: w.quaternion, scale: L.s });
    v.afterEdit();
    this.hint(`Lined up on frame ${f} from ${from}, using ${face.how}${refined}. Check it, nudge if needed, then press ⦿ Set anchor`);
    return true;
  }

  /** For Auto setup: the frame where the followed (else the biggest) face is clearest and biggest, or -1. */
  bestFaceFrame() {
    const pose = this.v.videoLayer?.pose;
    if (!pose?.frames?.length || !this.v.modelRoot) return -1;
    const cam = this.camInfo();
    const shape = this.shape || this.fit?.shape || TR.FACE3D;
    let best = -1, score = 0;
    const n = pose.frames.length, step = Math.max(1, Math.floor(n / 150));
    for (let f = 0; f < n; f += step) {
      const people = pose.frames[f] || [];
      const fi = this.followedAt(f);
      people.forEach((p, k) => {
        if (fi >= 0 && k !== fi) return;
        const o = TR.observations(p, cam, shape);
        if (!o || o.sparse) return;
        const r = TR.solveOne(p, cam, shape);
        if (!r || r.sparse || !(r.err < 0.25)) return;
        const sc = o.size * (1 - Math.min(0.9, r.err * 2));
        if (sc > score) { score = sc; best = f; }
      });
    }
    return best;
  }

  setAnchor() {
    const v = this.v;
    if (!v.modelRoot) return;
    v.pushUndo();
    const f = v.frame;
    const shown = poseFrom(v.currentPose());
    // a fix keyed on this very frame becomes part of the anchor
    const fixes = this.fixesLayer();
    const hadFix = !!fixes?.anim.get(f);
    if (hadFix) fixes.anim.remove(f);
    const pose = this.anchorTarget(f, shown);
    this.anchors = this.anchors.filter((a) => a.frame !== f);
    this.anchors.push({ frame: f, pose });
    this.anchors.sort((a, b) => a.frame - b.frame);
    if (this.raw && f >= this.raw.start && f <= this.raw.end && !this.stale()) {
      this.apply();
      this.hint(`Anchor on frame ${f}: tracking now passes through it${hadFix ? " (its fix key became part of it)" : ""}`);
    } else {
      if (!v.layers.anyKeys()) v.layers.rest = shown;
      this.hint(`Anchor on frame ${f}. Press ▶ Track`);
    }
    v.afterKeysChanged();
  }

  removeAnchor(f = this.v.frame) {
    if (!this.anchors.some((a) => a.frame === f)) return;
    this.v.pushUndo();
    this.anchors = this.anchors.filter((a) => a.frame !== f);
    if (this.raw && this.anchors.some((a) => a.frame >= this.raw.start && a.frame <= this.raw.end) && !this.stale()) {
      this.apply();
      this.hint(`Anchor on frame ${f} removed`);
    } else this.hint(`Anchor on frame ${f} removed${this.raw ? " (tracking kept: set an anchor and ▶ Track to redo it)" : ""}`);
    this.v.afterKeysChanged();
  }

  // ------------------------------------------------------------ tracking ----
  async track({ undo = true } = {}) {
    const v = this.v;
    const pose = v.videoLayer?.pose;
    if (!v.modelRoot) { this.hint("Load a model first", "error"); return; }
    if (!pose?.frames?.length) { this.hint("No pose data: connect a pose node to the 3D Face Rig and press Run", "error"); return; }
    if (this.mode) this.setMode(null);
    v.stopPlay?.();
    const { start, end } = this.rangeNow();
    if (undo) v.pushUndo();
    let anchors = this.anchors.filter((a) => a.frame >= start && a.frame <= end);
    if (!anchors.length) {
      // no anchor yet: what you see now is the line-up
      const f = v.frame >= start && v.frame <= end ? v.frame : start;
      this.anchors.push({ frame: f, pose: this.anchorTarget(f, this.shownPose(f)) });
      this.anchors.sort((a, b) => a.frame - b.frame);
      anchors = this.anchors.filter((a) => a.frame >= start && a.frame <= end);
      this.autoAnchor = f;
    } else this.autoAnchor = null;
    this.hint(`Tracking frames ${start}–${end}…`);
    this.trackBtn.disabled = true;
    await new Promise((r) => setTimeout(r, 30)); // let the message show
    try {
      const cam = this.camInfo();
      // who to follow: the person under each anchor's face, plus your picks
      const seeds = this.picks.slice();
      for (const a of anchors) {
        const p = this.refWorld(poseFrom(a.pose)).project(cam.cam);
        seeds.push({ frame: a.frame, x: (p.x + 1) / 2, y: (1 - p.y) / 2 });
      }
      const base = this.fit?.shape || TR.FACE3D;
      const t0 = performance.now();
      await this.attachLooks(pose);
      const res = TR.trackAll(this.framesWithMarks(pose.frames), cam, { start, end, seeds, startAt: anchors[0].frame, shape: base, learn: this.learn, hidden: this.hiddenRanges, mask: v.maskSet || null, reframes: pose.info?.reframes || [] });
      this.raw = res.raw;
      this.shape = res.shape;
      for (const c of this.carries) c.raw = TR.carrierRaw(pose.frames, cam, c);
      this.learned = res.learned;
      this.keptFace = res.kept || null;
      this.camKey = cam.key;
      this.poseId = v.video.pose;
      const ok = this.apply();
      if (ok) {
        const ms = performance.now() - t0;
        const c = this.raw.rows.filter((r) => BAD.has(TR.qualityOf(r))).length;
        this.hint(`Tracked ${end - start + 1} frames in ${(ms / 1000).toFixed(1)}s${this.autoAnchor !== null ? ` (anchor: frame ${this.autoAnchor})` : ""}${c ? ` · ${c} to check (red / grey on the timeline)` : ""}`);
      }
    } catch (e) {
      console.error("[3D Face Rig] tracking failed", e);
      this.hint(`Tracking failed: ${e.message}`, "error");
    }
    this.trackBtn.disabled = false;
    v.afterKeysChanged();
  }

  /** Look check: fetch the colour description of every head (made by the node from the video frames). */
  async attachLooks(pose) {
    const framesId = this.v.frames?.id;
    const want = this.lookCheck && framesId && this.v.video.pose;
    if (!want) { for (const people of pose.frames) for (const p of people) p.look = null; return; }
    if (pose._looksFor === framesId) return;
    try {
      const r = await fetch(this.v.opts.apiURL(`/facerig3d/looks/${this.v.video.pose}/${framesId}`));
      if (!r.ok) throw new Error(String(r.status));
      const { looks } = await r.json();
      pose.frames.forEach((people, f) => people.forEach((p, i) => { p.look = looks?.[f]?.[i] || null; }));
      pose._looksFor = framesId;
    } catch (e) {
      console.warn("[3D Face Rig] look check unavailable", e);
    }
  }

  /** Head-mask positions for hidden frames (see tracker.maskGuides). */
  guides(cam) {
    if (!this.v.maskSet || !this.raw) { this.maskMode = null; return null; }
    const g = TR.maskGuides(this.raw, this.v.maskSet, cam);
    this.maskMode = g.mode;
    return g.guides;
  }

  carryList_() { return this.carries.filter((c) => c.raw).map((c) => ({ ...c, turnShare: this.turnWith })); }

  /** Hidden frames that move with another head: blue on the timeline. */
  markCarried() {
    for (const c of this.carries) for (const f of carriedFrames(c)) if (this._quality[f] === TR.QUALITY.MISSING) this._quality[f] = TR.QUALITY.CARRIED;
  }

  /** Smooth + attach to the anchors and write the Tracking layer. Returns false (with a message) if it can't. */
  apply() {
    const v = this.v;
    if (!this.raw) return false;
    const cam = this.camInfo();
    const anchors = this.anchors
      .filter((a) => a.frame >= this.raw.start && a.frame <= this.raw.end)
      .map((a) => {
        const p = poseFrom(a.pose);
        const c = this.toCV(p, cam.cam);
        return { frame: a.frame, P: c.P, Q: c.Q, s: p.scale, M: this.pointToCV(this.refWorld(p), cam.cam) };
      });
    if (!anchors.length) { this.hint("Set an anchor inside the tracked range", "error"); return false; }
    // anchors on hidden frames are your guesses: they steer the filled-in part only
    const opts = { turn: this.turn, move: this.move, depth: this.depth, keepDepth: this.keepDepth, cuts: this.v.videoLayer?.pose?.info?.reframe_at || [], faceRef: this.faceRef(), guides: this.guides(cam), carries: this.carryList_() };
    let att = TR.attachWithGuesses(this.raw, anchors, opts);
    if (!att) { this.hint("No face found in that range: check the pose data / person", "error"); return false; }
    // frames where you marked her face: your model's own points are fitted onto your marks there, exactly,
    // and used like anchors (the motion around bends to meet them)
    const markA = this.markAnchors(att, cam, anchors);
    if (markA.length) {
      const all = anchors.concat(markA).sort((a, b) => a.frame - b.frame);
      att = TR.attachWithGuesses(this.raw, all, opts) || att;
    }
    this.markFits = markA.length;
    this.attached = att;
    const rows = att.map((o) => {
      const w = this.fromCV(o.P, o.Q, cam.cam);
      return [...w.position.toArray(), ...w.quaternion.toArray(), o.s].map(r6);
    });
    // the layers: Tracking right above Base, Fixes above it
    const st = v.layers;
    let tl = this.trackLayer();
    if (!tl) {
      tl = new Layer({ name: "Tracking", mode: "override", color: TRACK_COLOR });
      st.layers.splice(1, 0, tl);
      if (st.active >= 1) st.active++;
    }
    this.trackId = tl.id;
    tl.anim = new TrackAnim(this.raw.start, rows);
    if (CV.hasEdits(this.curveEdits)) { tl.anim.base = rows; tl.anim.rows = CV.applyEdits(rows, this.raw.start, this.curveEdits); }
    const fi = this.fixesIndex(true);
    if (st.activeLayer.isTrack || st.active === 0) st.active = fi;
    // quality per frame of the clip
    this._quality = new Array(Math.max(v.frameCount, this.raw.end + 1)).fill(0);
    this.raw.rows.forEach((r, i) => { this._quality[this.raw.start + i] = TR.qualityOf(r); });
    this.markCarried();
    this.syncUI();
    return true;
  }

  /** The tracked head before graph-editor edits (null until tracked in this session or saved with edits). */
  get baseRows() {
    const a = this.trackLayer()?.anim;
    return a ? a.base || a.rows : null;
  }

  /** Graph editor changed curveEdits: rebuild the Tracking layer from the tracked rows + edits, show it. */
  refreshEdits() {
    const a = this.trackLayer()?.anim;
    if (!a) return;
    const base = a.base || a.rows;
    if (CV.hasEdits(this.curveEdits)) { a.base = base; a.rows = CV.applyEdits(base, a.start, this.curveEdits); }
    else { a.rows = base.map((r) => r.slice()); a.base = null; }
    this.v.afterKeysChanged();
  }

  /** Exact poses on marked frames: your model's mapped points fitted onto your marks (needs a face map). */
  markAnchors(att, cam, anchors) {
    if (!this.fit || !this.marks.size || !this.raw) return [];
    const v = this.v;
    const pivot = v.pivot.toArray();
    const out = [];
    for (const [f, m] of this.marks) {
      if (f < this.raw.start || f > this.raw.end || anchors.some((a) => a.frame === f)) continue;
      const fit = this.fitModelAt(m, att[f - this.raw.start], pivot, cam);
      if (!fit) continue;
      const w = this.fromCV(fit.P, fit.Q, cam.cam);
      const pose = { position: w.position, quaternion: w.quaternion, scale: fit.s };
      out.push({ frame: f, P: fit.P, Q: fit.Q, s: fit.s, M: this.pointToCV(this.refWorld(pose), cam.cam), fromMarks: true });
    }
    return out;
  }

  /** Your model's mapped points onto screen points m (10 slots [x, y]), keeping the size of `start` {P, Q, s}. */
  fitModelAt(m, start, pivot, cam) {
    const pts = [], uv = [];
    m.forEach((p, k) => {
      const M = this.fit?.points?.[k];
      if (!p || !M) return;
      pts.push(M.map((x, i) => start.s * (x - pivot[i])));
      uv.push(p);
    });
    if (pts.length < 3) return null;
    const r = TR.fitModelToScreen(pts, uv, cam, start.Q, start.P);
    if (!(r.err <= r.err0 + 1e-9)) return null;
    return { P: r.t, Q: r.q, s: start.s, err: r.err };
  }

  scheduleApply() {
    if (this.applyQueued) return;
    this.applyQueued = true;
    requestAnimationFrame(() => {
      this.applyQueued = false;
      if (!this.raw) return;
      if (this.stale()) { this.hint("The lens or pose data changed: press ▶ Track again", "error"); return; }
      if (this.apply()) this.v.afterKeysChanged();
    });
  }

  /** ⊘ Hidden: first click = first hidden frame, second click = last one. */
  markHidden() {
    const f = this.v.frame;
    if (this.hideStart === null) {
      this.hideStart = f;
      this.hint(`Hidden from frame ${f}: go to the last hidden frame and click ⊘ again (Esc cancels)`);
      this.syncUI();
      return;
    }
    const a = Math.min(this.hideStart, f), b = Math.max(this.hideStart, f);
    this.hideStart = null;
    this.v.pushUndo();
    // merge with ranges it touches
    let r = [a, b];
    const keep = [];
    for (const [x, y] of this.hiddenRanges) {
      if (y < r[0] - 1 || x > r[1] + 1) keep.push([x, y]);
      else r = [Math.min(x, r[0]), Math.max(y, r[1])];
    }
    this.hiddenRanges = [...keep, r].sort((p, q) => p[0] - q[0]);
    this.hint(`Frames ${r[0]}–${r[1]} marked hidden${this.raw ? ": tracking again…" : ". Press ▶ Track"}`);
    if (this.raw) this.track({ undo: false });
    else this.syncUI();
    this.v.opts.onStateChanged?.();
  }

  unmarkHidden(a, b) {
    this.v.pushUndo();
    this.hiddenRanges = this.hiddenRanges.filter(([x, y]) => !(x === a && y === b));
    this.hint(`Frames ${a}–${b} no longer marked hidden${this.raw ? ": tracking again…" : ""}`);
    if (this.raw) this.track({ undo: false });
    else this.syncUI();
  }

  /** The stretch of hidden (not tracked) frames around frame f, or null. */
  hiddenStretch(f) {
    const raw = this.raw;
    if (!raw || f < raw.start || f > raw.end || raw.rows[f - raw.start]?.ok) return null;
    let a = f, b = f;
    while (a - 1 >= raw.start && !raw.rows[a - 1 - raw.start]?.ok) a--;
    while (b + 1 <= raw.end && !raw.rows[b + 1 - raw.start]?.ok) b++;
    return [a, b];
  }

  /** ⇄ Move with: her head rides along with the head clicked at c (0..1) over this hidden stretch. */
  addCarry(c) {
    const v = this.v;
    const st = this.hiddenStretch(v.frame);
    const pose = v.videoLayer?.pose;
    this.setMode(null);
    if (!st || !pose) { this.hint("Go to a grey (hidden) frame first", "error"); return; }
    const carry = { from: st[0], to: st[1], frame: v.frame, x: c[0], y: c[1] };
    carry.raw = TR.carrierRaw(pose.frames, this.camInfo(), carry);
    // only frames inside the hidden stretch count: following a head before or after it says nothing
    const n = carry.to - carry.from + 1;
    const seen = carriedFrames(carry).length;
    if (!seen) {
      this.hint(`Couldn't find that head on frames ${carry.from}–${carry.to} (its dots are missing or jump around there). Nothing changed: click it on another frame of the stretch, or use ⦿ Set anchor on a few frames instead`, "error");
      return;
    }
    v.pushUndo();
    this.carries = this.carries.filter((k) => k.to < carry.from || k.from > carry.to).concat([carry]).sort((p, q) => p.from - q.from);
    if (this.apply()) {
      v.afterKeysChanged();
      if (seen < n * 0.6) {
        this.hint(`That head was only found on ${seen} of ${n} frames (blue). The grey frames between are guessed: check them, and add ⦿ Set anchor where they look wrong`, "warn");
      } else {
        this.hint(`Frames ${carry.from}–${carry.to}: her head now moves with that head (found on ${seen} of ${n} frames). Nudge it on any frame there and press ⦿ Set anchor to correct it`);
      }
    }
    v.opts.onStateChanged?.();
  }

  removeCarry(c) {
    this.v.pushUndo();
    this.carries = this.carries.filter((k) => k !== c);
    if (this.apply()) this.v.afterKeysChanged();
    this.hint(`Frames ${c.from}–${c.to} no longer move with another head`);
  }

  jumpBad(dir) {
    const q = this.quality;
    const f0 = this.v.frame;
    // skip the bad stretch we're in, then find the next one
    let f = f0 + dir;
    while (f >= 0 && f < q.length && BAD.has(q[f]) && BAD.has(q[f0])) f += dir;
    while (f >= 0 && f < q.length && !BAD.has(q[f])) f += dir;
    if (f >= 0 && f < q.length) this.v.setFrame(f);
    else this.hint(dir > 0 ? "No more frames to check after this one" : "No frames to check before this one");
  }

  /** The pivot moved by d (model space): anchors keep the face where it was. */
  shiftPivot(d) {
    for (const a of this.anchors) {
      const q = new THREE.Quaternion().fromArray(a.pose.quaternion);
      const off = d.clone().multiplyScalar(a.pose.scale).applyQuaternion(q);
      a.pose.position = a.pose.position.map((v, i) => v + off.getComponent(i));
    }
  }

  // ----------------------------------------------------- pick / fit mode ----
  setMode(mode) {
    const v = this.v;
    if (this.mode === "map" && mode !== "map") this.leaveMap();
    if (this.mode === "vmark" && mode !== "vmark") this.leaveMarks();
    this.mode = mode;
    if (this.hideStart !== null) this.hideStart = null;
    if (mode === "map") {
      this.updateMarkers();
    } else if (mode === "pick") {
      this.hint("Click the person to follow in the 2D view (from this frame on)");
    } else if (mode === "carry") {
      const st = this.hiddenStretch(this.v.frame);
      if (!st) { this.mode = null; this.hint("Go to a grey (hidden) frame first: ⇄ Move with works on a hidden stretch (press ▶ Track first)", "error"); this.syncUI(); return; }
      this.hint(`Frames ${st[0]}–${st[1]} are hidden: click the head she's leaning on / hidden behind (2D view). Esc cancels`);
    } else {
      this.updateMarkers();
    }
    for (const t of [v.transform, v.transform2]) if (t) t.enabled = !mode;
    v.pane2d?.classList.toggle("fr3d-picking", !!mode);
    v.pane3d?.classList.toggle("fr3d-picking", mode === "map");
    this.syncUI();
    v.requestRender();
  }

  /** A click in the 2D view while picking / fitting. Returns true if it was used. */
  on2DClick(e) {
    if (this.mode === "vmark") return this.markPointer(e);
    if (!this.mode || e.button !== 0) return false;
    e.preventDefault();
    const rect = this.v.frameBox.getBoundingClientRect();
    if (this.mode === "map") return false;
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    const people = this.v.videoLayer?.pose?.frames?.[this.v.frame] || [];
    let best = -1, bd = 0.15;
    people.forEach((p, i) => {
      const c = TR.headCenter(p);
      if (c) { const d = Math.hypot(c[0] - x, c[1] - y); if (d < bd) { bd = d; best = i; } }
    });
    if (best < 0) { this.hint("No person's head there: click on (or next to) their face dots", "error"); return true; }
    const c = TR.headCenter(people[best]);
    if (this.mode === "carry") { this.addCarry(c); return true; }
    this.v.pushUndo();
    this.picks = this.picks.filter((p) => p.frame !== this.v.frame);
    this.picks.push({ frame: this.v.frame, x: c[0], y: c[1] });
    this.setMode(null);
    if (this.raw) this.track({ undo: false });
    else this.hint(`Following that person from frame ${this.v.frame}. Press ▶ Track`);
    return true;
  }

  clearFit() {
    if (this.mode === "map") { this.setMode(null); return; }
    if (!this.fit) return;
    this.v.pushUndo();
    this.fit = null;
    this.updateMarkers();
    this.syncUI();
    this.saveMap(null);
    if (this.raw) this.track({ undo: false });
    else this.hint("Face map cleared");
  }

  /** Numbered dots on the model: the face map (while mapping). */
  updateMarkers() {
    const v = this.v;
    if (!v.offset) return;
    if (!this.markers) {
      this.markers = new THREE.Group();
      this.markers.renderOrder = 10;
      this.markerTex = new Map();
    }
    if (this.markers.parent !== v.offset) v.offset.add(this.markers);
    this.markers.clear();
    if (this.mode !== "map" || !this.mapPts) { v.requestRender(); return; }
    const h = this.modelHead();
    const size = (this.mapSize || h?.width || v.modelRadius || 1) * 0.07;
    const mid = new THREE.Vector3(...(h?.center || [0, 0, 0]));
    this.mapPts.forEach((p, k) => {
      if (!p) return;
      const col = k === this.mapAt ? "#ff2d78" : "#3de0ff";
      // a solid dot just off the surface, plus a faint one that shows through the model (points on the far side)
      const at = new THREE.Vector3().fromArray(p);
      const out = at.clone().sub(mid).normalize().multiplyScalar(size * 0.35);
      for (const ghost of [false, true]) {
        const sp = new THREE.Sprite(this.markerMaterial(k + 1, col, ghost));
        sp.position.copy(at).add(out);
        sp.scale.setScalar(size);
        sp.renderOrder = ghost ? 19 : 20;
        this.markers.add(sp);
      }
    });
    v.requestRender();
  }

  markerMaterial(n, color, ghost = false) {
    const key = `${n}|${color}|${ghost}`;
    if (!this.markerTex.has(key)) {
      const c = document.createElement("canvas");
      c.width = c.height = 64;
      const g = c.getContext("2d");
      g.beginPath(); g.arc(32, 32, 27, 0, Math.PI * 2); g.fillStyle = color; g.fill();
      g.lineWidth = 5; g.strokeStyle = "#141418"; g.stroke();
      g.fillStyle = "#101014"; g.font = `bold ${n < 10 ? 32 : 26}px system-ui, sans-serif`; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText(String(n), 32, 34);
      const tex = new THREE.CanvasTexture(c);
      this.markerTex.set(key, new THREE.SpriteMaterial({ map: tex, depthTest: !ghost, depthWrite: false, transparent: true, opacity: ghost ? 0.22 : 1 }));
    }
    return this.markerTex.get(key);
  }

  // ---------------------------------------------------------- overlay ----
  /** Fit check: rings where the tracked face points land on your model, lines to the detected points. */
  drawOverlay(g, rect, frame) {
    if (!this.fitCheck || !this.raw || !this.attached || this.stale()) return;
    const i = frame - this.raw.start;
    const a = this.attached[i];
    const row = this.raw.rows[i];
    if (!a || !row) return;
    const cam = this.camInfo();
    const shape = this.shape || TR.FACE3D;
    const qTi = TR.qconj(a.Q);
    // the model as shown now, in camera maths coordinates
    const shown = poseFrom(this.v.currentPose());
    const S = this.toCV(shown, cam.cam);
    const person = row.person >= 0 ? this.v.videoLayer.pose.frames[frame]?.[row.person] : null;
    const usingFace = !row.sparse && person?.face;
    const list = usingFace
      ? [...Array(68).keys()].filter((j) => TR.FACE_WEIGHTS[j] > 0).map((j) => [shape[j], person.face, j])
      : [0, 14, 15, 16, 17].map((k) => [TR.BODY_HEAD[k].map((x, c) => x * ((shape.stretch || [1, 1, 1])[c])), person?.body, k]);
    const faceSize = Math.max(1e-6, row.ok ? 1 : 1);
    g.save();
    g.lineWidth = 1;
    for (const [F, det, j] of list) {
      // face point -> model space (via the tracked attachment) -> where it is with the pose you see
      const X = TR.qrot(a.hq, F).map((x, c) => a.k * (x + a.ht[c]));
      const loc = TR.qrot(qTi, X.map((x, c) => x - a.P[c])).map((x) => x / a.s);
      const Y = TR.qrot(S.Q, loc.map((x) => x * shown.scale)).map((x, c) => x + S.P[c]);
      if (Y[2] <= 1e-9) continue;
      const px = ((Y[0] / Y[2] / cam.tanX + 1) / 2) * rect.w;
      const py = ((Y[1] / Y[2] / cam.tanY + 1) / 2) * rect.h;
      const c = det ? det[3 * j + 2] : 0;
      if (det && c > 0) {
        const dx = det[3 * j] * rect.w;
        const dy = det[3 * j + 1] * rect.h;
        const e = Math.hypot(dx - px, dy - py) / Math.max(rect.h, 1);
        g.strokeStyle = e < 0.006 * faceSize ? "rgba(79,195,106,.9)" : e < 0.015 ? "rgba(232,197,71,.95)" : "rgba(229,83,75,.95)";
        g.beginPath();
        g.moveTo(dx, dy);
        g.lineTo(px, py);
        g.stroke();
      } else g.strokeStyle = "rgba(255,255,255,.6)";
      g.beginPath();
      g.arc(px, py, 3, 0, Math.PI * 2);
      g.stroke();
    }
    g.restore();
  }

  // ------------------------------------------------------- save / load ----
  toJSON() {
    return {
      anchors: this.anchors.map((a) => ({ frame: a.frame, pose: { position: a.pose.position.map(r6), quaternion: a.pose.quaternion.map(r6), scale: r6(a.pose.scale) } })),
      picks: this.picks.map((p) => ({ frame: p.frame, x: r6(p.x), y: r6(p.y) })),
      hidden_ranges: this.hiddenRanges.map((r) => r.slice()),
      move_with: this.carries.map((c) => ({ from: c.from, to: c.to, frame: c.frame, x: r6(c.x), y: r6(c.y), raw: packRaw(c.raw) })),
      turn_with: this.turnWith,
      range: this.range,
      turn_smoothing: this.turn,
      move_smoothing: this.move,
      depth_smoothing: this.depth,
      keep_distance: this.keepDepth,
      learn_face: this.learn,
      look_check: this.lookCheck,
      face_source: this.faceSource,
      face_source_v: 2,
      curve_edits: CV.hasEdits(this.curveEdits) ? this.curveEdits : null,
      fit: this.fit ? { points: this.fit.points, model: this.fit.model || null } : null,
      face_marks: this.marks.size ? Object.fromEntries([...this.marks].map(([f, m]) => [f, m.map((p) => (p ? p.map(r6) : null))])) : null,
      fit_check: this.fitCheck,
      tracking_layer: this.trackId,
      fixes_layer: this.fixesId,
      cam_key: this.camKey,
      pose_id: this.poseId,
      learned: this.learned,
      // the solved head per frame, so the smoothing sliders work after reloading:
      // [qx,qy,qz,qw, tx,ty,tz, error, confidence, body-only, person] or [person] when no face was found
      raw: packRaw(this.raw),
      shape: this.raw && this.learned && this.shape ? this.shape.flat().map((x) => +x.toFixed(3)) : null,
    };
  }

  /** Tracking for a new shot: your settings and face map stay; everything about the old video goes. */
  freshJSON() {
    const j = this.toJSON();
    for (const k of ["anchors", "picks", "hidden_ranges", "move_with", "range", "curve_edits", "face_marks", "tracking_layer",
      "fixes_layer", "cam_key", "pose_id", "learned", "raw", "shape"]) delete j[k];
    return j;
  }

  fromJSON(j) {
    j = j && typeof j === "object" ? j : {};
    this.anchors = (Array.isArray(j.anchors) ? j.anchors : [])
      .filter((a) => Number.isFinite(a?.frame) && a.pose?.position?.length === 3 && a.pose?.quaternion?.length === 4)
      .map((a) => ({ frame: Math.round(a.frame), pose: { position: a.pose.position.map(Number), quaternion: a.pose.quaternion.map(Number), scale: Number(a.pose.scale) || 1 } }))
      .sort((a, b) => a.frame - b.frame);
    this.picks = (Array.isArray(j.picks) ? j.picks : []).filter((p) => Number.isFinite(p?.frame));
    this.curveEdits = {};
    if (j.curve_edits && typeof j.curve_edits === "object") {
      for (const c of CV.CHANNELS) {
        const m = j.curve_edits[c.id];
        if (!m || typeof m !== "object") continue;
        const o = {};
        for (const [f, v] of Object.entries(m)) if (Number.isFinite(+f) && Number.isFinite(+v) && +v) o[Math.round(+f)] = +v;
        if (Object.keys(o).length) this.curveEdits[c.id] = o;
      }
    }
    this.hiddenRanges = (Array.isArray(j.hidden_ranges) ? j.hidden_ranges : []).filter((r) => Array.isArray(r) && r.length === 2 && r.every(Number.isFinite)).map((r) => [Math.min(...r), Math.max(...r)]);
    this.hideStart = null;
    this.range = j.range && Number.isFinite(j.range.start) && Number.isFinite(j.range.end) ? { start: j.range.start, end: j.range.end } : null;
    this.turn = Number.isFinite(j.turn_smoothing) ? j.turn_smoothing : 2.5;
    this.move = Number.isFinite(j.move_smoothing) ? j.move_smoothing : 3;
    this.depth = Number.isFinite(j.depth_smoothing) ? j.depth_smoothing : 6;
    this.keepDepth = !!j.keep_distance;
    this.learn = j.learn_face !== false;
    this.lookCheck = j.look_check !== false;
    // before v2 "pose" was the default; best of all also uses the pose input, so older workflows move to it
    this.faceSource = ["best", "pose", "builtin"].includes(j.face_source) ? j.face_source : "best";
    if ((j.face_source_v || 1) < 2 && this.faceSource === "pose") this.faceSource = "best";
    this.fitCheck = !!j.fit_check;
    this.fit = null;
    if (Array.isArray(j.fit?.points) && TR.mapUsable(j.fit.points) && !TR.mapProblem(j.fit.points)) {
      const pts = TR.toMap(j.fit.points);
      const f = TR.fitShape(pts);
      this.fit = { points: pts, stretch: f.stretch, shape: f.shape, model: j.fit.model || null };
    }
    this.marks = new Map();
    for (const [f, m] of Object.entries(j.face_marks || {})) {
      if (Array.isArray(m) && m.length === 10 && Number.isFinite(+f)) this.marks.set(+f, m.map((p) => (Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) ? p : null)));
    }
    this.trackId = j.tracking_layer || null;
    this.fixesId = j.fixes_layer || null;
    this.camKey = j.cam_key || null;
    this.poseId = j.pose_id || null;
    this.learned = !!j.learned;
    this.raw = null;
    this.raw = unpackRaw(j.raw, this.hiddenRanges);
    this.turnWith = Number.isFinite(j.turn_with) ? j.turn_with : 0.5;
    this.carries = (Array.isArray(j.move_with) ? j.move_with : [])
      .filter((c) => Number.isFinite(c?.from) && Number.isFinite(c?.to))
      .map((c) => ({ from: c.from, to: c.to, frame: c.frame, x: c.x, y: c.y, raw: unpackRaw(c.raw) }));
    const base = this.fit?.shape || TR.FACE3D;
    this.shape = base;
    if (Array.isArray(j.shape) && j.shape.length === 204) {
      this.shape = [];
      for (let i = 0; i < 68; i++) this.shape.push(j.shape.slice(3 * i, 3 * i + 3));
      this.shape.stretch = base.stretch;
    }
    this._quality = [];
    if (this.raw) {
      this._quality = new Array(Math.max(this.v.frameCount, this.raw.end + 1)).fill(0);
      this.raw.rows.forEach((r, i) => { this._quality[this.raw.start + i] = TR.qualityOf(r); });
      this.markCarried();
      this.recomputeAttached();
    }
    this.mode = null;
    this.updateMarkers();
    this.syncUI();
  }

  /** For the fit check after loading (doesn't touch the layers). */
  recomputeAttached() {
    this.attached = null;
    if (!this.raw || this.stale() || !this.v.modelRoot) return;
    const cam = this.camInfo();
    const anchors = this.anchors.filter((a) => a.frame >= this.raw.start && a.frame <= this.raw.end).map((a) => {
      const p = poseFrom(a.pose);
      const c = this.toCV(p, cam.cam);
      return { frame: a.frame, P: c.P, Q: c.Q, s: p.scale, M: this.pointToCV(this.refWorld(p), cam.cam) };
    });
    this.attached = anchors.length ? TR.attachWithGuesses(this.raw, anchors, { turn: this.turn, move: this.move, depth: this.depth, keepDepth: this.keepDepth, cuts: this.v.videoLayer?.pose?.info?.reframe_at || [], faceRef: this.faceRef(), guides: this.guides(cam), carries: this.carryList_() }) : null;
  }

  /** For undo: cheap copy. The solved data is never changed in place, so it's
   * shared, and kept out of JSON (undo compares snapshots as JSON). */
  snapshot() {
    const s = {
      anchors: this.anchors.map((a) => ({ frame: a.frame, pose: { position: a.pose.position.slice(), quaternion: a.pose.quaternion.slice(), scale: a.pose.scale } })),
      picks: this.picks.slice(),
      curveEdits: JSON.parse(JSON.stringify(this.curveEdits)),
      hiddenRanges: this.hiddenRanges.map((r) => r.slice()),
      carries: this.carries.map((c) => ({ from: c.from, to: c.to, frame: c.frame, x: c.x, y: c.y })),
      turnWith: this.turnWith,
      range: this.range,
      turn: this.turn,
      move: this.move,
      depth: this.depth,
      keepDepth: this.keepDepth,
      fitPoints: this.fit?.points || null,
      marks: [...this.marks].map(([f, m]) => [f, m.map((q) => (q ? q.slice() : null))]),
      learned: this.learned,
      camKey: this.camKey,
      poseId: this.poseId,
      trackId: this.trackId,
      fixesId: this.fixesId,
      rawStart: this.raw ? this.raw.start : null,
    };
    for (const [k, v] of Object.entries({ fit: this.fit, raw: this.raw, shape: this.shape, quality: this._quality, attached: this.attached, carryRaws: this.carries.map((c) => c.raw) })) {
      Object.defineProperty(s, k, { value: v, enumerable: false });
    }
    return s;
  }

  restore(s) {
    if (!s) return;
    Object.assign(this, {
      anchors: s.anchors, picks: s.picks, curveEdits: s.curveEdits || {}, hiddenRanges: s.hiddenRanges || [], hideStart: null, range: s.range,
      carries: (s.carries || []).map((c, i) => ({ ...c, raw: s.carryRaws?.[i] || null })), turnWith: s.turnWith ?? 0.5, turn: s.turn, move: s.move, depth: s.depth ?? 6, keepDepth: !!s.keepDepth, fit: s.fit, raw: s.raw, shape: s.shape,
      learned: s.learned, camKey: s.camKey, poseId: s.poseId, trackId: s.trackId, fixesId: s.fixesId, _quality: s.quality, attached: s.attached,
      marks: new Map(s.marks || []),
    });
    this.updateMarkers();
    this.syncUI();
  }
}

function mean3(pts) {
  const s = [0, 0, 0];
  for (const p of pts) for (let i = 0; i < 3; i++) s[i] += p[i] / pts.length;
  return s;
}

/** The solved head per frame, compact for saving: [qx,qy,qz,qw, tx,ty,tz, error, confidence, body-only, person, marked, bridged] or [person]. */
function packRaw(raw) {
  if (!raw) return null;
  return {
    start: raw.start,
    end: raw.end,
    rows: raw.rows.map((r) => (r?.ok ? [...r.q.map(r6), ...r.t.map((x) => +x.toFixed(3)), r6(r.err), +(+r.conf).toFixed(3), r.sparse ? 1 : 0, r.person, r.marked ? 1 : 0, r.bridged ? 1 : 0] : [r?.person ?? -1])),
  };
}
function unpackRaw(j, hidden = []) {
  if (!j || !Array.isArray(j.rows)) return null;
  return {
    start: j.start,
    end: j.end,
    rows: j.rows.map((r, i) => (Array.isArray(r) && r.length >= 11
      ? { ok: true, q: r.slice(0, 4), t: r.slice(4, 7), err: r[7], conf: r[8], sparse: !!r[9], person: r[10], ...(r[11] ? { marked: true } : {}), ...(r[12] ? { bridged: true } : {}) }
      : { ok: false, person: Array.isArray(r) ? r[0] : -1, manual: hidden.some(([a, b]) => j.start + i >= a && j.start + i <= b) })),
  };
}

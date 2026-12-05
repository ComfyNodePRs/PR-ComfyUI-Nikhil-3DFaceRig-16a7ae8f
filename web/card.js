// The node card (design A, "Monitor"): what the 3D Face Rig node shows on the ComfyUI canvas.
//
//   header    character name · status (what's done / what to do next)
//   preview   the head over the video, or one of the outputs (Mask / Depth / Normal / Points, rendered by the
//             server exactly as on Run) · time · badges (tracking on this frame, the expression)
//   transport first / previous / play / next / last · frame
//   timeline  three lanes: tracking quality, the face's expressions, keys (+ anchors) · playhead · scrub
//   buttons   Open editor · Auto setup (line up on the clearest face, track, read the expressions)

import { QUALITY_COLORS } from "./tracker.js";
import { IDX as AIDX } from "./rigdef.js";

export const ACCENT = "#38c7b4";
const VIEWS = [
  ["head", "Head", "The head over the video (live)"],
  ["head_mask", "Mask", "The head mask output, as it renders on Run"],
  ["depth", "Depth", "The depth output, as it renders on Run"],
  ["normal", "Normal", "The normal output, as it renders on Run"],
  ["face_points", "Points", "The face points output, as it renders on Run"],
];
// expression kinds for the Face lane and the badge (colour, label)
const KINDS = {
  grimace: ["#ffb02e", "Grimace"], smile: ["#4fd18b", "Smile"], open: ["#6ea8ff", "Mouth open"], frown: ["#e5484d", "Frown"],
  blink: ["#8b8e97", "Blink"], surprise: ["#b48cff", "Surprise"], neutral: [null, "Neutral"],
};
const QUAL_TEXT = { 1: ["good", "#9ee6b8", "79,209,139"], 2: ["check", "#ffcf7d", "255,176,46"], 3: ["poor", "#ff9a9a", "229,72,77"] };

const SVG = {
  first: '<path d="M6 5v14M18 6l-8 6 8 6z"/>', prev: '<path d="M15 6l-6 6 6 6"/>', next: '<path d="M9 6l6 6-6 6"/>',
  last: '<path d="M18 5v14M6 6l8 6-8 6z"/>', play: '<path d="M7 5l12 7-12 7z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M8 5v14M16 5v14" stroke-width="3"/>',
  face: '<path d="M12 3c4 0 7 3 7 7.5 0 3-1.4 5.6-3.4 7.3L14 21h-4l-1.6-3.2C6.4 16.1 5 13.5 5 10.5 5 6 8 3 12 3z"/><circle cx="9.5" cy="11" r="1"/><circle cx="14.5" cy="11" r="1"/>',
};
const icon = (k, size = 14) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${SVG[k]}</svg>`;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/** Is the video there for reading / tracking? ok · gone (server lost the frames: Run again) · unsent (connected, not run) · none */
export function videoState(v) {
  const m = v.frames?.meta;
  if (m && !m.gone) return "ok";
  if (m?.gone) return "gone";
  return v.opts?.inputLinked?.("images") ? "unsent" : "none";
}
export const VIDEO_SAY = {
  gone: "ComfyUI no longer has this video's frames: press Run once to send them again",
  unsent: "Your video is connected: press Run once to send its frames",
  none: "Connect a video to images and press Run first",
};

/** What kind of expression a frame shows (the same idea as the prompt writer's grimace / smile split). */
export function exprKind(fin) {
  if (!fin) return "neutral";
  const g = (n) => fin[AIDX[n]] || 0;
  const avg = (a, b) => 0.5 * (g(a) + g(b));
  const sm = avg("mouthSmileLeft", "mouthSmileRight"), st = avg("mouthStretchLeft", "mouthStretchRight");
  const bd = avg("browDownLeft", "browDownRight"), uu = avg("mouthUpperUpLeft", "mouthUpperUpRight");
  const grim = Math.min(Math.max(bd, st), Math.max(sm, st, uu));
  if (grim > 0.45 && (bd > 0.35 || st > 0.4)) return "grimace";
  if (sm > 0.45) return "smile";
  if (g("jawOpen") > 0.4) return "open";
  if (avg("eyeBlinkLeft", "eyeBlinkRight") > 0.6) return "blink";
  if (g("browInnerUp") > 0.5 && avg("eyeWideLeft", "eyeWideRight") > 0.3) return "surprise";
  if (avg("mouthFrownLeft", "mouthFrownRight") > 0.4 || bd > 0.5) return "frown";
  return "neutral";
}

export class NodeCard {
  constructor(v) {
    this.v = v;
    this.view = "head";
    this.pics = {}; // view -> {frame, url}
    this.kinds = null; this.kindsSig = "";
    this.build();
  }

  build() {
    const v = this.v;
    const card = (this.el = el("div", "fr3d-card"));
    // header
    const head = el("div", "fc-head");
    this.chip = el("span", "fc-chip", "No model");
    this.status = el("span", "fc-status");
    this.statusDot = el("i", "fc-dot");
    this.statusText = el("span", "", "");
    this.status.append(this.statusDot, this.statusText);
    head.append(this.chip, this.status);
    // preview
    const view = (this.viewBox = el("div", "fc-view"));
    v.previewCanvas = document.createElement("canvas");
    v.previewCanvas.className = "fr3d-preview";
    v.previewCanvas.title = "Double-click to open the editor";
    v.previewCanvas.addEventListener("dblclick", (e) => { e.stopPropagation(); v.openEditor(); });
    this.picImg = el("img", "fc-pic");
    this.picImg.alt = "";
    this.picImg.addEventListener("dblclick", (e) => { e.stopPropagation(); v.openEditor(); });
    const pills = el("div", "fc-pills");
    this.pillBtns = {};
    for (const [k, label, title] of VIEWS) {
      const b = el("button", "fc-pill", label);
      b.type = "button"; b.title = title;
      b.onclick = (e) => { e.stopPropagation(); this.setView(k); };
      pills.append(b); this.pillBtns[k] = b;
    }
    this.timeBadge = el("span", "fc-time", "0.00 s");
    const badges = el("div", "fc-badges");
    this.trackBadge = el("span", "fc-badge");
    this.exprBadge = el("span", "fc-badge");
    badges.append(this.trackBadge, this.exprBadge);
    this.busy = el("span", "fc-busy", "rendering…");
    view.append(v.previewCanvas, this.picImg, pills, this.timeBadge, badges, this.busy);
    // transport
    const tr = el("div", "fr3d-cardtl");
    const mk = (k, title, fn, cls = "") => {
      const b = el("button", `fr3d-btn fr3d-cardbtn ${cls}`);
      b.type = "button"; b.title = title; b.innerHTML = icon(k);
      b.setAttribute("aria-label", title);
      b.onclick = (e) => { e.stopPropagation(); if (v.modelRoot) fn(); };
      return b;
    };
    v.cardPlayBtn = mk("play", "Play / pause", () => v.togglePlay(), "fc-play");
    tr.append(
      mk("first", "First frame", () => v.setFrame(0)),
      mk("prev", "Previous frame", () => v.setFrame(v.frame - 1)),
      v.cardPlayBtn,
      mk("next", "Next frame", () => v.setFrame(v.frame + 1)),
      mk("last", "Last frame", () => v.setFrame(v.frameCount - 1)),
    );
    v.cardFrame = el("span", "fr3d-cardframe");
    tr.append(v.cardFrame);
    // timeline
    v.miniTl = document.createElement("canvas");
    v.miniTl.className = "fr3d-minitl";
    v.miniTl.title = "Track: how sure the tracking is · Face: her expressions · Keys: your keys and anchors. Click or drag to scrub";
    this.bindScrub(v.miniTl);
    // message line + buttons
    v.cardInfo = el("div", "fr3d-cardinfo");
    const foot = el("div", "fc-foot");
    const open = el("button", "fr3d-btn fr3d-open fc-primary", "Open editor");
    open.type = "button"; open.title = "Edit the face in a big window";
    open.onclick = (e) => { e.stopPropagation(); v.openEditor(); };
    v.cardOpenBtn = open;
    this.autoBtn = el("button", "fr3d-btn fc-auto", "Auto setup");
    this.autoBtn.type = "button";
    this.autoBtn.title = "Line up the head on her clearest face, track the whole video and read her expressions, in one go (needs the video and pose data: connect them and press Run first)";
    this.autoBtn.onclick = (e) => { e.stopPropagation(); this.autoSetup(); };
    foot.append(open, this.autoBtn);
    card.append(head, view, tr, v.miniTl, v.cardInfo, foot);
    // clicks on the card's controls must not drag / select the node
    for (const type of ["pointerdown", "mousedown", "wheel", "dblclick", "contextmenu"]) {
      card.addEventListener(type, (e) => {
        if (e.target === card || e.target === v.cardInfo || e.target.classList?.contains("fc-head")) return;
        e.stopPropagation();
        if (type === "contextmenu") e.preventDefault();
      });
    }
    this.setView("head", false);
  }

  bindScrub(c) {
    const v = this.v;
    const scrub = (e) => {
      const r = c.getBoundingClientRect();
      const x0 = this.tlX0 || 0;
      const fx = (e.clientX - r.left - x0) / Math.max(1, r.width - x0 - 4);
      v.setFrame(Math.round(Math.min(1, Math.max(0, fx)) * (v.frameCount - 1)), { quiet: true });
    };
    c.addEventListener("pointerdown", (e) => {
      if (!v.modelRoot || e.button !== 0) return;
      e.preventDefault();
      if (v.playing) v.stopPlay();
      try { c.setPointerCapture(e.pointerId); } catch { /* fine */ }
      v.miniDrag = e.pointerId;
      scrub(e);
    });
    c.addEventListener("pointermove", (e) => {
      if (v.miniDrag !== e.pointerId) return;
      if (e.buttons === 0) { v.miniDrag = null; return; }
      scrub(e);
    });
    const end = (e) => {
      if (v.miniDrag !== e.pointerId) return;
      v.miniDrag = null;
      v.opts.onStateChanged?.();
      this.requestPic();
    };
    c.addEventListener("pointerup", end);
    c.addEventListener("pointercancel", end);
  }

  // ---------------------------------------------------------------- views ----
  setView(k, fetchNow = true) {
    this.view = VIEWS.some((x) => x[0] === k) ? k : "head";
    for (const [key, b] of Object.entries(this.pillBtns)) b.classList.toggle("fc-on", key === this.view);
    this.showPic();
    if (fetchNow) this.requestPic(0);
  }

  showPic() {
    const live = this.view === "head";
    this.v.previewCanvas.style.visibility = live ? "" : "hidden";
    const p = this.pics[this.view];
    this.picImg.style.display = !live && p ? "" : "none";
    if (!live && p && this.picImg.src !== p.url) this.picImg.src = p.url;
    this.picImg.classList.toggle("fc-stale", !live && !!p && p.frame !== this.v.frame);
  }

  /** Ask the server for this frame of the picked output (debounced; not while playing). */
  requestPic(delay = 250) {
    clearTimeout(this.picTimer);
    if (this.view === "head" || !this.v.modelRoot || this.v.playing) { this.showPic(); return; }
    const p = this.pics[this.view];
    if (p && p.frame === this.v.frame && p.sig === this.stateSig()) { this.showPic(); return; }
    this.picTimer = setTimeout(() => this.fetchPic(), delay);
  }

  stateSig() { return `${this.v.modelName}|${this.v.frames?.id || ""}|${this.v.cardRev || 0}`; }

  async fetchPic() {
    const v = this.v, view = this.view, frame = v.frame, sig = this.stateSig();
    const seq = (this.seq = (this.seq || 0) + 1);
    this.busy.style.display = "";
    try {
      const st = v.getState({ bake: true });
      const body = { state: st, frame, frames_id: v.frames?.id || null, frame_size: v.outSize ? [v.outSize[0], v.outSize[1]] : undefined, only: [view], max_side: 480 };
      const r = await (await fetch(v.opts.apiURL("/facerig3d/render/preview"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
      if (seq !== this.seq) return;
      if (r.error || !r.images?.[view]) { this.say(r.error || "Couldn't render this output", "warn"); return; }
      this.pics[view] = { frame, url: r.images[view], sig };
      this.showPic();
    } catch (e) {
      if (seq === this.seq) this.say(`Couldn't render this output: ${e.message || e}`, "warn");
    } finally {
      if (seq === this.seq) this.busy.style.display = "none";
    }
  }

  // ----------------------------------------------------------------- state ----
  say(text, kind = "") {
    const i = this.v.cardInfo;
    i.textContent = text || "";
    i.dataset.kind = kind;
    clearTimeout(this.sayTimer);
    if (text && kind !== "busy") this.sayTimer = setTimeout(() => { if (i.textContent === text) { i.textContent = ""; this.update(); } }, 9000);
  }

  statusOf() {
    const v = this.v;
    if (!v.modelRoot) return ["No model", "#8b8e97", "Pick a 3D model in model_file"];
    const vs = videoState(v);
    if (vs === "gone") return ["Press Run", "#ffb02e", "ComfyUI no longer has this video's frames (made before this version, or the cache was cleared): press Run once to send them again"];
    if (vs === "unsent") return ["Press Run", "#ffb02e", "Your video is connected: press Run once to send its frames to the editor"];
    if (vs === "none") return ["Add a video", "#ffb02e", "Connect a video to images and press Run (or add one in the editor)"];
    const tracked = v.layers.layers.some((l) => l.isTrack);
    if (!tracked) return ["Not tracked", "#ffb02e", "Line up and track the head: Auto setup, or the editor's Line up and Track tabs"];
    const ex = v.expr;
    if (!(ex?.raw && ex.framesId === ex.currentFramesId?.())) return ["Read the face", "#ffb02e", "Read her expressions: Auto setup, or the editor's Face tab"];
    return ["Ready", "#4fd18b", "Tracked and expressions read: connect the outputs you need and press Run"];
  }

  /** Expression kind per frame, cached until the expressions change. */
  kindList() {
    const ex = this.v.expr, n = this.v.frameCount || 0;
    if (!ex || !n || !(ex.result || Object.keys(ex.fix?.keys || {}).length)) return null;
    const sig = `${n}|${ex.result ? ex.result.quality.length : 0}|${ex.resultRev || 0}|${JSON.stringify(ex.fix?.keys || {}).length}|${ex.fix?.strength}|${ex.fix?.mute}|${ex.settings?.neutral}`;
    if (sig !== this.kindsSig || ex.result !== this.kindsRes) {
      const out = new Array(n);
      for (let f = 0; f < n; f++) { try { out[f] = exprKind(ex.parts(f).final); } catch { out[f] = "neutral"; } }
      this.kinds = out; this.kindsSig = sig; this.kindsRes = ex.result;
    }
    return this.kinds;
  }

  update() {
    const v = this.v;
    const nm = v.modelName ? v.modelName.split("/").pop().replace(/\.[^.]+$/, "") : "No model";
    if (this.chip.textContent !== nm) this.chip.textContent = nm;
    this.chip.title = v.modelName || "";
    const [st, col, hint] = this.statusOf();
    if (this.statusText.textContent !== st) this.statusText.textContent = st;
    this.statusDot.style.background = col;
    this.status.style.color = col;
    this.status.title = hint;
    if (!v.cardInfo.textContent && hint !== this.lastHint) { v.cardInfo.title = hint; }
    this.lastHint = hint;
    // badges
    const f = v.frame;
    const q = v.tracker?.quality?.[f];
    const qt = QUAL_TEXT[q];
    this.trackBadge.style.display = qt ? "" : "none";
    if (qt) {
      this.trackBadge.textContent = `Tracked · ${qt[0]}`;
      this.trackBadge.style.cssText = `color:${qt[1]};background:rgba(${qt[2]},.16);border-color:rgba(${qt[2]},.45)`;
    }
    const kinds = this.kindList();
    const k = kinds?.[f] || null;
    const kd = k && k !== "neutral" ? KINDS[k] : null;
    this.exprBadge.style.display = kd ? "" : "none";
    if (kd) { this.exprBadge.textContent = kd[1]; this.exprBadge.style.cssText = `color:${kd[0]};border-color:${kd[0]}66;background:${kd[0]}22`; }
    const fps = v.fps || 0;
    this.timeBadge.textContent = fps ? `${(f / fps).toFixed(2)} s` : `frame ${f}`;
    // transport
    const playing = !!v.playing;
    if (v.cardPlayBtn.dataset.state !== String(playing)) {
      v.cardPlayBtn.innerHTML = icon(playing ? "pause" : "play");
      v.cardPlayBtn.dataset.state = String(playing);
    }
    v.cardPlayBtn.classList.toggle("fr3d-on", playing);
    const ft = `${f} / ${Math.max(0, v.frameCount - 1)}${fps ? ` · ${(f / fps).toFixed(2)}s` : ""}`;
    if (v.cardFrame.textContent !== ft) v.cardFrame.textContent = ft;
    v.cardOpenBtn.textContent = v.editorOpen ? "Editing…" : "Open editor";
    this.autoBtn.disabled = !!this.autoBusy || !v.modelRoot;
    this.el.classList.toggle("fr3d-editing", !!v.editorOpen);
    this.el.classList.toggle("fr3d-nomodel", !v.modelRoot);
    this.showPic();
    this.drawTimeline();
  }

  // --------------------------------------------------------------- timeline ----
  drawTimeline() {
    const v = this.v, c = v.miniTl;
    if (!c) return;
    const W = Math.max(80, Math.round(c.clientWidth || 380)), H = 46;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (c.width !== W * dpr || c.height !== H * dpr) { c.width = W * dpr; c.height = H * dpr; }
    const g = c.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = "#18191c"; g.fillRect(0, 0, W, H);
    const X0 = (this.tlX0 = 42), X1 = W - 4;
    const n = Math.max(1, v.frameCount - 1);
    const x = (f) => X0 + (f / n) * (X1 - X0);
    const lanes = [["Track", 4], ["Face", 18], ["Keys", 32]];
    g.font = "10px Inter, system-ui, sans-serif"; g.textBaseline = "middle";
    for (const [lab, y] of lanes) { g.fillStyle = "#7d808a"; g.fillText(lab, 6, y + 5); g.fillStyle = "#222328"; g.fillRect(X0, y, X1 - X0, 10); }
    const px = (f0, f1, y, h, col) => { g.fillStyle = col; const a = x(f0) - 0.5 * (X1 - X0) / n, b = x(f1) + 0.5 * (X1 - X0) / n; g.fillRect(Math.max(X0, a), y, Math.min(X1, b) - Math.max(X0, a), h); };
    // loaded video frames: a thin line under the Track lane
    if (v.frames?.meta && v.frames.count) {
      for (let f = 0; f <= n && f < v.frames.count; f++) if (v.frames.has(f)) px(f, f, 14, 1, "#2f6b3b");
    }
    // tracking quality
    const qual = v.tracker?.quality;
    if (qual?.length) {
      let f0 = 0;
      for (let f = 1; f <= n + 1; f++) {
        if (f > n || qual[f] !== qual[f0]) { if (qual[f0]) px(f0, f - 1, 5, 8, QUALITY_COLORS[qual[f0]] || "#555"); f0 = f; }
      }
    }
    // expressions
    const kinds = this.kindList();
    if (kinds) {
      let f0 = 0;
      for (let f = 1; f <= n + 1; f++) {
        if (f > n || kinds[f] !== kinds[f0]) { const col = KINDS[kinds[f0]]?.[0]; if (col) px(f0, f - 1, 19, 8, col); f0 = f; }
      }
    }
    // keys (every layer, its colour) + anchors (cyan dots)
    for (const l of v.layers.layers) {
      g.fillStyle = l.color;
      for (const k of l.anim.keys) {
        const kx = x(k.frame);
        g.beginPath(); g.moveTo(kx, 33); g.lineTo(kx + 4, 37); g.lineTo(kx, 41); g.lineTo(kx - 4, 37); g.closePath(); g.fill();
      }
    }
    for (const a of v.tracker?.anchors || []) { g.fillStyle = "#3de0ff"; g.beginPath(); g.arc(x(a.frame), 37, 2.6, 0, Math.PI * 2); g.fill(); }
    // playhead
    const p = Math.round(x(v.frame)) + 0.5;
    g.strokeStyle = ACCENT; g.lineWidth = 2; g.beginPath(); g.moveTo(p, 1); g.lineTo(p, H - 1); g.stroke();
  }

  // ------------------------------------------------------------- auto setup ----
  async autoSetup() {
    const v = this.v;
    if (this.autoBusy) return;
    if (!v.modelRoot) { this.say("Pick a 3D model first", "warn"); return; }
    const vs = videoState(v);
    if (vs !== "ok") { this.say(VIDEO_SAY[vs], "warn"); return; }
    if (!v.videoLayer?.pose?.frames?.length) { this.say("Auto setup needs pose data: connect a pose node (DWPose) to pose_keypoints and press Run", "warn"); return; }
    this.autoBusy = true; this.update();
    try {
      const T = v.tracker;
      const f = T.bestFaceFrame();
      if (f < 0) throw new Error("no clear face found in the pose data");
      v.setFrame(f);
      this.say(`Lining up on frame ${f} (her clearest face)…`, "busy");
      await new Promise((r) => setTimeout(r, 30));
      if (!T.autoLineUp()) throw new Error(`couldn't line up on frame ${f}`);
      T.setAnchor();
      this.say("Tracking the whole video…", "busy");
      await T.track({ undo: false });
      if (!v.layers.layers.some((l) => l.isTrack)) throw new Error("tracking didn't finish");
      const ex = v.expr;
      if (ex && !(ex.raw && ex.framesId === ex.currentFramesId())) {
        this.say("Reading her expressions…", "busy");
        await ex.read();
        const t0 = performance.now();
        while (ex.reading && performance.now() - t0 < 15 * 60 * 1000) {
          await new Promise((r) => setTimeout(r, 400));
          if (ex.progress?.textContent) this.say(`Reading her expressions… ${ex.progress.textContent}`, "busy");
        }
      }
      if (ex && !ex.raw) throw new Error("reading the expressions didn't finish");
      v.cardRev = (v.cardRev || 0) + 1;
      this.say("Done: lined up, tracked and read. Check it in the editor, then press Run", "ok");
    } catch (e) {
      this.say(`Auto setup stopped: ${e.message || e}. Finish it in the editor`, "warn");
    } finally {
      this.autoBusy = false;
      v.opts.onStateChanged?.();
      this.update();
    }
  }
}

export const CARD_CSS = `
.fr3d-card{display:flex;flex-direction:column;gap:7px;width:100%;height:100%;box-sizing:border-box;padding:4px 2px;font:12px/1.3 Inter,system-ui,sans-serif;color:var(--input-text,#ddd)}
.fc-head{display:flex;align-items:center;gap:8px;min-height:22px}
.fc-chip{padding:2px 9px;border-radius:99px;background:#2b3c46;color:#bfe9e2;font-size:11px;font-weight:600;max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fc-status{margin-left:auto;display:flex;align-items:center;gap:6px;font-size:11px;white-space:nowrap;cursor:help}
.fc-dot{width:7px;height:7px;border-radius:99px;display:inline-block}
.fc-view{position:relative;flex:1 1 auto;min-height:120px;border-radius:10px;background:#0d0d0f;overflow:hidden}
.fc-view .fr3d-preview{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#0d0d0f;border-radius:0;cursor:zoom-in;display:block}
.fc-pic{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#0d0d0f;cursor:zoom-in}
.fc-pic.fc-stale{opacity:.55}
.fc-pills{position:absolute;left:7px;top:7px;display:flex;gap:3px;padding:3px;border-radius:8px;background:rgba(14,15,18,.82)}
.fc-pill{all:unset;cursor:pointer;padding:3px 8px;border-radius:6px;color:#c9cbd1;font-size:11px}
.fc-pill:hover{background:rgba(255,255,255,.08)}
.fc-pill.fc-on{background:${ACCENT};color:#0d1a1d;font-weight:600}
.fc-time{position:absolute;right:7px;top:7px;padding:3px 8px;border-radius:6px;background:rgba(14,15,18,.82);color:#c9cbd1;font-size:11px;font-variant-numeric:tabular-nums}
.fc-badges{position:absolute;left:7px;bottom:7px;display:flex;gap:5px;flex-wrap:wrap}
.fc-badge{padding:2px 8px;border-radius:99px;border:1px solid transparent;font-size:11px;background:rgba(14,15,18,.82)}
.fc-busy{display:none;position:absolute;right:7px;bottom:7px;padding:2px 8px;border-radius:6px;background:rgba(14,15,18,.82);color:#9a9da6;font-size:11px}
.fr3d-cardtl{display:flex;align-items:center;gap:4px}
.fr3d-cardbtn{display:flex;align-items:center;justify-content:center;width:30px;height:26px;padding:0;border-radius:7px;border:1px solid #3a3c43;background:#2a2b31;color:#c9cbd1}
.fr3d-cardbtn:hover{background:#34363d}
.fr3d-cardbtn.fc-play{width:40px;background:${ACCENT};border-color:${ACCENT};color:#0d1a1d}
.fr3d-cardbtn.fc-play.fr3d-on{background:#2a2b31;color:${ACCENT}}
.fr3d-cardframe{margin-left:auto;font-size:11px;color:#9a9da6;white-space:nowrap;font-variant-numeric:tabular-nums}
.fr3d-minitl{width:100%;height:46px;display:block;border-radius:8px;cursor:pointer;flex:0 0 46px;touch-action:none}
.fr3d-cardinfo{min-height:15px;font-size:11px;color:#9a9da6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fr3d-cardinfo[data-kind=warn]{color:#ffcf7d}.fr3d-cardinfo[data-kind=ok]{color:#9ee6b8}.fr3d-cardinfo[data-kind=busy]{color:#bfe9e2}
.fc-foot{display:flex;gap:7px}
.fc-foot .fr3d-btn{height:34px;border-radius:9px;font-weight:600;font-size:12.5px}
.fc-primary{flex:1;background:${ACCENT}!important;border-color:${ACCENT}!important;color:#0d1a1d!important}
.fc-auto{width:112px;background:#2a2b31;border:1px solid #3a3c43;color:#e6e7ea}
.fc-auto:disabled{opacity:.5}
.fr3d-card.fr3d-nomodel .fr3d-cardtl,.fr3d-card.fr3d-nomodel .fr3d-minitl{opacity:.4}
.fr3d-card.fr3d-editing .fr3d-open{opacity:.6}
`;

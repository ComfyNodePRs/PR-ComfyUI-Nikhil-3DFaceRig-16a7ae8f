// Timeline strip: transport buttons, frame ruler with playhead and key diamonds.
// It only draws and reports what the user did; the viewer owns the keys.
//
//   click / drag on the ruler ...... scrub
//   drag a diamond ................. move the key to another frame
//   right-click (diamond or ruler) . menu: Smooth / Linear / Hold, copy, paste, delete
//   wheel .......................... zoom around the mouse · Shift+wheel or middle-drag: pan
//   Shift+drag on the ruler ........ the part to loop (Shift+click: loop the whole clip again)

const ICONS = {
  start: "M3 3v10M13 3 5 8l8 5z",
  prevKey: "M10 3 4 8l6 5z M14.5 8 12.5 10 10.5 8 12.5 6z",
  prevFrame: "M11 3 5 8l6 5z",
  play: "M5 3l8 5-8 5z",
  pause: "M4 3h3v10H4zM9 3h3v10H9z",
  nextFrame: "M5 3l6 5-6 5z",
  nextKey: "M6 3l6 5-6 5z M1.5 8 3.5 6 5.5 8 3.5 10z",
  end: "M13 3v10M3 3l8 5-8 5z",
};
const KEY_COLORS = { smooth: "#f5c542", linear: "#f59342", hold: "#c9c9c9" };
const TRACK_H = 40;
const QUALITY_FILL = { 1: "#6b6b6b", 2: "#4fc36a", 3: "#e8c547", 4: "#e5534b", 5: "#5b8def", 6: "#b07cff" };

function icon(name) {
  return `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="${ICONS[name]}" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>`;
}

export class Timeline {
  constructor(hooks) {
    this.h = hooks;
    this.s = { frame: 0, frameCount: 120, fps: 24, keys: [], auto: false, loop: true, ghost: false, playing: false, canPaste: false, changed: false };
    this.view = null; // {v0, v1} visible frame range
    this.drag = null;
    this.selected = null;

    const el = (tag, cls, html) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (html !== undefined) e.innerHTML = html;
      return e;
    };
    const btn = (html, title, fn, cls = "") => {
      const b = el("button", `fr3d-btn fr3d-tlbtn ${cls}`, html);
      b.type = "button";
      b.title = title;
      b.onclick = fn;
      return b;
    };

    this.root = el("div", "fr3d-timeline");
    const row = el("div", "fr3d-tlrow");
    const transport = el("div", "fr3d-seg");
    transport.append(
      btn(icon("start"), "First frame (Home)", () => this.h.onFrame?.(0)),
      btn(icon("prevKey"), "Previous key (↓)", () => this.h.onJumpKey?.(-1)),
      btn(icon("prevFrame"), "Previous frame (←)", () => this.h.onFrame?.(this.s.frame - 1)),
      (this.playBtn = btn(icon("play"), "Play / pause (Space)", () => this.h.onPlay?.())),
      btn(icon("nextFrame"), "Next frame (→)", () => this.h.onFrame?.(this.s.frame + 1)),
      btn(icon("nextKey"), "Next key (↑)", () => this.h.onJumpKey?.(1)),
      btn(icon("end"), "Last frame (End)", () => this.h.onFrame?.(this.s.frameCount - 1)),
    );
    this.frameInput = el("input", "fr3d-tlframe");
    this.frameInput.type = "number";
    this.frameInput.min = "0";
    this.frameInput.step = "1";
    this.frameInput.title = "Current frame";
    this.frameInput.addEventListener("change", () => this.h.onFrame?.(Math.round(Number(this.frameInput.value) || 0)));
    this.frameInput.addEventListener("keydown", (e) => { if (e.key === "Enter") this.frameInput.blur(); });
    this.frameInfo = el("span", "fr3d-tlinfo");

    this.setKeyBtn = btn("◆ Set Key", "Store the face's pose on this frame (K)", () => this.h.onSetKey?.(), "fr3d-setkey");
    this.delKeyBtn = btn("Delete Key", "Remove the key on this frame (Shift+K)", () => this.h.onDeleteKey?.());
    this.autoBtn = btn("● Auto-key", "When on, every change you make is keyed on the current frame", () => this.h.onToggle?.("auto"), "fr3d-auto");
    this.loopBtn = btn("Loop", "Play in a loop. Shift+drag on the timeline to loop only that part (Shift+click: the whole clip again)", () => this.h.onToggle?.("loop"));
    this.speedBtn = btn("1×", "Playback speed: normal or half (H)", () => this.h.onSpeed?.(), "fr3d-speed");
    this.ghostBtn = btn("Ghosts", "Show faint outlines of the previous (blue) and next (green) key poses in the 2D view", () => this.h.onToggle?.("ghost"));
    this.fitBtn = btn("Fit", "Show the whole timeline (zoom with the mouse wheel over it)", () => { this.fitView(); this.draw(); });

    const spacer = el("span", "fr3d-tlspacer");
    row.append(transport, this.speedBtn, this.frameInput, this.frameInfo, spacer, this.setKeyBtn, this.delKeyBtn, this.autoBtn, this.loopBtn, this.ghostBtn, this.fitBtn);
    this.row = row;

    this.track = el("div", "fr3d-tltrack");
    this.canvas = el("canvas", "fr3d-tlcanvas");
    this.track.append(this.canvas);
    this.menu = el("div", "fr3d-tlmenu");
    this.menu.style.display = "none";
    this.root.append(row, this.track, this.menu);

    this.track.addEventListener("pointerdown", (e) => this.onDown(e));
    this.track.addEventListener("pointermove", (e) => this.onMove(e));
    this.track.addEventListener("pointerup", (e) => this.onUp(e));
    this.track.addEventListener("pointercancel", (e) => this.onUp(e));
    this.track.addEventListener("wheel", (e) => this.onWheel(e), { passive: false });
    this.track.addEventListener("contextmenu", (e) => e.preventDefault());
    this.onWindowDown = (e) => { if (this.menu.style.display !== "none" && !this.menu.contains(e.target)) this.closeMenu(); };
    window.addEventListener("pointerdown", this.onWindowDown, true);

    this.resizeObserver = new ResizeObserver(() => this.draw());
    this.resizeObserver.observe(this.track);
  }

  update(state) {
    const oldCount = this.s.frameCount;
    Object.assign(this.s, state);
    if (!this.view || oldCount !== this.s.frameCount) this.fitView();
    if (this.selected !== null && !this.s.keys.some((k) => k.frame === this.selected)) this.selected = null;
    const last = Math.max(0, this.s.frameCount - 1);
    if (document.activeElement !== this.frameInput) this.frameInput.value = String(this.s.frame);
    this.frameInput.max = String(last);
    const sec = this.s.fps > 0 ? (this.s.frame / this.s.fps).toFixed(2) : "0";
    this.frameInfo.textContent = `/ ${last} · ${sec}s · ${this.s.keys.length} key${this.s.keys.length === 1 ? "" : "s"}`;
    this.playBtn.innerHTML = icon(this.s.playing ? "pause" : "play");
    this.playBtn.classList.toggle("fr3d-on", this.s.playing);
    this.autoBtn.classList.toggle("fr3d-rec", this.s.auto);
    this.loopBtn.classList.toggle("fr3d-on", this.s.loop);
    const lr = this.s.loopRange;
    this.loopBtn.textContent = this.s.loop && lr ? `⟳ Loop ${lr[0]}–${lr[1]}` : "Loop";
    this.speedBtn.textContent = this.s.speed === 0.5 ? "½×" : "1×";
    this.speedBtn.classList.toggle("fr3d-on", this.s.speed === 0.5);
    this.ghostBtn.classList.toggle("fr3d-on", this.s.ghost);
    const onKey = this.s.keys.some((k) => k.frame === this.s.frame);
    this.delKeyBtn.disabled = !onKey;
    this.setKeyBtn.classList.toggle("fr3d-pending", !!this.s.changed);
    this.draw();
  }

  setEnabled(on) {
    for (const b of this.root.querySelectorAll("button, input")) b.disabled = !on;
    if (on) this.update({});
    this.root.classList.toggle("fr3d-disabled", !on);
  }

  // ------------------------------------------------------------- view ----
  fitView() {
    const n = Math.max(1, this.s.frameCount);
    this.view = { v0: -0.5 - n * 0.01, v1: n - 0.5 + n * 0.01 };
  }

  getView() { return this.view ? { ...this.view } : null; }
  setView(v) { if (v && Number.isFinite(v.v0) && Number.isFinite(v.v1) && v.v1 > v.v0) this.view = { v0: v.v0, v1: v.v1 }; this.draw(); }

  width() { return this.track.clientWidth || 1; }
  xOf(f) { const { v0, v1 } = this.view; return ((f - v0) / (v1 - v0)) * this.width(); }
  fOf(x) { const { v0, v1 } = this.view; return v0 + (x / this.width()) * (v1 - v0); }

  local(e) {
    const r = this.track.getBoundingClientRect();
    const s = this.width() / (r.width || 1);
    return { x: (e.clientX - r.left) * s, y: (e.clientY - r.top) * s };
  }

  keyAt(x) {
    let best = null;
    let bestD = 8;
    for (const k of this.s.keys) {
      const d = Math.abs(this.xOf(k.frame) - x);
      if (d <= bestD) { best = k; bestD = d; }
    }
    return best;
  }

  clampFrame(f) { return Math.min(Math.max(Math.round(f), 0), Math.max(0, this.s.frameCount - 1)); }

  // ----------------------------------------------------------- events ----
  onDown(e) {
    if (this.root.classList.contains("fr3d-disabled")) return;
    e.preventDefault();
    e.stopPropagation();
    this.closeMenu();
    const p = this.local(e);
    if (e.button === 2) {
      const k = this.keyAt(p.x);
      if (k) this.selected = k.frame;
      this.openMenu(k ? k.frame : this.clampFrame(this.fOf(p.x)), !!k, e);
      this.draw();
      return;
    }
    try { this.track.setPointerCapture(e.pointerId); } catch { /* fine */ }
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      this.drag = { mode: "pan", id: e.pointerId, x: p.x, view: { ...this.view } };
      return;
    }
    if (e.button === 0 && e.shiftKey) { // the part to loop
      const f = this.clampFrame(this.fOf(p.x));
      this.drag = { mode: "range", id: e.pointerId, a: f, b: f, x0: p.x };
      this.draw();
      return;
    }
    if (e.button !== 0) return;
    const k = this.keyAt(p.x);
    if (k) {
      this.selected = k.frame;
      this.drag = { mode: "key", id: e.pointerId, from: k.frame, to: k.frame, x0: p.x, moved: false };
      this.draw();
      return;
    }
    this.selected = null;
    this.drag = { mode: "scrub", id: e.pointerId };
    this.h.onFrame?.(this.clampFrame(this.fOf(p.x)), { scrub: true });
  }

  onMove(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    if (e.buttons === 0) { this.onUp(e); return; }
    const p = this.local(e);
    if (d.mode === "scrub") {
      this.h.onFrame?.(this.clampFrame(this.fOf(p.x)), { scrub: true });
    } else if (d.mode === "key") {
      if (Math.abs(p.x - d.x0) > 3) d.moved = true;
      if (d.moved) { d.to = this.clampFrame(this.fOf(p.x)); this.draw(); }
    } else if (d.mode === "range") {
      d.b = this.clampFrame(this.fOf(p.x));
      this.draw();
    } else if (d.mode === "pan") {
      const span = d.view.v1 - d.view.v0;
      const df = ((p.x - d.x) / this.width()) * span;
      this.view = { v0: d.view.v0 - df, v1: d.view.v1 - df };
      this.draw();
    }
  }

  onUp(e) {
    const d = this.drag;
    if (!d || (e?.pointerId !== undefined && e.pointerId !== d.id)) return;
    this.drag = null;
    try { this.track.releasePointerCapture(d.id); } catch { /* fine */ }
    if (d.mode === "key") {
      if (d.moved && d.to !== d.from) {
        this.selected = d.to;
        this.h.onMoveKey?.(d.from, d.to);
      } else {
        this.h.onFrame?.(d.from); // a click on a key jumps to it
      }
    } else if (d.mode === "scrub") {
      this.h.onScrubEnd?.();
    } else if (d.mode === "range") {
      const a = Math.min(d.a, d.b), b = Math.max(d.a, d.b);
      this.h.onLoopRange?.(b - a >= 2 ? [a, b] : null);
    }
    this.draw();
  }

  onWheel(e) {
    e.preventDefault();
    e.stopPropagation();
    const p = this.local(e);
    const { v0, v1 } = this.view;
    const span = v1 - v0;
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const df = ((e.shiftKey ? e.deltaY : e.deltaX) / this.width()) * span;
      this.view = { v0: v0 + df, v1: v1 + df };
    } else {
      const at = this.fOf(p.x);
      const n = Math.max(1, this.s.frameCount);
      const newSpan = Math.min(Math.max(span * Math.exp(e.deltaY * 0.0015), 8), n * 4 + 8);
      const k = (at - v0) / span;
      this.view = { v0: at - k * newSpan, v1: at - k * newSpan + newSpan };
    }
    this.h.onViewChanged?.();
    this.draw();
  }

  // ------------------------------------------------------------- menu ----
  openMenu(frame, onKey, e) {
    const key = this.s.keys.find((k) => k.frame === frame);
    const items = [];
    if (onKey && key) {
      items.push({ label: `Key on frame ${frame}`, header: true });
      for (const [mode, label] of [["smooth", "Smooth (ease in/out)"], ["linear", "Linear (constant speed)"], ["hold", "Hold (jump to next key)"]]) {
        items.push({ label, checked: key.interp === mode, act: () => this.h.onInterp?.(frame, mode) });
      }
      items.push({ sep: true });
      items.push({ label: "Copy pose  (Ctrl+C)", act: () => this.h.onCopy?.(frame) });
      items.push({ label: "Paste pose here  (Ctrl+V)", disabled: !this.s.canPaste, act: () => this.h.onPaste?.(frame) });
      items.push({ label: "Delete key  (Shift+K)", act: () => this.h.onDeleteKey?.(frame) });
    } else {
      items.push({ label: `Frame ${frame}`, header: true });
      items.push({ label: "Set key here  (K)", act: () => { this.h.onFrame?.(frame); this.h.onSetKey?.(); } });
      items.push({ label: "Paste pose here  (Ctrl+V)", disabled: !this.s.canPaste, act: () => this.h.onPaste?.(frame) });
    }
    this.menu.innerHTML = "";
    for (const it of items) {
      if (it.sep) { this.menu.append(Object.assign(document.createElement("div"), { className: "fr3d-tlmenu-sep" })); continue; }
      const row = document.createElement("div");
      row.className = it.header ? "fr3d-tlmenu-head" : `fr3d-tlmenu-item${it.disabled ? " fr3d-off" : ""}`;
      row.textContent = (it.checked ? "✓ " : it.header ? "" : "   ") + it.label;
      if (it.act && !it.disabled) {
        row.addEventListener("pointerdown", (ev) => { ev.stopPropagation(); ev.preventDefault(); });
        row.addEventListener("click", (ev) => { ev.stopPropagation(); this.closeMenu(); it.act(); });
      }
      this.menu.append(row);
    }
    const r = this.root.getBoundingClientRect();
    const s = (this.root.clientWidth || 1) / (r.width || 1);
    this.menu.style.display = "block";
    const mw = this.menu.offsetWidth;
    const mh = this.menu.offsetHeight;
    const x = Math.min((e.clientX - r.left) * s, this.root.clientWidth - mw - 4);
    const y = Math.max((e.clientY - r.top) * s - mh - 4, 2);
    this.menu.style.left = `${Math.max(2, x)}px`;
    this.menu.style.top = `${y}px`;
  }

  closeMenu() { this.menu.style.display = "none"; }

  // ------------------------------------------------------------- draw ----
  draw() {
    if (!this.view) return;
    const W = this.width();
    const H = TRACK_H;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (this.canvas.width !== Math.round(W * dpr) || this.canvas.height !== Math.round(H * dpr)) {
      this.canvas.width = Math.round(W * dpr);
      this.canvas.height = Math.round(H * dpr);
    }
    const g = this.canvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.fillStyle = "#181818";
    g.fillRect(0, 0, W, H);
    const last = Math.max(0, this.s.frameCount - 1);
    const xa = this.xOf(-0.5);
    const xb = this.xOf(last + 0.5);
    g.fillStyle = "#242424";
    g.fillRect(xa, 0, xb - xa, H);
    // the part to loop (or the one being dragged)
    const lr = this.drag?.mode === "range" ? [Math.min(this.drag.a, this.drag.b), Math.max(this.drag.a, this.drag.b)] : this.s.loop ? this.s.loopRange : null;
    if (lr) {
      const x0 = this.xOf(lr[0] - 0.5), x1 = this.xOf(lr[1] + 0.5);
      g.fillStyle = "rgba(61,111,216,.22)";
      g.fillRect(x0, 0, x1 - x0, H);
      g.fillStyle = "#4f80ea";
      g.fillRect(x0, 0, 1.5, H);
      g.fillRect(x1 - 1.5, 0, 1.5, H);
    }

    // ticks + labels
    const pxPerFrame = W / (this.view.v1 - this.view.v0);
    const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
    const step = steps.find((s) => s * pxPerFrame >= 48) || 10000;
    const minor = step >= 5 && (step / 5) * pxPerFrame >= 6 ? step / 5 : step;
    g.font = "10px system-ui, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "top";
    const fStart = Math.max(0, Math.ceil(this.view.v0 / minor) * minor);
    for (let f = fStart; f <= Math.min(last, this.view.v1); f += minor) {
      const x = Math.round(this.xOf(f)) + 0.5;
      const major = f % step === 0;
      g.strokeStyle = major ? "#4a4a4a" : "#2f2f2f";
      g.beginPath();
      g.moveTo(x, major ? 12 : 16);
      g.lineTo(x, H);
      g.stroke();
      if (major) {
        g.fillStyle = "#8a8a8a";
        g.fillText(String(f), x, 1);
      }
    }

    // which video frames are ready: grey = on the server, green = loaded here
    if (this.s.videoCount > 0 && this.s.frameState) {
      for (let x = 0; x < W; x += 2) {
        const f = Math.round(this.fOf(x));
        if (f < 0 || f > last || f >= this.s.videoCount) continue;
        const st = this.s.frameState(f);
        g.fillStyle = st === 2 ? "#3f8f4f" : st === 1 ? "#4a4a4a" : "#2a2a2a";
        g.fillRect(x, H - 3, 2, 3);
      }
    }

    // tracking quality (stage 4): green good · yellow so-so · red check this · grey no face found
    if (this.s.quality?.length) {
      for (let x = 0; x < W; x += 2) {
        const f = Math.round(this.fOf(x));
        const q = f >= 0 && f <= last ? this.s.quality[f] : 0;
        if (!q) continue;
        g.fillStyle = QUALITY_FILL[q] || "#555";
        g.fillRect(x, H - 8, 2, 4);
      }
    }
    // expressions (B1a): green sure · yellow unsure · red turned too far (held) · grey no face (held)
    if (this.s.exprQuality?.length) {
      const EXPR_FILL = { 1: "#5d6068", 2: "#3fae5c", 3: "#d8b13a", 4: "#d9534b" };
      for (let x = 0; x < W; x += 2) {
        const f = Math.round(this.fOf(x));
        const q = f >= 0 && f <= last ? this.s.exprQuality[f] : 0;
        if (!q) continue;
        g.fillStyle = EXPR_FILL[q] || "#555";
        g.fillRect(x, H - 15, 2, 4);
      }
    }
    // face keys (B1b): your expression fixes
    for (const f of this.s.faceKeys || []) {
      const x = this.xOf(f);
      if (x < -4 || x > W + 4) continue;
      g.fillStyle = "#e8c547";
      g.beginPath();
      g.moveTo(x, H - 24); g.lineTo(x + 3.5, H - 20.5); g.lineTo(x, H - 17); g.lineTo(x - 3.5, H - 20.5);
      g.closePath();
      g.fill();
    }
    // frames you marked hidden (stage 4.2): hatched
    for (const [a, b] of this.s.hiddenRanges || []) {
      const x0 = this.xOf(a - 0.5), x1 = this.xOf(b + 0.5);
      if (x1 < 0 || x0 > W) continue;
      g.save();
      g.beginPath();
      g.rect(x0, H - 9, x1 - x0, 6);
      g.clip();
      // thin stripes over the colour underneath (grey = hidden, blue = moves with another head stay visible)
      g.fillStyle = "rgba(0,0,0,.25)";
      g.fillRect(x0, H - 9, x1 - x0, 6);
      g.strokeStyle = "rgba(255,255,255,.6)";
      g.lineWidth = 1;
      for (let x = x0 - 6; x < x1 + 6; x += 5) { g.beginPath(); g.moveTo(x, H - 3); g.lineTo(x + 6, H - 9); g.stroke(); }
      g.restore();
    }
    // frames where the subject mask looks broken (stage 4.3): ignored by tracking
    for (const f of this.s.maskBroken || []) {
      const x = this.xOf(f);
      if (x < -2 || x > W + 2) continue;
      g.fillStyle = "#ff9628";
      g.fillRect(Math.round(x) - 1, H - 12, 3, 3);
    }
    // anchors (stage 4): where you lined the face up by hand for tracking
    for (const f of this.s.anchors || []) {
      const x = this.xOf(f);
      if (x < -8 || x > W + 8) continue;
      g.strokeStyle = "rgba(61,224,255,.55)";
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(Math.round(x) + 0.5, 12);
      g.lineTo(Math.round(x) + 0.5, H - 8);
      g.stroke();
      g.beginPath();
      g.arc(x, 16.5, 4, 0, Math.PI * 2);
      g.fillStyle = "#3de0ff";
      g.fill();
      g.lineWidth = 1;
      g.strokeStyle = "#000";
      g.stroke();
    }

    // keys
    const keyY = 27;
    // other layers' keys: small and faint, in their layer colour (not clickable)
    for (const k of this.s.otherKeys || []) {
      const x = this.xOf(k.frame);
      if (x < -6 || x > W + 6) continue;
      g.save();
      g.globalAlpha = 0.4;
      g.fillStyle = k.color;
      g.translate(x, keyY + 7);
      g.beginPath();
      g.moveTo(0, -3.5); g.lineTo(3.5, 0); g.lineTo(0, 3.5); g.lineTo(-3.5, 0); g.closePath();
      g.fill();
      g.restore();
    }
    // weight keys of the selected layer: small circles along the top
    for (const f of this.s.weightKeys || []) {
      const x = this.xOf(f);
      if (x < -6 || x > W + 6) continue;
      g.beginPath();
      g.arc(x, 16, 3, 0, Math.PI * 2);
      g.fillStyle = this.s.keyColor || "#ddd";
      g.fill();
      g.lineWidth = 1;
      g.strokeStyle = "#000";
      g.stroke();
    }
    // the selected layer's keys: layer colour; shape = in-between mode
    //   diamond = Smooth · diamond with a bar = Linear · square = Hold
    const drawKey = (frame, interp, selected, ghost) => {
      const x = this.xOf(frame);
      if (x < -10 || x > W + 10) return;
      g.save();
      g.translate(x, keyY);
      g.globalAlpha = ghost ? 0.45 : 1;
      g.fillStyle = this.s.keyColor || KEY_COLORS[interp] || KEY_COLORS.smooth;
      g.strokeStyle = selected ? "#ffffff" : "#000000";
      g.lineWidth = selected ? 2 : 1;
      g.beginPath();
      if (interp === "hold") g.rect(-4.5, -4.5, 9, 9);
      else { g.moveTo(0, -6); g.lineTo(6, 0); g.lineTo(0, 6); g.lineTo(-6, 0); g.closePath(); }
      g.fill();
      g.stroke();
      if (interp === "linear") {
        g.strokeStyle = "rgba(0,0,0,.75)";
        g.lineWidth = 1.6;
        g.beginPath();
        g.moveTo(-3, 0);
        g.lineTo(3, 0);
        g.stroke();
      }
      g.restore();
    };
    const d = this.drag;
    for (const k of this.s.keys) {
      const moving = d?.mode === "key" && d.moved && d.from === k.frame;
      drawKey(k.frame, k.interp, this.selected === k.frame && !moving, moving);
    }
    if (d?.mode === "key" && d.moved) {
      const k = this.s.keys.find((x) => x.frame === d.from);
      if (k) drawKey(d.to, k.interp, true, false);
    }

    // playhead
    const px = Math.round(this.xOf(this.s.frame)) + 0.5;
    g.strokeStyle = "#4f8cff";
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(px, 12);
    g.lineTo(px, H);
    g.stroke();
    const label = String(this.s.frame);
    const lw = Math.max(18, g.measureText(label).width + 8);
    g.fillStyle = "#4f8cff";
    g.fillRect(px - lw / 2, 0, lw, 12);
    g.fillStyle = "#fff";
    g.fillText(label, px, 1);
  }

  dispose() {
    window.removeEventListener("pointerdown", this.onWindowDown, true);
    this.resizeObserver.disconnect();
    this.root.remove();
  }
}

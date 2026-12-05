// Graph editor (stage T2.2a): the head's tracked curves in a panel docked at the side of the screen.
// Dots = what the tracker measured (coloured like the Track strip), line = what the head does now (with your edits).
// Drag on empty graph to select frames; drag the line to sculpt it; click to go to a frame.
import * as C from "./curves.js";
import { QUALITY_COLORS } from "./tracker.js";

const CSS = `
.fr3d-ge{position:fixed;right:12px;top:70px;width:520px;height:380px;z-index:10050;background:#1e1f22;color:#ddd;
  border:1px solid #3a3b40;border-radius:8px;display:flex;flex-direction:column;font:12px sans-serif;box-shadow:0 6px 24px #0008}
.fr3d-ge-head{display:flex;align-items:center;gap:8px;padding:6px 8px;border-bottom:1px solid #333;cursor:move;user-select:none}
.fr3d-ge-head b{font-weight:500;flex:1}
.fr3d-ge-row{display:flex;gap:4px;align-items:center;padding:5px 8px;border-bottom:1px solid #2c2d31;flex-wrap:wrap}
.fr3d-ge button{background:#2b2c30;color:#ddd;border:1px solid #44454b;border-radius:5px;padding:3px 8px;font:12px sans-serif;cursor:pointer}
.fr3d-ge button:hover{background:#36373c}
.fr3d-ge button.on{background:#3d4a5e;border-color:#5b7bb0}
.fr3d-ge-main{flex:1;display:flex;min-height:0}
.fr3d-ge-ch{width:112px;border-right:1px solid #2c2d31;padding:4px;display:flex;flex-direction:column;gap:2px}
.fr3d-ge-ch div{padding:4px 6px;border-radius:5px;cursor:pointer;display:flex;gap:6px;align-items:center;color:#aaa}
.fr3d-ge-ch div.on{background:#34363b;color:#fff}
.fr3d-ge-ch i{width:9px;height:9px;border-radius:2px;display:inline-block}
.fr3d-ge-ch div.ed::after{content:"•";color:#e8c547;margin-left:auto}
.fr3d-ge canvas{flex:1;min-width:0;cursor:crosshair}
.fr3d-ge-foot{padding:4px 8px;color:#999;border-top:1px solid #2c2d31;min-height:16px}
.fr3d-ge-size{position:absolute;left:0;bottom:0;width:14px;height:14px;cursor:nesw-resize}
`;

export class GraphEditor {
  constructor(viewer) {
    this.v = viewer;
    this.ch = "turn";
    this.sel = null; // [lo, hi] frames
    this.strength = 5;
    this.el = null;
  }
  get tracker() { return this.v.tracker; }
  get isOpen() { return !!this.el; }
  toggle() { this.isOpen ? this.close() : this.open(); }

  open() {
    if (this.el) return;
    if (!document.getElementById("fr3d-ge-css")) {
      const s = document.createElement("style"); s.id = "fr3d-ge-css"; s.textContent = CSS; document.head.append(s);
    }
    const e = (tag, cls, txt) => { const x = document.createElement(tag); if (cls) x.className = cls; if (txt != null) x.textContent = txt; return x; };
    const el = this.el = e("div", "fr3d-ge");
    const head = e("div", "fr3d-ge-head");
    head.append(e("b", null, "Graph editor — head"));
    const close = e("button", null, "✕"); close.title = "Close"; close.onclick = () => this.close();
    head.append(close);
    const tools = e("div", "fr3d-ge-row");
    const tool = (label, tip, fn) => { const b = e("button", null, label); b.title = tip; b.onclick = () => this.edit(fn); tools.append(b); return b; };
    tool("Smooth", "Smooth the selected frames (or all). Strength = how much.", (cur, lo, hi) => C.smooth(cur, lo, hi, this.strength));
    tool("Remove spikes", "Put single-frame jumps back in line. Higher strength catches smaller jumps.", (cur, lo, hi) => C.removeSpikes(cur, lo, hi, this.strength));
    tool("Hold still", "Keep the head still over the selected frames, easing in and out", (cur, lo, hi) => C.holdStill(cur, lo, hi));
    tool("Back to tracked", "Remove your edits on the selected frames (or all)", (cur, lo, hi, base) => cur.map((v, i) => (i < lo || i > hi ? v : base[i])));
    const fit = e("button", null, "Fit"); fit.title = "Show the whole clip (mouse wheel zooms, Alt / right-drag pans)";
    fit.onclick = () => { this.view = null; this.draw(); };
    tools.append(fit);
    const all = e("button", null, "All 6"); all.title = "Apply the tools to all six curves at once";
    all.onclick = () => { this.allCh = !this.allCh; all.classList.toggle("on", this.allCh); };
    tools.append(all);
    tools.append(e("span", null, " Strength "));
    const sl = e("input"); sl.type = "range"; sl.min = 1; sl.max = 10; sl.step = 1; sl.value = this.strength; sl.style.width = "80px";
    const sv = e("span", null, String(this.strength));
    sl.oninput = () => { this.strength = +sl.value; sv.textContent = sl.value; };
    tools.append(sl, sv);
    const main = e("div", "fr3d-ge-main");
    this.chList = e("div", "fr3d-ge-ch");
    for (const c of C.CHANNELS) {
      const d = e("div"); d.dataset.ch = c.id;
      const sw = e("i"); sw.style.background = c.color;
      d.append(sw, document.createTextNode(c.label));
      d.onclick = () => { this.ch = c.id; this.draw(); };
      this.chList.append(d);
    }
    this.canvas = e("canvas");
    main.append(this.chList, this.canvas);
    this.foot = e("div", "fr3d-ge-foot");
    const size = e("div", "fr3d-ge-size");
    el.append(head, tools, main, this.foot, size);
    document.body.append(el);
    this.drag(head, size);
    this.mouse();
    this.ready();
    this.lastFrame = -1;
    this.timer = setInterval(() => { if (this.v.frame !== this.lastFrame) this.draw(); }, 120);
    this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(this.canvas);
    this.draw();
    this.v.graphBtn?.classList.add("fr3d-on");
  }

  close() {
    if (!this.el) return;
    clearInterval(this.timer); this.ro?.disconnect();
    this.el.remove(); this.el = null;
    this.v.graphBtn?.classList.remove("fr3d-on");
  }

  /** The curves need the tracked rows before your edits: rebuild them once if this session has not tracked yet. */
  ready() {
    const t = this.tracker;
    if (t && !t.baseRows && t.raw && t.trackLayer()) { try { t.apply(); } catch (err) { console.warn("[3D Face Rig] graph editor", err); } }
  }

  data() {
    const t = this.tracker;
    if (!t?.baseRows?.length || !t.trackLayer()) return null;
    const start = t.raw.start;
    const base = C.channelsOf(t.baseRows), cur = C.channelsOf(t.trackLayer().anim.rows);
    return { start, n: t.baseRows.length, base, cur };
  }

  // ------------------------------------------------------------ editing ----
  edit(fn) {
    const t = this.tracker, d = this.data();
    if (!d) return this.say("Track the head first (Track tab ▶ Track)");
    const [lo, hi] = this.sel ? [this.sel[0] - d.start, this.sel[1] - d.start] : [0, d.n - 1];
    const L = Math.max(0, lo), H = Math.min(d.n - 1, hi);
    if (H < L) return this.say("The selection is outside the tracked frames");
    this.v.pushUndo();
    for (const id of this.allCh ? C.CHANNELS.map((c) => c.id) : [this.ch]) this.store(d, id, fn(d.cur[id], L, H, d.base[id]));
    t.refreshEdits();
    this.draw();
  }

  /** New curve values -> offsets from the tracked curve. */
  store(d, id, vals) {
    const t = this.tracker;
    const m = (t.curveEdits[id] = t.curveEdits[id] || {});
    for (let i = 0; i < d.n; i++) {
      const off = vals[i] - d.base[id][i];
      if (Math.abs(off) < 1e-6) delete m[d.start + i]; else m[d.start + i] = +off.toFixed(5);
    }
    if (!Object.keys(m).length) delete t.curveEdits[id];
  }

  say(s) { if (this.foot) this.foot.textContent = s; }

  // -------------------------------------------------------------- mouse ----
  /** The frames shown, as indices [a, b] into the curve (zoom / pan); the whole clip when not zoomed. */
  span(d) {
    if (!this.view) return [0, d.n - 1];
    let [a, b] = this.view;
    const w = Math.min(d.n - 1, Math.max(8, b - a));
    a = Math.max(0, Math.min(d.n - 1 - w, a));
    return [a, a + w];
  }

  geom(d) {
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    const [a, b] = this.span(d);
    const lo_i = Math.max(0, Math.floor(a)), hi_i = Math.min(d.n - 1, Math.ceil(b));
    const vals = d.base[this.ch].slice(lo_i, hi_i + 1).concat(d.cur[this.ch].slice(lo_i, hi_i + 1));
    let mn = Math.min(...vals), mx = Math.max(...vals);
    if (this.lock) [mn, mx] = this.lock;
    const pad = Math.max(1e-3, (mx - mn) * 0.08);
    const lo = mn - pad, hi = mx + pad;
    const sp = Math.max(1, b - a);
    return { W, H, lo, hi, a, b, lo_i, hi_i, X: (i) => 10 + ((i - a) * (W - 20)) / sp, Y: (v) => H - 16 - ((v - lo) / (hi - lo)) * (H - 30),
      I: (x) => Math.round(a + ((x - 10) / (W - 20)) * sp), V: (y) => lo + ((H - 16 - y) / (H - 30)) * (hi - lo) };
  }

  mouse() {
    const cv = this.canvas;
    const pos = (ev) => { const b = cv.getBoundingClientRect(); return [ev.clientX - b.left, ev.clientY - b.top]; };
    // zoom: mouse wheel (round the mouse); pan: Alt / middle / right drag; Fit: back to the whole clip
    cv.addEventListener("wheel", (ev) => {
      const d = this.data(); if (!d) return;
      ev.preventDefault();
      const g = this.geom(d), [x] = pos(ev);
      const at = g.a + ((x - 10) / (g.W - 20)) * (g.b - g.a);
      const f = ev.deltaY > 0 ? 1.25 : 0.8;
      const w = Math.max(8, Math.min(d.n - 1, (g.b - g.a) * f));
      const a = at - ((at - g.a) / Math.max(1e-9, g.b - g.a)) * w;
      this.view = w >= d.n - 1 ? null : [a, a + w];
      this.draw();
    }, { passive: false });
    cv.addEventListener("contextmenu", (ev) => ev.preventDefault());
    cv.addEventListener("pointerdown", (ev) => {
      const d = this.data(); if (!d) return;
      const g = this.geom(d), [x, y] = pos(ev);
      if (ev.altKey || ev.button === 1 || ev.button === 2) {
        cv.setPointerCapture(ev.pointerId);
        this.op = { kind: "pan", x0: x, a0: g.a, b0: g.b, d };
        return;
      }
      const i = Math.max(0, Math.min(d.n - 1, g.I(x)));
      cv.setPointerCapture(ev.pointerId);
      const onLine = Math.abs(g.Y(d.cur[this.ch][i]) - y) < 7;
      if (onLine && !ev.shiftKey) {
        // sculpt: drag the line, neighbours follow (radius grows with Strength)
        this.v.pushUndo();
        const startVals = d.cur[this.ch].slice(), v0 = g.V(y);
        this.lock = [g.lo, g.hi];
        this.op = { kind: "sculpt", i, startVals, v0, d };
      } else {
        this.op = { kind: "select", i0: i, x0: x, d };
        this.sel = null;
      }
    });
    cv.addEventListener("pointermove", (ev) => {
      const o = this.op; if (!o) return;
      const g = this.geom(o.d), [x, y] = pos(ev);
      if (o.kind === "pan") {
        const df = ((x - o.x0) / (g.W - 20)) * (o.b0 - o.a0);
        this.view = [o.a0 - df, o.b0 - df];
        this.draw();
        return;
      }
      if (o.kind === "sculpt") {
        const vals = C.sculpt(o.startVals, o.i, g.V(y) - o.v0, this.strength * 1.5);
        this.store(o.d, this.ch, vals);
        this.tracker.refreshEdits();
        this.draw();
      } else if (Math.abs(x - o.x0) > 3) {
        const j = Math.max(0, Math.min(o.d.n - 1, g.I(x)));
        this.sel = [o.d.start + Math.min(o.i0, j), o.d.start + Math.max(o.i0, j)];
        this.draw();
      }
    });
    cv.addEventListener("pointerup", () => {
      const o = this.op; this.op = null; this.lock = null;
      if (o?.kind === "select" && !this.sel) this.v.setFrame(o.d.start + o.i0);
      this.draw();
    });
    cv.addEventListener("dblclick", () => { this.sel = null; this.draw(); });
  }

  drag(head, size) {
    const el = this.el;
    head.addEventListener("pointerdown", (ev) => {
      if (ev.target.tagName === "BUTTON") return;
      const r = el.getBoundingClientRect(), x0 = ev.clientX, y0 = ev.clientY;
      const mv = (e) => { el.style.left = r.left + e.clientX - x0 + "px"; el.style.top = Math.max(0, r.top + e.clientY - y0) + "px"; el.style.right = "auto"; };
      const up = () => { removeEventListener("pointermove", mv); removeEventListener("pointerup", up); };
      addEventListener("pointermove", mv); addEventListener("pointerup", up);
    });
    size.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      const r = el.getBoundingClientRect(), x0 = ev.clientX, y0 = ev.clientY;
      const mv = (e) => {
        const w = Math.max(360, r.width - (e.clientX - x0));
        el.style.width = w + "px"; el.style.left = r.right - w + "px"; el.style.right = "auto";
        el.style.height = Math.max(240, r.height + e.clientY - y0) + "px";
      };
      const up = () => { removeEventListener("pointermove", mv); removeEventListener("pointerup", up); };
      addEventListener("pointermove", mv); addEventListener("pointerup", up);
    });
  }

  // --------------------------------------------------------------- draw ----
  draw() {
    if (!this.el) return;
    const t = this.tracker;
    for (const d of this.chList.children) {
      d.classList.toggle("on", d.dataset.ch === this.ch);
      d.classList.toggle("ed", !!t?.curveEdits?.[d.dataset.ch]);
    }
    const cv = this.canvas, W = cv.clientWidth, H = cv.clientHeight, dpr = devicePixelRatio || 1;
    if (!W || !H) return;
    cv.width = W * dpr; cv.height = H * dpr;
    const g2 = cv.getContext("2d"); g2.setTransform(dpr, 0, 0, dpr, 0, 0); g2.clearRect(0, 0, W, H);
    this.lastFrame = this.v.frame;
    const d = this.data();
    if (!d) { g2.fillStyle = "#888"; g2.fillText("Track the head first (Track tab ▶ Track), then the curves show here.", 12, 24); return; }
    const g = this.geom(d), c = C.CHANNELS.find((x) => x.id === this.ch);
    if (this.sel) { g2.fillStyle = "#2f4560"; g2.fillRect(g.X(this.sel[0] - d.start), 0, Math.max(2, g.X(this.sel[1] - d.start) - g.X(this.sel[0] - d.start)), H); }
    // zero line + frame ruler
    g2.strokeStyle = "#333"; g2.beginPath(); if (g.lo < 0 && g.hi > 0) { g2.moveTo(0, g.Y(0)); g2.lineTo(W, g.Y(0)); } g2.stroke();
    g2.fillStyle = "#777"; g2.font = "11px sans-serif";
    const step2 = Math.max(1, Math.ceil((g.b - g.a) / 8 / 5) * 5);
    for (let i = Math.ceil(g.a / step2) * step2; i <= g.b; i += step2) g2.fillText(String(d.start + i), g.X(i) + 2, H - 3);
    g2.fillText(`${g.hi.toFixed(1)}${c.unit}`, 4, 11); g2.fillText(`${g.lo.toFixed(1)}${c.unit}`, 4, H - 18);
    // tracked dots
    const q = t.quality || [];
    for (let i = g.lo_i; i <= g.hi_i; i++) {
      g2.fillStyle = QUALITY_COLORS[q[d.start + i]] || "#6b6b6b";
      g2.beginPath(); g2.arc(g.X(i), g.Y(d.base[this.ch][i]), 2.2, 0, 7); g2.fill();
    }
    // the curve now
    g2.strokeStyle = c.color; g2.lineWidth = 2; g2.beginPath();
    for (let i = g.lo_i; i <= g.hi_i; i++) { const v = d.cur[this.ch][i]; i > g.lo_i ? g2.lineTo(g.X(i), g.Y(v)) : g2.moveTo(g.X(i), g.Y(v)); }
    g2.stroke();
    // playhead
    const f = this.v.frame - d.start;
    if (f >= 0 && f < d.n) {
      g2.strokeStyle = "#e8c547"; g2.lineWidth = 1; g2.beginPath(); g2.moveTo(g.X(f), 0); g2.lineTo(g.X(f), H); g2.stroke();
      if (!this.op) this.say(`Frame ${this.v.frame}: ${c.label} ${d.cur[this.ch][f].toFixed(2)}${c.unit}` +
        (Math.abs(d.cur[this.ch][f] - d.base[this.ch][f]) > 1e-6 ? ` (tracked ${d.base[this.ch][f].toFixed(2)})` : "") +
        (this.sel ? ` · selected ${this.sel[0]}–${this.sel[1]}` : " · drag to select, drag the line to sculpt, wheel to zoom"));
    }
  }
}

// Photoshop-style "box" handles for the 2D view.
// Drawn as an SVG layer on top of the 2D view, so they never end up in the output.
//
//   corners ........ scale (around the pivot)
//   top knob ....... tilt (ear to shoulder)
//   left/right ↔ ... turn left/right
//   bottom ↕ ....... nod up/down
//   orange dot ..... pivot (the face stays where it is)
//   anywhere else .. drag = move (handled by the 2D view itself)

import { THREE } from "./lib/facerig_three.js";

const NS = "http://www.w3.org/2000/svg";
const TURN_SPEED = 0.5 * THREE.MathUtils.DEG2RAD; // per px
const KNOB_GAP = 30;
const MIN_BOX = 24;

export class BoxHandles2D {
  constructor(viewer, container) {
    this.v = viewer;
    this.drag = null;

    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "fr3d-box2d");
    container.append(svg);
    this.svg = svg;

    const mk = (tag, attrs, parent = svg) => {
      const e = document.createElementNS(NS, tag);
      for (const [k, val] of Object.entries(attrs)) e.setAttribute(k, val);
      parent.append(e);
      return e;
    };
    this.boxEl = mk("rect", { class: "fr3d-box2d-frame" });
    this.stemEl = mk("line", { class: "fr3d-box2d-stem" });

    this.handles = {};
    const handle = (kind, title, draw) => {
      const g = mk("g", { class: `fr3d-h fr3d-h-${kind}`, "data-kind": kind });
      const t = mk("title", {}, g);
      t.textContent = title;
      draw(g, mk);
      this.handles[kind] = g;
      return g;
    };
    for (const c of ["nw", "ne", "sw", "se"]) {
      handle(c, "Drag to scale (around the orange pivot)", (g) => mk("rect", { x: -5.5, y: -5.5, width: 11, height: 11, rx: 2 }, g));
    }
    handle("tilt", "Drag around to tilt (ear to shoulder)", (g) => {
      mk("circle", { r: 8 }, g);
      mk("path", { d: "M -4 -1 A 4 4 0 1 1 1 3.5 M 1 3.5 l 0.5 -3 M 1 3.5 l -3 -0.8", class: "fr3d-glyph" }, g);
    });
    const hArrow = "M -6 0 L 6 0 M -6 0 l 3 -3 M -6 0 l 3 3 M 6 0 l -3 -3 M 6 0 l -3 3";
    const vArrow = "M 0 -6 L 0 6 M 0 -6 l -3 3 M 0 -6 l 3 3 M 0 6 l -3 -3 M 0 6 l 3 -3";
    handle("turnL", "Drag left/right to turn the face", (g) => { mk("circle", { r: 9 }, g); mk("path", { d: hArrow, class: "fr3d-glyph" }, g); });
    handle("turnR", "Drag left/right to turn the face", (g) => { mk("circle", { r: 9 }, g); mk("path", { d: hArrow, class: "fr3d-glyph" }, g); });
    handle("nod", "Drag up/down to nod the face", (g) => { mk("circle", { r: 9 }, g); mk("path", { d: vArrow, class: "fr3d-glyph" }, g); });
    handle("pivot", "Pivot: drag to move the point the face turns around", (g) => {
      mk("circle", { r: 7, class: "fr3d-pivot-dot" }, g);
      mk("path", { d: "M -11 0 L -8 0 M 8 0 L 11 0 M 0 -11 L 0 -8 M 0 8 L 0 11", class: "fr3d-pivot-tick" }, g);
    });

    svg.addEventListener("pointerdown", (e) => this.onDown(e));
    svg.addEventListener("pointermove", (e) => this.onMove(e));
    svg.addEventListener("pointerup", (e) => this.onUp(e));
    svg.addEventListener("pointercancel", (e) => this.onUp(e));
    this.setVisible(false);
  }

  setVisible(on) {
    this.visible = on;
    this.svg.style.display = on ? "" : "none";
  }

  // ------------------------------------------------------------ layout ----
  /** pane-local position (unscaled CSS px) of a world point, via the render camera */
  toPane(world) {
    const f = this.frame;
    const p = world.clone().project(this.v.cam2d);
    return { x: f.x + ((p.x + 1) / 2) * f.w, y: f.y + ((1 - p.y) / 2) * f.h };
  }

  /** frame = output frame rect inside the 2D pane, in unscaled CSS px */
  update(frame) {
    this.frame = frame;
    const v = this.v;
    // hidden while the Track tab waits for a click on a person / the model
    if (!this.visible || !v.modelRoot || !v.modelLocalBox || v.tracker?.mode) { this.svg.style.display = "none"; return; }
    this.svg.style.display = "";
    v.scene.updateMatrixWorld(true);
    const b = v.modelLocalBox;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < 8; i++) {
      const c = new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z);
      const p = this.toPane(c.applyMatrix4(v.offset.matrixWorld));
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
    }
    if (x1 - x0 < MIN_BOX) { const m = (x0 + x1) / 2; x0 = m - MIN_BOX / 2; x1 = m + MIN_BOX / 2; }
    if (y1 - y0 < MIN_BOX) { const m = (y0 + y1) / 2; y0 = m - MIN_BOX / 2; y1 = m + MIN_BOX / 2; }
    const mx = (x0 + x1) / 2;
    const my = (y0 + y1) / 2;
    this.box = { x0, y0, x1, y1 };

    set(this.boxEl, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
    set(this.stemEl, { x1: mx, y1: y0, x2: mx, y2: y0 - KNOB_GAP });
    const at = (k, x, y) => this.handles[k].setAttribute("transform", `translate(${x},${y})`);
    at("nw", x0, y0); at("ne", x1, y0); at("sw", x0, y1); at("se", x1, y1);
    at("tilt", mx, y0 - KNOB_GAP);
    at("turnL", x0, my); at("turnR", x1, my);
    at("nod", mx, y1);
    const pv = this.toPane(v.rig.position);
    at("pivot", pv.x, pv.y);
    this.pivotPane = pv;
  }

  // ------------------------------------------------------------- drags ----
  get dragging() { return !!this.drag; }

  local(e) {
    const r = this.svg.getBoundingClientRect();
    const s = this.v.cssScale || 1;
    return { x: (e.clientX - r.left) * s, y: (e.clientY - r.top) * s };
  }

  onDown(e) {
    const g = e.target.closest?.("[data-kind]");
    if (!g || e.button !== 0 || !this.v.modelRoot) return;
    e.stopPropagation(); // not a plain 2D-view move
    e.preventDefault();
    this.v.root.focus({ preventScroll: true });
    try { this.svg.setPointerCapture(e.pointerId); } catch { /* fine */ }
    const v = this.v;
    const cam = v.cam2d;
    const p = this.local(e);
    const fwd = new THREE.Vector3();
    cam.getWorldDirection(fwd);
    const depth = v.rig.position.clone().sub(cam.position).dot(fwd);
    this.drag = {
      kind: g.dataset.kind,
      id: e.pointerId,
      p0: p,
      c: { ...this.pivotPane },
      start: v.snapshot(),
      startQuat: v.rig.quaternion.clone(),
      startPivotWorld: v.rig.position.clone(),
      right: new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0).normalize(),
      up: new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1).normalize(),
      fwd,
      wpp: (2 * depth * Math.tan((cam.fov * Math.PI) / 360)) / (this.frame?.h || 1),
    };
    this.svg.classList.add("fr3d-dragging");
  }

  onMove(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    if (e.buttons === 0) { this.onUp(e); return; }
    const v = this.v;
    const p = this.local(e);
    const dx = p.x - d.p0.x;
    const dy = p.y - d.p0.y;
    const k = d.kind;

    if (k === "nw" || k === "ne" || k === "sw" || k === "se") {
      const r0 = Math.hypot(d.p0.x - d.c.x, d.p0.y - d.c.y);
      const r1 = Math.hypot(p.x - d.c.x, p.y - d.c.y);
      if (r0 > 2) v.rig.scale.setScalar(Math.min(Math.max(d.start.scale * (r1 / r0), 1e-4), 1e4));
    } else if (k === "tilt") {
      const a0 = Math.atan2(d.p0.y - d.c.y, d.p0.x - d.c.x);
      const a1 = Math.atan2(p.y - d.c.y, p.x - d.c.x);
      // screen angle grows clockwise (y points down) = rotation about the view direction
      v.rig.quaternion.copy(new THREE.Quaternion().setFromAxisAngle(d.fwd, a1 - a0).multiply(d.startQuat));
    } else if (k === "turnL" || k === "turnR") {
      v.rig.quaternion.copy(new THREE.Quaternion().setFromAxisAngle(d.up, dx * TURN_SPEED).multiply(d.startQuat));
    } else if (k === "nod") {
      v.rig.quaternion.copy(new THREE.Quaternion().setFromAxisAngle(d.right, dy * TURN_SPEED).multiply(d.startQuat));
    } else if (k === "pivot") {
      v.restore(d.start);
      const world = d.startPivotWorld.clone().addScaledVector(d.right, dx * d.wpp).addScaledVector(d.up, -dy * d.wpp);
      v.setPivotWorld(world);
    }
    v.onRigChanged(false);
  }

  onUp(e) {
    const d = this.drag;
    if (!d || (e?.pointerId !== undefined && e.pointerId !== d.id && e.type !== "blur")) return;
    this.drag = null;
    this.svg.classList.remove("fr3d-dragging");
    try { this.svg.releasePointerCapture(d.id); } catch { /* fine */ }
    this.v.pushUndo(d.start);
    this.v.afterEdit({ pivot: d.kind === "pivot" }); // auto-key etc.
  }

  /** Esc: put the face back where this drag started. */
  cancel() {
    const d = this.drag;
    if (!d) return false;
    this.drag = null;
    this.svg.classList.remove("fr3d-dragging");
    try { this.svg.releasePointerCapture(d.id); } catch { /* fine */ }
    this.v.restore(d.start);
    this.v.onRigChanged();
    return true;
  }

  dispose() { this.svg.remove(); }
}

function set(el, attrs) {
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
}

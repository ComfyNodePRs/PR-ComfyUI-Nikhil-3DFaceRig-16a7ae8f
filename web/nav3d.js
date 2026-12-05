// 3D view navigation + Blender-style navigation gizmo.
//
// Why not three.js OrbitControls? It tracks drags on the *document*, and some
// ComfyUI setups block those events, so the 3D view didn't move at all.
// This uses only events on the 3D pane itself, with pointer capture, and
// reads the mouse buttons on every move, so a lost mouse-up can't leave it
// stuck. (Same approach as the 2D view, which works everywhere.)
//
//   Our own: Left-drag orbit · Right / Middle / Shift+Left drag pan · Wheel zoom
//   Maya: Alt+Left orbit · Alt+Middle pan · Alt+Right zoom · Blender: Middle orbit · Shift+Middle pan · Ctrl+Middle zoom
//   Nav gizmo (top-right): click an axis ball to look along it, drag it to orbit.

import { THREE } from "./lib/facerig_three.js";

const EPS = 1e-4;
const G_HALF = 1.25; // half-width of the gizmo's ortho view
const G_LEN = 0.85; // distance of the axis balls from the centre
const AXES = [
  { name: "+X", dir: [1, 0, 0], color: "#f0444e", label: "X" },
  { name: "+Y", dir: [0, 1, 0], color: "#78c83a", label: "Y" },
  { name: "+Z", dir: [0, 0, 1], color: "#3d8bff", label: "Z" },
  { name: "-X", dir: [-1, 0, 0], color: "#f0444e", label: "" },
  { name: "-Y", dir: [0, -1, 0], color: "#78c83a", label: "" },
  { name: "-Z", dir: [0, 0, -1], color: "#3d8bff", label: "" },
];
const VIEW_NAMES = { "+X": "Right", "-X": "Left", "+Y": "Top", "-Y": "Bottom", "+Z": "Front", "-Z": "Back" };
export const GIZMO_SIZE = 100; // CSS px
export const GIZMO_MARGIN = 6;

export class Nav3D {
  /**
   * @param {THREE.PerspectiveCamera} camera
   * @param {HTMLElement} element  the 3D pane
   * @param {object} hooks
   *   onChange()            camera moved (re-render)
   *   onEnd()               a drag / snap finished (save state)
   *   shouldIgnore(event)   return true to leave this click to someone else (gizmo handles)
   *   onViewName(name)      a snap view was chosen ("Front", ...)
   *   onUserMove()          the user started orbiting/panning by hand
   */
  constructor(camera, element, hooks = {}) {
    this.camera = camera;
    this.element = element;
    this.hooks = hooks;
    this.target = new THREE.Vector3();
    this.enabled = true;
    this.drag = null;
    this.anim = null;
    this.minDistance = 1e-3;
    this.scheme = "ours"; // mouse scheme: "ours" | "maya" | "blender"
    this.maxDistance = 1e6;

    this._onDown = (e) => this.onPointerDown(e);
    this._onMove = (e) => this.onPointerMove(e);
    this._onUp = (e) => this.endDrag(e);
    this._onWheel = (e) => this.onWheel(e);
    this._onContext = (e) => e.preventDefault();
    element.addEventListener("pointerdown", this._onDown);
    element.addEventListener("pointermove", this._onMove);
    element.addEventListener("pointerup", this._onUp);
    element.addEventListener("pointercancel", this._onUp);
    element.addEventListener("lostpointercapture", this._onUp);
    element.addEventListener("wheel", this._onWheel, { passive: false });
    element.addEventListener("contextmenu", this._onContext);
    // stop the browser's middle-click autoscroll
    element.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });

    this.buildGizmo();
  }

  get dragging() { return !!this.drag; }

  // ----------------------------------------------------------- camera ----
  update() {
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld(true);
    this.hooks.onChange?.();
  }

  spherical() {
    return new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.target));
  }

  setSpherical(s) {
    s.phi = Math.min(Math.max(s.phi, EPS), Math.PI - EPS);
    s.radius = Math.min(Math.max(s.radius, this.minDistance), this.maxDistance);
    this.camera.position.copy(this.target).add(new THREE.Vector3().setFromSpherical(s));
    this.update();
  }

  orbit(dxPx, dyPx) {
    const h = this.element.getBoundingClientRect().height || 300;
    const s = this.spherical();
    s.theta -= (2 * Math.PI * dxPx) / h;
    s.phi -= (2 * Math.PI * dyPx) / h;
    this.setSpherical(s);
  }

  pan(dxPx, dyPx) {
    const h = this.element.getBoundingClientRect().height || 300;
    const dist = this.camera.position.distanceTo(this.target);
    const wpp = (2 * dist * Math.tan((this.camera.fov * Math.PI) / 360)) / h; // world units per screen px
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
    const move = right.multiplyScalar(-dxPx * wpp).add(up.multiplyScalar(dyPx * wpp));
    this.camera.position.add(move);
    this.target.add(move);
    this.update();
  }

  zoom(factor) {
    const s = this.spherical();
    s.radius *= factor;
    this.setSpherical(s);
  }

  // ----------------------------------------------------------- events ----
  onPointerDown(e) {
    if (!this.enabled || this.drag) return;
    if (this.gizmoEl.contains(e.target)) return;
    const mode = this.modeFor(e);
    if (e.button === 0 && mode !== "pan" && !e.altKey && this.hooks.shouldIgnore?.(e)) return; // a handle took it
    if (!mode) return;
    e.preventDefault();
    this.stopAnim();
    try { this.element.setPointerCapture(e.pointerId); } catch { /* fine without */ }
    this.drag = { mode, id: e.pointerId, x: e.clientX, y: e.clientY };
    this.hooks.onUserMove?.();
    this.element.style.cursor = mode === "orbit" ? "grabbing" : mode === "zoom" ? "ns-resize" : "move";
  }

  /** What a mouse press does, by the mouse scheme (keys and mouse preset): orbit / pan / zoom / nothing. */
  modeFor(e) {
    const b = e.button, alt = e.altKey, sh = e.shiftKey, ctrl = e.ctrlKey || e.metaKey;
    if (this.scheme === "maya") {
      if (!alt) return null; // plain clicks are for the handles
      return b === 0 ? "orbit" : b === 1 ? "pan" : b === 2 ? "zoom" : null;
    }
    if (this.scheme === "blender") {
      if (b === 1) return sh ? "pan" : ctrl ? "zoom" : "orbit";
      if (b === 0 && alt) return sh ? "pan" : "orbit"; // "emulate 3 button mouse"
      return null;
    }
    return b === 0 && !sh ? "orbit" : (b === 0 || b === 1 || b === 2) ? "pan" : null;
  }

  onPointerMove(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    if (e.buttons === 0) { this.endDrag(e); return; } // mouse-up got lost: stop
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    d.x = e.clientX;
    d.y = e.clientY;
    if (!dx && !dy) return;
    if (d.mode === "orbit") this.orbit(dx, dy);
    else if (d.mode === "zoom") this.zoom(Math.exp(-(dx - dy) * 0.005));
    else this.pan(dx, dy);
  }

  endDrag(e) {
    const d = this.drag;
    if (!d) return;
    if (e && e.pointerId !== undefined && e.pointerId !== d.id && e.type !== "blur") return;
    this.drag = null;
    this.element.style.cursor = "";
    try { this.element.releasePointerCapture(d.id); } catch { /* not captured */ }
    this.hooks.onEnd?.();
  }

  onWheel(e) {
    if (!this.enabled) return;
    e.preventDefault();
    this.stopAnim();
    const delta = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY; // lines -> px
    this.zoom(Math.exp(delta * 0.0015));
    clearTimeout(this._wheelEnd);
    this._wheelEnd = setTimeout(() => this.hooks.onEnd?.(), 300);
  }

  // ------------------------------------------------------------ gizmo ----
  buildGizmo() {
    const el = document.createElement("div");
    el.className = "fr3d-navgizmo";
    el.title = "Click an axis to look along it · drag to orbit";
    this.element.append(el);
    this.gizmoEl = el;

    this.gScene = new THREE.Scene();
    this.gCam = new THREE.OrthographicCamera(-G_HALF, G_HALF, G_HALF, -G_HALF, 0.1, 10);
    this.gBubbles = [];
    for (const a of AXES) {
      const dir = new THREE.Vector3(...a.dir);
      const positive = !!a.label;
      if (positive) {
        const bar = new THREE.Mesh(
          new THREE.CylinderGeometry(0.045, 0.045, G_LEN - 0.1, 8),
          new THREE.MeshBasicMaterial({ color: a.color }),
        );
        bar.position.copy(dir.clone().multiplyScalar((G_LEN - 0.1) / 2));
        bar.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        this.gScene.add(bar);
      }
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: bubbleTexture(a.color, a.label, positive), transparent: true, depthWrite: false }));
      sprite.position.copy(dir.clone().multiplyScalar(G_LEN));
      const base = positive ? 0.62 : 0.46;
      sprite.scale.setScalar(base);
      sprite.userData = { ...a, base };
      this.gScene.add(sprite);
      this.gBubbles.push(sprite);
    }

    let press = null;
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation(); // don't start a normal orbit / gizmo drag underneath
      e.preventDefault();
      this.stopAnim();
      try { el.setPointerCapture(e.pointerId); } catch { /* fine */ }
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, moved: false };
    });
    el.addEventListener("pointermove", (e) => {
      if (!press || e.pointerId !== press.id) { this.hover(this.pickBubble(e)); return; }
      if (e.buttons === 0) { press = null; return; }
      if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 3) {
        press.moved = true;
        this.hooks.onUserMove?.();
      }
      if (press.moved) {
        this.orbit(e.clientX - press.lx, e.clientY - press.ly);
        press.lx = e.clientX;
        press.ly = e.clientY;
      }
    });
    const finish = (e) => {
      if (!press || (e.pointerId !== undefined && e.pointerId !== press.id)) return;
      const wasClick = !press.moved;
      press = null;
      try { el.releasePointerCapture(e.pointerId); } catch { /* fine */ }
      if (wasClick) {
        const b = this.pickBubble(e);
        if (b) this.snapTo(b.userData.name);
      } else {
        this.hooks.onEnd?.();
      }
    };
    el.addEventListener("pointerup", finish);
    el.addEventListener("pointercancel", () => { press = null; });
    el.addEventListener("pointerleave", () => this.hover(null));
    el.addEventListener("wheel", (e) => this.onWheel(e), { passive: false });
  }

  syncGizmoCamera() {
    const dir = this.camera.position.clone().sub(this.target).normalize();
    this.gCam.position.copy(dir.multiplyScalar(3));
    this.gCam.quaternion.copy(this.camera.quaternion);
    this.gCam.updateMatrixWorld(true);
  }

  /** Draw the gizmo into the canvas at (x, y) (top-left, CSS px) with size px. */
  renderGizmo(renderer, x, y, size, canvasHeight) {
    this.syncGizmoCamera();
    const gy = canvasHeight - y - size;
    renderer.setViewport(x, gy, size, size);
    renderer.setScissor(x, gy, size, size);
    renderer.clearDepth();
    renderer.render(this.gScene, this.gCam);
  }

  pickBubble(e) {
    const r = this.gizmoEl.getBoundingClientRect();
    if (!r.width) return null;
    this.syncGizmoCamera();
    const px = (e.clientX - r.left) / r.width; // 0..1
    const py = (e.clientY - r.top) / r.height;
    let best = null;
    let bestDepth = Infinity;
    for (const s of this.gBubbles) {
      const p = s.position.clone().project(this.gCam); // ndc
      const bx = (p.x + 1) / 2;
      const by = (1 - p.y) / 2;
      const radius = s.userData.base / 2 / (2 * G_HALF); // ball radius as a fraction of the gizmo
      if (Math.hypot(px - bx, py - by) <= radius * 1.15 && p.z < bestDepth) {
        best = s;
        bestDepth = p.z;
      }
    }
    return best;
  }

  hover(sprite) {
    if (this._hovered === sprite) return;
    if (this._hovered) this._hovered.scale.setScalar(this._hovered.userData.base);
    this._hovered = sprite;
    if (sprite) sprite.scale.setScalar(sprite.userData.base * 1.15);
    this.gizmoEl.style.cursor = sprite ? "pointer" : "grab";
    this.gizmoEl.title = sprite ? `${VIEW_NAMES[sprite.userData.name]} view` : "Click an axis to look along it · drag to orbit";
    this.hooks.onChange?.();
  }

  /** Animate the camera to look along an axis ("+Z" = front view). */
  snapTo(name) {
    const a = AXES.find((x) => x.name === name);
    if (!a) return;
    const from = this.spherical();
    const dir = new THREE.Vector3(...a.dir);
    const to = new THREE.Spherical().setFromVector3(dir.multiplyScalar(from.radius));
    if (Math.abs(a.dir[1]) === 1) to.theta = 0; // top/bottom: keep the face's front at the bottom/top edge
    let dTheta = to.theta - from.theta;
    dTheta = Math.atan2(Math.sin(dTheta), Math.cos(dTheta)); // shortest way round
    const t0 = performance.now();
    const dur = 280;
    this.stopAnim();
    const step = () => {
      const t = Math.min(1, (performance.now() - t0) / dur);
      const k = t * t * (3 - 2 * t);
      const s = new THREE.Spherical(from.radius, from.phi + (to.phi - from.phi) * k, from.theta + dTheta * k);
      this.setSpherical(s);
      if (t < 1) this.anim = requestAnimationFrame(step);
      else { this.anim = null; this.hooks.onEnd?.(); this.hooks.onViewName?.(VIEW_NAMES[name]); }
    };
    this.anim = requestAnimationFrame(step);
  }

  stopAnim() {
    if (this.anim) cancelAnimationFrame(this.anim);
    this.anim = null;
  }

  dispose() {
    this.stopAnim();
    const el = this.element;
    el.removeEventListener("pointerdown", this._onDown);
    el.removeEventListener("pointermove", this._onMove);
    el.removeEventListener("pointerup", this._onUp);
    el.removeEventListener("pointercancel", this._onUp);
    el.removeEventListener("lostpointercapture", this._onUp);
    el.removeEventListener("wheel", this._onWheel);
    el.removeEventListener("contextmenu", this._onContext);
    this.gScene.traverse((o) => {
      o.geometry?.dispose?.();
      o.material?.map?.dispose?.();
      o.material?.dispose?.();
    });
    this.gizmoEl.remove();
  }
}

function bubbleTexture(color, label, positive) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  g.beginPath();
  g.arc(64, 64, 56, 0, Math.PI * 2);
  if (positive) {
    g.fillStyle = color;
    g.fill();
    g.fillStyle = "#101010";
    g.font = "bold 70px system-ui, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(label, 64, 68);
  } else {
    g.fillStyle = hexAlpha(color, 0.3);
    g.fill();
    g.lineWidth = 8;
    g.strokeStyle = color;
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function hexAlpha(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

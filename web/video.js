// Video behind the face (stage 3).
//
// FrameSource  - loads the small JPEG previews of a frame set on demand,
//                keeps the recent ones (LRU) and reads ahead for playback.
// VideoLayer   - draws the current frame behind the face in the 2D view, as a
//                screen behind the face in the 3D view, and the pose dots.
// The video, the dots and the 3D screen are display only: never in the output.

import { THREE } from "./lib/facerig_three.js";

const CACHE_LIMIT = 240; // frames kept in memory
const PARALLEL = 6;
const READ_AHEAD = 36;
const READ_BEHIND = 6;

export class FrameSource {
  constructor(apiURL, onChange) {
    this.apiURL = apiURL;
    this.onChange = onChange; // (reason) => void
    this.meta = null;
    this.cache = new Map(); // index -> HTMLImageElement (insertion order = LRU)
    this.loading = new Set();
    this.failed = new Map(); // index -> ready-count when it failed (retry once more are ready)
    this.queue = [];
    this.gen = 0;
  }

  get id() { return this.meta?.id || null; }
  get count() { return this.meta ? Math.max(this.meta.count || 0, this.meta.ready || 0) : 0; }

  /** Switch to another frame set (meta from the server) or to none. */
  set(meta) {
    if ((meta?.id || null) === this.id) {
      if (meta) this.meta = { ...this.meta, ...meta };
      this.pollIfNeeded();
      return;
    }
    this.gen++;
    this.meta = meta ? { ...meta } : null;
    this.cache.clear();
    this.loading.clear();
    this.failed.clear();
    this.queue = [];
    clearTimeout(this.pollTimer);
    this.pollIfNeeded();
    this.onChange?.("set");
  }

  pollIfNeeded() {
    clearTimeout(this.pollTimer);
    if (!this.meta || this.meta.done) return;
    const gen = this.gen;
    this.pollTimer = setTimeout(async () => {
      try {
        const res = await fetch(this.apiURL(`/facerig3d/frameset/${this.meta.id}/meta`));
        if (gen !== this.gen) return;
        if (res.status === 404) { this.meta = { ...this.meta, done: true, gone: true }; this.onChange?.("gone"); return; }
        const m = await res.json();
        if (gen !== this.gen) return;
        this.meta = { ...this.meta, ...m };
        this.onChange?.("meta");
      } catch { /* try again */ }
      this.pollIfNeeded();
    }, 600);
  }

  url(i) { return this.apiURL(`/facerig3d/frameset/${this.meta.id}/${String(i).padStart(6, "0")}.jpg`); }

  /** Is frame i available on the server yet? */
  ready(i) { return !!this.meta && i >= 0 && i < (this.meta.ready || 0); }
  has(i) { return this.cache.has(i); }

  /** The image for frame i if loaded (and ask for it if not). */
  get(i) {
    const img = this.cache.get(i);
    if (img) { this.cache.delete(i); this.cache.set(i, img); } // LRU touch
    else this.want(i, true);
    return img || null;
  }

  /** Closest loaded frame at or before i (shown while i is still loading). */
  nearest(i) {
    for (let k = i; k >= Math.max(0, i - 48); k--) if (this.cache.has(k)) return this.cache.get(k);
    for (let k = i + 1; k <= i + 12; k++) if (this.cache.has(k)) return this.cache.get(k);
    return null;
  }

  prefetch(i) {
    for (let k = i + 1; k <= i + READ_AHEAD; k++) this.want(k, false);
    for (let k = i - 1; k >= i - READ_BEHIND; k--) this.want(k, false);
  }

  want(i, urgent) {
    if (!this.meta || i < 0 || i >= this.count || this.cache.has(i) || this.loading.has(i)) return;
    if (!this.ready(i)) return;
    const failedAt = this.failed.get(i);
    if (failedAt !== undefined && failedAt >= (this.meta.ready || 0)) return;
    if (urgent) this.queue.unshift(i);
    else if (!this.queue.includes(i)) this.queue.push(i);
    this.pump();
  }

  pump() {
    while (this.loading.size < PARALLEL && this.queue.length) {
      const i = this.queue.shift();
      if (this.cache.has(i) || this.loading.has(i)) continue;
      this.load(i);
    }
  }

  load(i) {
    const gen = this.gen;
    this.loading.add(i);
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (gen !== this.gen) return;
      this.loading.delete(i);
      this.failed.delete(i);
      this.cache.set(i, img);
      while (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value);
      this.onChange?.("frame", i);
      this.pump();
    };
    img.onerror = () => {
      if (gen !== this.gen) return;
      this.loading.delete(i);
      this.failed.set(i, this.meta?.ready || 0);
      this.pump();
    };
    img.src = this.url(i);
  }

  dispose() { this.gen++; clearTimeout(this.pollTimer); this.cache.clear(); }
}

export class VideoLayer {
  constructor(viewer) {
    this.v = viewer;
    this.tex = new THREE.Texture();
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.generateMipmaps = false;
    this.tex.minFilter = THREE.LinearFilter;
    this.image = null;

    // full-frame quad for the 2D view (drawn with its own camera)
    this.bgScene = new THREE.Scene();
    this.bgCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.bgMat = new THREE.MeshBasicMaterial({ map: this.tex, depthTest: false, depthWrite: false, toneMapped: false, transparent: true });
    this.bgScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.bgMat));

    // "screen" behind the face in the 3D view
    this.planeMat = new THREE.MeshBasicMaterial({ map: this.tex, side: THREE.DoubleSide, toneMapped: false });
    this.plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.planeMat);
    this.plane.layers.set(1); // 3D view only
    this.plane.visible = false;
    viewer.scene.add(this.plane);

    // DWPose dots: a 2D canvas laid over the output frame
    this.dots = document.createElement("canvas");
    this.dots.className = "fr3d-dots";
    this.pose = null; // {frames: [[{body, face}], ...]}
  }

  /** Point the texture at the image for this frame. Returns true if there is one. */
  showFrame(img) {
    if (img && img !== this.image) {
      // a picture of another size (a new video): a new texture. three.js keeps a texture's GPU storage at its first
      // size, so a smaller frame would only fill a corner and the old video would show around it.
      const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
      if (this.texSize && (this.texSize[0] !== w || this.texSize[1] !== h)) this.newTexture();
      this.texSize = [w, h];
      this.image = img;
      this.tex.image = img;
      this.tex.needsUpdate = true;
    } else if (!img && this.image) {
      this.image = null;
    }
    return !!this.image;
  }

  newTexture() {
    const old = this.tex;
    this.tex = new THREE.Texture();
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.generateMipmaps = false;
    this.tex.minFilter = THREE.LinearFilter;
    this.bgMat.map = this.tex; this.planeMat.map = this.tex;
    this.bgMat.needsUpdate = true; this.planeMat.needsUpdate = true;
    old.dispose();
  }

  /** Draw the video into the current viewport. brightness 0..1, alpha 0..1. */
  draw(renderer, brightness, alpha = 1) {
    if (!this.image) return;
    // brightness as seen on screen (convert from display to the renderer's linear units)
    this.bgMat.color.setRGB(brightness, brightness, brightness, THREE.SRGBColorSpace);
    this.bgMat.opacity = alpha;
    renderer.render(this.bgScene, this.bgCam);
  }

  /** Put the 3D-view screen behind the face, filling the render camera's view. */
  place3D(cam, distance, visible, brightness) {
    const fwd = new THREE.Vector3();
    cam.getWorldDirection(fwd);
    const h = 2 * distance * Math.tan((cam.fov * Math.PI) / 360);
    this.plane.position.copy(cam.position).addScaledVector(fwd, distance);
    this.plane.quaternion.copy(cam.quaternion);
    this.plane.scale.set(h * cam.aspect, h, 1);
    this.plane.visible = visible && !!this.image;
    this.planeMat.color.setRGB(brightness, brightness, brightness, THREE.SRGBColorSpace);
  }

  /**
   * Draw the pose dots for `frame` over the frame rect (pane-local, unzoomed px).
   * opts.follow: index of the person being tracked (cyan; others purple)
   * opts.overlay(g, rect): extra drawing on top (the Track tab's fit check)
   */
  drawDots(rect, frame, visible, { follow = -1, carrier = -1, overlay = null, under = null, view = null } = {}) {
    const c = this.dots;
    const people = visible ? this.pose?.frames?.[frame] : null;
    if ((!people || !people.length) && !overlay && !under || !rect) { c.style.display = "none"; return; }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    // the canvas covers only the visible part of the frame (zoomed in, the frame can be much bigger than the view)
    const vx0 = view ? Math.max(rect.x, view.x) : rect.x, vy0 = view ? Math.max(rect.y, view.y) : rect.y;
    const vx1 = view ? Math.min(rect.x + rect.w, view.x + view.w) : rect.x + rect.w;
    const vy1 = view ? Math.min(rect.y + rect.h, view.y + view.h) : rect.y + rect.h;
    const vw = Math.max(1, vx1 - vx0), vh = Math.max(1, vy1 - vy0);
    Object.assign(c.style, { display: "block", left: `${vx0}px`, top: `${vy0}px`, width: `${vw}px`, height: `${vh}px` });
    const W = Math.round(vw * dpr);
    const H = Math.round(vh * dpr);
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const g = c.getContext("2d");
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    g.setTransform(dpr, 0, 0, dpr, (rect.x - vx0) * dpr, (rect.y - vy0) * dpr);
    under?.(g, rect); // e.g. the subject mask
    const dot = (x, y, r, fill) => {
      g.beginPath();
      g.arc(x * rect.w, y * rect.h, r, 0, Math.PI * 2);
      g.fillStyle = fill;
      g.fill();
      g.lineWidth = 1;
      g.strokeStyle = "rgba(0,0,0,.7)";
      g.stroke();
    };
    const HEAD = new Set([0, 1, 14, 15, 16, 17]); // nose, neck, eyes, ears
    const main = follow >= 0 ? follow : 0;
    (people || []).forEach((p, n) => {
      const mine = n === main;
      const carrying = n === carrier; // the head your person moves with (⇄ Move with): blue
      const face = p.face || [];
      for (let i = 0; i + 2 < face.length; i += 3) if (face[i + 2] > 0) dot(face[i], face[i + 1], 1.8, carrying ? "#5b8def" : mine ? "#3de0ff" : "#b58cff");
      const body = p.body || [];
      for (let i = 0, k = 0; i + 2 < body.length; i += 3, k++) {
        if (body[i + 2] <= 0) continue;
        if (HEAD.has(k)) dot(body[i], body[i + 1], 3.6, carrying ? "#5b8def" : !mine && follow >= 0 ? "#9b7fd0" : k === 0 ? "#ff4d5e" : "#ffb02e");
        else dot(body[i], body[i + 1], 2.2, "rgba(255,255,255,.55)");
      }
    });
    overlay?.(g, rect);
  }

  dispose() {
    this.tex.dispose();
    this.bgMat.dispose();
    this.planeMat.dispose();
    this.plane.geometry.dispose();
    this.v.scene.remove(this.plane);
    this.dots.remove();
  }
}

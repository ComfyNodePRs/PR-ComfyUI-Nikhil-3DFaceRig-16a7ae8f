// Animation layers (Maya-style) for the face rig.
//
// Layer 0 is "Base": absolute poses (move / rotate / scale). Layers above it are
//   additive - their keys are offsets added on top of everything below
//              (move: + offset in the world, rotate: extra turn relative to
//              where the head already faces - a "nod" stays a nod even when the
//              head is turned - around the pivot, scale: x factor), scaled by
//              the layer's weight
//   override - their keys are full poses that replace everything below,
//              blended by the layer's weight
// Each layer: name, colour, weight 0..1 (a fixed value, or keyed over time),
// mute, solo (only soloed layers + Base play), lock (no edits).
// The final pose is built bottom -> top. Editing always goes into the selected
// layer: solve() works out the value that layer must hold so the final pose is
// exactly what the user set on screen.

import { THREE } from "./lib/facerig_three.js";
import { Anim, monotoneTangents, hermite } from "./anim.js";

export const LAYER_COLORS = ["#f5c542", "#4da3ff", "#7bd463", "#ff7a59", "#c38bff", "#3ad6c8", "#ff5fa2", "#a8d24a"];
export const BASE_COLOR = "#b8b8b8";
const EPS_W = 1e-4;

// ------------------------------------------------------------ helpers ----
export function pose(position, quaternion, scale) {
  return { position: position.clone(), quaternion: quaternion.clone(), scale };
}
export function poseFrom(p) {
  return {
    position: Array.isArray(p.position) ? new THREE.Vector3().fromArray(p.position) : p.position.clone(),
    quaternion: Array.isArray(p.quaternion) ? new THREE.Quaternion().fromArray(p.quaternion).normalize() : p.quaternion.clone(),
    scale: p.scale,
  };
}
export function poseToArrays(p) {
  return { position: p.position.toArray(), quaternion: p.quaternion.toArray(), scale: p.scale };
}
const IDENTITY = () => ({ position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: 1 });

/** q^t: the same turn, t times as far (works for t > 1 too). */
export function qPow(q, t) {
  const a = q.clone().normalize();
  if (a.w < 0) a.set(-a.x, -a.y, -a.z, -a.w);
  const w = Math.min(1, a.w);
  const angle = 2 * Math.acos(w);
  const s = Math.sqrt(Math.max(0, 1 - w * w));
  if (angle < 1e-9 || s < 1e-9) return new THREE.Quaternion();
  const axis = new THREE.Vector3(a.x / s, a.y / s, a.z / s);
  return new THREE.Quaternion().setFromAxisAngle(axis, angle * t);
}

/** How far apart two poses are (position relative to `size`, plus angle and scale). */
export function poseDistance(a, b, size = 1) {
  return a.position.distanceTo(b.position) / Math.max(size, 1e-9) + a.quaternion.angleTo(b.quaternion) + Math.abs(a.scale - b.scale);
}

// --------------------------------------------------------- track data ----
/**
 * What a Tracking layer holds instead of keys: one full pose per frame of the
 * tracked range (made by Track). Outside the range the layer does nothing.
 * Same shape as Anim where the rest of the code needs it; hand edits go to a
 * Fixes layer instead.
 */
export class TrackAnim {
  constructor(start = 0, rows = []) {
    this.start = Math.max(0, Math.round(start));
    this.rows = rows; // [px, py, pz, qx, qy, qz, qw, scale] per frame
    this.base = null; // the same before your graph-editor edits (null = no edits)
    this.keys = [];
    this._cache = null;
  }
  get isTrack() { return true; }
  get size() { return this.rows.length; }
  get end() { return this.start + this.rows.length - 1; }
  covers(frame) { return this.rows.length > 0 && frame >= this.start && frame <= this.end; }
  evaluate(frame) {
    if (!this.rows.length) return IDENTITY();
    const i = Math.min(Math.max(Math.round(frame) - this.start, 0), this.rows.length - 1);
    const r = this.rows[i];
    return {
      position: new THREE.Vector3(r[0], r[1], r[2]),
      quaternion: new THREE.Quaternion(r[3], r[4], r[5], r[6]).normalize(),
      scale: r[7],
    };
  }
  index() { return -1; }
  get() { return null; }
  set() { return false; }
  remove() { return false; }
  move() { return false; }
  setInterp() { return false; }
  prevKey() { return null; }
  nextKey() { return null; }
  /** The pivot moved by d (model space): keep the face where it was. */
  shiftPivot(d) {
    for (const r of this.rows) {
      const q = new THREE.Quaternion(r[3], r[4], r[5], r[6]);
      const off = d.clone().multiplyScalar(r[7]).applyQuaternion(q);
      r[0] += off.x; r[1] += off.y; r[2] += off.z;
    }
    if (this.base) {
      for (const r of this.base) {
        const off = d.clone().multiplyScalar(r[7]).applyQuaternion(new THREE.Quaternion(r[3], r[4], r[5], r[6]));
        r[0] += off.x; r[1] += off.y; r[2] += off.z;
      }
    }
  }
  toJSON() {
    const pack = (rows) => rows.map((r) => r.map((v) => +(+v).toFixed(6)));
    return { start: this.start, rows: pack(this.rows), ...(this.base ? { base: pack(this.base) } : {}) };
  }
  static fromJSON(j) {
    const ok = (rows) => (Array.isArray(rows) ? rows.filter((r) => Array.isArray(r) && r.length === 8 && r.every(Number.isFinite)) : []);
    const a = new TrackAnim(Number(j?.start) || 0, ok(j?.rows));
    const b = ok(j?.base);
    if (b.length === a.rows.length && b.length) a.base = b;
    return a;
  }
  clone() { return TrackAnim.fromJSON(this.toJSON()); }
}
const plays = (l, frame) => l.anim.size && (!l.anim.covers || l.anim.covers(frame));

// -------------------------------------------------------- weight track ----
export class WeightTrack {
  constructor() { this.keys = []; this._m = null; } // {frame, value}
  get size() { return this.keys.length; }
  static fromJSON(list) {
    const w = new WeightTrack();
    for (const k of Array.isArray(list) ? list : []) if (Number.isFinite(k?.frame) && Number.isFinite(k?.value)) w.keys.push({ frame: Math.round(k.frame), value: clamp01(k.value) });
    w.keys.sort((a, b) => a.frame - b.frame);
    return w;
  }
  toJSON() { return this.keys.map((k) => ({ frame: k.frame, value: +k.value.toFixed(5) })); }
  get(frame) { return this.keys.find((k) => k.frame === frame) || null; }
  set(frame, value) {
    frame = Math.round(frame);
    const k = this.get(frame);
    if (k) k.value = clamp01(value);
    else this.keys.push({ frame, value: clamp01(value) });
    this.keys.sort((a, b) => a.frame - b.frame);
    this._m = null;
  }
  remove(frame) {
    const i = this.keys.findIndex((k) => k.frame === frame);
    if (i < 0) return false;
    this.keys.splice(i, 1);
    this._m = null;
    return true;
  }
  /** Smooth (no overshoot) between keys, held before the first / after the last. */
  evaluate(frame) {
    const ks = this.keys;
    if (!ks.length) return null;
    if (frame <= ks[0].frame) return ks[0].value;
    if (frame >= ks[ks.length - 1].frame) return ks[ks.length - 1].value;
    let i = 0;
    while (ks[i + 1].frame <= frame) i++;
    const xs = ks.map((k) => k.frame);
    const ys = ks.map((k) => k.value);
    if (!this._m) this._m = monotoneTangents(xs, ys);
    return clamp01(hermite(xs, ys, this._m, i, frame));
  }
}
const clamp01 = (v) => Math.min(1, Math.max(0, Number(v)));

// --------------------------------------------------------------- layer ----
let nextId = 1;
export class Layer {
  constructor(o = {}) {
    this.id = o.id || `L${Date.now().toString(36)}${(nextId++).toString(36)}`;
    this.name = o.name || "Layer";
    this.mode = o.mode === "override" ? "override" : "additive";
    this.weight = o.weight === undefined ? 1 : clamp01(o.weight);
    this.weightTrack = o.weightTrack || new WeightTrack();
    this.mute = !!o.mute;
    this.solo = !!o.solo;
    this.lock = !!o.lock;
    this.color = o.color || LAYER_COLORS[0];
    this.anim = o.anim || new Anim();
    this.pendingWeight = null; // {frame, value}: slider moved on a keyed weight, not keyed yet
  }

  get isTrack() { return !!this.anim.isTrack; }

  weightAt(frame) {
    if (this.pendingWeight && this.pendingWeight.frame === frame) return this.pendingWeight.value;
    const v = this.weightTrack.evaluate(frame);
    return v === null ? this.weight : v;
  }

  toJSON() {
    return {
      id: this.id, name: this.name, mode: this.mode, weight: +this.weight.toFixed(5), weight_keys: this.weightTrack.toJSON(),
      mute: this.mute, solo: this.solo, lock: this.lock, color: this.color,
      ...(this.isTrack ? { kind: "track", keys: [], track: this.anim.toJSON() } : { keys: this.anim.toJSON() }),
    };
  }

  static fromJSON(j) {
    return new Layer({
      id: j.id, name: j.name, mode: j.mode, weight: j.weight ?? 1, weightTrack: WeightTrack.fromJSON(j.weight_keys),
      mute: j.mute, solo: j.solo, lock: j.lock, color: j.color,
      anim: j.kind === "track" ? TrackAnim.fromJSON(j.track) : Anim.fromJSON(j.keys),
    });
  }

  clone(name) {
    const j = this.toJSON();
    delete j.id;
    return Layer.fromJSON({ ...j, name: name || `${this.name} copy` });
  }
}

// --------------------------------------------------------------- stack ----
export class LayerStack {
  constructor() {
    this.layers = [new Layer({ name: "Base", color: BASE_COLOR, mode: "additive" })];
    this.active = 0;
    this.rest = IDENTITY(); // pose used when Base has no keys (or is muted)
  }

  get base() { return this.layers[0]; }
  get activeLayer() { return this.layers[this.active]; }
  isBase(i) { return i === 0; }
  anyKeys() { return this.layers.some((l) => l.anim.size > 0); }
  /** Index of the Tracking layer (made by Track), or -1. */
  get trackIndex() { return this.layers.findIndex((l) => l.isTrack); }
  get soloing() { return this.layers.some((l, i) => i > 0 && l.solo); }

  /** Does layer i play? (mute / solo) */
  plays(i, force) {
    if (force?.has(i)) return true;
    const l = this.layers[i];
    if (l.mute) return false;
    if (i === 0) return true;
    return !this.soloing || l.solo;
  }

  /** Apply one layer's value on top of `p` (in place). */
  static apply(p, layer, value, w, isBase) {
    if (isBase) { p.position.copy(value.position); p.quaternion.copy(value.quaternion); p.scale = value.scale; return p; }
    if (layer.mode === "additive") {
      p.position.addScaledVector(value.position, w);
      p.quaternion.multiply(qPow(value.quaternion, w)).normalize(); // in the head's own frame
      p.scale *= Math.pow(Math.max(value.scale, 1e-9), w);
    } else {
      p.position.lerp(value.position, w);
      p.quaternion.slerp(value.quaternion, w);
      p.scale += (value.scale - p.scale) * w;
    }
    return p;
  }

  /**
   * Final pose at `frame` from layers 0..upTo.
   *   force: Set of layer indexes that play even if muted / not soloed
   *   replace: {index, layer} use another layer object in place of layers[index]
   *   skip: index to leave out
   */
  composite(frame, { upTo = this.layers.length - 1, force = null, replace = null, skip = -1 } = {}) {
    const p = poseFrom(this.rest);
    for (let i = 0; i <= upTo; i++) {
      if (i === skip) continue;
      const l = replace && replace.index === i ? replace.layer : this.layers[i];
      if (!this.plays(i, force) || !plays(l, frame)) continue;
      const v = l.anim.evaluate(frame);
      const w = i === 0 ? 1 : l.weightAt(frame);
      if (i > 0 && w < 1e-6) continue;
      LayerStack.apply(p, l, v, w, i === 0);
    }
    return p;
  }

  evaluate(frame) { return this.composite(frame); }

  /**
   * The value layer `index` must hold at `frame` so that the final pose is `target`.
   * Returns {value} (arrays, ready for Anim.set) or {error}.
   */
  solve(index, frame, target, { force = null, upTo = this.layers.length - 1, ignoreLock = false } = {}) {
    const L = this.layers[index];
    if (L.isTrack && !ignoreLock) return { error: `"${L.name}" is made by Track - fixes go on a layer above it` };
    if (L.lock && !ignoreLock) return { error: `Layer "${L.name}" is locked` };
    if (!this.plays(index, force)) return { error: `Layer "${L.name}" is muted (or another layer is soloed)` };
    // 1) peel off the layers above, top to bottom
    const R = poseFrom(target);
    for (let j = upTo; j > index; j--) {
      const A = this.layers[j];
      if (!this.plays(j, force) || !plays(A, frame)) continue;
      const w = A.weightAt(frame);
      if (w < 1e-6) continue;
      const v = A.anim.evaluate(frame);
      if (A.mode === "additive") {
        R.position.addScaledVector(v.position, -w);
        R.quaternion.multiply(qPow(v.quaternion, w).invert()).normalize();
        R.scale /= Math.pow(Math.max(v.scale, 1e-9), w);
      } else {
        if (w > 1 - EPS_W) return { error: `Layer "${A.name}" above overrides this one at 100%` };
        R.position.sub(v.position.clone().multiplyScalar(w)).divideScalar(1 - w);
        const rel = v.quaternion.clone().invert().multiply(R.quaternion);
        R.quaternion.copy(v.quaternion.clone().multiply(qPow(rel, 1 / (1 - w)))).normalize();
        R.scale = (R.scale - w * v.scale) / (1 - w);
      }
    }
    // 2) the layer itself, given everything below it
    if (index === 0) return { value: poseToArrays(R) };
    const w = L.weightAt(frame);
    if (w < EPS_W) return { error: `Layer "${L.name}" has 0% weight here` };
    const B = this.composite(frame, { upTo: index - 1, force });
    let V;
    if (L.mode === "additive") {
      V = {
        position: R.position.clone().sub(B.position).divideScalar(w),
        quaternion: qPow(B.quaternion.clone().invert().multiply(R.quaternion), 1 / w),
        scale: Math.pow(Math.max(R.scale, 1e-9) / Math.max(B.scale, 1e-9), 1 / w),
      };
    } else {
      V = {
        position: B.position.clone().add(R.position.clone().sub(B.position).divideScalar(w)),
        quaternion: B.quaternion.clone().multiply(qPow(B.quaternion.clone().invert().multiply(R.quaternion), 1 / w)).normalize(),
        scale: B.scale + (R.scale - B.scale) / w,
      };
    }
    return { value: poseToArrays(V) };
  }

  /** The layer's own value at a frame (its key, its in-between, or "no change"). */
  layerValue(index, frame) {
    const l = this.layers[index];
    if (plays(l, frame)) return poseToArrays(l.anim.evaluate(frame));
    if (index === 0) return poseToArrays(this.rest);
    return l.mode === "additive" ? poseToArrays(IDENTITY()) : poseToArrays(this.composite(frame, { upTo: index - 1 }));
  }

  // ------------------------------------------------------------ pivot ----
  /**
   * The pivot moved by d (model space). Keep the face where it was: layer by
   * layer, bottom to top, each key is re-solved so the result up to that layer
   * is exactly what it was, at that key's frame. (Frames between keys can move
   * a little when layers are keyed on different frames: turning around a new
   * pivot gives a slightly different in-between path.)
   */
  shiftPivot(d) {
    const all = new Set(this.layers.map((_, i) => i));
    const shifted = (p) => {
      p.position.add(d.clone().multiplyScalar(p.scale).applyQuaternion(p.quaternion));
      return p;
    };
    // targets first, from the unchanged stack
    const targets = this.layers.map((l, i) => l.anim.keys.map((k) => shifted(this.composite(k.frame, { upTo: i, force: all }))));
    shifted(this.rest);
    this.layers.forEach((l, i) => {
      if (l.isTrack) { l.anim.shiftPivot(d); return; }
      l.anim.keys.forEach((k, n) => {
        const r = this.solve(i, k.frame, targets[i][n], { force: all, upTo: i, ignoreLock: true });
        if (r.value) k.position = r.value.position;
      });
      l.anim._cache = null;
    });
  }

  // ------------------------------------------------------- operations ----
  add({ mode = "additive", name } = {}) {
    const used = new Set(this.layers.map((l) => l.color));
    const color = LAYER_COLORS.find((c) => !used.has(c)) || LAYER_COLORS[this.layers.length % LAYER_COLORS.length];
    const n = this.layers.length;
    const l = new Layer({ name: name || `Layer ${n}`, mode, color });
    this.layers.splice(this.active + 1, 0, l);
    this.active += 1;
    return l;
  }

  duplicate(i = this.active) {
    if (i === 0) {
      // a copy of Base becomes an override layer holding the same poses
      const c = this.layers[0].clone("Base copy");
      c.mode = "override";
      c.color = LAYER_COLORS.find((x) => !this.layers.some((l) => l.color === x)) || LAYER_COLORS[0];
      this.layers.splice(1, 0, c);
      this.active = 1;
      return c;
    }
    const c = this.layers[i].clone();
    c.color = LAYER_COLORS.find((x) => !this.layers.some((l) => l.color === x)) || c.color;
    this.layers.splice(i + 1, 0, c);
    this.active = i + 1;
    return c;
  }

  remove(i = this.active) {
    if (i === 0) return false;
    this.layers.splice(i, 1);
    this.active = Math.min(Math.max(1, i - 1), this.layers.length - 1);
    if (this.layers.length === 1) this.active = 0;
    return true;
  }

  move(i, dir) {
    const j = i + dir;
    if (i === 0 || j < 1 || j >= this.layers.length) return false;
    [this.layers[i], this.layers[j]] = [this.layers[j], this.layers[i]];
    if (this.active === i) this.active = j;
    else if (this.active === j) this.active = i;
    return true;
  }

  /**
   * Bake layer i into the layer below it and remove it; the final result
   * stays the same. Keys go where either layer had keys, plus extra keys
   * wherever that isn't enough to follow the motion closely ("smart bake").
   */
  mergeDown(i = this.active, { size = 1, tolerance = 5e-4, maxExtraKeys = 400 } = {}) {
    if (i < 1) return { error: "Base can't be merged down" };
    const T = i - 1;
    const top = this.layers[i];
    const tgt = this.layers[T];
    if (tgt.lock || top.lock) return { error: "Unlock both layers to merge them" };
    if (tgt.isTrack) return { error: `Can't merge into "${tgt.name}" (it's made by Track)` };
    const force = new Set([i, T]);
    const frames = new Set([...top.anim.keys, ...tgt.anim.keys, ...top.weightTrack.keys, ...tgt.weightTrack.keys].map((k) => k.frame));
    if (top.isTrack) for (let f = top.anim.start; f <= top.anim.end; f++) frames.add(f); // a key per tracked frame
    if (!top.anim.size) { this.remove(i); this.active = T; return { ok: true, keys: tgt.anim.size }; }
    const truth = (f) => this.composite(f, { upTo: i, force });
    const solveAt = (merged, f) => {
      // value for the merged target layer, with layer i left out
      const stack = this;
      const target = truth(f);
      const saved = stack.layers[T];
      stack.layers[T] = merged;
      const r = stack.solve(T, f, target, { force, upTo: T });
      stack.layers[T] = saved;
      return r;
    };
    const merged = new Layer({ ...tgt, anim: new Anim(), weightTrack: WeightTrack.fromJSON(tgt.weightTrack.toJSON()) });
    merged.id = tgt.id;
    merged.lock = false;
    const interpAt = (f) => tgt.anim.get(f)?.interp || top.anim.get(f)?.interp || "smooth";
    const addKey = (f) => {
      const r = solveAt(merged, f);
      if (r.error) throw new Error(r.error);
      merged.anim.set(f, r.value, interpAt(f));
    };
    try {
      for (const f of [...frames].sort((a, b) => a - b)) addKey(f);
      const lo = Math.min(...frames);
      const hi = Math.max(...frames);
      const errAt = (f) => {
        const replaced = this.composite(f, { upTo: i, force, replace: { index: T, layer: merged }, skip: i });
        return poseDistance(replaced, truth(f), size);
      };
      for (let extra = 0; extra < maxExtraKeys; extra++) {
        let worst = -1;
        let worstErr = tolerance;
        for (let f = lo; f <= hi; f++) {
          if (merged.anim.get(f)) continue;
          const e = errAt(f);
          if (e > worstErr) { worstErr = e; worst = f; }
        }
        if (worst < 0) break;
        addKey(worst);
      }
    } catch (e) {
      return { error: `Can't merge: ${e.message}` };
    }
    merged.lock = tgt.lock;
    this.layers[T] = merged;
    this.layers.splice(i, 1);
    this.active = T;
    return { ok: true, keys: merged.anim.size };
  }

  /** One row per frame of the final pose: [px, py, pz, qx, qy, qz, qw, scale]. */
  bake(frameCount) {
    if (!this.anyKeys()) return [];
    const rows = [];
    for (let f = 0; f < frameCount; f++) {
      const p = this.composite(f);
      rows.push([...p.position.toArray(), ...p.quaternion.toArray(), p.scale].map((n) => +n.toFixed(6)));
    }
    return rows;
  }

  clearPending() { for (const l of this.layers) l.pendingWeight = null; }

  toJSON() {
    return { active: this.active, rest: poseToArrays(this.rest), layers: this.layers.map((l) => l.toJSON()) };
  }

  static fromJSON(j) {
    const s = new LayerStack();
    if (Array.isArray(j?.layers) && j.layers.length) {
      s.layers = j.layers.map((l) => Layer.fromJSON(l));
      s.layers[0].name = s.layers[0].name || "Base";
      s.layers[0].color = s.layers[0].color || BASE_COLOR;
    }
    if (j?.rest?.position) s.rest = poseFrom(j.rest);
    s.active = Math.min(Math.max(0, Number(j?.active) || 0), s.layers.length - 1);
    return s;
  }

  /** Old (pre-layers) workflows: their keys become the Base layer. */
  static fromKeys(keys, restPose) {
    const s = new LayerStack();
    s.layers[0].anim = Anim.fromJSON(keys);
    if (restPose) s.rest = poseFrom(restPose);
    return s;
  }
}

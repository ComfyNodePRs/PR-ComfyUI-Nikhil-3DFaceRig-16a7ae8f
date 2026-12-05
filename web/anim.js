// Keyframes for the face rig: move (position), rotate (quaternion), scale.
// The pivot is NOT animated: one pivot for the whole shot.
//
// Between two keys the in-between frames are worked out by the *left* key's mode:
//   smooth - natural motion: eases in at the first key and out at the last key,
//            keeps speed through keys that continue in the same direction, and
//            never overshoots (monotone cubic curve)
//   linear - constant speed
//   hold   - stays on the left key until the next key (a jump)
// Rotation always takes the shortest way round (no surprise flips).
// Before the first key / after the last key the face holds that key's pose.

import { THREE } from "./lib/facerig_three.js";

export const INTERPS = ["smooth", "linear", "hold"];

export class Anim {
  constructor() {
    this.keys = []; // sorted by frame: {frame, position:[3], quaternion:[4], scale, interp}
    this._cache = null;
  }

  static fromJSON(list) {
    const a = new Anim();
    for (const k of Array.isArray(list) ? list : []) {
      if (!Number.isFinite(k?.frame) || !Array.isArray(k.position) || !Array.isArray(k.quaternion)) continue;
      a.keys.push({
        frame: Math.round(k.frame),
        position: k.position.slice(0, 3).map(Number),
        quaternion: k.quaternion.slice(0, 4).map(Number),
        scale: Number(k.scale ?? 1),
        interp: INTERPS.includes(k.interp) ? k.interp : "smooth",
      });
    }
    a.sort();
    return a;
  }

  toJSON() {
    return this.keys.map((k) => ({
      frame: k.frame,
      position: k.position.map((n) => +n.toFixed(6)),
      quaternion: k.quaternion.map((n) => +n.toFixed(7)),
      scale: +k.scale.toFixed(6),
      interp: k.interp,
    }));
  }

  clone() { return Anim.fromJSON(this.toJSON()); }
  get size() { return this.keys.length; }
  sort() { this.keys.sort((a, b) => a.frame - b.frame); this._cache = null; }
  index(frame) { return this.keys.findIndex((k) => k.frame === frame); }
  get(frame) { return this.keys[this.index(frame)] || null; }

  /** Add or replace the key on `frame`. Replacing keeps its mode unless one is given. */
  set(frame, pose, interp) {
    frame = Math.round(frame);
    const old = this.get(frame);
    const key = {
      frame,
      position: [...pose.position],
      quaternion: [...pose.quaternion],
      scale: pose.scale,
      interp: interp || old?.interp || "smooth",
    };
    if (old) Object.assign(old, key);
    else this.keys.push(key);
    this.sort();
    return key;
  }

  remove(frame) {
    const i = this.index(frame);
    if (i < 0) return false;
    this.keys.splice(i, 1);
    this._cache = null;
    return true;
  }

  /** Move a key to another frame (replaces a key that was already there). */
  move(from, to) {
    to = Math.round(to);
    const k = this.get(from);
    if (!k || from === to) return false;
    this.remove(to);
    k.frame = to;
    this.sort();
    return true;
  }

  setInterp(frame, interp) {
    const k = this.get(frame);
    if (!k || !INTERPS.includes(interp)) return false;
    k.interp = interp;
    this._cache = null;
    return true;
  }

  prevKey(frame) {
    for (let i = this.keys.length - 1; i >= 0; i--) if (this.keys[i].frame < frame) return this.keys[i].frame;
    return null;
  }

  nextKey(frame) {
    for (const k of this.keys) if (k.frame > frame) return k.frame;
    return null;
  }

  /**
   * The pivot moved by `d` (model space, as a Vector3). Keep the face exactly
   * where it was on every key: position += R * S * d.
   */
  shiftPivot(d) {
    for (const k of this.keys) {
      const q = new THREE.Quaternion().fromArray(k.quaternion);
      const v = d.clone().multiplyScalar(k.scale).applyQuaternion(q);
      k.position = [k.position[0] + v.x, k.position[1] + v.y, k.position[2] + v.z];
    }
    this._cache = null;
  }

  // ---------------------------------------------------------- evaluate ----
  tracks() {
    if (this._cache) return this._cache;
    const ks = this.keys;
    const xs = ks.map((k) => k.frame);
    // rotation: line the quaternions up for the shortest path, and build a
    // running "how far has it turned" track that the smooth curve can follow
    const quats = [];
    const angle = [0];
    ks.forEach((k, i) => {
      const q = new THREE.Quaternion().fromArray(k.quaternion).normalize();
      if (i > 0) {
        const prev = quats[i - 1];
        if (prev.dot(q) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
        angle.push(angle[i - 1] + prev.angleTo(q));
      }
      quats.push(q);
    });
    const comp = (f) => {
      const ys = ks.map(f);
      return { ys, ms: monotoneTangents(xs, ys) };
    };
    this._cache = {
      xs,
      px: comp((k) => k.position[0]),
      py: comp((k) => k.position[1]),
      pz: comp((k) => k.position[2]),
      s: comp((k) => k.scale),
      quats,
      ang: { ys: angle, ms: monotoneTangents(xs, angle) },
    };
    return this._cache;
  }

  /** Pose at any frame (fractions allowed): {position: Vector3, quaternion, scale} or null if no keys. */
  evaluate(frame) {
    const ks = this.keys;
    if (!ks.length) return null;
    const pose = (k) => ({
      position: new THREE.Vector3().fromArray(k.position),
      quaternion: new THREE.Quaternion().fromArray(k.quaternion).normalize(),
      scale: k.scale,
    });
    if (frame <= ks[0].frame) return pose(ks[0]);
    if (frame >= ks[ks.length - 1].frame) return pose(ks[ks.length - 1]);
    let i = 0;
    while (ks[i + 1].frame <= frame) i++;
    const a = ks[i];
    const b = ks[i + 1];
    if (frame === a.frame || a.interp === "hold") return pose(a);

    const T = this.tracks();
    const t = (frame - a.frame) / (b.frame - a.frame);
    const qa = T.quats[i];
    const qb = T.quats[i + 1];
    if (a.interp === "linear") {
      const lerp = (x, y) => x + (y - x) * t;
      return {
        position: new THREE.Vector3(lerp(a.position[0], b.position[0]), lerp(a.position[1], b.position[1]), lerp(a.position[2], b.position[2])),
        quaternion: qa.clone().slerp(qb, t),
        scale: lerp(a.scale, b.scale),
      };
    }
    // smooth
    const h = (tr) => hermite(T.xs, tr.ys, tr.ms, i, frame);
    const a0 = T.ang.ys[i];
    const a1 = T.ang.ys[i + 1];
    const u = a1 - a0 > 1e-9 ? (h(T.ang) - a0) / (a1 - a0) : t;
    return {
      position: new THREE.Vector3(h(T.px), h(T.py), h(T.pz)),
      quaternion: qa.clone().slerp(qb, Math.min(Math.max(u, 0), 1)),
      scale: h(T.s),
    };
  }

  /** One row per frame: [px, py, pz, qx, qy, qz, qw, scale]. */
  bake(frameCount) {
    const rows = [];
    for (let f = 0; f < frameCount; f++) {
      const p = this.evaluate(f);
      if (!p) return [];
      rows.push([...p.position.toArray(), ...p.quaternion.toArray(), p.scale].map((n) => +n.toFixed(6)));
    }
    return rows;
  }
}

/**
 * Tangents for a monotone cubic curve (Fritsch–Butland): no overshoot, zero
 * slope at the first/last key and at turning points, so motion eases in/out.
 */
export function monotoneTangents(xs, ys) {
  const n = xs.length;
  const m = new Array(n).fill(0);
  for (let k = 1; k < n - 1; k++) {
    const h0 = xs[k] - xs[k - 1];
    const h1 = xs[k + 1] - xs[k];
    const d0 = (ys[k] - ys[k - 1]) / h0;
    const d1 = (ys[k + 1] - ys[k]) / h1;
    if (d0 * d1 > 0) m[k] = (3 * (h0 + h1)) / ((2 * h1 + h0) / d0 + (h1 + 2 * h0) / d1);
  }
  return m;
}

export function hermite(xs, ys, ms, i, x) {
  const h = xs[i + 1] - xs[i];
  const t = (x - xs[i]) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * ms[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * ms[i + 1];
}

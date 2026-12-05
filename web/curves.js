// Head curves for the graph editor: the Tracking layer's rows [px,py,pz, qx,qy,qz,qw, scale] as six channels
// (turn, bow, tilt in degrees; left/right, up/down, forward/back) and your edits on top of them.
// Edits are stored as offsets per frame, so re-tracking keeps them.

export const CHANNELS = [
  { id: "turn", label: "Turn", unit: "°", color: "#D85A30" },
  { id: "bow", label: "Bow", unit: "°", color: "#1D9E75" },
  { id: "tilt", label: "Tilt", unit: "°", color: "#378ADD" },
  { id: "x", label: "Left / right", unit: "", color: "#9a9890" },
  { id: "y", label: "Up / down", unit: "", color: "#9a9890" },
  { id: "z", label: "Forward / back", unit: "", color: "#9a9890" },
];
const D = 180 / Math.PI;

/** Quaternion -> [yaw (about Y), pitch (about X), roll (about Z)] in degrees, Euler order YXZ. */
export function quatToEuler(qx, qy, qz, qw) {
  const m13 = 2 * (qx * qz + qw * qy), m23 = 2 * (qy * qz - qw * qx), m33 = 1 - 2 * (qx * qx + qy * qy);
  const m11 = 1 - 2 * (qy * qy + qz * qz), m21 = 2 * (qx * qy + qw * qz), m22 = 1 - 2 * (qx * qx + qz * qz), m31 = 2 * (qx * qz - qw * qy);
  const x = Math.asin(-Math.max(-1, Math.min(1, m23)));
  let y, z;
  if (Math.abs(m23) < 0.9999999) { y = Math.atan2(m13, m33); z = Math.atan2(m21, m22); } else { y = Math.atan2(-m31, m11); z = 0; }
  return [y * D, x * D, z * D];
}
/** [yaw, pitch, roll] degrees (YXZ) -> quaternion [x, y, z, w]. */
export function eulerToQuat(yaw, pitch, roll) {
  const c1 = Math.cos(pitch / D / 2), s1 = Math.sin(pitch / D / 2);
  const c2 = Math.cos(yaw / D / 2), s2 = Math.sin(yaw / D / 2);
  const c3 = Math.cos(roll / D / 2), s3 = Math.sin(roll / D / 2);
  return [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 - s1 * s2 * c3, c1 * c2 * c3 + s1 * s2 * s3];
}
const unwrap = (a) => { for (let i = 1; i < a.length; i++) { while (a[i] - a[i - 1] > 180) a[i] -= 360; while (a[i] - a[i - 1] < -180) a[i] += 360; } return a; };

/** Rows -> {turn:[], bow:[], tilt:[], x:[], y:[], z:[]} (one value per row; angles unwrapped). */
export function channelsOf(rows) {
  const c = { turn: [], bow: [], tilt: [], x: [], y: [], z: [] };
  for (const r of rows) {
    const e = quatToEuler(r[3], r[4], r[5], r[6]);
    c.turn.push(e[0]); c.bow.push(e[1]); c.tilt.push(e[2]); c.x.push(r[0]); c.y.push(r[1]); c.z.push(r[2]);
  }
  unwrap(c.turn); unwrap(c.bow); unwrap(c.tilt);
  return c;
}

/** True if any edit is not zero. */
export function hasEdits(edits) {
  return !!edits && Object.values(edits).some((m) => m && Object.values(m).some((v) => v));
}

/** Base rows (start frame `start`) + edits {channel: {frame: offset}} -> new rows. Untouched frames are copied exactly. */
export function applyEdits(rows, start, edits) {
  if (!hasEdits(edits)) return rows.map((r) => r.slice());
  const ch = channelsOf(rows);
  return rows.map((r, i) => {
    const f = start + i;
    const d = (id) => +(edits[id]?.[f] || 0);
    const out = r.slice();
    out[0] += d("x"); out[1] += d("y"); out[2] += d("z");
    if (d("turn") || d("bow") || d("tilt")) {
      const q = eulerToQuat(ch.turn[i] + d("turn"), ch.bow[i] + d("bow"), ch.tilt[i] + d("tilt"));
      // keep the same hemisphere as the original (smooth for anything that blends quaternions)
      const s = q[0] * r[3] + q[1] * r[4] + q[2] * r[5] + q[3] * r[6] < 0 ? -1 : 1;
      out[3] = s * q[0]; out[4] = s * q[1]; out[5] = s * q[2]; out[6] = s * q[3];
    }
    return out;
  });
}

// ------------------------------------------------------------- tools ----
// Each takes the curve as it is now (cur), the tracked curve (base) and a range [lo, hi] (indices) and returns the new
// curve. Edges fade in over a few frames, so there is no step where the range starts or ends.
const fade = (i, lo, hi, n) => (n <= 0 ? 1 : Math.min(1, (i - lo + 1) / (n + 1), (hi - i + 1) / (n + 1)));

export function smooth(cur, lo, hi, strength = 5) {
  let a = cur.slice();
  const passes = Math.round(strength * strength * 0.6) + 1;
  for (let p = 0; p < passes; p++) {
    const b = a.slice();
    for (let i = Math.max(1, lo); i <= Math.min(a.length - 2, hi); i++) a[i] = (b[i - 1] + 2 * b[i] + b[i + 1]) / 4;
  }
  const n = Math.min(4, Math.floor((hi - lo) / 4));
  return cur.map((v, i) => (i < lo || i > hi ? v : v + (a[i] - v) * fade(i, lo, hi, n)));
}

/** Frames that jump away from their neighbours and straight back: put back between the neighbours. */
export function removeSpikes(cur, lo, hi, strength = 5) {
  const a = cur.slice();
  const diffs = [];
  for (let i = 1; i < a.length; i++) diffs.push(Math.abs(a[i] - a[i - 1]));
  const typical = Math.max(1e-6, diffs.slice().sort((x, y) => x - y)[Math.floor(diffs.length / 2)] || 0);
  const limit = typical * (12 - strength); // strength 10 -> catches small spikes, 1 -> only big ones
  for (let pass = 0; pass < 2; pass++) {
    for (let i = Math.max(1, lo); i <= Math.min(a.length - 2, hi); i++) {
      const w = [a[Math.max(0, i - 2)], a[i - 1], a[i + 1], a[Math.min(a.length - 1, i + 2)]].sort((x, y) => x - y);
      const med = (w[1] + w[2]) / 2;
      if (Math.abs(a[i] - med) > limit) a[i] = med;
    }
  }
  return a;
}

/** Hold the head still over the range (its average), easing in and out. */
export function holdStill(cur, lo, hi) {
  let m = 0;
  for (let i = lo; i <= hi; i++) m += cur[i];
  m /= hi - lo + 1;
  const n = Math.min(4, Math.floor((hi - lo) / 4));
  return cur.map((v, i) => (i < lo || i > hi ? v : v + (m - v) * fade(i, lo, hi, n)));
}

/** Drag frame `at` by `dy`, neighbours follow with a soft falloff of `radius` frames. */
export function sculpt(cur, at, dy, radius) {
  const r = Math.max(0.5, radius);
  return cur.map((v, i) => { const t = Math.abs(i - at) / r; return t >= 1 ? v : v + dy * 0.5 * (1 + Math.cos(Math.PI * t)); });
}

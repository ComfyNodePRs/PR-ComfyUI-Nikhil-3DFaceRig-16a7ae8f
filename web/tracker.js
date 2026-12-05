// Head tracking from 2D pose points (stage 4). Pure math - no three.js - so it
// can be tested on its own.
//
// Coordinates here are "camera" coordinates in the computer-vision convention:
//   x right, y down, z forward (away from the camera), in millimetres of the
//   average face below. A head pose is (q, t): a face point X lands at
//   rotate(q, X) + t, and shows on screen at u = x / z, v = y / z
//   (u, v = screen position measured in units of the lens' focal length).
//
// The average 3D face (68 points, same numbering as DWPose / OpenPose / dlib) is our own: the 68 points on this
// project's Woman and Man heads (built from MakeHuman / MPFB2 CC0 data), averaged and made mirror-symmetric
// (stage F1.5). x right, y down, z away from the camera, looking straight at the camera
// when q is "no turn". Each clip then fits it to its own face points: learnShape (when the head turns) or
// calibrateShape (when it doesn't), so DWPose- and MediaPipe-style points both fit.

const RAW = [-71.0,-28.7,68.3,-70.1,-17.2,63.5,-67.6,-2.8,54.6,-65.6,13.5,57.8,-59.0,29.0,36.7,-47.2,51.7,23.7,-38.2,59.0,12.7,-22.2,68.8,-1.5,0.2,71.9,-10.7,22.5,68.6,-1.5,38.5,58.8,12.7,47.5,51.5,23.6,59.1,28.7,36.7,65.7,13.1,57.8,67.7,-3.2,54.6,70.0,-17.6,63.5,70.9,-29.1,68.2,-55.3,-47.7,13.1,-49.0,-52.6,3.9,-40.0,-55.4,-3.3,-28.1,-55.3,-8.0,-14.1,-54.0,-10.0,13.8,-54.0,-10.0,27.8,-55.4,-8.0,39.8,-55.6,-3.3,48.7,-52.8,3.9,55.1,-48.0,13.1,-0.1,-37.1,-9.9,-0.1,-23.2,-17.8,-0.0,-12.1,-27.3,-0.0,-5.5,-31.5,-11.9,4.4,-17.0,-7.6,6.9,-19.6,0.0,6.5,-24.9,7.7,6.9,-19.6,11.9,4.4,-17.0,-43.4,-36.6,4.7,-37.2,-41.2,-1.5,-27.0,-41.4,-2.6,-16.7,-33.7,0.1,-25.7,-32.7,-1.5,-35.2,-32.6,-1.5,16.5,-33.8,0.1,26.8,-41.6,-2.7,36.9,-41.4,-1.5,43.2,-36.8,4.7,35.1,-32.8,-1.5,25.5,-32.8,-1.6,-24.5,30.9,-13.5,-14.2,21.3,-22.7,-7.1,18.5,-25.8,0.0,19.7,-27.6,7.2,18.5,-25.8,14.3,21.2,-22.7,24.7,30.7,-13.5,14.3,39.3,-20.2,7.7,41.1,-22.9,0.1,41.6,-24.1,-7.4,41.1,-22.9,-14.1,39.4,-20.2,-22.3,30.6,-13.7,-5.6,28.0,-21.7,0.1,28.2,-22.3,5.8,28.0,-21.7,22.4,30.5,-13.7,5.8,30.7,-22.2,0.1,31.1,-23.4,-5.6,30.7,-22.2];
// How MediaPipe's 68 points drift (mm, on the head) as the head turns: per point 7 terms x [x,y,z] for
// [side, up, side², up², side·up, side³, up³] of where the face points. Measured by running MediaPipe on renders of
// 8 random heads made from this project's MakeHuman / MPFB2 (CC0) data with its default skin, at known angles
// (628 views; no other models or photos); fixes MediaPipe reading bows and turns too small.
const DRIFT_RAW = [0.54,-0.06,18.18,3.24,-24.28,-2.72,5.36,-7.23,-3.66,7.21,-3.24,-15.33,-4.3,16.45,-0.71,1.18,8.65,-14.59,1.57,12.25,10.92,-5.24,1.92,18.17,1.94,-22.22,-3.04,6.16,-1.79,1.46,6.68,3.13,-8.57,-4.33,12.85,-2.9,5.33,5.38,-13.27,1.23,12.9,12.62,-10.46,2.83,17.82,2.11,-16.22,-7.47,3.31,-0.58,6.48,5.2,4.11,-0.8,-7.7,9.84,-3.98,10.09,3.53,-13.04,0.46,6.64,19.02,-5.79,5.27,21.73,2.59,-17.99,-10.6,9.04,-1.48,5.26,7.28,3.82,-6.22,-10.67,6.36,-1.75,7.7,0.61,-12.51,1.23,11.36,22.82,-13.76,8.43,21.13,0.89,-9.35,-13.16,9.5,-0.76,11.55,4.05,6.17,8.89,-8.76,5.38,-2.98,2.08,-4.04,-7.18,-0.56,0.81,31.85,-3.38,9.94,17.36,-1.33,-9.52,-7.07,11.52,-5.32,3.24,6.97,1.04,-2.63,-0.67,2.9,-1.49,1.64,-6.38,-8.8,2.59,4.64,18.37,-0.55,8.46,12.18,-0.28,-7.26,-9.46,5.32,-8.42,1.58,3.83,-0.53,-1.25,-1.65,4.08,-1.14,-2.62,-4.65,-7.19,-0.47,4.06,18.82,4.69,4.52,5.18,0.58,-4.04,-5.4,-1.25,-9.81,-1.28,-0.41,-1.32,-2.41,5.17,3.48,-1.47,-6.66,-2.49,-3.91,-3.12,2.95,13.45,6.41,0,0,0,-1.09,-3.9,0,-10.82,-2.82,0,-0.12,-0.78,5.55,0,0,-10,0,0,0,1.61,9,4.69,-4.52,-5.18,-0.58,-4.04,-5.4,1.25,-9.81,-1.28,0.41,-1.32,-2.41,5.17,-3.48,1.47,-6.66,2.49,3.91,3.12,2.95,13.45,-0.55,-8.46,-12.18,0.28,-7.26,-9.46,-5.32,-8.42,1.58,-3.83,-0.53,-1.25,-1.65,-4.08,1.14,-2.62,4.65,7.19,0.47,4.06,18.82,-3.38,-9.94,-17.36,1.33,-9.52,-7.07,-11.52,-5.32,3.24,-6.97,1.04,-2.63,-0.67,-2.9,1.49,1.64,6.38,8.8,-2.59,4.64,18.37,-13.76,-8.43,-21.13,-0.89,-9.35,-13.16,-9.5,-0.76,11.55,-4.05,6.17,8.89,-8.76,-5.38,2.98,2.08,4.04,7.18,0.56,0.81,31.85,-5.79,-5.27,-21.73,-2.59,-17.99,-10.6,-9.04,-1.48,5.26,-7.28,3.82,-6.22,-10.67,-6.36,1.75,7.7,-0.61,12.51,-1.23,11.36,22.82,-10.46,-2.83,-17.82,-2.11,-16.22,-7.47,-3.31,-0.58,6.48,-5.2,4.11,-0.8,-7.7,-9.84,3.98,10.09,-3.53,13.04,-0.46,6.64,19.02,-5.24,-1.92,-18.17,-1.94,-22.22,-3.04,-6.16,-1.79,1.46,-6.68,3.13,-8.57,-4.33,-12.85,2.9,5.33,-5.38,13.27,-1.23,12.9,12.62,0.54,0.06,-18.18,-3.24,-24.28,-2.72,-5.36,-7.23,-3.66,-7.21,-3.24,-15.33,-4.3,-16.45,0.71,1.18,-8.65,14.59,-1.57,12.25,10.92,-1.19,0.13,10.81,2.47,-7.12,-0.13,3.52,-3.48,3.17,1.54,-7.27,5.06,2.41,4.37,-1.57,-0.22,5.72,-4.2,0.91,-9.71,0.9,-0.28,-0.59,9.2,2.12,-2.56,0.11,5.74,-4.41,2.85,2.64,-8.86,10.46,3.5,1.27,-2.3,-5.21,5.08,-2.43,1.31,-14.79,2.82,1.74,-0.97,7.17,1.46,0.48,1.77,6.8,-4.02,1.19,3.14,-8.62,13.06,6.02,-0.37,-3.54,-11.84,3.87,-0.94,1.93,-18.25,0.94,4.92,-0.75,4.33,0.81,2.59,2.15,5.18,-4.76,-1.44,2.27,-9,13.12,8.03,-0.29,-3.74,-17.34,2.45,-0.2,1.77,-20.68,0.97,6.97,-0.04,1.41,-0.11,3.64,2.05,2.25,-3.71,-4.1,1.21,-7.21,11.54,7.89,-0.08,-2.84,-19.98,0.8,-0.43,1.32,-20.16,1.21,6.97,0.04,-1.41,0.11,3.64,2.05,-2.25,-3.71,-4.1,-1.21,-7.21,11.54,7.89,0.08,2.84,-19.98,-0.8,0.43,-1.32,-20.16,1.21,4.92,0.75,-4.33,-0.81,2.59,2.15,-5.18,-4.76,-1.44,-2.27,-9,13.12,8.03,0.29,3.74,-17.34,-2.45,0.2,-1.77,-20.68,0.97,1.74,0.97,-7.17,-1.46,0.48,1.77,-6.8,-4.02,1.19,-3.14,-8.62,13.06,6.02,0.37,3.54,-11.84,-3.87,0.94,-1.93,-18.25,0.94,-0.28,0.59,-9.2,-2.12,-2.56,0.11,-5.74,-4.41,2.85,-2.64,-8.86,10.46,3.5,-1.27,2.3,-5.21,-5.08,2.43,-1.31,-14.79,2.82,-1.19,-0.13,-10.81,-2.47,-7.12,-0.13,-3.52,-3.48,3.17,-1.54,-7.27,5.06,2.41,-4.37,1.57,-0.22,-5.72,4.2,-0.91,-9.71,0.9,7.73,0,0,0,3.95,0.09,0,-1.77,-5.18,0,-6.96,9.25,1.5,0,0,-22.71,0,0,0,-21.7,2.78,7.15,0,0,0,3.24,0.53,0,-1.56,-4.56,0,-5.64,5.88,0.9,0,0,-15.09,0,0,0,-18.86,1.16,5.9,0,0,0,3.73,1.38,0,-1.71,-3.64,0,-4.04,3.02,2.16,0,0,-7.8,0,0,0,-16.13,-1.25,3.36,0,0,0,4.74,1.68,0,-2.93,-0.45,0,-4.15,4.44,2.39,0,0,-2.43,0,0,0,-15.85,-1.99,3.06,-0.48,2.46,2.78,-0.05,1.07,2.14,0.95,-3.14,1.23,2.2,1.77,-0.41,1.95,0.21,-6.41,2.51,-0.94,-1.75,-8.71,-0.85,2.68,-0.03,2.15,1,1.43,1.19,3.93,0.68,-1.32,2.79,2.99,3.63,1.93,0.39,-1.08,-6.29,1.11,-0.63,0.07,-11.22,-0.1,0.71,0,0,0,3.95,1.92,0,0.84,1.25,0,3.13,7.6,3.65,0,0,-6.72,0,0,0,-14.81,-1.09,2.68,0.03,-2.15,-1,1.43,1.19,-3.93,0.68,-1.32,-2.79,2.99,3.63,1.93,-0.39,1.08,-6.29,-1.11,0.63,-0.07,-11.22,-0.1,3.06,0.48,-2.46,-2.78,-0.05,1.07,-2.14,0.95,-3.14,-1.23,2.2,1.77,-0.41,-1.95,-0.21,-6.41,-2.51,0.94,1.75,-8.71,-0.85,2.34,-0.14,5.29,0.9,-0.77,0.07,5.35,0.28,-2.92,2.75,-1.38,8.34,2.09,5.74,0.72,-17.22,6.15,-2.23,1.93,-15.43,1.66,1.39,-0.34,3.95,0.94,1.59,-1.94,6.03,-0.45,-2.6,3.99,-1.86,11.15,4.63,3.01,0.25,-19.11,5.78,-0.42,2.32,-20.28,5.05,1.64,-1.16,1.84,-0.24,2.27,-0.46,4.29,0.76,-3.48,1.13,-1.07,10.8,6.35,2.47,-0.53,-20.97,5.2,0.33,2.09,-21.29,3.03,3.77,0.56,2.78,-2.11,0.21,1.06,2.51,0.15,-3.3,0.18,-2.11,6.7,1.75,2.46,-0.63,-17.25,2.52,-1.42,2.95,-15.45,0.37,2.09,0.15,3.23,-1.97,1.28,0.3,3.96,0.08,-2.68,2.08,-1.83,8.91,1.84,2.72,0.15,-17.39,3.89,-0.61,3.88,-17.56,0.34,1.08,-0.28,4.76,-0.15,0.81,1.64,5.56,-0.38,-1.73,3.15,-1.42,9.59,1.95,3.9,0.45,-15.57,5.36,-1.54,3.06,-16.8,-1.75,3.77,-0.56,-2.78,2.11,0.21,1.06,-2.51,0.15,-3.3,-0.18,-2.11,6.7,1.75,-2.46,0.63,-17.25,-2.52,1.42,-2.95,-15.45,0.37,1.64,1.16,-1.84,0.24,2.27,-0.46,-4.29,0.76,-3.48,-1.13,-1.07,10.8,6.35,-2.47,0.53,-20.97,-5.2,-0.33,-2.09,-21.29,3.03,1.39,0.34,-3.95,-0.94,1.59,-1.94,-6.03,-0.45,-2.6,-3.99,-1.86,11.15,4.63,-3.01,-0.25,-19.11,-5.78,0.42,-2.32,-20.28,5.05,2.34,0.14,-5.29,-0.9,-0.77,0.07,-5.35,0.28,-2.92,-2.75,-1.38,8.34,2.09,-5.74,-0.72,-17.22,-6.15,2.23,-1.93,-15.43,1.66,1.08,0.28,-4.76,0.15,0.81,1.64,-5.56,-0.38,-1.73,-3.15,-1.42,9.59,1.95,-3.9,-0.45,-15.57,-5.36,1.54,-3.06,-16.8,-1.75,2.09,-0.15,-3.23,1.97,1.28,0.3,-3.96,0.08,-2.68,-2.08,-1.83,8.91,1.84,-2.72,-0.15,-17.39,-3.89,0.61,-3.88,-17.56,0.34,1.07,-0.59,2.41,0.22,0.28,-1.23,5.65,-1.35,-2.81,-0.47,1.06,5.47,3.14,3.62,0.06,-12.57,1.99,-1.47,-1.31,-10.38,0.45,-0.72,0.65,1.58,-1.12,0.93,-2.04,0.85,0.43,-1.45,-1.9,1.24,6.87,1.52,2.78,0.03,-6.32,0.49,0.08,-1.17,-13.18,0.33,-0.58,-0.11,0.24,-0.13,0.92,-2.08,-0.87,0.89,-1.37,-1.67,1.24,6.42,0.54,1.8,-0.08,-4.87,0.47,0.47,-0.85,-13.07,0.42,-0.41,0,0,0,1.47,-2,0,-0.55,-2.07,0,0.11,6.83,-0.26,0,0,-6.42,0,0,0,-13.01,0.77,-0.58,0.11,-0.24,0.13,0.92,-2.08,0.87,0.89,-1.37,1.67,1.24,6.42,0.54,-1.8,0.08,-4.87,-0.47,-0.47,0.85,-13.07,0.42,-0.72,-0.65,-1.58,1.12,0.93,-2.04,-0.85,0.43,-1.45,1.9,1.24,6.87,1.52,-2.78,-0.03,-6.32,-0.49,-0.08,1.17,-13.18,0.33,1.07,0.59,-2.41,-0.22,0.28,-1.23,-5.65,-1.35,-2.81,0.47,1.06,5.47,3.14,-3.62,-0.06,-12.57,-1.99,1.47,1.31,-10.38,0.45,0.78,0.41,-1.13,-0.53,1.62,-1.38,-0.83,-5.01,-1,0.8,-2.89,5.42,2.22,-2.04,-0.11,-5.59,-1.41,-0.91,1.93,-9.54,3.27,0.53,0.06,-0.54,-0.35,2.18,-2.21,-0,-5.91,-0.12,0.67,-4,5.64,0.3,-1.08,-0.14,-3.48,-0.72,-0.7,1.25,-8.77,5.13,1.15,0,0,0,2.89,-1.72,0,-5.21,-0.58,0,-3.64,5.52,0.3,0,0,-4.65,0,0,0,-8.92,4.2,0.53,-0.06,0.54,0.35,2.18,-2.21,0,-5.91,-0.12,-0.67,-4,5.64,0.3,1.08,0.14,-3.48,0.72,0.7,-1.25,-8.77,5.13,0.78,-0.41,1.13,0.53,1.62,-1.38,0.83,-5.01,-1,-0.8,-2.89,5.42,2.22,2.04,0.11,-5.59,1.41,0.91,-1.93,-9.54,3.27,0.24,-0.53,2.02,0.43,-0.11,-1.24,6.3,-1.26,-2.91,-0.1,1.22,4.55,1.96,3.21,-0.12,-10.41,1.9,-1.07,-0.96,-9.88,0.4,0.16,-0.27,-0.03,0.01,-1.08,-2.79,0.71,-1.64,-1.7,-1.01,-0.22,3.79,-1.81,1.26,-0.51,-3.23,0.48,0.21,-0.78,-8.47,2.04,1.41,0,0,0,-1.04,-2.1,0,-2.16,-2.32,0,-1.12,3.67,-1.13,0,0,-4.62,0,0,0,-8.34,1.91,0.16,0.27,0.03,-0.01,-1.08,-2.79,-0.71,-1.64,-1.7,1.01,-0.22,3.79,-1.81,-1.26,0.51,-3.23,-0.48,-0.21,0.78,-8.47,2.04,0.24,0.53,-2.02,-0.43,-0.11,-1.24,-6.3,-1.26,-2.91,0.1,1.22,4.55,1.96,-3.21,0.12,-10.41,-1.9,1.07,0.96,-9.88,0.4,3.43,-1.9,-4.56,0.89,0.1,-0.8,-6.03,-0.44,0.15,-2.34,-0.13,3.46,2.33,2.29,2.95,0.65,1.41,3.44,0.39,-8.83,4.96,8.52,0,0,0,-1.21,-6.02,0,-1.41,2.4,0,-1.51,1.69,-4.05,0,0,4.31,0,0,0,-7.78,16.8,3.43,1.9,4.56,-0.89,0.1,-0.8,6.03,-0.44,0.15,2.34,-0.13,3.46,2.33,-2.29,-2.95,0.65,-1.41,-3.44,-0.39,-8.83,4.96];
const DRIFT = [];
for (let i = 0; i < 68; i++) DRIFT.push(DRIFT_RAW.slice(21 * i, 21 * i + 21));
export const FACE3D = [];
for (let i = 0; i < 68; i++) FACE3D.push([RAW[3 * i], RAW[3 * i + 1], RAW[3 * i + 2]]);

/** How much each face point counts: rigid parts 1, parts that move with talking / blinking less or 0. */
export const FACE_WEIGHTS = (() => {
  const w = new Array(68).fill(0);
  // the face outline (0..16) isn't used: detectors put it on the visible edge of
  // the cheek, which slides as the head turns (tested: using it costs 1-3°)
  for (let i = 17; i <= 26; i++) w[i] = 0.5; // brows (move with expressions)
  for (let i = 27; i <= 35; i++) w[i] = 1; // nose
  for (const i of [36, 39, 42, 45]) w[i] = 1; // eye corners
  for (const i of [37, 38, 40, 41, 43, 44, 46, 47]) w[i] = 0.3; // eyelids (blinks)
  // the mouth 48..67 moves when talking: not used
  return w;
})();

const mean = (pts) => pts.reduce((a, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length, a[2] + p[2] / pts.length], [0, 0, 0]);
// head points for body-only poses (no face points): OpenPose-18 index -> 3D point
export const BODY_HEAD = {
  0: FACE3D[30], // nose tip
  14: mean(FACE3D.slice(36, 42)), // right eye (the subject's right)
  15: mean(FACE3D.slice(42, 48)), // left eye
  16: [-77, -28, 70], // right ear
  17: [77, -28, 70], // left ear
};
/** Roughly the middle of the head: what "the head's position" means. */
export const HEAD_CENTER = [0, -20, 60];

// ---------------------------------------------------------- small maths ----
export const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
export const qconj = (q) => [-q[0], -q[1], -q[2], q[3]];
export const qnorm = (q) => { const n = Math.hypot(...q) || 1; return q.map((v) => v / n); };
export function qrot(q, v) {
  const [x, y, z, w] = q;
  const ix = w * v[0] + y * v[2] - z * v[1];
  const iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0];
  const iw = -x * v[0] - y * v[1] - z * v[2];
  return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
}
export function qFromRotVec(r) {
  const a = Math.hypot(r[0], r[1], r[2]);
  if (a < 1e-12) return qnorm([r[0] / 2, r[1] / 2, r[2] / 2, 1]);
  const s = Math.sin(a / 2) / a;
  return [r[0] * s, r[1] * s, r[2] * s, Math.cos(a / 2)];
}
export function qToRotVec(q) {
  let [x, y, z, w] = q;
  if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const s = Math.hypot(x, y, z);
  if (s < 1e-12) return [2 * x, 2 * y, 2 * z];
  const a = 2 * Math.atan2(s, w);
  return [(x / s) * a, (y / s) * a, (z / s) * a];
}
export function qslerp(a, b, t) {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const bb = d < 0 ? b.map((v) => -v) : b;
  d = Math.abs(d);
  if (d > 0.9995) return qnorm(a.map((v, i) => v + (bb[i] - v) * t));
  const th = Math.acos(Math.min(1, d));
  const s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s;
  const wb = Math.sin(t * th) / s;
  return a.map((v, i) => v * wa + bb[i] * wb);
}
/** Angle between two rotations, in degrees. */
export const qangleDeg = (a, b) => (2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]))) * 180) / Math.PI;
export const qFromEulerYXZ = (yaw, pitch, roll) => qmul(qmul(qFromRotVec([0, yaw, 0]), qFromRotVec([pitch, 0, 0])), qFromRotVec([0, 0, roll]));

/** Solve the 6x6 system A x = b (A row-major, in place). */
function solve6(A, b) {
  const n = 6;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r * n + c]) > Math.abs(A[p * n + c])) p = r;
    if (Math.abs(A[p * n + c]) < 1e-18) return null;
    if (p !== c) {
      for (let k = 0; k < n; k++) [A[c * n + k], A[p * n + k]] = [A[p * n + k], A[c * n + k]];
      [b[c], b[p]] = [b[p], b[c]];
    }
    for (let r = c + 1; r < n; r++) {
      const f = A[r * n + c] / A[c * n + c];
      if (!f) continue;
      for (let k = c; k < n; k++) A[r * n + k] -= f * A[c * n + k];
      b[r] -= f * b[c];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= A[r * n + k] * x[k];
    x[r] = s / A[r * n + r];
  }
  return x;
}

// ------------------------------------------------------- pose from points ----
/**
 * Best head pose (q, t) so the 3D points land on the observed screen points.
 *   pts: [[x,y,z]...]  obs: [[u,v,weight]...]  size: screen size of the face (for the robust weights)
 *   prior: {q, weight} keeps the turn near q when there are few points
 * Robust: points far off (bad detections) count less (Huber).
 */
export function solvePose(pts, obs, q0, t0, opts = {}) {
  let r = solvePoseOnce(pts, obs, q0, t0, opts);
  if (!opts.drift) return r;
  // MediaPipe's points lean towards "facing the camera" as the head turns or bows: move the 3D points the
  // same way for the angle just found, and solve again (twice is enough)
  for (let k = 0; k < 2; k++) r = solvePoseOnce(withDrift(pts, opts.drift, r.q), obs, r.q, r.t, opts);
  return r;
}
/** The 3D points moved the way MediaPipe's points drift at head turn q (see DRIFT). */
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export function withDrift(pts, drift, q) {
  const fw = qrot(q, [0, 0, -1]);
  const sy = fw[0], sp = -fw[1];
  const c = [sy, sp, sy * sy, sp * sp, sy * sp, sy * sy * sy, sp * sp * sp];
  return pts.map((p, i) => {
    const d = drift[i];
    if (!d) return p;
    const o = [p[0], p[1], p[2]];
    for (let b = 0; b < 7; b++) for (let m = 0; m < 3; m++) o[m] += c[b] * d[3 * b + m];
    return o;
  });
}
function solvePoseOnce(pts, obs, q0, t0, { size = 1, iters = 30, huber = 0.04, prior = null } = {}) {
  let q = q0.slice();
  let t = t0.slice();
  const n = pts.length;
  const residuals = (q, t) => {
    const r = new Array(n * 2);
    for (let i = 0; i < n; i++) {
      const X = qrot(q, pts[i]);
      const z = Math.max(X[2] + t[2], 1e-6);
      r[2 * i] = (X[0] + t[0]) / z - obs[i][0];
      r[2 * i + 1] = (X[1] + t[1]) / z - obs[i][1];
    }
    return r;
  };
  const robustW = (r) => {
    const w = new Array(n);
    for (let i = 0; i < n; i++) {
      const e = Math.hypot(r[2 * i], r[2 * i + 1]) / size;
      w[i] = obs[i][2] * (e <= huber ? 1 : huber / e);
    }
    return w;
  };
  const priorTerm = (q) => (prior ? qToRotVec(qmul(q, qconj(prior.q))) : null);
  const cost = (r, w, q) => {
    let c = 0;
    for (let i = 0; i < n; i++) c += w[i] * (r[2 * i] ** 2 + r[2 * i + 1] ** 2);
    if (prior) { const p = priorTerm(q); c += prior.weight * size * size * (p[0] ** 2 + p[1] ** 2 + p[2] ** 2); }
    return c;
  };
  let r = residuals(q, t);
  let w = robustW(r);
  let c = cost(r, w, q);
  let lambda = 1e-3;
  for (let it = 0; it < iters; it++) {
    const H = new Array(36).fill(0);
    const g = new Array(6).fill(0);
    for (let i = 0; i < n; i++) {
      if (!w[i]) continue;
      const RX = qrot(q, pts[i]);
      const Xc = [RX[0] + t[0], RX[1] + t[1], RX[2] + t[2]];
      const z = Math.max(Xc[2], 1e-6);
      const iz = 1 / z;
      // d(u,v)/dXc
      const du = [iz, 0, -Xc[0] * iz * iz];
      const dv = [0, iz, -Xc[1] * iz * iz];
      // dXc/dω = -[RX]x  -> columns
      const dw = [
        [0, RX[2], -RX[1]],
        [-RX[2], 0, RX[0]],
        [RX[1], -RX[0], 0],
      ]; // row k = dXc_k / dω
      const Ju = new Array(6);
      const Jv = new Array(6);
      for (let j = 0; j < 3; j++) {
        Ju[j] = du[0] * dw[0][j] + du[1] * dw[1][j] + du[2] * dw[2][j];
        Jv[j] = dv[0] * dw[0][j] + dv[1] * dw[1][j] + dv[2] * dw[2][j];
        Ju[3 + j] = du[j];
        Jv[3 + j] = dv[j];
      }
      const ru = r[2 * i];
      const rv = r[2 * i + 1];
      for (let a = 0; a < 6; a++) {
        g[a] += w[i] * (Ju[a] * ru + Jv[a] * rv);
        for (let b = a; b < 6; b++) H[a * 6 + b] += w[i] * (Ju[a] * Ju[b] + Jv[a] * Jv[b]);
      }
    }
    if (prior) {
      const p = priorTerm(q);
      const pw = prior.weight * size * size;
      for (let a = 0; a < 3; a++) { H[a * 6 + a] += pw; g[a] += pw * p[a]; }
    }
    for (let a = 0; a < 6; a++) for (let b = 0; b < a; b++) H[a * 6 + b] = H[b * 6 + a];
    let improved = false;
    for (let tries = 0; tries < 8; tries++) {
      const A = H.slice();
      for (let a = 0; a < 6; a++) A[a * 6 + a] *= 1 + lambda;
      const d = solve6(A, g.map((v) => -v));
      if (!d) { lambda *= 10; continue; }
      const q2 = qnorm(qmul(qFromRotVec([d[0], d[1], d[2]]), q));
      const t2 = [t[0] + d[3], t[1] + d[4], t[2] + d[5]];
      if (t2[2] <= 1e-3) { lambda *= 10; continue; }
      const r2 = residuals(q2, t2);
      const c2 = cost(r2, w, q2);
      if (c2 < c) {
        const step = Math.hypot(...d.slice(0, 3)) + Math.hypot(...d.slice(3)) / Math.max(t2[2], 1e-6);
        q = q2; t = t2; r = r2; w = robustW(r); c = cost(r, w, q);
        lambda = Math.max(lambda / 3, 1e-9);
        improved = true;
        if (step < 1e-7) it = iters;
        break;
      }
      lambda *= 10;
    }
    if (!improved) break;
  }
  // error: weighted RMS distance on screen, relative to the face size (no robust down-weighting)
  let e = 0;
  let ws = 0;
  for (let i = 0; i < n; i++) { e += obs[i][2] * (r[2 * i] ** 2 + r[2 * i + 1] ** 2); ws += obs[i][2]; }
  return { q, t, err: Math.sqrt(e / Math.max(ws, 1e-12)) / size };
}

/** A first guess for (q, t) from where the points are on screen, for a given turn q. */
function initialGuess(pts, obs, q) {
  let su = 0, sv = 0, sw = 0;
  for (const o of obs) { su += o[0] * o[2]; sv += o[1] * o[2]; sw += o[2]; }
  su /= sw; sv /= sw;
  const R = pts.map((p) => qrot(q, p));
  const c = mean(R);
  let so = 0, sm = 0;
  obs.forEach((o, i) => {
    so += o[2] * Math.hypot(o[0] - su, o[1] - sv);
    sm += o[2] * Math.hypot(R[i][0] - c[0], R[i][1] - c[1]);
  });
  const z = sm / Math.max(so, 1e-9);
  return [su * z - c[0], sv * z - c[1], z - c[2]];
}

// -------------------------------------------------------- observations ----
/**
 * Screen points of one person -> what the solver needs.
 * person: {body: [x,y,c]*18, face: [x,y,c]*68 | null}, x/y in 0..1 of the frame.
 * cam: {tanX, tanY} half-angle tangents of the render camera.
 */
export function observations(person, cam, shape = FACE3D, { minConf = 0.3 } = {}) {
  const toUV = (x, y) => [(2 * x - 1) * cam.tanX, (2 * y - 1) * cam.tanY];
  const pts = [];
  const obs = [];
  let confSum = 0;
  // points you marked by hand on this frame (Mark face): every one counts fully
  if (Array.isArray(person?.manual)) {
    person.manual.forEach((m, k) => {
      if (!m) return;
      pts.push(mapTarget(k, shape));
      const [u, v] = toUV(m[0], m[1]);
      obs.push([u, v, 1]);
      confSum += 1;
    });
    if (pts.length < 3) return null;
    return finish(pts, obs, confSum, pts.length < 6);
  }
  const f = person?.face;
  const mp = fromMediaPipe(person);
  const drift = [];
  if (f && f.length >= 68 * 3) {
    for (let i = 0; i < 68; i++) {
      const c = f[3 * i + 2];
      if (!FACE_WEIGHTS[i] || !(c >= minConf)) continue;
      pts.push(shape[i]);
      drift.push(DRIFT[i]);
      const [u, v] = toUV(f[3 * i], f[3 * i + 1]);
      obs.push([u, v, FACE_WEIGHTS[i] * Math.min(1, c)]);
      confSum += c;
    }
    // need the nose and both eyes for a sensible answer
    if (pts.length >= 8) {
      const o = finish(pts, obs, confSum, false);
      if (mp) o.drift = drift;
      return o;
    }
  }
  const b = person?.body;
  if (!b) return null;
  pts.length = 0;
  obs.length = 0;
  confSum = 0;
  for (const k of [0, 14, 15, 16, 17]) {
    const c = b[3 * k + 2];
    if (!(c >= minConf)) continue;
    pts.push(bodyPoint(k, shape));
    const [u, v] = toUV(b[3 * k], b[3 * k + 1]);
    obs.push([u, v, Math.min(1, c)]);
    confSum += c;
  }
  const have = new Set([0, 14, 15, 16, 17].filter((k) => b[3 * k + 2] >= minConf));
  if (!(have.has(0) && have.has(14) && have.has(15)) || pts.length < 4) return null;
  return finish(pts, obs, confSum, true);
}
/** Face points found by MediaPipe (built-in / best of all), not by the pose input's face detector. */
export function fromMediaPipe(person) {
  return typeof person?.src === "string" && person.src.startsWith("built-in");
}
function bodyPoint(k, shape) {
  if (shape === FACE3D) return BODY_HEAD[k];
  // fitted shape: move the generic head points the same way the face was stretched
  const s = shape.stretch || [1, 1, 1];
  return BODY_HEAD[k].map((v, i) => v * s[i]);
}
function finish(pts, obs, confSum, sparse) {
  let su = 0, sv = 0;
  for (const o of obs) { su += o[0]; sv += o[1]; }
  su /= obs.length; sv /= obs.length;
  let s = 0;
  for (const o of obs) s += (o[0] - su) ** 2 + (o[1] - sv) ** 2;
  const size = Math.sqrt(s / obs.length) || 1e-6;
  return { pts, obs, size, conf: confSum / pts.length, sparse, center: [su, sv] };
}

/** Screen centre (0..1) of a person's head, or null. */
export function headCenter(person) {
  const avg = (arr, idx) => {
    let x = 0, y = 0, n = 0;
    for (const i of idx) if (arr[3 * i + 2] > 0.2) { x += arr[3 * i]; y += arr[3 * i + 1]; n++; }
    return n ? [x / n, y / n] : null;
  };
  if (person?.face) {
    const c = avg(person.face, [27, 28, 29, 30, 31, 33, 35, 36, 39, 42, 45]);
    if (c) return c;
  }
  return person?.body ? avg(person.body, [0, 14, 15, 16, 17]) : null;
}

// ------------------------------------------------------------- people ----
/**
 * Which person to follow on each frame. seeds: [{frame, x, y}] (screen 0..1):
 * your line-up and any "pick person" clicks. From each seed we follow the
 * nearest head frame by frame, outwards until halfway to the next seed.
 * Returns an array (index into frame's people, or -1).
 */
export function choosePeople(frames, seeds, start, end) {
  const out = new Array(frames.length).fill(-1);
  const S = seeds.filter((s) => s.frame >= start && s.frame <= end).sort((a, b) => a.frame - b.frame);
  if (!S.length) S.push({ frame: start, x: 0.5, y: 0.4 });
  const nearest = (f, pt, maxD) => {
    let best = -1, bd = maxD;
    (frames[f] || []).forEach((p, i) => {
      const c = headCenter(p);
      if (!c) return;
      const d = Math.hypot(c[0] - pt[0], c[1] - pt[1]);
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  };
  const walk = (from, to, step, seed) => {
    let pt = [seed.x, seed.y];
    let lost = 0;
    for (let f = from; step > 0 ? f <= to : f >= to; f += step) {
      // first frame from the seed: whoever is nearest; later: stay close to the last head
      const i = nearest(f, pt, f === seed.frame ? Infinity : 0.25 + 0.05 * lost);
      out[f] = i;
      if (i >= 0) { pt = headCenter(frames[f][i]); lost = 0; } else lost++;
    }
  };
  S.forEach((s, k) => {
    const prev = k > 0 ? S[k - 1].frame : null;
    const next = k < S.length - 1 ? S[k + 1].frame : null;
    const hiEnd = next === null ? end : Math.floor((s.frame + next) / 2);
    const loEnd = prev === null ? start : Math.floor((prev + s.frame) / 2) + 1;
    walk(s.frame, hiEnd, 1, s);
    if (s.frame - 1 >= loEnd) walk(s.frame - 1, loEnd, -1, { ...s, frame: s.frame - 1 });
  });
  return out;
}

/**
 * Who is "your" person on each frame - decided for the whole clip at once.
 *
 * Every head found on a frame is a candidate. Each is judged against your
 * person as last seen: how far it is on screen (in head sizes), how its
 * distance from the camera changed, how much it turned, how well its points
 * fit a real face, and whether it has face points when your person usually
 * does. "Hidden" is always an option (starting to hide costs more than staying hidden), so a head that doesn't
 * fit (someone passing in front) is skipped instead of followed. The cheapest
 * path through the clip wins (dynamic programming), and the longer your person
 * has been hidden, the more they may have moved when they come back.
 * Seeds (your line-up, "Pick person" clicks) pin the person on their frames.
 *
 * Returns {people: index per frame (-1 = hidden), cands}.
 */
/** Share of a person's head points that are on the subject mask (0..1). */
function onMask(p, f, mask) {
  const pts = [];
  const face = p.face;
  if (face) for (let i = 0; i < 68; i++) if (FACE_WEIGHTS[i] && face[3 * i + 2] > 0.2) pts.push([face[3 * i], face[3 * i + 1]]);
  if (pts.length < 4 && p.body) for (const k of [0, 14, 15, 16, 17]) if (p.body[3 * k + 2] > 0.2) pts.push([p.body[3 * k], p.body[3 * k + 1]]);
  if (!pts.length) return 0;
  return pts.filter(([x, y]) => mask.inside(f, x, y)).length / pts.length;
}
export const FOLLOW = { hide: 4, stayHidden: 1.5, motion: 0.35, depth: 0.15, rot: 20, errOk: 0.08, err: 0.06, sparse: 1, back: 1.5, backPerFrame: 0.4, backMax: 6, slackMax: 8, lookOk: 0.12, look: 0.08, maskIn: 0.5, maskOut: 0.2, maskPartly: 2 };
export function followPerson(frames, cam, shape, seeds, start, end, opt = {}) {
  const { forceHidden = null, mask = null, ...rest } = opt;
  const C = { ...FOLLOW, ...rest };
  const isForced = (f) => !!forceHidden && forceHidden(f);
  const aspect = cam.tanX / cam.tanY;
  const n = end - start + 1;
  // 1) every head on every frame: where, how far, which way it faces, how face-like
  const cands = [];
  let prev = [];
  const yaws = [0, -0.6, 0.6, -1.1, 1.1, Math.PI];
  for (let f = start; f <= end; f++) {
    const list = [];
    const marked = (frames[f] || []).some((p) => p.manual);
    if (isForced(f) && !marked) { cands.push([]); prev = []; continue; } // you marked this frame hidden
    (frames[f] || []).forEach((p, i) => {
      const o = observations(p, cam, shape);
      const c = o && headCenter(p);
      if (!o || !c) return;
      let r = null;
      let near = null, nd = Infinity;
      for (const q of prev) { const d = Math.hypot(q.c[0] - c[0], q.c[1] - c[1]); if (d < nd) { nd = d; near = q; } }
      if (near && nd < 0.2) r = solvePose(o.pts, o.obs, near.q, near.t, { drift: o.drift, size: o.size, prior: o.sparse ? { q: near.q, weight: 0.05 } : null });
      if (!r || r.err > LIMITS.good) {
        for (const y of yaws) {
          const q0 = qFromRotVec([0, y, 0]);
          const r2 = solvePose(o.pts, o.obs, q0, initialGuess(o.pts, o.obs, q0), { drift: o.drift, size: o.size, prior: o.sparse ? { q: q0, weight: 0.02 } : null });
          if (!r || r2.err < r.err) r = r2;
        }
      }
      // subject mask (where it looks healthy - a broken mask frame is ignored): a head
      // clearly off your person can't be your person; partly off just counts against it
      let maskCost = 0;
      if (mask?.has(f) && !mask.isBroken?.(f) && !p.manual) {
        const share = onMask(p, f, mask);
        if (share < C.maskOut) return;
        if (share < C.maskIn) maskCost = C.maskPartly;
      }
      list.push({ i, c, q: r.q, t: r.t, z: Math.max(r.t[2], 1e-6), err: r.err, sparse: o.sparse, look: p.manual ? null : p.look || null, maskCost, manual: !!p.manual });
    });
    cands.push(list);
    prev = list;
  }
  // seeds: on a seed frame only the head nearest the seed may be your person
  const pinned = new Map();
  cands.forEach((l, k) => { const m = l.findIndex((c) => c.manual); if (m >= 0) pinned.set(k, m); }); // hand-marked: it's her
  for (const s of seeds) {
    if (s.frame < start || s.frame > end) continue;
    let best = -1, bd = 0.3;
    cands[s.frame - start].forEach((c, k) => { const d = Math.hypot(c.c[0] - s.x, c.c[1] - s.y); if (d < bd) { bd = d; best = k; } });
    if (best >= 0 && !cands[s.frame - start][pinned.get(s.frame - start)]?.manual) pinned.set(s.frame - start, best);
  }
  let refLook = null; // how your person looks (set below, from their confirmed track)
  const lookDist = (L) => {
    if (!refLook || !L) return 0;
    let ab = 0, aa = 0, bb = 0;
    for (let j = 0; j < L.length; j++) { ab += L[j] * refLook[j]; aa += L[j] * L[j]; bb += refLook[j] * refLook[j]; }
    return Math.sqrt(Math.max(0, 1 - ab / Math.sqrt(Math.max(aa * bb, 1e-12))));
  };
  // does your person normally show face points? (then a head with none is suspicious)
  let faceMode = false;
  for (const [k, b] of pinned) if (!cands[k][b].sparse) faceMode = true;
  if (!pinned.size) faceMode = cands.some((l) => l.some((c) => !c.sparse));
  // the fit only rules out garbage (a "face" found on hair); it doesn't pick who looks more average
  const unary = (b) => (Math.max(0, b.err - C.errOk) / C.err) ** 2 + (faceMode && b.sparse ? C.sparse : 0) + (b.maskCost || 0);
  const reframes = new Set(opt.reframes || []);
  const reframed = (k0, k1) => { for (let k = k0 + 1; k <= k1; k++) if (reframes.has(start + k)) return true; return false; };
  const step = (last, b, k) => {
    if (!last) return 0;
    const g = k - last.k - 1; // frames hidden in between
    const gs = Math.min(g, C.slackMax); // more slack after hiding, but not unlimited
    const h = 160 / last.z / (2 * cam.tanY); // head height as a fraction of the frame
    const d = Math.hypot((b.c[0] - last.c[0]) * aspect, b.c[1] - last.c[1]) / Math.max(h, 1e-6);
    // coming back after hiding needs more proof the longer it was hidden (one stray "face" isn't enough)
    // the same head after a short gap (its track carried on) is no stray "face"
    const sameTrack = b.track === last.track;
    const back = g > 0 && !(sameTrack && g <= 2) ? Math.min(C.backMax, C.back + C.backPerFrame * g) : 0;
    // picking a head up anew (a different track): it must look like your person
    // (hair, skin, hat...). Following the same head frame to frame, the look may drift.
    const anew = !sameTrack;
    const look = anew ? (Math.max(0, lookDist(b.look) - C.lookOk) / C.look) ** 2 : 0;
    // the picture itself was reframed (zoom / pan / black band change) in between: the head may jump in place and size
    if (reframed(last.k, k)) return back + look;
    return back + look
      + (d / (C.motion * (1 + gs))) ** 2
      + (Math.log(b.z / last.z) / (C.depth * (1 + 0.5 * gs))) ** 2
      + (qangleDeg(b.q, last.q) / (C.rot * (1 + 0.5 * gs))) ** 2;
  };
  // 2) link each head to the same head on the next frames (only when it's clear-cut;
  // bridges short gaps, e.g. a frame where the detector missed everyone)
  let nextId = 0;
  const live = []; // {id, c, z, k}
  cands.forEach((list, k) => {
    const open = live.filter((t) => k - t.k <= 6);
    // how different a head is from a track's last sighting: on screen (head sizes),
    // distance from the camera, and which way it faces
    const diff = (c, t) => {
      const h = 160 / Math.min(c.z, t.z) / (2 * cam.tanY);
      const d = Math.hypot((t.c[0] - c.c[0]) * aspect, t.c[1] - c.c[1]) / Math.max(h, 1e-6);
      return Math.hypot(d, Math.log(c.z / t.z) / 0.25, qangleDeg(c.q, t.q) / 45);
    };
    const gap = (t) => Math.max(0, k - t.k - 1);
    const dist = (c, t) => diff(c, t) * (1 + 0.3 * gap(t)); // older tracks compete less...
    const allowed = (c, t) => diff(c, t) < 0.6 * (1 + 0.5 * gap(t)); // ...but may have moved more
    const best = (c) => {
      const ds = open.map((t, j) => [dist(c, t), j]).sort((x, y) => x[0] - y[0]);
      if (!ds.length || !allowed(c, open[ds[0][1]])) return -1;
      // clear-cut: clearly nearer than the next track
      return ds.length < 2 || ds[1][0] > Math.max(0.4, 3 * ds[0][0]) ? ds[0][1] : -1;
    };
    const claimed = new Set();
    const updates = [];
    for (const c of list) {
      const j = best(c);
      // mutual: no other head on this frame is as close to that track
      const dj = j >= 0 ? dist(c, open[j]) : 0;
      const rival = j >= 0 && list.some((o) => o !== c && dist(o, open[j]) < Math.max(0.4, 3 * dj));
      if (j >= 0 && !rival && !claimed.has(j)) {
        claimed.add(j);
        c.track = open[j].id;
        updates.push([open[j], c]);
      } else {
        c.track = nextId++;
        updates.push([null, c]);
      }
    }
    for (const [t, c] of updates) {
      if (t) Object.assign(t, { c: c.c, z: c.z, q: c.q, k });
      else live.push({ id: c.track, c: c.c, z: c.z, q: c.q, k });
    }
  });
  // 3) a head on screen at the same time as your person (as pinned by your line-up
  // / Pick person) is someone else: rule its whole track out. Then the cheapest path
  // (state = one of the heads, or "hidden" = last slot).
  const banned = new Set();
  const trusted = new Set([...pinned].map(([k, b]) => cands[k][b].track));
  for (const list of cands) {
    if (list.some((c) => trusted.has(c.track))) for (const c of list) if (!trusted.has(c.track)) banned.add(c.track);
  }
  // your person's look: the average along their confirmed track (copes with blur / light changes)
  let nl = 0;
  for (const list of cands) for (const c of list) {
    if (!trusted.has(c.track) || !c.look) continue;
    refLook = refLook ? refLook.map((v, j) => v + c.look[j]) : c.look.slice();
    nl++;
  }
  if (refLook) refLook = refLook.map((v) => v / nl);
  const people = cheapestPath();
  return { people, cands };

  function cheapestPath() {
    let S = null;
    const back = [];
    for (let k = 0; k < n; k++) {
      const list = cands[k];
      const pin = pinned.has(k) ? pinned.get(k) : -1;
      const next = [];
      const bk = [];
      for (let b = 0; b <= list.length; b++) {
        const hidden = b === list.length;
        if ((pin >= 0 && b !== pin) || (!hidden && banned.has(list[b].track))) { next.push({ cost: Infinity, last: null }); bk.push(-1); continue; }
        let best = Infinity, arg = -1, last = null;
        const opts = S || [{ cost: 0, last: null }];
        opts.forEach((s, a) => {
          if (!Number.isFinite(s.cost)) return;
          // starting to hide costs more than staying hidden (once hidden, it's normal for it to last)
          const wasHidden = S && a === S.length - 1;
          // frames you marked hidden cost nothing to be hidden
          const hideCost = isForced(start + k) ? 0 : wasHidden ? C.stayHidden : C.hide;
          const c = s.cost + (hidden ? hideCost : step(s.last, list[b], k) + unary(list[b]));
          if (c < best) { best = c; arg = a; last = hidden ? s.last : { ...list[b], k }; }
        });
        next.push({ cost: best, last });
        bk.push(S ? arg : -1);
      }
      back.push(bk);
      S = next;
    }
    const people = new Array(frames.length).fill(-1);
    let a = 0;
    S.forEach((s, b) => { if (s.cost < S[a].cost) a = b; });
    for (let k = n - 1; k >= 0; k--) {
      const list = cands[k];
      people[start + k] = a < list.length ? list[a].i : -1;
      a = back[k][a];
    }
    return people;
  }
}

// ------------------------------------------------------------ tracking ----
export const QUALITY = { NONE: 0, MISSING: 1, GOOD: 2, OK: 3, BAD: 4, CARRIED: 5, MARKED: 6, BRIDGED: 7 };
export const QUALITY_COLORS = { 1: "#6b6b6b", 2: "#4fc36a", 3: "#e8c547", 4: "#e5534b", 5: "#5b8def", 6: "#b07cff", 7: "#f0993b" };
const LIMITS = { good: 0.08, ok: 0.16, reject: 0.4 };

/**
 * Solve the head on every frame of [start, end].
 *   frames: pose frames (people lists), cam: {tanX, tanY}
 *   seeds: person seeds (see choosePeople), startAt: the frame to begin from (an anchor)
 * Returns {start, end, rows: [{ok, q, t, err, conf, sparse, person}|null per frame]}.
 */
export function trackRaw(frames, cam, { start = 0, end = frames.length - 1, seeds = [], startAt = null, shape = FACE3D, follow = {}, hidden = [], mask = null, reframes = [] } = {}) {
  const forceHidden = (f) => hidden.some(([a, b]) => f >= a && f <= b);
  end = Math.min(end, frames.length - 1);
  const people = followPerson(frames, cam, shape, seeds, start, end, { ...follow, forceHidden, mask, reframes }).people;
  const rows = new Array(end - start + 1).fill(null);
  const yaws = [0, -0.6, 0.6, -1.1, 1.1];
  const fresh = (o) => {
    let best = null;
    for (const y of yaws) {
      const q0 = qFromRotVec([0, y, 0]);
      const r = solvePose(o.pts, o.obs, q0, initialGuess(o.pts, o.obs, q0), { drift: o.drift, size: o.size, prior: o.sparse ? { q: q0, weight: 0.02 } : null });
      if (!best || r.err < best.err) best = r;
    }
    return best;
  };
  const solveFrame = (f, prev) => {
    if (forceHidden(f) && !(frames[f] || []).some((p) => p.manual)) return { ok: false, person: -1, hidden: true, manual: true };
    const i = people[f];
    const person = i >= 0 ? frames[f][i] : null;
    const o = person ? observations(person, cam, shape) : null;
    if (!o) return { ok: false, person: i, hidden: i < 0 && (frames[f] || []).length > 0 };
    let r = null;
    if (prev?.ok) {
      r = solvePose(o.pts, o.obs, prev.q, prev.t, { drift: o.drift, size: o.size, prior: o.sparse ? { q: prev.q, weight: 0.05 } : null });
      if (r.err > LIMITS.good) {
        const f2 = fresh(o);
        if (f2.err < r.err * 0.7) r = f2;
      }
    } else r = fresh(o);
    const marked = !!person.manual;
    const ok = marked || r.err < LIMITS.reject;
    const bridged = typeof person.src === "string" && person.src.includes("bridged");
    return { ok, q: r.q, t: r.t, err: r.err, conf: o.conf, sparse: o.sparse, person: i, ...(marked ? { marked: true } : {}), ...(bridged ? { bridged: true } : {}) };
  };
  const a = Math.min(Math.max(startAt ?? start, start), end);
  let prev = null;
  for (let f = a; f <= end; f++) {
    const row = solveFrame(f, prev);
    rows[f - start] = row;
    if (row.ok) prev = row;
  }
  prev = rows[a - start]?.ok ? rows[a - start] : null;
  for (let f = a - 1; f >= start; f--) {
    const row = solveFrame(f, prev);
    rows[f - start] = row;
    if (row.ok) prev = row;
  }
  return { start, end, rows };
}

/** Green / yellow / red / grey (missing) for each tracked frame. */
export function qualityOf(row) {
  if (!row || !row.ok) return QUALITY.MISSING;
  if (row.marked) return QUALITY.MARKED; // you marked the face on this frame
  let q = row.err < LIMITS.good ? QUALITY.GOOD : row.err < LIMITS.ok ? QUALITY.OK : QUALITY.BAD;
  if (row.sparse && q === QUALITY.GOOD) q = QUALITY.OK; // body-only: nodding is a guess
  if (row.conf < 0.4 && q === QUALITY.GOOD) q = QUALITY.OK;
  if (row.bridged && q !== QUALITY.BAD) q = QUALITY.BRIDGED; // followed her skin into a gap (no face found there)
  return q;
}

/**
 * Fill gaps and smooth. turn / move = smoothing strength in frames (0 = none).
 * Smoothing happens on screen position + depth (log), so the face stays on the
 * dots while depth wobble (the least certain part) is calmed more.
 * Returns [{q, t, filled}] per frame of the range.
 */
export function smoothTrack(raw, { turn = 2, move = 3, depth = null, keepDepth = false, cuts = [], guides = null, hold = false } = {}) {
  const n = raw.rows.length;
  // guides: Map(index -> {q?, t?, exact?}) - your anchors on hidden frames (exact)
  // and positions from a head mask (position only)
  const G = guides || new Map();
  if (!raw.rows.some((r, i) => r?.ok || G.has(i))) return null;
  const toP = (t) => [t[0] / t[2], t[1] / t[2], Math.log(t[2])];
  // 1) smooth the tracked frames, using tracked frames only (screen position + depth (log))
  const S = raw.rows.map((r) => (r?.ok ? { q: r.q, p: toP(r.t) } : null));
  const W = raw.rows.map((r) => {
    if (!r?.ok) return 0;
    const qv = qualityOf(r);
    return Math.max(0.05, Math.min(1, r.conf)) * (qv === QUALITY.BAD ? 0.25 : qv === QUALITY.OK ? 0.7 : 1);
  });
  const gauss = (sigma) => {
    if (sigma <= 0.05) return null;
    const R = Math.ceil(sigma * 3);
    return Array.from({ length: 2 * R + 1 }, (_, k) => Math.exp(-((k - R) ** 2) / (2 * sigma * sigma)));
  };
  const kr = gauss(turn);
  const kp = gauss(move);
  // depth (closer / further) is the shakiest: its own smoothing (default: a bit more than position)
  const kz = gauss(depth ?? move * 1.5 + (move > 0 ? 1 : 0));
  // Keep distance: the head stays at its usual distance (middle of the tracked frames); place and turn still follow

  // local curve fit (weighted, 2nd order): follows the motion - nothing lags at
  // the ends and turning points aren't rounded off - while the shake averages
  // out. Falls back to a straight line / average where there's little data.
  // reframes (zoom / pan in the shot): place and size jump there, so their smoothing stays on one side
  const seg = new Array(n).fill(0);
  if (cuts?.length) { let c = 0; const cs = new Set(cuts); for (let i = 0; i < n; i++) { if (cs.has(raw.start + i)) c++; seg[i] = c; } }
  // (Keep distance: one distance per stretch between reframes)
  const keepZ = new Map();
  if (keepDepth) {
    const by = new Map();
    S.forEach((s_, i) => { if (s_) { if (!by.has(seg[i])) by.set(seg[i], []); by.get(seg[i]).push(s_.p[2]); } });
    for (const [k, zs] of by) { zs.sort((a, b) => a - b); keepZ.set(k, zs[zs.length >> 1]); }
  }
  const lineFit = (ker, i, value, oneSide = false) => {
    const R = (ker.length - 1) / 2;
    const m = [0, 0, 0, 0, 0]; // sums of w * d^k
    let ys = null;
    for (let k = -R; k <= R; k++) {
      const j = i + k;
      if (j < 0 || j >= n || !S[j]) continue;
      if (oneSide && seg[j] !== seg[i]) continue;
      const w = ker[k + R] * W[j];
      if (!w) continue;
      const y = value(j);
      if (!ys) ys = y.map(() => [0, 0, 0]);
      let dk = 1;
      for (let e = 0; e < 5; e++) { m[e] += w * dk; dk *= k; }
      y.forEach((v, c) => { ys[c][0] += w * v; ys[c][1] += w * k * v; ys[c][2] += w * k * k * v; });
    }
    if (!ys || m[0] < 1e-12) return null;
    const A = [[m[0], m[1], m[2]], [m[1], m[2], m[3]], [m[2], m[3], m[4]]];
    const det = A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) - A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) + A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);
    const den1 = m[0] * m[2] - m[1] * m[1];
    return ys.map((y) => {
      if (Math.abs(det) > 1e-6 * m[0] ** 3) return solve3(A.map((r) => r.slice()), y)[0];
      if (den1 > 1e-9 * m[0] * m[0]) return (y[0] * m[2] - m[1] * y[1]) / den1;
      return y[0] / m[0];
    });
  };
  const Fq = new Array(n).fill(null);
  const Fp = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (!S[i]) continue;
    let q = S[i].q;
    if (kr) {
      const inv = qconj(q);
      const a = lineFit(kr, i, (j) => qToRotVec(qmul(S[j].q, inv)));
      if (a) q = qnorm(qmul(qFromRotVec(a), q));
    }
    const p = S[i].p.slice();
    if (kp) { const a = lineFit(kp, i, (j) => [S[j].p[0], S[j].p[1]], true); if (a) { p[0] = a[0]; p[1] = a[1]; } }
    if (kz) { const a = lineFit(kz, i, (j) => [S[j].p[2]], true); if (a) p[2] = a[0]; }
    if (keepZ.has(seg[i])) p[2] = keepZ.get(seg[i]);
    Fq[i] = q;
    Fp[i] = p;
  }
  // 2) the gaps: a smooth curve through the smoothed edges and your guides that keeps
  // the speed going in and out; past the ends of the clip it carries on and eases out
  const filled = raw.rows.map((r, i) => !r?.ok && !G.has(i));
  for (const [i, g] of G) {
    if (i < 0 || i >= n || raw.rows[i]?.ok) continue;
    if (g.q) Fq[i] = g.q;
    if (g.t) Fp[i] = toP(g.t);
  }
  fillVec(Fp, 3, hold);
  fillRot(Fq, hold);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = Fp[i];
    const z = Math.exp(p[2]);
    out[i] = { q: qnorm(Fq[i]), t: [p[0] * z, p[1] * z, z], filled: filled[i] };
    const g = G.get(i);
    if (g?.exact && !raw.rows[i]?.ok) out[i] = { q: g.q, t: g.t.slice(), filled: false, guide: true }; // your anchor: exactly
  }
  return out;
}

/** Fill the empty (null) entries of a list of vectors with smooth curves (in place). */
function fillVec(V, dim, hold = false) {
  const n = V.length;
  const known = (i) => i >= 0 && i < n && V[i] && !V[i]._filled;
  const vel = (i, dir) => {
    // speed at a known frame next to a gap, from up to 3 frames on its other side
    let j = i - dir, m = 0;
    while (m < 3 && known(j)) { j -= dir; m++; }
    if (!m) return new Array(dim).fill(0);
    const far = V[i - dir * m];
    return V[i].map((v, c) => ((v - far[c]) / m) * dir);
  };
  for (let i = 0; i < n; i++) {
    if (V[i]) continue;
    let b = i;
    while (b < n && !V[b]) b++;
    const a = i - 1;
    const A = a >= 0 ? V[a] : null;
    const B = b < n ? V[b] : null;
    const tau = 4;
    for (let f = i; f < b; f++) {
      let out;
      if (A && B) {
        const L = b - a;
        const u = (f - a) / L;
        const mA = vel(a, 1), mB = vel(b, -1).map((v) => -v);
        // limit the speeds so the curve doesn't overshoot wildly
        // the speed going in / out carries for ~10 frames (a head doesn't keep turning for long)
        const lim = (m, c) => { const d = Math.abs(B[c] - A[c]) * 2 + 1e-9; return Math.max(-d, Math.min(d, m * Math.min(L, 10))); };
        const h00 = 2 * u ** 3 - 3 * u * u + 1, h10 = u ** 3 - 2 * u * u + u, h01 = -2 * u ** 3 + 3 * u * u, h11 = u ** 3 - u * u;
        out = A.map((v, c) => h00 * v + h10 * lim(mA[c], c) + h01 * B[c] + h11 * lim(mB[c], c));
      } else if (A) {
        const m = hold ? new Array(dim).fill(0) : vel(a, 1);
        const k = tau * (1 - Math.exp(-(f - a) / tau));
        out = A.map((v, c) => v + m[c] * k); // carries on, eases out
      } else {
        const m = hold ? new Array(dim).fill(0) : vel(b, -1);
        const k = tau * (1 - Math.exp(-(b - f) / tau));
        out = B.map((v, c) => v + m[c] * k);
      }
      out._filled = true;
      V[f] = out;
    }
    i = b;
  }
  for (let i = 0; i < n; i++) if (V[i]?._filled) V[i] = V[i].slice(); // plain arrays again
}
/** Same for turns (quaternions), done as small rotations around the frame before the gap. */
function fillRot(Q, hold = false) {
  const n = Q.length;
  for (let i = 0; i < n; i++) {
    if (Q[i]) continue;
    let b = i;
    while (b < n && !Q[b]) b++;
    const a = i - 1;
    const base = a >= 0 ? Q[a] : Q[b];
    if (!base) return;
    const inv = qconj(base);
    const R = [];
    for (let j = Math.max(0, a - 3); j <= Math.min(n - 1, b + 3); j++) R[j] = Q[j] ? qToRotVec(qmul(Q[j], inv)) : null;
    const seg = R.slice(Math.max(0, a - 3));
    const off = Math.max(0, a - 3);
    fillVec(seg, 3, hold);
    for (let f = i; f < b; f++) Q[f] = qnorm(qmul(qFromRotVec(seg[f - off]), base));
    i = b;
  }
}

/**
 * Attach the model to the tracked face at the anchor frames, then let it
 * follow the face everywhere else.
 *   head: smoothTrack() output for frames start..
 *   anchors: [{frame, P:[3], Q:[4], s, M:[3]}] in camera coordinates:
 *     P = model pivot, Q = model turn, s = scale, M = a point of the model that
 *     sits where `faceRef` sits on the face (by default the model's centre and
 *     the middle of the head; with "Fit to my model", the clicked points).
 * Each anchor ties the model to the face by: a size factor k (how big the
 * model is compared with the face, found by matching M with faceRef), the
 * pivot's place in the face, and the model's turn relative to the face.
 * Between anchors these blend smoothly, so the result passes exactly through
 * every anchor. Returns per frame {P, Q, s, k, hq, ht} (hq/ht: the head pose).
 */
export function attach(head, start, anchors, faceRef = HEAD_CENTER) {
  const ties = makeTies(head, start, anchors, faceRef);
  if (!ties.length) return null;
  const out = new Array(head.length);
  for (let i = 0; i < head.length; i++) {
    const T = tieAt(ties, start + i);
    const h = head[i];
    const k = Math.exp(T.logk);
    const P = qrot(h.q, T.Y).map((v, c) => k * (v + h.t[c]));
    out[i] = { P, Q: qnorm(qmul(h.q, T.C)), s: T.s, k, hq: h.q, ht: h.t };
  }
  return out;
}
/** How the model is tied to the face at each anchor (see attach). */
export function makeTies(head, start, anchors, faceRef = HEAD_CENTER) {
  return anchors
    .filter((a) => a.frame >= start && a.frame < start + head.length)
    .sort((a, b) => a.frame - b.frame)
    .map((a) => {
      const h = head[a.frame - start];
      const c = qrot(h.q, faceRef).map((v, i) => v + h.t[i]);
      const M = a.M || a.P;
      // k: scale the face so its reference point lands on the model's (along the line of sight)
      const k = (M[0] * c[0] + M[1] * c[1] + M[2] * c[2]) / (c[0] * c[0] + c[1] * c[1] + c[2] * c[2]);
      const inv = qconj(h.q);
      const Y = qrot(inv, a.P.map((v, i) => v / k - h.t[i]));
      return { frame: a.frame, logk: Math.log(Math.max(k, 1e-12)), Y, C: qnorm(qmul(inv, a.Q)), s: a.s };
    });
}
/** The tie on any frame: blended smoothly between anchors, held beyond them. */
export function tieAt(ties, f) {
  let j = 0;
  while (j < ties.length - 1 && ties[j + 1].frame <= f) j++;
  const T = ties[j];
  if (f > T.frame && j < ties.length - 1) {
    const B = ties[j + 1];
    let u = (f - T.frame) / (B.frame - T.frame);
    u = u * u * (3 - 2 * u);
    return { logk: T.logk + (B.logk - T.logk) * u, Y: T.Y.map((v, c) => v + (B.Y[c] - v) * u), C: qslerp(T.C, B.C, u), s: T.s + (B.s - T.s) * u };
  }
  return T;
}
/** Where the head must be for the model to sit at (P, Q) with tie T (for anchors on hidden frames). */
export function headFromModel(P, Q, T) {
  const k = Math.exp(T.logk);
  const q = qnorm(qmul(Q, qconj(T.C)));
  const Yr = qrot(q, T.Y);
  return { q, t: P.map((v, c) => v / k - Yr[c]) };
}

/**
 * Smooth + attach with anchors, where anchors on hidden frames (no face found /
 * marked hidden) are your guesses: they steer the filled-in stretch through
 * them without bending the frames that were tracked. Returns attach() output.
 */
export function attachWithGuesses(raw, anchors, { turn = 2.5, move = 3, depth = null, keepDepth = false, cuts = [], faceRef = HEAD_CENTER, guides = null, carries = [] } = {}) {
  const inRange = anchors.filter((a) => a.frame >= raw.start && a.frame <= raw.end);
  const seen = inRange.filter((a) => raw.rows[a.frame - raw.start]?.ok);
  const hiddenA = inRange.filter((a) => !raw.rows[a.frame - raw.start]?.ok);
  const G = new Map(guides || []);
  let head = smoothTrack(raw, { turn, move, depth, keepDepth, cuts, guides: G });
  if (!head) return null;
  const tieAnchors = seen.length ? seen : inRange.slice(0, 1); // no visible anchor: the first one ties
  const exactAt = (ties, a) => headFromModel(a.P, a.Q, tieAt(ties, a.frame));
  // "move with": hidden stretches where your person's head rides along with someone else's
  if (carries.length) {
    const ties = seen.length ? makeTies(head, raw.start, tieAnchors, faceRef) : null;
    const guesses = new Map(ties ? hiddenA.map((a) => [a.frame, exactAt(ties, a)]) : []);
    for (const c of carries) {
      const m = carriedHeads(raw, head, c, guesses);
      if (m) for (const [f, h] of m) if (!raw.rows[f - raw.start]?.ok) G.set(f - raw.start, h);
    }
    head = smoothTrack(raw, { turn, move, depth, keepDepth, cuts, guides: G });
  }
  if (hiddenA.length && seen.length) {
    for (let round = 0; round < 2; round++) {
      const ties = makeTies(head, raw.start, tieAnchors, faceRef);
      for (const a of hiddenA) G.set(a.frame - raw.start, { ...exactAt(ties, a), exact: true });
      head = smoothTrack(raw, { turn, move, depth, keepDepth, cuts, guides: G });
    }
    // and exactly: set the guessed frames from the final ties (tracked frames don't change)
    const ties = makeTies(head, raw.start, tieAnchors, faceRef);
    for (const a of hiddenA) head[a.frame - raw.start] = { ...exactAt(ties, a), filled: false, guide: true };
  }
  return attach(head, raw.start, tieAnchors.length === inRange.length ? inRange : tieAnchors, faceRef);
}

// ------------------------------------------------------------ move with ----
/** A rough head track with its jumps taken out: each frame's place (and turn) -> the middle value of its neighbours. */
function calmRaw(raw, R = 3) {
  const P = (t) => [t[0] / t[2], t[1] / t[2], Math.log(t[2])];
  const med = (a) => { const s2 = [...a].sort((x, y) => x - y); return s2[Math.floor(s2.length / 2)]; };
  const rows = raw.rows.map((r, i) => {
    if (!r?.ok) return r;
    const near = [];
    for (let j = i - R; j <= i + R; j++) if (raw.rows[j]?.ok) near.push(raw.rows[j]);
    if (near.length < 3) return r;
    const ps = near.map((x) => P(x.t));
    const p = [0, 1, 2].map((k) => med(ps.map((x) => x[k])));
    // turn: the neighbour whose turn is closest to all the others
    let best = r.q, bs = Infinity;
    for (const a of near) { const sc = near.reduce((s2, b) => s2 + qangleDeg(a.q, b.q), 0); if (sc < bs) { bs = sc; best = a.q; } }
    const z = Math.exp(p[2]);
    return { ...r, q: best, t: [p[0] * z, p[1] * z, z] };
  });
  return { ...raw, rows };
}

/** Follow the head you clicked ("move with") over its stretch, plus a few frames before it. */
export function carrierRaw(frames, cam, carry) {
  const start = Math.max(0, carry.from - 8);
  const end = Math.min(frames.length - 1, carry.to);
  // patient: keep following that head through rough frames (a head seen from behind is rough)
  return trackRaw(frames, cam, { start, end, seeds: [{ frame: carry.frame, x: carry.x, y: carry.y }], startAt: carry.frame, follow: { hide: 10, stayHidden: 5, motion: 0.6, rot: 40 } });
}

/**
 * Your person's head over a "move with" stretch: it moves with the other head
 * (fully) and turns with it (partly - turns read from the back of a head are
 * rough), swinging around it like a pair leaning together. If your person shows
 * again after the stretch, both ends are known: her own blend across the stretch
 * plus his wiggles on top, so it meets her real track exactly. Your anchors
 * (guesses) inside the stretch bend it smoothly so it passes through them.
 *   raw / head: your person's track and its smoothed estimate (no "move with")
 *   c: {from, to, raw (the other head: carrierRaw), turnShare}
 *   guesses: Map(frame -> {q, t}) of your anchors on hidden frames (head poses)
 * Returns Map(frame -> {q, t}) or null.
 */
export function carriedHeads(raw, head, c, guesses = new Map()) {
  if (!c.raw?.rows?.length) return null;
  const cr = calmRaw(c.raw);
  // his head: outliers out (running middle value), smoothed strongly, held (not carried on) where it's lost
  const his = smoothTrack(cr, { turn: 4, move: 4, hold: true });
  if (!his) return null;
  const from = Math.max(c.from, raw.start), to = Math.min(c.to, raw.end);
  const hisAt = (f) => his[Math.min(Math.max(f - cr.start, 0), his.length - 1)];
  const herAt = (f) => head[f - raw.start];
  // the moment they're tied together: the last frame up to the start where the other head was seen
  let r = -1;
  for (let f = Math.min(from, cr.end); f >= cr.start; f--) if (cr.rows[f - cr.start]?.ok) { r = f; break; }
  if (r < 0) for (let f = from; f <= cr.end; f++) if (cr.rows[f - cr.start]?.ok) { r = f; break; }
  if (r < raw.start || r > raw.end) return null;
  const P = (t) => [t[0] / t[2], t[1] / t[2], Math.log(t[2])];
  const share = c.turnShare ?? 0.5;
  // does your person show again right after? then both ends are known: her own blend
  // across the stretch + his wiggles on top (his motion minus his own blend). If not:
  // she carries on with his moves from where she was.
  const e = to + 1;
  const ends = e <= raw.end && raw.rows[e - raw.start]?.ok;
  const M0 = hisAt(r), M1 = ends ? hisAt(e) : M0;
  const p0 = P(M0.t), p1 = P(M1.t);
  const span = Math.max(1, e - r);
  const H0 = herAt(r);
  const d = H0.t.map((v, i) => v - M0.t[i]); // from his head to hers, when they're tied together
  const carried = new Map();
  for (let f = from; f <= to; f++) {
    const M = hisAt(f);
    const u = ends ? Math.min(1, Math.max(0, (f - r) / span)) : 0;
    // his own blend at this frame, and how far he is off it (the wiggle)
    const qBase = qslerp(M0.q, M1.q, u);
    const pBase = p0.map((v, i) => v + (p1[i] - v) * u);
    const dq = qFromRotVec(qToRotVec(qmul(M.q, qconj(qBase))).map((v) => v * share));
    const pm = P(M.t);
    const her = herAt(f); // her own estimate here (the fill: blend between her ends / carrying on)
    const ph = P(ends ? her.t : H0.t);
    const qh = ends ? her.q : H0.q;
    let p = ph.map((v, i) => v + pm[i] - pBase[i]);
    // ...and swings around his head as he turns (like a pair leaning together)
    const sw = qrot(dq, d).map((v, i) => v - d[i]);
    const z = Math.exp(p[2]);
    p = P([p[0] * z + sw[0], p[1] * z + sw[1], z + sw[2]]);
    carried.set(f, { q: qnorm(qmul(dq, qh)), p });
  }
  // your anchors inside the stretch: bend the carried motion through them (no jumps)
  const knotsQ = new Array(to - from + 3).fill(null), knotsP = new Array(to - from + 3).fill(null);
  const idx = (f) => f - from + 1; // slot 0 = the frame before, last slot = the frame after
  knotsQ[0] = [0, 0, 0];
  knotsP[0] = [0, 0, 0];
  let any = false;
  for (const [f, g] of guesses) {
    if (f < from || f > to) continue;
    const cv = carried.get(f);
    knotsQ[idx(f)] = qToRotVec(qmul(g.q, qconj(cv.q)));
    const pg = P(g.t);
    knotsP[idx(f)] = pg.map((v, i) => v - cv.p[i]);
    any = true;
  }
  if (any) {
    const last = knotsQ.length - 1;
    if (to < raw.end && raw.rows[to + 1 - raw.start]?.ok) { knotsQ[last] = [0, 0, 0]; knotsP[last] = [0, 0, 0]; }
    else {
      // runs to the end of what's tracked: keep the last correction
      let j = last - 1;
      while (j > 0 && !knotsQ[j]) j--;
      knotsQ[last] = knotsQ[j].slice();
      knotsP[last] = knotsP[j].slice();
    }
    fillVec(knotsQ, 3);
    fillVec(knotsP, 3);
    for (let f = from; f <= to; f++) {
      const cv = carried.get(f);
      carried.set(f, { q: qnorm(qmul(qFromRotVec(knotsQ[idx(f)]), cv.q)), p: cv.p.map((v, i) => v + knotsP[idx(f)][i]) });
    }
  }
  const out = new Map();
  for (const [f, { q, p }] of carried) {
    const z = Math.exp(p[2]);
    out.set(f, { q, t: [p[0] * z, p[1] * z, z] });
  }
  return out;
}

// ------------------------------------------------------- fit to model ----
/** The six points you click on your model for "Fit to my model" (face point numbers). */
export const FIT_POINTS = [
  { i: 36, name: "outer corner of the model's RIGHT eye (on your left when it faces you)" },
  { i: 45, name: "outer corner of the model's LEFT eye" },
  { i: 30, name: "tip of the nose" },
  { i: 48, name: "right corner of the mouth" },
  { i: 54, name: "left corner of the mouth" },
  { i: 8, name: "bottom of the chin" },
];

/**
 * The face map (stage 4.6): up to 10 points you mark on your model once. 1-8 on the face, 9-10 the ears
 * (optional). Saved as a 10-slot array of [x,y,z] in the model's own space, null = skipped.
 */
export const MAP_POINTS = [
  { key: "r_eye_out", i: 36, label: "Right eye, outer corner", name: "outer corner of the model's RIGHT eye (on your left when it faces you)" },
  { key: "r_eye_in", i: 39, label: "Right eye, inner corner", name: "inner corner of the model's RIGHT eye" },
  { key: "l_eye_in", i: 42, label: "Left eye, inner corner", name: "inner corner of the model's LEFT eye" },
  { key: "l_eye_out", i: 45, label: "Left eye, outer corner", name: "outer corner of the model's LEFT eye" },
  { key: "nose", i: 30, label: "Tip of the nose", name: "tip of the nose" },
  { key: "mouth_r", i: 48, label: "Mouth, right corner", name: "right corner of the mouth (on your left)" },
  { key: "mouth_l", i: 54, label: "Mouth, left corner", name: "left corner of the mouth" },
  { key: "chin", i: 8, label: "Bottom of the chin", name: "bottom of the chin" },
  { key: "r_ear", ear: 16, label: "Right ear (the hole)", name: "RIGHT ear hole (turn the model to see it)", optional: true },
  { key: "l_ear", ear: 17, label: "Left ear (the hole)", name: "LEFT ear hole (turn the model to see it)", optional: true },
];
const FIT6_SLOTS = [0, 3, 4, 5, 6, 7]; // the old 6-point "Fit to my model" -> map slots

/** Any saved fit / map -> a 10-slot map (old 6-point fits are moved into place). */
export function toMap(points) {
  if (!Array.isArray(points)) return null;
  if (points.length === 6) { const m = new Array(10).fill(null); FIT6_SLOTS.forEach((s, k) => { m[s] = points[k]; }); return m; }
  return MAP_POINTS.map((_, k) => (Array.isArray(points[k]) && points[k].length === 3 ? points[k] : null));
}

/** Where map point k is on the face (face millimetres), for a face shape. */
export function mapTarget(k, shape = FACE3D) {
  const m = MAP_POINTS[k];
  return m.i !== undefined ? shape[m.i] : bodyPoint(m.ear, shape);
}

/** Enough points to use? (5 on the face, 6 in all) */
export function mapUsable(points) {
  const m = toMap(points);
  if (!m) return false;
  const face = m.slice(0, 8).filter(Boolean).length;
  return face >= 5 && m.filter(Boolean).length >= 6;
}

/** A face map whose points can't be a face (nose above the eyes, chin above the mouth...): a short reason, else null. */
export function mapProblem(points) {
  const m = toMap(points);
  if (!m) return null;
  const mid = (a, b) => (m[a] && m[b] ? m[a].map((x, k) => (x + m[b][k]) / 2) : m[a] || m[b]);
  const eyes = mid(0, 3) || mid(1, 2), mouth = mid(5, 6);
  if (!eyes || !mouth) return null;
  const down = mouth.map((x, k) => x - eyes[k]);
  const L2 = down.reduce((s, x) => s + x * x, 0);
  if (!(L2 > 0)) return "the eyes and the mouth are on the same spot";
  const along = (p) => p.reduce((s, x, k) => s + (x - eyes[k]) * down[k], 0) / L2; // 0 = eyes, 1 = mouth
  if (m[4]) { const t = along(m[4]); if (t < 0.1 || t > 1) return "the tip of the nose isn't between the eyes and the mouth"; }
  if (m[7] && along(m[7]) < 1.05) return "the chin isn't below the mouth";
  return null;
}

/** The model point and the face point that mean "the head" for a map: the middle of the points you marked. */
export function mapRef(points, shape = FACE3D) {
  const m = toMap(points);
  const ks = m.map((p, k) => (p ? k : -1)).filter((k) => k >= 0);
  return { local: mean(ks.map((k) => m[k])), face: mean(ks.map((k) => mapTarget(k, shape))) };
}

/**
 * Stretch the average face to match six points clicked on the model.
 * clicked: [[x,y,z] x6] in the model's own space. Returns {shape, stretch, mirrored}
 * where shape is the 68-point face stretched in width / height / depth.
 */
export function fitShape(points) {
  const m10 = toMap(points);
  const ks = m10.map((p, k) => (p ? k : -1)).filter((k) => k >= 0);
  const clicked = ks.map((k) => m10[k]);
  const G = ks.map((k) => mapTarget(k));
  const n = G.length;
  const cg = mean(G);
  const cm = mean(clicked);
  const g = G.map((p) => p.map((v, i) => v - cg[i]));
  const m = clicked.map((p) => p.map((v, i) => v - cm[i]));
  // best rotation + uniform scale (Kabsch) from average face -> model
  const H = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let k = 0; k < n; k++) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) H[a][b] += g[k][a] * m[k][b];
  const { R, det } = kabsch(H);
  // in the face's own frame: m ≈ s * R * diag(stretch) * g  ->  per-axis least squares
  const back = m.map((p) => matTVec(R, p)); // model points turned into the face's frame
  const stretch = [0, 1, 2].map((a) => {
    let num = 0, den = 0;
    for (let k = 0; k < n; k++) { num += back[k][a] * g[k][a]; den += g[k][a] * g[k][a]; }
    return num / Math.max(den, 1e-12);
  });
  const s = Math.cbrt(Math.abs(stretch[0] * stretch[1] * stretch[2])) || 1;
  const rel = stretch.map((v) => Math.min(1.5, Math.max(0.67, v / s)));
  const shape = FACE3D.map((p) => p.map((v, i) => v * rel[i]));
  shape.stretch = rel;
  return { shape, stretch: rel, mirrored: det < 0 };
}
function matTVec(R, v) {
  return [0, 1, 2].map((c) => R[0][c] * v[0] + R[1][c] * v[1] + R[2][c] * v[2]);
}
/** Rotation R (3x3, rows) maximising trace(R^T H^T)... via polar decomposition of H (Newton iterations). */
function kabsch(H) {
  // R = polar factor of H^T (so that R * g ≈ m)
  let X = [[H[0][0], H[1][0], H[2][0]], [H[0][1], H[1][1], H[2][1]], [H[0][2], H[1][2], H[2][2]]];
  const det3 = (A) => A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) - A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) + A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);
  const d0 = det3(X);
  const inv3 = (A) => {
    const d = det3(A);
    const c = (r, s) => {
      const rows = [0, 1, 2].filter((i) => i !== r);
      const cols = [0, 1, 2].filter((i) => i !== s);
      return ((r + s) % 2 ? -1 : 1) * (A[rows[0]][cols[0]] * A[rows[1]][cols[1]] - A[rows[0]][cols[1]] * A[rows[1]][cols[0]]);
    };
    return [0, 1, 2].map((i) => [0, 1, 2].map((j) => c(j, i) / d));
  };
  for (let it = 0; it < 30; it++) {
    if (Math.abs(det3(X)) < 1e-18) break;
    const Xi = inv3(X);
    X = X.map((row, i) => row.map((v, j) => 0.5 * (v + Xi[j][i])));
  }
  return { R: X, det: d0 };
}

/** Rotation matrix (rows) -> quaternion [x,y,z,w]. */
function matToQuat(R) {
  const [[a, b, c], [d, e, f], [g, h, i]] = R;
  const tr = a + e + i;
  let q;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [(h - f) / s, (c - g) / s, (d - b) / s, 0.25 * s]; }
  else if (a > e && a > i) { const s = Math.sqrt(1 + a - e - i) * 2; q = [0.25 * s, (b + d) / s, (c + g) / s, (h - f) / s]; }
  else if (e > i) { const s = Math.sqrt(1 + e - a - i) * 2; q = [(b + d) / s, 0.25 * s, (f + h) / s, (c - g) / s]; }
  else { const s = Math.sqrt(1 + i - a - e) * 2; q = [(c + g) / s, (f + h) / s, 0.25 * s, (d - b) / s]; }
  return qnorm(q);
}

/**
 * Where the face sits on your model, from the six "Fit to my model" points:
 * model point = origin + sigma * rotate(q, face point)   (face in millimetres, model in its own units)
 */
export function faceOnModel(points, shape = FACE3D) {
  const m10 = toMap(points);
  const ks = m10.map((p, k) => (p ? k : -1)).filter((k) => k >= 0);
  const clicked = ks.map((k) => m10[k]);
  const G = ks.map((k) => mapTarget(k, shape));
  const cg = mean(G), cm = mean(clicked);
  const g = G.map((p) => p.map((v, i) => v - cg[i]));
  const m = clicked.map((p) => p.map((v, i) => v - cm[i]));
  const H = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let k = 0; k < g.length; k++) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) H[a][b] += g[k][a] * m[k][b];
  const { R } = kabsch(H);
  const q = matToQuat(R);
  let num = 0, den = 0;
  g.forEach((p, k) => { const r = qrot(q, p); num += r[0] * m[k][0] + r[1] * m[k][1] + r[2] * m[k][2]; den += p[0] ** 2 + p[1] ** 2 + p[2] ** 2; });
  const sigma = num / Math.max(den, 1e-12);
  const rc = qrot(q, cg);
  return { q, sigma, origin: cm.map((v, i) => v - sigma * rc[i]) };
}

/** One frame on its own: the head (q, t, err) from one person's points, trying a few turns. */
export function solveOne(person, cam, shape = FACE3D) {
  const o = observations(person, cam, shape);
  if (!o) return null;
  let best = null;
  for (const y of [0, -0.6, 0.6, -1.1, 1.1]) {
    const q0 = qFromRotVec([0, y, 0]);
    const r = solvePose(o.pts, o.obs, q0, initialGuess(o.pts, o.obs, q0), { drift: o.drift, size: o.size, prior: o.sparse ? { q: q0, weight: 0.02 } : null });
    if (!best || r.err < best.err) best = r;
  }
  return best && { ...best, sparse: o.sparse };
}

/**
 * Fit your model's own points to points on screen (4.8): the model's turn and place (camera coordinates) for a
 * fixed size. pts: model points already scaled and centred on the pivot (s * (M - pivot)); uv: [x, y] in 0..1 of
 * the frame; q0, t0: where to start (the current pose). Few points: kept near q0.
 */
export function fitModelToScreen(pts, uv, cam, q0, t0) {
  const obs = uv.map(([x, y]) => [(2 * x - 1) * cam.tanX, (2 * y - 1) * cam.tanY, 1]);
  let su = 0, sv = 0;
  for (const o of obs) { su += o[0]; sv += o[1]; }
  su /= obs.length; sv /= obs.length;
  let sz = 0;
  for (const o of obs) sz += (o[0] - su) ** 2 + (o[1] - sv) ** 2;
  const size = Math.sqrt(sz / obs.length) || 1e-6;
  const prior = pts.length < 5 ? { q: q0, weight: 0.05 } : null;
  const r = solvePose(pts, obs, q0, t0, { size, iters: 60, huber: 1e9, prior });
  // mean screen distance (relative to the points' spread) before and after, measured the same way
  const meanErr = (q, t) => {
    let e = 0;
    pts.forEach((p, i) => { const X = qrot(q, p).map((v, k) => v + t[k]); e += Math.hypot(X[0] / X[2] - obs[i][0], X[1] / X[2] - obs[i][1]); });
    return e / pts.length / size;
  };
  return { ...r, err: meanErr(r.q, r.t), err0: meanErr(q0, t0) };
}

/**
 * Auto line-up: the model pose (in camera coordinates) that puts the model's face on a head.
 *   head:  {q, t} of the head (camera coordinates, face millimetres)
 *   face:  {q, sigma, origin} where the face sits on the model (faceOnModel, or a guess)
 *   pivot: the model's pivot (model units);  depth: how far away to put it (world units, along the line of sight)
 * Returns {P, Q, s}: position and turn in camera coordinates, and the model scale.
 */
export function lineUpPose(head, face, pivot, depth) {
  const C = qrot(head.q, HEAD_CENTER).map((v, i) => v + head.t[i]);
  const k = depth / C[2]; // world units per millimetre at that depth
  const Q = qnorm(qmul(head.q, qconj(face.q)));
  const s = k / face.sigma;
  const off = qrot(Q, face.origin.map((v, i) => v - pivot[i]));
  return { P: head.t.map((v, i) => k * v - s * off[i]), Q, s };
}

// ----------------------------------------------------- learn the face ----
/**
 * Learn this person's face from the video (structure from motion): with the
 * head poses from a first pass, each face point's 3D place is worked out from
 * how it moves on screen across frames where the head turns; then the poses
 * are solved again with the new face, a few rounds. Parts of the face the
 * video can't tell (e.g. depth when the head never turns) stay like `base`.
 * Returns a 68-point shape (same size / place as base), or null.
 */
export function learnShape(frames, cam, raw, base = FACE3D, { maxFrames = 120, rounds = 20, prior = 0.5 } = {}) {
  // frames with a good face-point solve, spread over the clip, plus the most turned ones
  const good = [];
  raw.rows.forEach((r, i) => {
    if (r?.ok && !r.sparse && !r.marked && r.person >= 0 && qualityOf(r) !== QUALITY.BAD) good.push(i);
  });
  if (good.length < 8) return null;
  const pick = new Set();
  const step = Math.max(1, good.length / maxFrames);
  for (let k = 0; k < good.length; k += step) pick.add(good[Math.floor(k)]);
  const turn = (i) => qToRotVec(raw.rows[i].q);
  for (const axis of [0, 1]) {
    const s = [...good].sort((a, b) => turn(a)[axis] - turn(b)[axis]);
    s.slice(0, 3).concat(s.slice(-3)).forEach((i) => pick.add(i));
  }
  const sel = [...pick].map((i) => {
    const f = raw.start + i;
    const person = frames[f][raw.rows[i].person];
    return { i, face: person.face, src: person.src, mp: fromMediaPipe(person), q: raw.rows[i].q, t: raw.rows[i].t };
  });
  // how much the turns differ: no turning = nothing to learn
  const spread = Math.max(...sel.map((a) => Math.max(...sel.map((b) => qangleDeg(a.q, b.q)))));
  if (spread < 8) return null;
  const toUV = (x, y) => [(2 * x - 1) * cam.tanX, (2 * y - 1) * cam.tanY];
  const used = [];
  for (let j = 0; j < 68; j++) if (FACE_WEIGHTS[j]) used.push(j);
  let shape = base.map((p) => p.slice());
  const zMean = sel.reduce((s, a) => s + a.t[2], 0) / sel.length;
  for (let round = 0; round < rounds; round++) {
    // 1) each point from all selected frames (linear least squares + pull towards base)
    const next = shape.map((p) => p.slice());
    for (const j of used) {
      const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      const b = [0, 0, 0];
      const add = (row, rhs, w) => {
        for (let a = 0; a < 3; a++) { b[a] += w * row[a] * rhs; for (let c = 0; c < 3; c++) A[a][c] += w * row[a] * row[c]; }
      };
      for (const s of sel) {
        const c = s.face[3 * j + 2];
        if (!(c >= 0.3)) continue;
        const [u, v] = toUV(s.face[3 * j], s.face[3 * j + 1]);
        // rows of the turn matrix
        const Rx = qrot(qconj(s.q), [1, 0, 0]);
        const Ry = qrot(qconj(s.q), [0, 1, 0]);
        const Rz = qrot(qconj(s.q), [0, 0, 1]);
        const w = Math.min(1, c) / (s.t[2] * s.t[2]);
        const ru = Rx.map((x, k) => x - u * Rz[k]), rv = Ry.map((y, k) => y - v * Rz[k]);
        // MediaPipe points: the seen point is the face point plus its drift at this turn
        const d = s.mp ? withDrift([[0, 0, 0]], [DRIFT[j]], s.q)[0] : [0, 0, 0];
        add(ru, u * s.t[2] - s.t[0] - dot3(ru, d), w);
        add(rv, v * s.t[2] - s.t[1] - dot3(rv, d), w);
      }
      const K = (FACE_WEIGHTS[j] < 0.5 ? 3 * prior : prior) / (zMean * zMean);
      for (let a = 0; a < 3; a++) { A[a][a] += K; b[a] += K * base[j][a]; }
      const X = solve3(A, b);
      if (X) next[j] = X;
    }
    // 2) keep the same size and place as base (only the shape should change)
    shape = alignTo(next, base, used);
    // 3) poses again with the new face
    for (const s of sel) {
      const o = observations({ face: s.face, src: s.src }, cam, shape);
      if (!o) continue;
      const r = solvePose(o.pts, o.obs, s.q, s.t, { drift: o.drift, size: o.size });
      s.q = r.q; s.t = r.t;
    }
  }
  shape.stretch = base.stretch;
  return shape;
}
/**
 * For clips where the head hardly turns (learnShape needs turns): fit the face's points to how this clip's face
 * points sit, by small mirror-symmetric shifts mostly across the face (depth barely moves: a still head can't show
 * it), held close to `base`. Fixes the difference between face-point styles (DWPose-style vs MediaPipe-style
 * points sit a few mm apart on brows, eyes and nose). Returns the new face, or null when there's too little.
 */
export function calibrateShape(frames, cam, raw, base = FACE3D, { maxFrames = 80, rounds = 3, pullXY = 2, pullZ = 40, maxShift = 12 } = {}) {
  const good = [];
  raw.rows.forEach((r, i) => {
    if (r?.ok && !r.sparse && !r.marked && r.person >= 0 && qualityOf(r) !== QUALITY.BAD) good.push(i);
  });
  if (good.length < 8) return null;
  const step = Math.max(1, good.length / maxFrames);
  const sel = [];
  for (let k = 0; k < good.length; k += step) {
    const i = good[Math.floor(k)], f = raw.start + i;
    const person = frames[f][raw.rows[i].person];
    sel.push({ face: person.face, src: person.src, mp: fromMediaPipe(person), q: raw.rows[i].q, t: raw.rows[i].t });
  }
  const used = [];
  for (let j = 0; j < 68; j++) if (FACE_WEIGHTS[j]) used.push(j);
  const toUV = (x, y) => [(2 * x - 1) * cam.tanX, (2 * y - 1) * cam.tanY];
  let shape = base.map((p) => p.slice());
  for (let round = 0; round < rounds; round++) {
    if (round) for (const s of sel) {
      const o = observations({ face: s.face, src: s.src }, cam, shape);
      if (!o) continue;
      const r = solvePose(o.pts, o.obs, s.q, s.t, { drift: o.drift, size: o.size });
      s.q = r.q; s.t = r.t;
    }
    const d = shape.map(() => [0, 0, 0]);
    for (const j of used) {
      const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
      for (const s of sel) {
        const c = s.face[3 * j + 2];
        if (!(c >= 0.3)) continue;
        const [ou, ov] = toUV(s.face[3 * j], s.face[3 * j + 1]);
        const X = qrot(s.q, s.mp ? withDrift([shape[j]], [DRIFT[j]], s.q)[0] : shape[j]);
        const P = [X[0] + s.t[0], X[1] + s.t[1], X[2] + s.t[2]];
        const u = P[0] / P[2], v = P[1] / P[2];
        // how the point moves on screen when it shifts along the face's own x, y, z
        const E = [qrot(s.q, [1, 0, 0]), qrot(s.q, [0, 1, 0]), qrot(s.q, [0, 0, 1])];
        const Ju = E.map((e) => (e[0] - u * e[2]) / P[2]), Jv = E.map((e) => (e[1] - v * e[2]) / P[2]);
        const w = Math.min(1, c) * FACE_WEIGHTS[j];
        for (let a = 0; a < 3; a++) {
          b[a] += w * (Ju[a] * (ou - u) + Jv[a] * (ov - v));
          for (let k = 0; k < 3; k++) A[a][k] += w * (Ju[a] * Ju[k] + Jv[a] * Jv[k]);
        }
      }
      const tr = (A[0][0] + A[1][1] + A[2][2]) / 300;
      if (!(tr > 0)) continue;
      for (let a = 0; a < 3; a++) {
        const K = (a < 2 ? pullXY : pullZ) * tr;
        A[a][a] += K; b[a] -= K * (shape[j][a] - base[j][a]);
      }
      const X = solve3(A, b);
      if (X) d[j] = X;
    }
    // mirror pairs move as mirror images; the middle points don't move sideways
    for (const [l, r] of MIRROR_PAIRS) {
      const m = [(d[l][0] - d[r][0]) / 2, (d[l][1] + d[r][1]) / 2, (d[l][2] + d[r][2]) / 2];
      d[l] = m; d[r] = [-m[0], m[1], m[2]];
    }
    for (const j of MIDDLE) d[j][0] = 0;
    shape = shape.map((p, j) => {
      const n = p.map((x, a) => x + d[j][a]);
      const off = n.map((x, a) => x - base[j][a]), L = Math.hypot(...off);
      return L > maxShift ? base[j].map((x, a) => x + (off[a] * maxShift) / L) : n;
    });
    shape = alignTo(shape, base, used); // same size and place as base: only the shape changes
  }
  shape.stretch = base.stretch;
  return shape;
}
const MIRROR_PAIRS = [[0, 16], [1, 15], [2, 14], [3, 13], [4, 12], [5, 11], [6, 10], [7, 9], [17, 26], [18, 25], [19, 24], [20, 23], [21, 22],
  [31, 35], [32, 34], [36, 45], [37, 44], [38, 43], [39, 42], [40, 47], [41, 46], [48, 54], [49, 53], [50, 52], [59, 55], [58, 56], [60, 64], [61, 63], [67, 65]];
const MIDDLE = [8, 27, 28, 29, 30, 33, 51, 57, 62, 66];

function solve3(A, b) {
  const d = A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) - A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) + A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);
  if (Math.abs(d) < 1e-30) return null;
  const col = (k) => { const M = A.map((r) => r.slice()); for (let i = 0; i < 3; i++) M[i][k] = b[i]; return M; };
  const det = (M) => M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
  return [0, 1, 2].map((k) => det(col(k)) / d);
}
/** Move / turn / scale `pts` so its points `idx` best match `ref` (similarity), applied to all 68. */
function alignTo(pts, ref, idx) {
  const P = idx.map((j) => pts[j]);
  const Q = idx.map((j) => ref[j]);
  const cp = mean(P);
  const cq = mean(Q);
  const H = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  let sp = 0, sq = 0;
  P.forEach((p, k) => {
    const a = p.map((v, i) => v - cp[i]);
    const b = Q[k].map((v, i) => v - cq[i]);
    sp += a[0] ** 2 + a[1] ** 2 + a[2] ** 2;
    sq += b[0] ** 2 + b[1] ** 2 + b[2] ** 2;
    for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) H[x][y] += a[x] * b[y];
  });
  const { R } = kabsch(H); // R * a ≈ b
  const s = Math.sqrt(sq / Math.max(sp, 1e-12));
  return pts.map((p) => {
    const a = p.map((v, i) => v - cp[i]);
    const r = [0, 1, 2].map((x) => R[x][0] * a[0] + R[x][1] * a[1] + R[x][2] * a[2]);
    return r.map((v, i) => s * v + cq[i]);
  });
}

/**
 * The whole job: track with the average (or your fitted) face, learn this
 * person's face from the video, track again with it.
 * Returns {raw, shape, learned}.
 */
function mostlyMediaPipe(frames, raw) {
  let mp = 0, all = 0;
  raw.rows.forEach((r, i) => {
    const p = r?.ok && r.person >= 0 ? frames[raw.start + i]?.[r.person] : null;
    if (!p?.face) return;
    all++;
    if (fromMediaPipe(p)) mp++;
  });
  return all > 0 && mp >= 0.5 * all;
}
export function trackAll(frames, cam, { learn = true, shape = FACE3D, ...opts } = {}) {
  let raw = trackRaw(frames, cam, { ...opts, shape });
  if (!learn) return { raw, shape, learned: false };
  // MediaPipe faces (built-in / best of all): the face and its drift were measured together on known-angle
  // renders; learning a shape from the clip on top of that makes bows and turns read smaller (tested), so skip it
  if (mostlyMediaPipe(frames, raw)) return { raw, shape, learned: false, kept: "mediapipe" };
  // learn the face from the head's turns; a still head: fit the points to this clip's face-point style instead
  const learned = learnShape(frames, cam, raw, shape) || calibrateShape(frames, cam, raw, shape);
  if (!learned) return { raw, shape, learned: false };
  raw = trackRaw(frames, cam, { ...opts, shape: learned });
  return { raw, shape: learned, learned: true };
}

// ------------------------------------------------- head mask positions ----
/**
 * With a mask of your person's face or head: where the head is on screen on frames
 * where the face points are missing but the mask still shows. On tracked frames it
 * learns where the mask's centre sits inside the head (3D); on hidden frames the
 * mask's centre then gives the head's place on screen, smoothed over neighbouring
 * frames. Never the distance from the camera (a mask's size changes when the head
 * turns or the mask breaks) and never which way it faces: those come from the fill
 * (and your anchors). Broken mask frames are skipped. A mask of the whole person is
 * much bigger than a head: then it returns {mode: "person"} and no positions.
 */
export function maskGuides(raw, mask, cam) {
  const out = new Map();
  if (!raw || !mask) return { mode: null, guides: out };
  const hw = cam.tanY / cam.tanX; // frame height / width
  const toUV = (x, y) => [(2 * x - 1) * cam.tanX, (2 * y - 1) * cam.tanY];
  const ok = (f) => !mask.isBroken?.(f);
  const seen = [];
  raw.rows.forEach((r, i) => {
    if (!r?.ok || r.sparse || !ok(raw.start + i)) return;
    const st = mask.stat(raw.start + i);
    if (!st) return;
    const h = 160 / r.t[2] / (2 * cam.tanY);
    seen.push({ i, r, st, ratio: st.area / (h * h * hw) });
  });
  if (seen.length < 3) return { mode: null, guides: out };
  const med = (a) => { const s2 = [...a].sort((p, q) => p - q); return s2[Math.floor(s2.length / 2)]; };
  const ratio = med(seen.map((s2) => s2.ratio));
  if (ratio > 3.5) return { mode: "person", guides: out };
  // where the mask's centre sits inside the head (3D, head coordinates), from the tracked frames
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const b = [0, 0, 0];
  const add = (row, rhs) => { for (let x = 0; x < 3; x++) { b[x] += row[x] * rhs; for (let y = 0; y < 3; y++) A[x][y] += row[x] * row[y]; } };
  for (const { r, st } of seen) {
    const [u, v] = toUV(st.cx, st.cy);
    const inv = qconj(r.q);
    const Rx = qrot(inv, [1, 0, 0]), Ry = qrot(inv, [0, 1, 0]), Rz = qrot(inv, [0, 0, 1]);
    const sw = 1 / r.t[2];
    add(Rx.map((x, k) => (x - u * Rz[k]) * sw), (u * r.t[2] - r.t[0]) * sw);
    add(Ry.map((y, k) => (y - v * Rz[k]) * sw), (v * r.t[2] - r.t[1]) * sw);
  }
  const K = 1e-6 * (A[0][0] + A[1][1] + A[2][2]);
  for (let x = 0; x < 3; x++) A[x][x] += K; // a gentle pull to the head's middle
  const D = solve3(A, b.map((v2, x) => v2 + K * HEAD_CENTER[x])) || HEAD_CENTER;
  // turn and distance on hidden frames come from the fill
  const head = smoothTrack(raw, { turn: 0, move: 0 });
  if (!head) return { mode: "head", guides: out };
  const pos = new Map(); // frame index -> screen position of the head (u/z, v/z)
  raw.rows.forEach((r, i) => {
    if (r?.ok || !ok(raw.start + i)) return;
    const st = mask.stat(raw.start + i);
    if (!st) return;
    // only when most of it shows (a sliver peeking out would mislead)
    let near = seen[0];
    for (const s2 of seen) if (Math.abs(s2.i - i) < Math.abs(near.i - i)) near = s2;
    if (st.area < 0.6 * near.st.area) return;
    const [u, v] = toUV(st.cx, st.cy);
    const RD = qrot(head[i].q, D);
    const zc = head[i].t[2] + RD[2]; // depth of the mask's centre, from the fill
    pos.set(i, [(u * zc - RD[0]) / head[i].t[2], (v * zc - RD[1]) / head[i].t[2]]);
  });
  // smooth over neighbouring guided frames (a mask wobbles a little frame to frame)
  for (const [i] of pos) {
    let su = 0, sv = 0, n = 0;
    for (let j = i - 2; j <= i + 2; j++) { const p = pos.get(j); if (p) { su += p[0]; sv += p[1]; n++; } }
    const z = head[i].t[2];
    out.set(i, { t: [(su / n) * z, (sv / n) * z, z] });
  }
  return { mode: "head", guides: out };
}

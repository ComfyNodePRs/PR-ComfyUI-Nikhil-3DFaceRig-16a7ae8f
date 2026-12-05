// Face fix (the editor side of render/facefix.py; the numbers must stay the same in both).
//
//  combos(w, c)  combination rules on the shape values: smile + stretch don't pull the corners out twice, a wide
//                pull thins the lips over the teeth and keeps the lower lip near them, a smile lifts the cheeks,
//                lowered brows knit. c = the Face tab's "Combination rules" (0 off, 1 normal, 2 strong).
//  Deformer      the shapes are added on the CPU so each skin point can be limited to about the reach of the
//                strongest single shape (soft knee, neighbours share the squeeze) and the shading follows the
//                change smoothly. Off (c = 0) = the plain GPU shapes, exactly as before.
//  lips          a clean lip outline from the server (two smooth curves, tapered corners), applied per pixel at
//                the neutral position, only where the colour is the model's skin / lip colour.

import { THREE } from "./lib/facerig_three.js";

export const COMBO_DEFAULT = 1.0;
const K_RULES = 1.4, CHEEK = 0.45, LD_HOLD = 0.35;
const KNEE = 0.87, REACH = 1.15, SMOOTH_RATIO = 8, SMOOTH_N = 2, TONGUE_MAX = 1.2;

/** w: {lowercase shape name: value}; changed in place and returned. */
export function combos(w, c = COMBO_DEFAULT) {
  if (!(c > 0)) return w;
  const k = K_RULES * c;
  const g = (n) => w[n.toLowerCase()] || 0;
  const put = (n, v) => { w[n.toLowerCase()] = v; };
  let roll = 0;
  for (const S of ["Left", "Right"]) {
    const sm = g("mouthSmile" + S), st = g("mouthStretch" + S), uu = g("mouthUpperUp" + S), ld = g("mouthLowerDown" + S);
    const ov = Math.min(sm, st), wide = Math.min(1, sm + st);
    if (ov > 0) put("mouthStretch" + S, Math.max(0, st - 0.55 * ov * Math.min(k, 1 / 0.55)));
    if (sm > 0) put("cheekSquint" + S, Math.max(g("cheekSquint" + S), Math.min(1, CHEEK * sm * k)));
    if (ld > 0 && wide > 0) put("mouthLowerDown" + S, ld * Math.max(0, 1 - LD_HOLD * wide * k));
    roll += 0.5 * 0.45 * wide * Math.max(uu, ld) * k;
  }
  if (roll > 0) {
    put("mouthRollUpper", Math.max(g("mouthRollUpper"), Math.min(1, 0.6 * roll)));
    put("mouthRollLower", Math.max(g("mouthRollLower"), Math.min(1, 0.45 * roll)));
  }
  if (g("tongueOut") > TONGUE_MAX) put("tongueOut", TONGUE_MAX); // the tongue shape is made for 0..1: past that it tears
  const bd = 0.5 * (g("browDownLeft") + g("browDownRight"));
  if (bd > 0) for (const S of ["Left", "Right"]) put("browSqueeze" + S, Math.max(g("browSqueeze" + S), Math.min(1, 0.6 * bd * k)));
  return w;
}

// ------------------------------------------------------------------------------------------ deformer ----
/** CPU shapes for one mesh, with the stacking limit and the smoothed shading change. */
export class Deformer {
  constructor(mesh) {
    this.mesh = mesh;
    const g = mesh.geometry;
    const pos = g.getAttribute("position");
    this.n = pos.count;
    this.rest = Float32Array.from(pos.array.length === pos.count * 3 ? pos.array : Array.from({ length: pos.count * 3 }, (_, i) => pos.getComponent(Math.floor(i / 3), i % 3)));
    const nrm = g.getAttribute("normal");
    if (!nrm) g.computeVertexNormals();
    this.restN = Float32Array.from(g.getAttribute("normal").array);
    this.index = g.index ? Uint32Array.from(g.index.array) : Uint32Array.from({ length: this.n }, (_, i) => i);
    // welded points (UV seams / split normals share one point) + their neighbours (CSR)
    const key = new Map(), weld = new Int32Array(this.n);
    for (let i = 0; i < this.n; i++) {
      const k = `${Math.round(this.rest[3 * i] * 1e6)},${Math.round(this.rest[3 * i + 1] * 1e6)},${Math.round(this.rest[3 * i + 2] * 1e6)}`;
      let w = key.get(k);
      if (w === undefined) { w = key.size; key.set(k, w); }
      weld[i] = w;
    }
    this.weld = weld; this.nw = key.size;
    const cnt = new Float32Array(this.nw);
    for (let i = 0; i < this.n; i++) cnt[weld[i]]++;
    this.wcnt = cnt;
    const edges = new Set(), T = this.index;
    const addE = (a, b) => { if (a !== b) edges.add(a < b ? a * 4194304 + b : b * 4194304 + a); };
    for (let t = 0; t < T.length; t += 3) { const a = weld[T[t]], b = weld[T[t + 1]], c = weld[T[t + 2]]; addE(a, b); addE(b, c); addE(c, a); }
    const deg = new Int32Array(this.nw + 1);
    const E = [...edges].map((e) => [Math.floor(e / 4194304), e % 4194304]);
    for (const [a, b] of E) { deg[a + 1]++; deg[b + 1]++; }
    for (let i = 0; i < this.nw; i++) deg[i + 1] += deg[i];
    const nb = new Int32Array(deg[this.nw]), fill = deg.slice(0, this.nw);
    for (const [a, b] of E) { nb[fill[a]++] = b; nb[fill[b]++] = a; }
    this.ptr = deg; this.nb = nb;
    // sparse shapes
    const rel = g.morphTargetsRelative !== false;
    this.targets = (g.morphAttributes.position || []).map((attr) => {
      const a = attr.array, idx = [], d = [], len = [];
      for (let i = 0; i < this.n; i++) {
        let x = a[3 * i], y = a[3 * i + 1], z = a[3 * i + 2];
        if (!rel) { x -= this.rest[3 * i]; y -= this.rest[3 * i + 1]; z -= this.rest[3 * i + 2]; }
        const l = Math.hypot(x, y, z);
        if (l > 1e-9) { idx.push(i); d.push(x, y, z); len.push(l); }
      }
      return { idx: Int32Array.from(idx), d: Float32Array.from(d), len: Float32Array.from(len) };
    });
    this.D = new Float32Array(this.n * 3);
    this.reach = new Float32Array(this.n);
    this.s = new Float32Array(this.n);
    this.sw = new Float32Array(this.nw); this.sw2 = new Float32Array(this.nw);
    this.fn = new Float32Array(this.nw * 3); this.fn2 = new Float32Array(this.nw * 3);
    this.restSmooth = this.smoothNormals(this.rest, new Float32Array(this.nw * 3));
    this.weights = new Float32Array(this.targets.length);
    this.active = false;
  }

  /** Neighbour-mean smoothing on welded points, k components, n rounds, a = step. */
  smoothW(src, tmp, k, n, a) {
    const { ptr, nb, nw } = this;
    let A = src, B = tmp;
    for (let it = 0; it < n; it++) {
      for (let i = 0; i < nw; i++) {
        const p0 = ptr[i], p1 = ptr[i + 1], m = p1 - p0;
        for (let c = 0; c < k; c++) {
          let s = 0;
          for (let p = p0; p < p1; p++) s += A[nb[p] * k + c];
          const avg = m ? s / m : A[i * k + c];
          B[i * k + c] = A[i * k + c] + a * (avg - A[i * k + c]);
        }
      }
      const t = A; A = B; B = t;
    }
    if (A !== src) src.set(A);
    return src;
  }

  smoothNormals(P, out) {
    const T = this.index, w = this.weld;
    out.fill(0);
    for (let t = 0; t < T.length; t += 3) {
      const i0 = T[t] * 3, i1 = T[t + 1] * 3, i2 = T[t + 2] * 3;
      const ax = P[i1] - P[i0], ay = P[i1 + 1] - P[i0 + 1], az = P[i1 + 2] - P[i0 + 2];
      const bx = P[i2] - P[i0], by = P[i2 + 1] - P[i0 + 1], bz = P[i2 + 2] - P[i0 + 2];
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      for (const v of [T[t], T[t + 1], T[t + 2]]) { const o = w[v] * 3; out[o] += nx; out[o + 1] += ny; out[o + 2] += nz; }
    }
    const norm = (A) => { for (let i = 0; i < this.nw; i++) { const o = 3 * i, l = Math.hypot(A[o], A[o + 1], A[o + 2]) || 1; A[o] /= l; A[o + 1] /= l; A[o + 2] /= l; } };
    norm(out);
    this.smoothW(out, this.fn2, 3, SMOOTH_N, 0.5);
    norm(out);
    return out;
  }

  /** Shape with these weights (one per morph target). */
  update(weights) {
    const g = this.mesh.geometry, pos = g.getAttribute("position"), nrm = g.getAttribute("normal");
    const { D, reach, n } = this;
    D.fill(0); reach.fill(0);
    let any = false;
    this.targets.forEach((t, k) => {
      const v = weights[k] || 0;
      if (Math.abs(v) < 1e-4 || !t.idx.length) return;
      any = true;
      const m = Math.max(1, Math.abs(v));
      for (let j = 0; j < t.idx.length; j++) {
        const i = t.idx[j], o = 3 * i;
        D[o] += t.d[3 * j] * v; D[o + 1] += t.d[3 * j + 1] * v; D[o + 2] += t.d[3 * j + 2] * v;
        const r = t.len[j] * m;
        if (r > reach[i]) reach[i] = r;
      }
    });
    const P = pos.array, N = nrm.array;
    if (!any) {
      P.set(this.rest); N.set(this.restN);
    } else {
      // soft limit, shared with the neighbours
      const sw = this.sw; sw.fill(0);
      for (let i = 0; i < n; i++) {
        const o = 3 * i, m2 = Math.hypot(D[o], D[o + 1], D[o + 2]);
        let s = 1;
        if (m2 > 1e-9) {
          const x = m2 / Math.max(reach[i] * REACH, 1e-9);
          const y = x > KNEE ? KNEE + (1 - KNEE) * Math.tanh((x - KNEE) / (1 - KNEE)) : x;
          s = y / Math.max(x, 1e-12);
        }
        sw[this.weld[i]] += s;
      }
      for (let i = 0; i < this.nw; i++) sw[i] /= this.wcnt[i] || 1;
      this.smoothW(sw, this.sw2, 1, SMOOTH_RATIO, 0.5);
      for (let i = 0; i < n; i++) {
        const o = 3 * i, s = sw[this.weld[i]];
        P[o] = this.rest[o] + D[o] * s; P[o + 1] = this.rest[o + 1] + D[o + 1] * s; P[o + 2] = this.rest[o + 2] + D[o + 2] * s;
      }
      // shading: the file's normals + the smoothed change
      const nd = this.smoothNormals(P, this.fn), nr = this.restSmooth;
      for (let i = 0; i < n; i++) {
        const o = 3 * i, wv = 3 * this.weld[i];
        const x = this.restN[o] + nd[wv] - nr[wv], y = this.restN[o + 1] + nd[wv + 1] - nr[wv + 1], z = this.restN[o + 2] + nd[wv + 2] - nr[wv + 2];
        const l = Math.hypot(x, y, z) || 1;
        N[o] = x / l; N[o + 1] = y / l; N[o + 2] = z / l;
      }
    }
    pos.needsUpdate = true; nrm.needsUpdate = true;
    this.active = any;
  }

  /** Back to the file's shape (for exports, or when the fix is switched off). */
  restore() {
    const g = this.mesh.geometry;
    g.getAttribute("position").array.set(this.rest); g.getAttribute("position").needsUpdate = true;
    g.getAttribute("normal").array.set(this.restN); g.getAttribute("normal").needsUpdate = true;
    this.active = false;
  }
}

// --------------------------------------------------------------------------------------------- lips ----
/** Give the mesh's material the per-pixel lip outline (lm from /facerig3d/lipmap). rel: mesh -> model space. */
export function setupLips(mesh, lm, rel) {
  const g = mesh.geometry;
  if (!g.getAttribute("fr3drest")) {
    const p = g.getAttribute("position");
    g.setAttribute("fr3drest", new THREE.BufferAttribute(Float32Array.from(p.array), 3));
  }
  const bytes = Uint8Array.from(atob(lm.data), (c) => c.charCodeAt(0));
  const tex = new THREE.DataTexture(bytes, lm.w, lm.h, THREE.RedFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter; tex.flipY = false; tex.needsUpdate = true;
  const U = {
    uLipOn: { value: 1 }, uLipMap: { value: tex }, uLipM: { value: rel.clone() },
    uLipBox: { value: new THREE.Vector3(lm.xc, lm.y0, lm.y1) }, uLipZ0: { value: Number.isFinite(lm.z0) ? lm.z0 : -1e9 },
    uLipS: { value: new THREE.Vector3(...lm.skin) }, uLipL: { value: new THREE.Vector3(...lm.lip) }, uLipSoft: { value: lm.soft },
  };
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const out = [];
  for (const mat of mats) {
    if (!mat || !mat.vertexColors) continue;
    const m2 = mat.clone(); // own copy: the uniforms belong to this mesh
    m2.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec3 fr3drest;\nuniform mat4 uLipM;\nvarying vec3 vFr3dRest;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvFr3dRest = (uLipM * vec4(fr3drest, 1.0)).xyz;");
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float uLipOn; uniform sampler2D uLipMap; uniform vec3 uLipBox; uniform float uLipZ0; uniform vec3 uLipS; uniform vec3 uLipL; uniform float uLipSoft;\nvarying vec3 vFr3dRest;")
        .replace("#include <color_fragment>", `
#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
  vec3 fr3dC = vColor.rgb;
  if (uLipOn > 0.5) {
    float gx = vFr3dRest.x / uLipBox.x;
    float gy = (uLipBox.z - vFr3dRest.y) / (uLipBox.z - uLipBox.y);
    if (abs(gx) < 1.0 && gy > 0.0 && gy < 1.0 && vFr3dRest.z > uLipZ0) {
      vec3 d = uLipL - uLipS;
      float w = dot(fr3dC - uLipS, d) / dot(d, d);
      if (length(fr3dC - (uLipS + w * d)) < 0.03) {
        float v = texture2D(uLipMap, vec2(gx * 0.5 + 0.5, gy)).r;
        float wl = clamp((v - 0.5) / uLipSoft * 0.5 + 0.5, 0.0, 1.0);
        fr3dC = uLipS + wl * d;
      }
    }
  }
  diffuseColor.rgb *= fr3dC;
  #if defined( USE_COLOR_ALPHA )
  diffuseColor.a *= vColor.a;
  #endif
#endif`);
    };
    m2.customProgramCacheKey = () => "fr3dlips";
    out.push([mat, m2]);
  }
  if (!out.length) return null;
  const swap = (m) => { const f = out.find((p) => p[0] === m); return f ? f[1] : m; };
  const orig = mesh.material;
  mesh.material = Array.isArray(orig) ? orig.map(swap) : swap(orig);
  return { uniforms: U, setOn: (on) => { U.uLipOn.value = on ? 1 : 0; }, dispose: () => { tex.dispose(); out.forEach((p) => p[1].dispose()); mesh.material = orig; } };
}

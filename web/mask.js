// Subject mask (stage 4.2): which pixels are your person, one small mask per
// frame (run-length coded by the node). Used by tracking ("only points on your
// person count", "where is the head while the face is hidden") and drawn as a
// light overlay in the 2D view.

export class MaskSet {
  constructor(data) {
    this.w = data.w;
    this.h = data.h;
    this.count = data.count;
    this.runs = data.frames;
    this.cache = new Map();
    this.stats = new Map();
  }

  static async load(apiURL, id) {
    const r = await fetch(apiURL(`/facerig3d/mask/${id}`));
    if (!r.ok) throw new Error(`mask ${r.status}`);
    const m = new MaskSet(await r.json());
    m.id = id;
    return m;
  }

  has(f) { return f >= 0 && f < this.count; }

  /** The mask of frame f as w*h bytes (1 = your person). */
  get(f) {
    if (!this.has(f)) return null;
    let m = this.cache.get(f);
    if (m) return m;
    m = new Uint8Array(this.w * this.h);
    let pos = 0, on = 0;
    for (const run of this.runs[f]) {
      if (on) m.fill(1, pos, pos + run);
      pos += run;
      on ^= 1;
    }
    if (this.cache.size > 400) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(f, m);
    return m;
  }

  /** Is (x, y) (0..1 of the frame) on your person? `margin` in mask pixels. */
  inside(f, x, y, margin = 2) {
    const m = this.get(f);
    if (!m) return true;
    const cx = Math.floor(x * this.w), cy = Math.floor(y * this.h);
    for (let dy = -margin; dy <= margin; dy++) {
      const yy = cy + dy;
      if (yy < 0 || yy >= this.h) continue;
      for (let dx = -margin; dx <= margin; dx++) {
        const xx = cx + dx;
        if (xx >= 0 && xx < this.w && m[yy * this.w + xx]) return true;
      }
    }
    return false;
  }

  /** {area (0..1 of the frame), cx, cy (0..1), top (0..1)} or null when empty. */
  stat(f) {
    if (this.stats.has(f)) return this.stats.get(f);
    const m = this.get(f);
    let n = 0, sx = 0, sy = 0, top = 1;
    let x0 = Infinity, x1 = -1, y0 = Infinity, y1 = -1;
    if (m) {
      for (let y = 0; y < this.h; y++) {
        for (let x = 0; x < this.w; x++) {
          if (!m[y * this.w + x]) continue;
          n++;
          sx += x;
          sy += y;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
          if (y / this.h < top) top = y / this.h;
        }
      }
    }
    // solid: how much of its bounding box the mask fills (drops when it gets a hole)
    const s = n ? { area: n / (this.w * this.h), cx: (sx / n + 0.5) / this.w, cy: (sy / n + 0.5) / this.h, top, solid: n / ((x1 - x0 + 1) * (y1 - y0 + 1)) } : null;
    this.stats.set(f, s);
    return s;
  }

  /**
   * Frames where the mask looks broken next to its neighbours: it suddenly shrinks
   * or grows (half of it missing), gets a hole, jumps, or vanishes for 1-3 frames while
   * it's there either side. On those frames the mask is ignored (not trusted to
   * reject points or to place the head). Returns a Uint8Array (1 = broken).
   */
  analyse() {
    if (this.broken) return this.broken;
    const n = this.count;
    const st = Array.from({ length: n }, (_, f) => this.stat(f));
    const br = new Uint8Array(n);
    // short gaps: empty for 1-3 frames with mask either side
    for (let f = 0; f < n; f++) {
      if (st[f]) continue;
      let b = f;
      while (b + 1 < n && !st[b + 1]) b++;
      if (b - f + 1 <= 3 && f > 0 && b < n - 1 && st[f - 1] && st[b + 1]) br.fill(1, f, b + 1);
      f = b;
    }
    const med = (a) => { const s2 = [...a].sort((x, y) => x - y); return s2[Math.floor(s2.length / 2)]; };
    for (let f = 0; f < n; f++) {
      const s0 = st[f];
      if (!s0) continue;
      const nb = [];
      for (let j = f - 4; j <= f + 4; j++) if (j !== f && j >= 0 && j < n && st[j]) nb.push(st[j]);
      if (nb.length < 2) continue;
      const area = med(nb.map((x) => x.area));
      const solid = med(nb.map((x) => x.solid));
      const cx = med(nb.map((x) => x.cx)), cy = med(nb.map((x) => x.cy));
      const size = Math.sqrt(area * this.w * this.h); // in mask pixels
      const jump = Math.hypot((s0.cx - cx) * this.w, (s0.cy - cy) * this.h);
      if (s0.area < 0.7 * area || s0.area > 1.45 * area || jump > 0.3 * size || s0.solid < 0.85 * solid) br[f] = 1;
    }
    this.broken = br;
    return br;
  }

  /** The mask on frame f looks broken (see analyse). */
  isBroken(f) { return !!this.analyse()[f]; }

  /** A small canvas of frame f's mask in a colour (for the 2D view). */
  image(f, rgba = [61, 224, 255, 70]) {
    const m = this.get(f);
    if (!m) return null;
    const c = this._canvas || (this._canvas = document.createElement("canvas"));
    c.width = this.w;
    c.height = this.h;
    const g = c.getContext("2d");
    const img = g.createImageData(this.w, this.h);
    for (let i = 0; i < m.length; i++) {
      if (!m[i]) continue;
      // edge pixels stronger, inside lighter
      const x = i % this.w, y = (i / this.w) | 0;
      const edge = x === 0 || y === 0 || x === this.w - 1 || y === this.h - 1 || !m[i - 1] || !m[i + 1] || !m[i - this.w] || !m[i + this.w];
      img.data[4 * i] = rgba[0];
      img.data[4 * i + 1] = rgba[1];
      img.data[4 * i + 2] = rgba[2];
      img.data[4 * i + 3] = edge ? 220 : rgba[3];
    }
    g.putImageData(img, 0, 0);
    return c;
  }
}

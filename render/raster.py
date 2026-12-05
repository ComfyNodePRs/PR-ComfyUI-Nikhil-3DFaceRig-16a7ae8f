"""A small triangle rasterizer in torch (our own code; GPU when there is one, CPU otherwise).

rasterize(xy, z, T, H, W) -> tri (H,W) int64 (-1 = empty), bary (H,W,3) perspective-correct, depth (H,W)
  xy: (n,2) pixel coordinates (pixel i covers [i, i+1)), z: (n,) distance in front of the camera (> 0)

How: every triangle's bounding box is walked as a K×K grid of candidate pixels (triangles are grouped by size so K
stays small), edge functions keep the pixels inside, and a depth test is a scatter-min on (depth bits << 32 | triangle).
"""

import torch

INT64_MAX = torch.iinfo(torch.int64).max
SIZES = (2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192)
BUDGET = 6_000_000  # candidate pixels per batch


def _edge(ax, ay, bx, by, px, py):
    return (bx - ax) * (py - ay) - (by - ay) * (px - ax)


def rasterize(xy: torch.Tensor, z: torch.Tensor, T: torch.Tensor, H: int, W: int, near: float = 1e-6):
    dev = xy.device
    x = xy[:, 0].float(); y = xy[:, 1].float(); z = z.float()
    t0, t1, t2 = T[:, 0], T[:, 1], T[:, 2]
    x0, y0, z0 = x[t0], y[t0], z[t0]
    x1, y1, z1 = x[t1], y[t1], z[t1]
    x2, y2, z2 = x[t2], y[t2], z[t2]
    area = _edge(x0, y0, x1, y1, x2, y2)
    ok = (z0 > near) & (z1 > near) & (z2 > near) & (area.abs() > 1e-12)
    # candidate pixel centres: i + 0.5
    xa = torch.ceil(torch.minimum(torch.minimum(x0, x1), x2) - 0.5).clamp(min=0)
    xb = torch.floor(torch.maximum(torch.maximum(x0, x1), x2) - 0.5).clamp(max=W - 1)
    ya = torch.ceil(torch.minimum(torch.minimum(y0, y1), y2) - 0.5).clamp(min=0)
    yb = torch.floor(torch.maximum(torch.maximum(y0, y1), y2) - 0.5).clamp(max=H - 1)
    ok &= (xb >= xa) & (yb >= ya)
    span = torch.maximum(xb - xa, yb - ya) + 1
    buf = torch.full((H * W,), INT64_MAX, dtype=torch.int64, device=dev)
    ids = torch.arange(len(T), device=dev)
    lo = 0
    for K in SIZES:
        sel = ids[ok & (span > lo) & (span <= K)]
        lo = K
        if not len(sel):
            continue
        g = torch.arange(K, device=dev, dtype=torch.float32)
        gy, gx = torch.meshgrid(g, g, indexing="ij")
        gx = gx.reshape(1, -1); gy = gy.reshape(1, -1)
        step = max(1, BUDGET // (K * K))
        for s in range(0, len(sel), step):
            tid = sel[s: s + step]
            px = xa[tid, None] + gx
            py = ya[tid, None] + gy
            inside = (px <= xb[tid, None]) & (py <= yb[tid, None])
            cx, cy = px + 0.5, py + 0.5
            ar = area[tid, None]
            w0 = _edge(x1[tid, None], y1[tid, None], x2[tid, None], y2[tid, None], cx, cy) / ar
            w1 = _edge(x2[tid, None], y2[tid, None], x0[tid, None], y0[tid, None], cx, cy) / ar
            w2 = 1 - w0 - w1
            inside &= (w0 >= -1e-5) & (w1 >= -1e-5) & (w2 >= -1e-5)
            iz = w0 / z0[tid, None] + w1 / z1[tid, None] + w2 / z2[tid, None]
            d = 1.0 / iz.clamp(min=1e-12)
            key = (d.float().view(torch.int32).to(torch.int64) << 32) | tid[:, None].expand_as(d)
            pix = (py * W + px).to(torch.int64)
            m = inside
            buf.scatter_reduce_(0, pix[m], key[m], reduce="amin", include_self=True)
    hit = buf != INT64_MAX
    tri = torch.where(hit, buf & 0xFFFFFFFF, torch.full_like(buf, -1)).view(H, W)
    # barycentrics of the winning triangle at each pixel (perspective-correct)
    bary = torch.zeros(H, W, 3, device=dev)
    depth = torch.zeros(H, W, device=dev)
    if hit.any():
        hp = torch.nonzero(hit).squeeze(1)
        t = (buf[hp] & 0xFFFFFFFF)
        cy = (hp // W).float() + 0.5
        cx = (hp % W).float() + 0.5
        ar = area[t]
        w0 = _edge(x1[t], y1[t], x2[t], y2[t], cx, cy) / ar
        w1 = _edge(x2[t], y2[t], x0[t], y0[t], cx, cy) / ar
        w2 = 1 - w0 - w1
        a0, a1, a2 = w0 / z0[t], w1 / z1[t], w2 / z2[t]
        s = a0 + a1 + a2
        b = torch.stack([a0 / s, a1 / s, a2 / s], 1)
        bary.view(-1, 3)[hp] = b
        depth.view(-1)[hp] = 1.0 / s
    return tri, bary, depth


def interpolate(attr: torch.Tensor, T: torch.Tensor, tri: torch.Tensor, bary: torch.Tensor):
    """Per-vertex attributes (n,c) -> per-pixel (H,W,c) (0 where empty)."""
    H, W = tri.shape
    out = torch.zeros(H, W, attr.shape[1], device=attr.device, dtype=attr.dtype)
    m = tri >= 0
    if m.any():
        t = tri[m]
        b = bary[m]
        v = T[t]
        out[m] = attr[v[:, 0]] * b[:, :1] + attr[v[:, 1]] * b[:, 1:2] + attr[v[:, 2]] * b[:, 2:3]
    return out

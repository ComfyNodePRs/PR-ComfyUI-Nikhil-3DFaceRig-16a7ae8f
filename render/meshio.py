"""Read a 3D model for rendering: glTF / GLB (meshes, node transforms, morph targets, base colour, texture,
vertex colours) and OBJ (+ MTL texture). Our own small reader: numpy + Pillow only.

Everything is merged into one triangle mesh in the file's scene space (what the editor shows before centring):
  V (n,3) float32 · T (m,3) int64 · UV (n,2) or None · C (n,3) linear vertex colour (1 if none)
  face_mat (m,) int · mats [{"color": (3,) linear, "image": HxWx3 float linear or None}]
  morphs {name: (idx (k,), delta (k,3))} (the same name on several meshes is joined)
Skinned meshes are read in their bind pose (that is what the editor shows when nothing animates the bones).
"""

import base64
import io
import json
import os
import struct

import numpy as np

CTYPES = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NCOMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT2": 4, "MAT3": 9, "MAT4": 16}
NORM_DIV = {np.int8: 127.0, np.uint8: 255.0, np.int16: 32767.0, np.uint16: 65535.0}


def srgb_to_linear(c):
    c = np.asarray(c, np.float32)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4).astype(np.float32)


def linear_to_srgb(c):
    c = np.clip(np.asarray(c, np.float32), 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055).astype(np.float32)


class Mesh:
    def __init__(self):
        self.V = np.zeros((0, 3), np.float32)
        self.T = np.zeros((0, 3), np.int64)
        self.UV = None
        self.C = None
        self.face_mat = np.zeros(0, np.int64)
        self.mats = []
        self.morphs = {}
        self.extras = {}  # the file's node extras (e.g. {"facerig3d": {"character": ..., "base": "female"}})

    @property
    def bbox(self):
        return self.V.min(0), self.V.max(0)

    def center_radius(self):
        """As the editor does: centre of the bounding box, radius of the box's bounding sphere."""
        lo, hi = self.bbox
        c = (lo + hi) / 2
        return c.astype(np.float64), float(np.linalg.norm(hi - lo) / 2)


# ------------------------------------------------------------------------ glTF ----
def _quat_mat(q):
    x, y, z, w = q
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]], np.float64)


def _node_matrix(n):
    if "matrix" in n:
        return np.array(n["matrix"], np.float64).reshape(4, 4).T  # column-major in the file
    M = np.eye(4)
    s = np.array(n.get("scale", [1, 1, 1]), np.float64)
    M[:3, :3] = _quat_mat(n.get("rotation", [0, 0, 0, 1])) * s[None, :]
    M[:3, 3] = n.get("translation", [0, 0, 0])
    return M


class _GLTF:
    def __init__(self, path):
        self.dir = os.path.dirname(path)
        with open(path, "rb") as f:
            data = f.read()
        self.bin = None
        if data[:4] == b"glTF":
            off = 12
            while off < len(data):
                ln, typ = struct.unpack_from("<II", data, off)
                chunk = data[off + 8: off + 8 + ln]
                if typ == 0x4E4F534A:
                    self.js = json.loads(chunk.decode("utf-8"))
                elif typ == 0x004E4942:
                    self.bin = chunk
                off += 8 + ln
        else:
            self.js = json.loads(data.decode("utf-8"))
        self._buffers = {}

    def buffer(self, i):
        if i in self._buffers:
            return self._buffers[i]
        b = self.js["buffers"][i]
        uri = b.get("uri")
        if uri is None:
            raw = self.bin
        elif uri.startswith("data:"):
            raw = base64.b64decode(uri.split(",", 1)[1])
        else:
            p = os.path.join(self.dir, uri.replace("%20", " "))
            with open(p, "rb") as f:
                raw = f.read()
        self._buffers[i] = raw
        return raw

    def view_bytes(self, vi):
        v = self.js["bufferViews"][vi]
        buf = self.buffer(v["buffer"])
        off = v.get("byteOffset", 0)
        return buf[off: off + v["byteLength"]], v.get("byteStride")

    def accessor(self, ai):
        a = self.js["accessors"][ai]
        dt = CTYPES[a["componentType"]]
        nc = NCOMP[a["type"]]
        cnt = a["count"]
        if "bufferView" in a:
            raw, stride = self.view_bytes(a["bufferView"])
            off = a.get("byteOffset", 0)
            item = np.dtype(dt).itemsize * nc
            if stride and stride != item:
                arr = np.ndarray((cnt, nc), dtype=dt, buffer=raw, offset=off, strides=(stride, np.dtype(dt).itemsize)).copy()
            else:
                arr = np.frombuffer(raw, dtype=dt, count=cnt * nc, offset=off).reshape(cnt, nc).copy()
        else:
            arr = np.zeros((cnt, nc), dt)
        sp = a.get("sparse")
        if sp:
            ir, _ = self.view_bytes(sp["indices"]["bufferView"])
            idx = np.frombuffer(ir, dtype=CTYPES[sp["indices"]["componentType"]], count=sp["count"],
                                offset=sp["indices"].get("byteOffset", 0)).astype(np.int64)
            vr, _ = self.view_bytes(sp["values"]["bufferView"])
            vals = np.frombuffer(vr, dtype=dt, count=sp["count"] * nc, offset=sp["values"].get("byteOffset", 0)).reshape(-1, nc)
            arr = arr.copy()
            arr[idx] = vals
        if a.get("normalized") and dt in NORM_DIV:
            return np.maximum(arr.astype(np.float32) / NORM_DIV[dt], -1.0)
        return arr.astype(np.float32) if dt == np.float32 else arr

    def image(self, ii, linear=False):
        """An image as float RGB; colour images are made linear (data images like metalness stay as they are)."""
        from PIL import Image

        im = self.js["images"][ii]
        if "bufferView" in im:
            raw, _ = self.view_bytes(im["bufferView"])
        elif im.get("uri", "").startswith("data:"):
            raw = base64.b64decode(im["uri"].split(",", 1)[1])
        else:
            with open(os.path.join(self.dir, im["uri"].replace("%20", " ")), "rb") as f:
                raw = f.read()
        img = np.asarray(Image.open(io.BytesIO(bytes(raw))).convert("RGB"), np.float32) / 255.0
        return img if linear else srgb_to_linear(img)


def load_gltf(path) -> Mesh:
    g = _GLTF(path)
    js = g.js
    mesh = Mesh()
    Vs, Ts, UVs, Cs, FM = [], [], [], [], []
    has_uv = has_col = False
    morph_parts = {}
    mat_index = {}
    tex_cache = {}

    def texture(t, linear=False):
        """(image, repeat?) of a texture reference, or (None, True)."""
        if t is None:
            return None, True
        tx = js["textures"][t["index"]]
        src = tx.get("source")
        smp = js.get("samplers", [{}])[tx["sampler"]] if "sampler" in tx and js.get("samplers") else {}
        repeat = smp.get("wrapS", 10497) != 33071
        if src is None:
            return None, repeat
        key = (src, linear)
        if key not in tex_cache:
            try:
                tex_cache[key] = g.image(src, linear)
            except Exception as e:  # a missing / odd image: plain colour
                print(f"[3D Face Rig] texture skipped: {e}")
                tex_cache[key] = None
        return tex_cache[key], repeat

    def material(mi):
        if mi in mat_index:
            return mat_index[mi]
        m = {"color": np.ones(3, np.float32), "image": None, "repeat": True, "metal": 0.0, "metal_image": None,
             "emissive": np.zeros(3, np.float32), "emissive_image": None}
        if mi is not None and mi < len(js.get("materials", [])):
            md = js["materials"][mi]
            m["name"] = str(md.get("name", ""))
            pbr = md.get("pbrMetallicRoughness", {})
            m["color"] = np.array(pbr.get("baseColorFactor", [1, 1, 1, 1])[:3], np.float32)
            m["image"], m["repeat"] = texture(pbr.get("baseColorTexture"))
            m["metal"] = float(pbr.get("metallicFactor", 1.0))
            m["metal_image"], _ = texture(pbr.get("metallicRoughnessTexture"), linear=True)
            m["emissive"] = np.array(md.get("emissiveFactor", [0, 0, 0]), np.float32)
            m["emissive_image"], _ = texture(md.get("emissiveTexture"))
        mat_index[mi] = len(mesh.mats)
        mesh.mats.append(m)
        return mat_index[mi]

    def visit(ni, parent):
        n = js["nodes"][ni]
        if isinstance(n.get("extras"), dict):
            mesh.extras.update(n["extras"])
        M = parent @ _node_matrix(n)
        if "mesh" in n:
            add_mesh(js["meshes"][n["mesh"]], M)
        for c in n.get("children", []):
            visit(c, M)

    def add_mesh(m, M):
        nonlocal has_uv, has_col
        names = (m.get("extras") or {}).get("targetNames") or []
        R = M[:3, :3]
        for p in m.get("primitives", []):
            mode = p.get("mode", 4)
            if mode not in (4, 5, 6):
                continue
            at = p["attributes"]
            P = g.accessor(at["POSITION"]).astype(np.float64)
            n0 = sum(len(v) for v in Vs)
            Vs.append((P @ M[:3, :3].T + M[:3, 3]).astype(np.float32))
            if "indices" in p:
                I = g.accessor(p["indices"]).ravel().astype(np.int64)
            else:
                I = np.arange(len(P), dtype=np.int64)
            if mode == 4:
                tri = I[: len(I) // 3 * 3].reshape(-1, 3)
            elif mode == 5:  # strip
                tri = np.array([[I[i], I[i + 1], I[i + 2]] if i % 2 == 0 else [I[i + 1], I[i], I[i + 2]] for i in range(len(I) - 2)], np.int64)
            else:  # fan
                tri = np.array([[I[0], I[i], I[i + 1]] for i in range(1, len(I) - 1)], np.int64)
            Ts.append(tri.reshape(-1, 3) + n0)
            if "TEXCOORD_0" in at:
                UVs.append(g.accessor(at["TEXCOORD_0"])[:, :2].astype(np.float32)); has_uv = True
            else:
                UVs.append(np.zeros((len(P), 2), np.float32))
            if "COLOR_0" in at:
                c = g.accessor(at["COLOR_0"])[:, :3].astype(np.float32)
                Cs.append(c); has_col = True
            else:
                Cs.append(np.ones((len(P), 3), np.float32))
            FM.append(np.full(len(tri), material(p.get("material")), np.int64))
            for k, t in enumerate(p.get("targets", [])):
                if "POSITION" not in t:
                    continue
                D = g.accessor(t["POSITION"]).astype(np.float64) @ R.T
                nz = np.where(np.abs(D).max(1) > 1e-9)[0]
                name = names[k] if k < len(names) else f"morph_{k}"
                morph_parts.setdefault(name, []).append((nz + n0, D[nz].astype(np.float32)))

    scene = js.get("scenes", [{}])[js.get("scene", 0)] if js.get("scenes") else {"nodes": list(range(len(js.get("nodes", []))))}
    for ni in scene.get("nodes", []):
        visit(ni, np.eye(4))
    if not Vs:
        raise ValueError("the model has no triangles")
    mesh.V = np.concatenate(Vs)
    mesh.T = np.concatenate(Ts)
    mesh.UV = np.concatenate(UVs) if has_uv else None
    mesh.C = np.concatenate(Cs) if has_col else None
    mesh.face_mat = np.concatenate(FM)
    for name, parts in morph_parts.items():
        mesh.morphs[name] = (np.concatenate([p[0] for p in parts]), np.concatenate([p[1] for p in parts]))
    return mesh


# ------------------------------------------------------------------------- OBJ ----
def load_obj(path) -> Mesh:
    from PIL import Image

    vs, vts, faces, fmats = [], [], [], []
    mtl_tex, mtl_col, cur = {}, {}, None
    d = os.path.dirname(path)

    def read_mtl(name):
        p = os.path.join(d, name)
        if not os.path.exists(p):
            return
        m = None
        for line in open(p, encoding="utf-8", errors="ignore"):
            s = line.strip().split()
            if not s:
                continue
            if s[0] == "newmtl":
                m = " ".join(s[1:])
            elif s[0] == "Kd" and m and len(s) >= 4:
                mtl_col[m] = np.array([float(x) for x in s[1:4]], np.float32)
            elif s[0] == "map_Kd" and m:
                mtl_tex[m] = os.path.join(d, s[-1])

    for line in open(path, encoding="utf-8", errors="ignore"):
        s = line.strip().split()
        if not s:
            continue
        k = s[0]
        if k == "v":
            vs.append([float(x) for x in s[1:4]])
        elif k == "vt":
            vts.append([float(x) for x in s[1:3]])
        elif k == "mtllib":
            read_mtl(" ".join(s[1:]))
        elif k == "usemtl":
            cur = " ".join(s[1:])
        elif k == "f":
            idx = []
            for t in s[1:]:
                parts = t.split("/")
                vi = int(parts[0]); vi = vi - 1 if vi > 0 else len(vs) + vi
                ti = None
                if len(parts) > 1 and parts[1]:
                    ti = int(parts[1]); ti = ti - 1 if ti > 0 else len(vts) + ti
                idx.append((vi, ti))
            for i in range(1, len(idx) - 1):
                faces.append((idx[0], idx[i], idx[i + 1]))
                fmats.append(cur)
    mesh = Mesh()
    # one vertex per (position, uv) pair
    key = {}
    V, UV, T = [], [], []
    for f in faces:
        tri = []
        for vi, ti in f:
            kk = (vi, ti)
            if kk not in key:
                key[kk] = len(V)
                V.append(vs[vi])
                UV.append(vts[ti] if ti is not None and ti < len(vts) else [0.0, 0.0])
            tri.append(key[kk])
        T.append(tri)
    mesh.V = np.asarray(V, np.float32)
    mesh.T = np.asarray(T, np.int64).reshape(-1, 3)
    has_uv = bool(vts)
    if has_uv:  # OBJ v goes up; images go down: store glTF-style (v = 0 at the top)
        uv = np.asarray(UV, np.float32)
        uv[:, 1] = 1 - uv[:, 1]
        mesh.UV = uv
    names = sorted({m for m in fmats if m is not None}) or [None]
    for nm in names:
        img = None
        if nm in mtl_tex and os.path.exists(mtl_tex[nm]):
            img = srgb_to_linear(np.asarray(Image.open(mtl_tex[nm]).convert("RGB"), np.float32) / 255.0)
        mesh.mats.append({"color": srgb_to_linear(mtl_col.get(nm, np.ones(3, np.float32))), "image": img, "repeat": True,
                          "metal": 0.0, "metal_image": None, "emissive": np.zeros(3, np.float32), "emissive_image": None})
    mi = {nm: i for i, nm in enumerate(names)}
    mesh.face_mat = np.array([mi.get(m, 0) for m in fmats], np.int64)
    return mesh


_CACHE = {}


def load(path) -> Mesh:
    """A model file -> Mesh (cached by path + time)."""
    key = (path, os.path.getmtime(path))
    if key in _CACHE:
        return _CACHE[key]
    ext = os.path.splitext(path)[1].lower()
    if ext in (".glb", ".gltf"):
        m = load_gltf(path)
    elif ext == ".obj":
        m = load_obj(path)
    else:
        raise ValueError(f"can't render {ext} files directly (open the model in the editor once: it saves a GLB copy)")
    if len(_CACHE) > 4:
        _CACHE.clear()
    _CACHE[key] = m
    return m

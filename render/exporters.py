"""Exports for other programs.

glb_animation  one GLB: the head (shapes, colours, texture), its motion (the rig: move / turn / size, every frame) and
               its shape weights over time, plus the render camera — opens in Blender, Maya (glTF importer), etc.
livelink_csv   a Live Link Face style CSV: Timecode, BlendShapeCount, the 52 ARKit values, then head and eye rotations
               (radians), one row per frame — for Unreal (LiveLinkFaceImporter) / MetaHuman.
"""

import json
import math
import struct

import numpy as np

from . import renderer as R
from .meshio import linear_to_srgb

LLF_SHAPES = ["EyeBlinkLeft", "EyeLookDownLeft", "EyeLookInLeft", "EyeLookOutLeft", "EyeLookUpLeft", "EyeSquintLeft",
              "EyeWideLeft", "EyeBlinkRight", "EyeLookDownRight", "EyeLookInRight", "EyeLookOutRight", "EyeLookUpRight",
              "EyeSquintRight", "EyeWideRight", "JawForward", "JawRight", "JawLeft", "JawOpen", "MouthClose", "MouthFunnel",
              "MouthPucker", "MouthRight", "MouthLeft", "MouthSmileLeft", "MouthSmileRight", "MouthFrownLeft",
              "MouthFrownRight", "MouthDimpleLeft", "MouthDimpleRight", "MouthStretchLeft", "MouthStretchRight",
              "MouthRollLower", "MouthRollUpper", "MouthShrugLower", "MouthShrugUpper", "MouthPressLeft", "MouthPressRight",
              "MouthLowerDownLeft", "MouthLowerDownRight", "MouthUpperUpLeft", "MouthUpperUpRight", "BrowDownLeft",
              "BrowDownRight", "BrowInnerUp", "BrowOuterUpLeft", "BrowOuterUpRight", "CheekPuff", "CheekSquintLeft",
              "CheekSquintRight", "NoseSneerLeft", "NoseSneerRight", "TongueOut"]
LLF_ROT = ["HeadYaw", "HeadPitch", "HeadRoll", "LeftEyeYaw", "LeftEyePitch", "LeftEyeRoll", "RightEyeYaw", "RightEyePitch", "RightEyeRoll"]
EYE_DEG = {"Out": 28.0, "In": 26.0, "Up": 22.0, "Down": 24.0}  # how far the heads' eyes turn at 1.0


def _euler_yxz(q):
    from .prompts import _euler_yxz as e

    return e(q)


def _weights(state):
    ex = state.get("expressions") or {}
    return ex.get("names_full") or ex.get("names") or [], ex.get("frames_full") or ex.get("frames") or []


def livelink_csv(state, fps):
    names, rows = _weights(state)
    frames = (state.get("animation") or {}).get("frames") or []
    n = max(len(rows), len(frames), 1)
    ix = {k.lower(): i for i, k in enumerate(names)}
    out = ["Timecode,BlendShapeCount," + ",".join(LLF_SHAPES + LLF_ROT)]
    fps_i = max(1, int(round(fps)))
    from .facefix import combo_of, combos

    c = combo_of(state)
    for f in range(n):
        row = rows[min(f, len(rows) - 1)] if rows else None
        wd = {k.lower(): float(row[i]) for i, k in enumerate(names)} if row is not None else {}
        if c > 0 and wd:
            wd = {k.lower(): v for k, v in combos(wd, c).items()}
        val = lambda k: wd.get(k.lower(), 0.0)
        shapes = [min(1.0, max(0.0, val(k))) for k in LLF_SHAPES]
        if frames:
            yaw, pitch, roll = _euler_yxz(frames[min(f, len(frames) - 1)][3:7])
        else:
            yaw = pitch = roll = 0.0
        eyes = []
        for side in ("Left", "Right"):
            out_ = val(f"eyeLookOut{side}") * EYE_DEG["Out"]; in_ = val(f"eyeLookIn{side}") * EYE_DEG["In"]
            up = val(f"eyeLookUp{side}") * EYE_DEG["Up"]; dn = val(f"eyeLookDown{side}") * EYE_DEG["Down"]
            ey = (out_ - in_) if side == "Left" else (in_ - out_)  # + = toward the person's left
            eyes += [math.radians(ey), math.radians(dn - up), 0.0]
        sec = f / fps
        tc = f"{int(sec // 3600):02d}:{int(sec // 60 % 60):02d}:{int(sec % 60):02d}:{f % fps_i:02d}.{0:03d}"
        rot = [math.radians(yaw), math.radians(pitch), math.radians(roll)] + eyes
        out.append(",".join([tc, str(len(LLF_SHAPES) + 9)] + [f"{v:.6f}" for v in shapes + rot]))
    return "\n".join(out) + "\n"


def glb_animation(mesh, state, fps):
    """The head + its animation as GLB bytes."""
    rig = R.Rig(mesh, state, device=__import__("torch").device("cpu"))
    frames = (state.get("animation") or {}).get("frames") or [rig.rest]
    names_all, rows = _weights(state)
    nF = max(len(frames), len(rows), 1)
    times = np.arange(nF, dtype=np.float32) / float(fps)
    # morph targets of the model, with the weights for every frame (names as in the file)
    mnames = list(mesh.morphs.keys())
    W = np.zeros((nF, len(mnames)), np.float32)
    for f in range(nF):
        w = rig.weights_at(f)
        for j, nm in enumerate(mnames):
            key = str(nm).split(".")[-1].split(":")[-1].split("|")[-1].lower()
            W[f, j] = w.get(key, 0.0)
    V = mesh.V.astype(np.float32)
    blobs, views, accs = [], [], []

    def add(arr, comp_type=5126, typ="VEC3", target=None, minmax=False):
        arr = np.ascontiguousarray(arr)
        data = arr.tobytes()
        off = sum(len(b) for b in blobs)
        blobs.append(data + b"\0" * ((-len(data)) % 4))
        v = {"buffer": 0, "byteOffset": off, "byteLength": len(data)}
        if target:
            v["target"] = target
        views.append(v)
        a = {"bufferView": len(views) - 1, "componentType": comp_type, "count": int(arr.shape[0]), "type": typ}
        if minmax:
            a["min"] = arr.min(0).reshape(-1).tolist() if arr.ndim > 1 else [float(arr.min())]
            a["max"] = arr.max(0).reshape(-1).tolist() if arr.ndim > 1 else [float(arr.max())]
        accs.append(a)
        return len(accs) - 1

    pos = add(V, target=34962, minmax=True)
    attrs = {"POSITION": pos}
    if mesh.C is not None:
        attrs["COLOR_0"] = add(mesh.C.astype(np.float32), target=34962)
    if mesh.UV is not None:
        attrs["TEXCOORD_0"] = add(mesh.UV.astype(np.float32), typ="VEC2", target=34962)
    targets = []
    for nm in mnames:  # sparse: only the vertices a shape moves
        idx, d = mesh.morphs[nm]
        order = np.argsort(idx)
        idx = np.asarray(idx, np.uint32)[order]
        d = np.asarray(d, np.float32)[order]
        if len(idx) == 0:
            idx = np.array([0], np.uint32); d = np.zeros((1, 3), np.float32)
        views_before = len(views)
        for arr in (idx, d):
            data = np.ascontiguousarray(arr).tobytes()
            o = sum(len(b) for b in blobs)
            blobs.append(data + b"\0" * ((-len(data)) % 4))
            views.append({"buffer": 0, "byteOffset": o, "byteLength": len(data)})
        accs.append({"componentType": 5126, "count": len(V), "type": "VEC3",
                     "min": np.minimum(d.min(0), 0).tolist(), "max": np.maximum(d.max(0), 0).tolist(),
                     "sparse": {"count": int(len(idx)), "indices": {"bufferView": views_before, "componentType": 5125},
                                "values": {"bufferView": views_before + 1}}})
        targets.append({"POSITION": len(accs) - 1})
    images, textures, materials = [], [], []
    import io
    from PIL import Image

    for m in mesh.mats:
        mat = {"pbrMetallicRoughness": {"baseColorFactor": [*map(float, m["color"]), 1.0], "metallicFactor": float(m.get("metal", 0.0)),
                                         "roughnessFactor": 0.65}, "doubleSided": True}
        if m.get("image") is not None:
            buf = io.BytesIO()
            Image.fromarray((linear_to_srgb(m["image"]) * 255).astype(np.uint8)).save(buf, "PNG")
            data = buf.getvalue()
            off = sum(len(b) for b in blobs)
            blobs.append(data + b"\0" * ((-len(data)) % 4))
            views.append({"buffer": 0, "byteOffset": off, "byteLength": len(data)})
            images.append({"bufferView": len(views) - 1, "mimeType": "image/png"})
            textures.append({"source": len(images) - 1, "sampler": 0})
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": len(textures) - 1}
        materials.append(mat)
    prims = []
    for mi in range(len(mesh.mats)):
        T = mesh.T[mesh.face_mat == mi]
        if not len(T):
            continue
        p = {"attributes": attrs, "indices": add(T.astype(np.uint32).reshape(-1), 5125, "SCALAR", 34963), "material": mi, "mode": 4}
        if targets:
            p["targets"] = targets
        prims.append(p)
    meshdef = {"name": "head", "primitives": prims}
    if targets:
        meshdef["weights"] = [0.0] * len(targets)
        meshdef["extras"] = {"targetNames": [str(n) for n in mnames]}
    # nodes: 0 rig (animated) -> 1 offset (−centre −pivot) -> mesh ; 2 camera
    off = (-(rig.center + rig.pivot)).tolist()
    nodes = [{"name": "FaceRig", "children": [1]},
             {"name": "offset", "translation": off, "mesh": 0},
             {"name": "render_camera", "camera": 0, "translation": [0, 0, rig.cam.dist]}]
    F = np.asarray([frames[min(f, len(frames) - 1)] for f in range(nF)], np.float32)
    tacc = add(times.reshape(-1, 1), typ="SCALAR", minmax=True)
    samplers = [{"input": tacc, "output": add(F[:, 0:3]), "interpolation": "LINEAR"},
                {"input": tacc, "output": add(F[:, 3:7], typ="VEC4"), "interpolation": "LINEAR"},
                {"input": tacc, "output": add(np.repeat(F[:, 7:8], 3, 1)), "interpolation": "LINEAR"}]
    channels = [{"sampler": 0, "target": {"node": 0, "path": "translation"}},
                {"sampler": 1, "target": {"node": 0, "path": "rotation"}},
                {"sampler": 2, "target": {"node": 0, "path": "scale"}}]
    if targets:
        samplers.append({"input": tacc, "output": add(W.reshape(-1, 1), typ="SCALAR"), "interpolation": "LINEAR"})
        channels.append({"sampler": 3, "target": {"node": 1, "path": "weights"}})
    vfov = 2 * math.atan(rig.cam.tan_v)
    gltf = {"asset": {"version": "2.0", "generator": "ComfyUI-3DFaceRig export"},
            "scene": 0, "scenes": [{"nodes": [0, 2]}], "nodes": nodes, "meshes": [meshdef], "materials": materials,
            "cameras": [{"type": "perspective", "perspective": {"yfov": vfov, "aspectRatio": rig.cam.aspect,
                                                                "znear": rig.cam.dist / 1000, "zfar": rig.cam.dist * 100}}],
            "animations": [{"name": "facerig", "samplers": samplers, "channels": channels}],
            "buffers": [{"byteLength": 0}], "bufferViews": views, "accessors": accs}
    if images:
        gltf["images"] = images
        gltf["textures"] = textures
        gltf["samplers"] = [{"magFilter": 9729, "minFilter": 9987}]
    bin_ = b"".join(blobs)
    gltf["buffers"][0]["byteLength"] = len(bin_)
    js = json.dumps(gltf, separators=(",", ":")).encode()
    js += b" " * ((-len(js)) % 4)
    out = struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(bin_))
    out += struct.pack("<II", len(js), 0x4E4F534A) + js + struct.pack("<II", len(bin_), 0x004E4942) + bin_
    return out

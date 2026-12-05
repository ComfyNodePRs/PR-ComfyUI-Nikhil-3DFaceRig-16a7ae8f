"""Small web API the node's viewer talks to.

GET  /facerig3d/models          -> list of models in input/3d
GET  /facerig3d/files/<path>    -> serves a model or its textures from input/3d
POST /facerig3d/upload          -> upload a model (and optional textures/.mtl/.bin)

Path-style file URLs matter: .gltf and .mtl files point at textures with
relative paths, and those resolve correctly only when the model URL is a path.
"""

import asyncio
import hashlib
import json
import os
import tempfile

from aiohttp import web
from server import PromptServer

from . import video as V
from . import trackdata as TD
from . import facemorph as FM
from . import expressions as EX
from .common import (
    COMPANION_EXTENSIONS,
    MODEL_EXTENSIONS,
    PLANNED_EXTENSIONS,
    list_models,
    models_dir,
    safe_model_path,
)

routes = PromptServer.instance.routes
ALLOWED_UPLOADS = MODEL_EXTENSIONS | COMPANION_EXTENSIONS


@routes.get("/facerig3d/models")
async def facerig3d_models(_request):
    return web.json_response({"models": list_models()})


@routes.get("/facerig3d/files/{path:.*}")
async def facerig3d_file(request):
    full = safe_model_path(request.match_info.get("path", ""))
    if not full or not os.path.isfile(full):
        return web.Response(status=404, text="not found")
    return web.FileResponse(full, headers={"Cache-Control": "no-cache"})


def _file_hash(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _place_model(folder: str, name: str, tmp_path: str) -> str:
    """Move an uploaded model into place without ever overwriting a different file.

    Same name + same content -> reuse the existing file (no duplicate copies).
    Same name + different content -> save as name_1, name_2, ...
    """
    base, ext = os.path.splitext(name)
    new_hash = _file_hash(tmp_path)
    candidate, i = name, 1
    while True:
        target = os.path.join(folder, candidate)
        if not os.path.exists(target):
            os.replace(tmp_path, target)
            return candidate
        if _file_hash(target) == new_hash:
            os.remove(tmp_path)
            return candidate
        candidate = f"{base}_{i}{ext}"
        i += 1


@routes.post("/facerig3d/upload")
async def facerig3d_upload(request):
    """Multipart upload, field name "file" (repeatable).

    Model files never overwrite a different file: a clash gets a _1, _2 ...
    suffix, and re-uploading the identical file just reuses it.
    Textures/.mtl/.bin keep their exact name (the model refers to them by name),
    so they replace an older file of the same name.
    """
    reader = await request.multipart()
    folder = models_dir()
    saved, models, rejected = [], [], []

    while True:
        part = await reader.next()
        if part is None:
            break
        if part.name != "file" or not part.filename:
            continue
        name = os.path.basename(part.filename.replace("\\", "/"))
        ext = os.path.splitext(name)[1].lower()
        if ext in PLANNED_EXTENSIONS:
            rejected.append({"name": name, "reason": f"{ext} is not supported yet (planned: converted to .glb via Blender)"})
            continue
        if not name or ext not in ALLOWED_UPLOADS:
            rejected.append({"name": name, "reason": f"file type {ext or '(none)'} not allowed"})
            continue
        fd, tmp_path = tempfile.mkstemp(dir=folder, prefix=".upload_")
        with os.fdopen(fd, "wb") as f:
            while True:
                chunk = await part.read_chunk(1 << 20)
                if not chunk:
                    break
                f.write(chunk)
        if ext in MODEL_EXTENSIONS:
            name = _place_model(folder, name, tmp_path)
        else:
            os.replace(tmp_path, os.path.join(folder, name))
        saved.append(name)
        if ext in MODEL_EXTENSIONS:
            models.append(name)

    return web.json_response({"saved": saved, "models": models, "rejected": rejected, "all_models": list_models()})


# ----------------------------------------------------------------- video ----
@routes.get("/facerig3d/videos")
async def facerig3d_videos(_request):
    return web.json_response({"videos": V.list_videos()})


@routes.post("/facerig3d/video/upload")
async def facerig3d_video_upload(request):
    """Multipart upload, field "file". Same video again -> reused; a different
    video with the same name -> name_1, name_2, ..."""
    reader = await request.multipart()
    folder = V.videos_dir()
    saved = None
    while True:
        part = await reader.next()
        if part is None:
            break
        if part.name != "file" or not part.filename:
            continue
        name = os.path.basename(part.filename.replace("\\", "/"))
        ext = os.path.splitext(name)[1].lower()
        if ext not in V.VIDEO_EXTENSIONS:
            return web.json_response({"error": f"{ext or 'this'} is not a supported video type"}, status=400)
        fd, tmp_path = tempfile.mkstemp(dir=folder, prefix=".upload_")
        with os.fdopen(fd, "wb") as f:
            while True:
                chunk = await part.read_chunk(1 << 20)
                if not chunk:
                    break
                f.write(chunk)
        saved = _place_model(folder, name, tmp_path)
    if not saved:
        return web.json_response({"error": "no file"}, status=400)
    return web.json_response({"name": saved, "videos": V.list_videos()})


@routes.post("/facerig3d/video/prepare")
async def facerig3d_video_prepare(request):
    body = await request.json()
    try:
        return web.json_response(V.prepare_video(str(body.get("name", ""))))
    except FileNotFoundError:
        return web.json_response({"error": "video not found"}, status=404)


@routes.get("/facerig3d/frameset/{set_id}/meta")
async def facerig3d_frameset_meta(request):
    meta = V.read_meta(request.match_info["set_id"])
    if meta is None:
        return web.json_response({"error": "gone"}, status=404)
    return web.json_response(meta, headers={"Cache-Control": "no-cache"})


@routes.get("/facerig3d/frameset/{set_id}/{index:\\d+}.jpg")
async def facerig3d_frame(request):
    p = V.frame_path(request.match_info["set_id"], int(request.match_info["index"]))
    if not p:
        return web.Response(status=404, text="not ready")
    # frame sets are named by content, so a frame never changes
    return web.FileResponse(p, headers={"Cache-Control": "public, max-age=86400"})


@routes.get("/facerig3d/mask/{set_id}")
async def facerig3d_mask(request):
    p = TD.mask_path(request.match_info["set_id"])
    if not p:
        return web.json_response({"error": "gone"}, status=404)
    return web.FileResponse(p, headers={"Cache-Control": "public, max-age=86400"})


@routes.get("/facerig3d/looks/{pose_id}/{frames_id}")
async def facerig3d_looks(request):
    """Colour description of every head (computed from the preview frames, cached)."""
    loop = asyncio.get_running_loop()
    out = await loop.run_in_executor(None, TD.compute_looks, request.match_info["pose_id"], request.match_info["frames_id"])
    if out is None:
        return web.json_response({"error": "gone"}, status=404)
    return web.json_response(out)


@routes.get("/facerig3d/pose/{set_id}")
async def facerig3d_pose(request):
    p = V.pose_path(request.match_info["set_id"])
    if not p:
        return web.json_response({"error": "gone"}, status=404)
    return web.FileResponse(p, headers={"Cache-Control": "public, max-age=86400"})


# ---------------------------------------------------------- face map (4.6) ----
@routes.post("/facerig3d/mapface")
async def facerig3d_mapface(request):
    """'Find it for me': the face on a front picture of the model -> 68 points (0..1 of the picture)."""
    import base64

    try:
        body = await request.json()
        png = base64.b64decode(str(body.get("image", "")).split(",")[-1])
    except Exception:  # noqa: BLE001
        return web.json_response({"error": "bad picture"}, status=400)
    loop = asyncio.get_running_loop()
    try:
        pts = await loop.run_in_executor(None, TD.model_face, png)
    except TD.BuiltinUnavailable as e:
        return web.json_response({"error": str(e), "unavailable": True})
    except Exception as e:  # noqa: BLE001
        return web.json_response({"error": f"face finder failed: {e}"})
    return web.json_response({"points": pts})


@routes.get("/facerig3d/facemap/{model:.*}")
async def facerig3d_facemap_get(request):
    return web.json_response({"points": TD.load_facemap(request.match_info["model"])})


@routes.post("/facerig3d/facemap")
async def facerig3d_facemap_post(request):
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        return web.json_response({"ok": False}, status=400)
    ok = TD.save_facemap(str(body.get("model", "")), body.get("points"))
    return web.json_response({"ok": ok}, status=200 if ok else 400)


# ------------------------------------------------------------ built-in heads ----
FM.ensure_builtin_heads()


def _err(e, status=200):
    return web.json_response({"error": str(e)}, status=status)


# ---------------------------------------------------- expressions (B1a) ----
@routes.post("/facerig3d/expressions/read")
async def facerig3d_expr_read(request):
    try:
        body = await request.json()
        return web.json_response(EX.start(str(body.get("frames", ""))))
    except Exception as e:  # noqa: BLE001
        return _err(e)


@routes.get("/facerig3d/expressions/{frames}")
async def facerig3d_expr_get(request):
    try:
        return web.json_response(EX.status(request.match_info["frames"]))
    except Exception as e:  # noqa: BLE001
        return _err(e)


# ------------------------------------------------------------- stage R: render tab ----
def _render_state(body):
    """The editor's baked state + the model path for rendering (FBX -> its saved GLB copy)."""
    from .nodes import _render_model_path

    st = body.get("state") or {}
    if not isinstance(st, dict):
        raise ValueError("no state")
    EX.decode_baked(st)
    name = st.get("model") or ""
    path = safe_model_path(name) if name else None
    if not path or not os.path.exists(path):
        raise FileNotFoundError("pick a 3D model in Setup first")
    st["frame"] = body.get("frame_size") or st.get("frame") or [1280, 720]
    return st, _render_model_path(path)


@routes.get("/facerig3d/lipmap")
async def facerig3d_lipmap(request):
    """The model's clean lip outline (render/facefix.py), for the editor's per-pixel lip colour."""
    try:
        from .nodes import _render_model_path
        from .render import facefix as FF, meshio

        name = request.query.get("model", "")
        path = safe_model_path(name) if name else None
        if not path or not os.path.exists(path):
            return web.json_response({"ok": False})
        try:
            rpath = _render_model_path(path)
        except FileNotFoundError:
            return web.json_response({"ok": False})
        if not rpath or not os.path.exists(rpath) or os.path.splitext(rpath)[1].lower() not in (".glb", ".gltf", ".obj"):
            return web.json_response({"ok": False})

        def work():
            mesh = meshio.load(rpath)
            fx = getattr(mesh, "_facefix", None)
            if fx is None:
                fx = {"shape": FF.Shape(mesh.V, mesh.T), "lips": FF.lip_map(mesh.V, mesh.T, mesh.C) if mesh.C is not None else None}
                mesh._facefix = fx
            return FF.lip_map_json(fx["lips"])

        import asyncio
        return web.json_response(await asyncio.get_running_loop().run_in_executor(None, work))
    except Exception as e:  # noqa: BLE001
        return _err(e)


_SHEET_CACHE = {}


@routes.post("/facerig3d/render/preview")
async def facerig3d_render_preview(request):
    """One frame of every picture (small), for the Render tab's thumbnails and big preview."""
    import base64
    import io

    body = await request.json()
    try:
        st, path = _render_state(body)
    except (ValueError, FileNotFoundError) as e:
        return web.json_response({"error": str(e)})

    def work():
        import numpy as np
        from PIL import Image
        from .render import pipeline as RP, presets as P, meshio, renderer as R, facepoints as FP

        s = RP.settings_of(st)
        fw, fh = [int(x) for x in st["frame"][:2]]
        W, H = P.size_for(s["model"], fw, fh, s.get("size"))
        k = min(1.0, float(body.get("max_side", 640)) / max(W, H))  # previews are small
        w, h = max(16, int(W * k)), max(16, int(H * k))
        mesh = RP.for_video(meshio.load(path), s)
        rig = R.Rig(mesh, st)
        pts = FP.for_mesh(mesh)
        if pts is not None:
            rig.set_face_points(*pts)
        neck = RP._neck_weights(rig, mesh, pts) if s["mask"].get("neck") is False else None
        t = float(body.get("frame", 0))
        o = rig.render(t, w, h, ss=2, want=("rgb", "depth", "normal", "points"), neck=neck)
        import torch
        a = o["alpha"]
        m = RP._mask_edge(torch.from_numpy(o.get("mask_alpha", a)[None].astype(np.float32)), s["mask"], h)[0].numpy()
        rgb = R.to_srgb(o["rgb_premul_linear"], a)
        fr = None
        fid = body.get("frames_id")
        p = V.frame_path(fid, int(round(t))) if fid else None
        if p:
            fr = np.asarray(Image.open(p).convert("RGB").resize((w, h)), np.float32) / 255
        if fr is None:
            fr = np.full((h, w, 3), 0.23, np.float32)
        pics = {}
        only = body.get("only")  # the node card asks for one picture at a time
        only = set(only) if isinstance(only, list) and only else None
        if s["model"] == "minimax_h3" and (only is None or only & {"head_cam", "character_sheet"}):  # the H3 kit: head-cam frame + character sheet
            from .render import h3kit as K
            hs = K.h3_settings(st)
            if hs.get("cam") == "3d":
                pics["head_cam"] = K.render_cam3d(K.cam3d_rig(mesh, st, hs.get("framing", 45)), t, 320)
            else:
                bx = (K.head_boxes(rig, [t], w, h) if pts is not None else RP._boxes_from_bbox(rig, [t], w, h))[0]
                full = np.asarray(Image.open(p).convert("RGB")) if p else None
                pics["head_cam"] = K.crop_real(full, bx, K.framing_scale(hs.get("framing", 45)), 320, (w, h)).astype(np.float32) / 255
            skey = json.dumps([st.get("model"), hs.get("views"), hs.get("exprs"), hs.get("photos")], sort_keys=True)
            if _SHEET_CACHE.get("key") != skey:
                _SHEET_CACHE["img"] = K.character_sheet(mesh, st, hs.get("views"), hs.get("exprs"), RP.ref_photo_paths(hs.get("photos")), max_w=900)
                _SHEET_CACHE["key"] = skey
            pics["character_sheet"] = _SHEET_CACHE["img"]
        pics.update({
            "head_over_video": fr * (1 - a[..., None]) + rgb * a[..., None],
            "head_mask": np.repeat(m[..., None], 3, 2),
            "depth": np.repeat(o["depth"][..., None], 3, 2),
            "normal": o["normal"],
            "face_points": np.asarray(FP.draw(o["points"], w, h), np.float32) / 255 if o.get("points") is not None else np.zeros((h, w, 3), np.float32),
        })
        out = {}
        for k2, v in pics.items():
            if only is not None and k2 not in only:
                continue
            buf = io.BytesIO()
            Image.fromarray((np.clip(v, 0, 1) * 255).astype(np.uint8)).save(buf, "JPEG", quality=88)
            out[k2] = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
        return {"images": out, "size": [W, H], "face_points": pts is not None}

    try:
        res = await asyncio.get_running_loop().run_in_executor(None, work)
    except Exception as e:  # show it in the tab
        return web.json_response({"error": f"{type(e).__name__}: {e}"})
    return web.json_response(res)


@routes.post("/facerig3d/render/prompt")
async def facerig3d_render_prompt(request):
    """Prompt + negative + what the outputs will be (size, fps, frames, clips, memory)."""
    body = await request.json()
    from .render import prompts as PR, pipeline as RP, presets as P

    st = body.get("state") or {}
    EX.decode_baked(st)
    st["frame"] = body.get("frame_size") or st.get("frame") or [1280, 720]
    fps = float(body.get("fps") or (st.get("animation") or {}).get("fps") or 24)
    n = int(body.get("count") or len((st.get("animation") or {}).get("frames") or []) or 1)
    s = RP.settings_of(st)
    key = s["model"]
    W, H = P.size_for(key, int(st["frame"][0]), int(st["frame"][1]), s.get("size"))
    T = P.times(key, fps, n)
    cl = P.clips(key, len(T), s["range"].get("length") or None, int(s["range"].get("overlap", 8)))
    if s["range"].get("mode") == "clip":
        i = min(max(int(s["range"].get("clip", 0)), 0), len(cl) - 1)
        rng = list(cl[i])
    else:
        rng = [0, len(T)]
    st["render_out"] = {"range": rng}
    if key == "minimax_h3":  # she/he from the model, and whether the video really has sound
        try:
            name = st.get("model") or ""
            mpath = safe_model_path(name) if name else None
            from .nodes import _render_model_path
            facts = await asyncio.get_running_loop().run_in_executor(None, lambda: RP.media_facts(
                st, _render_model_path(mpath) if mpath and os.path.exists(mpath) else None,
                upload=(st.get("video") or {}).get("upload")))
            st["render_out"].update(facts)
        except Exception:
            facts = {}
    else:
        facts = {}
    pos, neg = PR.build(st, fps, times=T[rng[0]: rng[0] + rng[1]])
    if key == "minimax_h3":  # the Reference to Video prompt (for one clip: the first clip, or the clip picked)
        cl0 = cl[min(max(int(s["range"].get("clip", 0)), 0), len(cl) - 1)] if s["range"].get("mode") == "clip" else cl[0]
        pos = PR.build_h3_reference(st, fps, times=T[cl0[0]: cl0[0] + cl0[1]])[0]
    per = W * H * 3 * 4 / 1e9 * rng[1]  # GB for one picture output
    return web.json_response({"positive": pos, "negative": neg, "size": [W, H], "fps": P.out_fps(key, fps),
                              "has_audio": facts.get("has_audio"), "sex": facts.get("sex"),
                              "frames": rng[1], "start": rng[0], "total": len(T), "clips": len(cl), "gb_per_output": round(per, 2)})


@routes.post("/facerig3d/export/{kind}")
async def facerig3d_export(request):
    """kind = glb | csv: a file to download."""
    kind = request.match_info["kind"]
    body = await request.json()
    from .render import exporters as XP, meshio

    try:
        st, path = _render_state(body)
    except (ValueError, FileNotFoundError) as e:
        return web.json_response({"error": str(e)}, status=400)
    fps = float(body.get("fps") or (st.get("animation") or {}).get("fps") or 24)
    base = os.path.splitext(os.path.basename(st.get("model") or "head"))[0]
    if kind == "csv":
        data = XP.livelink_csv(st, fps).encode()
        return web.Response(body=data, content_type="text/csv",
                            headers={"Content-Disposition": f'attachment; filename="{base}_livelink.csv"'})
    if kind == "glb":
        data = await asyncio.get_running_loop().run_in_executor(None, lambda: XP.glb_animation(meshio.load(path), st, fps))
        return web.Response(body=data, content_type="model/gltf-binary",
                            headers={"Content-Disposition": f'attachment; filename="{base}_animation.glb"'})
    return web.json_response({"error": "unknown export"}, status=404)


@routes.post("/facerig3d/render/fbxcopy")
async def facerig3d_fbx_copy(request):
    """The editor saves a GLB copy of an FBX model (three.js exporter) so it can be rendered on Run."""
    reader = await request.multipart()
    name, data = None, None
    async for part in reader:
        if part.name == "model":
            name = (await part.text()).strip()
        elif part.name == "file":
            data = await part.read()
    path = safe_model_path(name or "")
    if not path or os.path.splitext(path)[1].lower() != ".fbx" or not data or data[:4] != b"glTF":
        return web.json_response({"error": "bad FBX copy"}, status=400)
    d = os.path.join(os.path.dirname(path), ".facerig_render")
    os.makedirs(d, exist_ok=True)
    out = os.path.join(d, os.path.splitext(os.path.basename(path))[0] + ".glb")
    with open(out + ".tmp", "wb") as f:
        f.write(data)
    os.replace(out + ".tmp", out)
    return web.json_response({"ok": True})


@routes.get("/facerig3d/refphotos")
async def facerig3d_refphotos(request):
    """Your photos for the character sheet (input/facerig3d/refs)."""
    from .render import pipeline as RP

    d = RP.ref_photo_dir()
    names = sorted(f for f in os.listdir(d) if os.path.splitext(f)[1].lower() in (".png", ".jpg", ".jpeg", ".webp"))
    return web.json_response({"photos": names})


@routes.post("/facerig3d/refphotos")
async def facerig3d_refphoto_upload(request):
    from PIL import Image
    from .render import pipeline as RP

    reader = await request.multipart()
    saved = []
    async for part in reader:
        if part.name != "file":
            continue
        data = await part.read(decode=False)
        try:
            im = Image.open(__import__("io").BytesIO(data)).convert("RGB")
        except Exception:
            continue
        im.thumbnail((2048, 2048))
        name = "ref_" + hashlib.sha256(data).hexdigest()[:12] + ".jpg"
        im.save(os.path.join(RP.ref_photo_dir(), name), quality=92)
        saved.append(name)
    return web.json_response({"saved": saved})


@routes.get("/facerig3d/refphotos/{name}")
async def facerig3d_refphoto_get(request):
    from .render import pipeline as RP

    p = RP.ref_photo_paths([request.match_info["name"]])
    if not p:
        return web.Response(status=404)
    return web.FileResponse(p[0])

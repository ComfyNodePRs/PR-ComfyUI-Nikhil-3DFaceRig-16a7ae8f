"""The FaceRig3D node.

The interactive part lives in web/*.js. On the Python side the node knows which
model is picked, the output frame size, the viewer state (camera, pose, keys)
that the browser saves into the workflow, and - since stage 3 - the video:

  * optional `images` input: any video loader's frames. When the workflow
    runs, small previews are made so the viewer can show them behind the face.
  * or a video uploaded in the node (stored in input/facerig_videos).
    The connected input wins when both are present.
  * optional `pose_keypoints` (DWPose/OpenPose/SDPose) or `pose_data` (ViTPose)
    input: drawn as dots over the video and used to track the head.
"""

import hashlib
import json
import os

from . import video as V
from . import trackdata as TD
from . import facesource as FS
from . import expressions as EX
from .common import list_models, safe_model_path

VIEWER_TYPE = "FACERIG3D_VIEWER"  # custom widget type, drawn by the JS extension
IMAGES_OUTPUT_SLOT = 2
# stage R: render outputs (added after the old ones so saved workflows still line up)
RENDER_SLOTS = {"video": 4, "head_over_video": 5, "head_mask": 6, "depth": 7, "normal": 8, "face_points": 9}
PROMPT_SLOTS = (10, 11)
# H3 kit (MiniMax H3 Reference to Video): appended after render_fps
KIT_SLOTS = {"head_cam_video": 13, "character_sheet": 14, "audio": 15}
H3_PROMPT_SLOT = 16


def _state_to_dict(value) -> dict:
    if isinstance(value, dict):
        return value
    if isinstance(value, str) and value.strip():
        try:
            parsed = json.loads(value)
            return parsed if isinstance(parsed, dict) else {}
        except json.JSONDecodeError:
            return {}
    return {}


def _output_used(prompt, unique_id, slot: int) -> bool:
    """Is output `slot` of this node connected to anything in the running prompt?"""
    if not isinstance(prompt, dict) or unique_id is None:
        return True  # can't tell: assume yes
    uid = str(unique_id)
    for node in prompt.values():
        for v in (node.get("inputs") or {}).values():
            if isinstance(v, list) and len(v) == 2 and str(v[0]) == uid and int(v[1]) == slot:
                return True
    return False


def _blank_image():
    import torch

    return torch.zeros((1, 64, 64, 3), dtype=torch.float32)


def _blank_mask():
    import torch

    return torch.zeros((1, 64, 64), dtype=torch.float32)


def _pose_frames(pose_id):
    if not pose_id:
        return None
    p = V.pose_path(pose_id)
    if not p:
        return None
    try:
        with open(p, "r", encoding="utf-8") as f:
            return json.load(f).get("frames")
    except Exception:
        return None


def _render_model_path(path):
    """FBX can't be read on Run: the editor saves a GLB copy of it (three.js exporter) next to the models."""
    if os.path.splitext(path)[1].lower() != ".fbx":
        return path
    d, name = os.path.split(path)
    copy = os.path.join(d, ".facerig_render", os.path.splitext(name)[0] + ".glb")
    if os.path.exists(copy) and os.path.getmtime(copy) >= os.path.getmtime(path):
        return copy
    raise FileNotFoundError(f"FaceRig3D: to render the FBX model '{name}', open the node's editor once with it loaded "
                            "(it saves a GLB copy for rendering), then Queue again")


def _progress(need):
    if not need:
        return None
    try:
        import comfy.utils

        bar = {"b": None}

        def tick(i, n):
            if bar["b"] is None:
                bar["b"] = comfy.utils.ProgressBar(n)
            bar["b"].update_absolute(i, n)
        return tick
    except Exception:
        return None


class FaceRig3D:
    @classmethod
    def INPUT_TYPES(cls):
        models = list_models() or ["none"]
        return {
            "required": {
                "model_file": (models, {"tooltip": "3D model from ComfyUI/input/3d (.glb, .gltf, .fbx, .obj). Use the Upload button in the node to add one."}),
                "frame_width": ("INT", {"default": 1280, "min": 64, "max": 8192, "step": 8,
                                        "tooltip": "Width of the output frame shown in the 2D view. Follows the video when there is one."}),
                "frame_height": ("INT", {"default": 720, "min": 64, "max": 8192, "step": 8,
                                         "tooltip": "Height of the output frame shown in the 2D view. Follows the video when there is one."}),
                "viewer": (VIEWER_TYPE, {}),
                # added in stage 2.3 - kept last so older saved workflows still line up
                "frame_count": ("INT", {"default": 120, "min": 1, "max": 100000, "step": 1,
                                        "tooltip": "Length of the timeline in frames. Follows the video when there is one."}),
                "fps": ("FLOAT", {"default": 24.0, "min": 0.1, "max": 240.0, "step": 0.001,
                                  "tooltip": "Playback speed (frames per second). Taken from an uploaded video; set it yourself for connected frames."}),
            },
            "optional": {
                "images": ("IMAGE", {"tooltip": "Video frames from any loader. Press Run once to show them in the node."}),
                "pose_keypoints": ("POSE_KEYPOINT", {"tooltip": "Pose from DWPose, OpenPose, SDPose (or ViTPose via a DWPose-style node). Shown as dots and used by Track."}),
                # added in stage 4 - after the older inputs so saved workflows still line up
                "pose_data": ("POSEDATA", {"tooltip": "ViTPose pose from the Wan Animate 'Pose and Face Detection' node. Used when pose_keypoints isn't connected."}),
                # added in stage 4.2
                "subject_mask": ("MASK", {"tooltip": "Mask of the person to track, one per frame (e.g. SAM 3 'woman' or 'woman's head'). Only pose points inside it are used; a head mask also keeps the head's position while the face is hidden."}),
                # added in stage H3
                "audio": ("AUDIO", {"tooltip": "Your video's sound, when the frames come from a loader. An uploaded video's sound is used without it."}),
            },
            "hidden": {"prompt": "PROMPT", "unique_id": "UNIQUE_ID"},
        }

    RETURN_TYPES = ("STRING", "STRING", "IMAGE", "FLOAT", "IMAGE", "IMAGE", "MASK", "IMAGE", "IMAGE", "IMAGE", "STRING", "STRING", "FLOAT",
                    "IMAGE", "IMAGE", "AUDIO", "STRING")
    RETURN_NAMES = ("model_path", "rig_state", "images", "fps",
                    "video", "head_over_video", "head_mask", "depth", "normal", "face_points", "prompt", "negative_prompt", "render_fps",
                    "head_cam_video", "character_sheet", "audio", "h3_prompt")
    OUTPUT_TOOLTIPS = (
        "Full path of the 3D model file.",
        "JSON: pose, keys, one baked pose per frame, video info.",
        "The video frames (connected input, or the uploaded video decoded at full size).",
        "Frames per second of the timeline.",
        "Render tab: the video at the video model's frame rate and size (the whole video or the clip you picked).",
        "Render tab: the 3D head pasted over the video.",
        "Render tab: white where the new head goes (grown / softened as set in the Render tab).",
        "Render tab: the head's depth (white = near).",
        "Render tab: the head's normals (camera space, RGB).",
        "Render tab: the head's face points (68 + pupils, white), with the body from the pose input when connected.",
        "Render tab: a prompt for the video model, written from your character and your animation.",
        "Render tab: a negative prompt for the video model.",
        "Render tab: frames per second of the render outputs.",
        "H3 kit: a steady close-up of the head on every frame (the real face, or the 3D head). Into H3 Reference to Video as ref_video (<Video 1>).",
        "H3 kit: front / side views and expression heads of your character (+ your photos). Into H3 Reference to Video as ref_image (<Picture 1>).",
        "H3 kit: your video's sound for exactly the rendered frames. Into H3 as ref_video_audio (<Audio 1>), and into Create Video.",
        "H3 kit: the prompt for H3's Reference to Video node, in the six parts of MiniMax's reference prompt guide.",
    )
    FUNCTION = "run"
    CATEGORY = "FaceRig3D"
    OUTPUT_NODE = True
    DESCRIPTION = "Load a 3D face model and line it up interactively over a video (3D + 2D views, timeline, keys)."

    @classmethod
    def IS_CHANGED(cls, model_file="none", frame_width=0, frame_height=0, viewer=None, frame_count=120, fps=24.0, **_):
        h = hashlib.sha256()
        h.update(json.dumps(_state_to_dict(viewer), sort_keys=True).encode())
        h.update(f"{model_file}|{frame_width}|{frame_height}|{frame_count}|{fps}".encode())
        path = safe_model_path(model_file) if model_file != "none" else None
        if path and os.path.exists(path):
            h.update(str(os.path.getmtime(path)).encode())
        return h.hexdigest()

    def run(self, model_file, frame_width, frame_height, viewer, frame_count=120, fps=24.0,
            images=None, pose_keypoints=None, pose_data=None, subject_mask=None, audio=None, prompt=None, unique_id=None):
        state = _state_to_dict(viewer)
        state["frame"] = [frame_width, frame_height]
        upload = (state.get("video") or {}).get("upload")
        ui = {}

        # --- frames: connected input wins over an uploaded video
        out_images = None
        out_fps = float(fps)
        video_info = None
        if images is not None and getattr(images, "shape", None) is not None and images.shape[0] > 0:
            meta = V.save_image_previews(images, fps)
            out_images = images
            video_info = {"source": "input", "frames": meta["id"], "count": int(images.shape[0]),
                          "width": int(images.shape[2]), "height": int(images.shape[1])}
        elif upload:
            meta = V.prepare_video(upload)
            out_fps = float(meta.get("fps") or fps)
            video_info = {"source": "upload", "name": upload, "frames": meta["id"], "fps": out_fps,
                          "width": meta.get("width"), "height": meta.get("height")}
            if _output_used(prompt, unique_id, IMAGES_OUTPUT_SLOT):
                out_images, out_fps = V.load_video_tensor(upload)
                video_info["count"] = int(out_images.shape[0])
        if out_images is None:
            out_images = _blank_image()

        # --- pose (dots + tracking): pose_keypoints wins over pose_data
        ui_pose, pose_info = None, None
        if pose_keypoints or pose_data is not None:
            fw = video_info.get("width") if video_info else None
            fh = video_info.get("height") if video_info else None
            pose = V.save_pose(pose_keypoints, fw, fh, pose_data)
            ui_pose, pose_info = pose["id"], pose["info"]
            if pose_info.get("both"):
                print("[3D Face Rig] both pose inputs are connected - using pose_keypoints")
            if video_info and video_info.get("count") and pose_info["count"] != video_info["count"]:
                print(f"[3D Face Rig] pose has {pose_info['count']} frames, video has {video_info['count']}")

        # --- face points found by the node (Track tab: Face from = best of all / built-in)
        builtin_error = None
        trk0 = state.get("tracking") or {}
        face_source = trk0.get("face_source") or "best"
        if trk0 and trk0.get("face_source_v", 1) < 2 and face_source == "pose":
            face_source = "best"            # older workflows: "pose" was the only choice; best of all also uses it
        if face_source in ("builtin", "best") and video_info:
            frames = TD.tensor_frames(images) if video_info["source"] == "input" else TD.video_frames(upload)
            try:
                if face_source == "best":
                    pose = FS.best_faces(video_info["frames"], frames, ui_pose, log=lambda m: print(f"[3D Face Rig] {m}"),
                                         progress=_progress(True))
                else:
                    pose = TD.builtin_faces(video_info["frames"], frames)
                ui_pose, pose_info = pose["id"], pose["info"]
            except TD.BuiltinUnavailable as e:
                if not trk0:
                    pass                    # never opened the Track tab: nothing to warn about
                elif face_source == "best" and ui_pose:
                    builtin_error = f"Best of all needs MediaPipe - using the pose input alone. ({e})"
                else:
                    builtin_error = str(e)
                print(f"[3D Face Rig] {e}")

        # --- subject mask: which pixels are your person
        ui_mask, mask_info = None, None
        if subject_mask is not None:
            m = TD.save_mask(subject_mask)
            ui_mask, mask_info = m["id"], m["info"]

        ui["facerig"] = [{"video": video_info, "pose": ui_pose, "pose_info": pose_info,
                          "mask": ui_mask, "mask_info": mask_info, "builtin_error": builtin_error}]
        if video_info:
            state["video_source"] = video_info
        anim = state.get("animation")
        if isinstance(anim, dict):
            anim["frame_count"] = frame_count
            anim["fps"] = out_fps

        # the editor's own tracking data (raw solves, learned face) stays in the
        # workflow; the output only needs anchors / settings + the baked frames
        trk = state.get("tracking")
        if isinstance(trk, dict):
            state["tracking"] = {k: v for k, v in trk.items() if k not in ("raw", "shape")}

        # expressions (B1a): the editor bakes them compactly; the output gets one list of 52 values per frame
        EX.decode_baked(state)

        path = ""
        if model_file != "none":
            resolved = safe_model_path(model_file)
            if resolved is None or not os.path.exists(resolved):
                raise FileNotFoundError(f"FaceRig3D: model not found in input/3d: {model_file}")
            path = resolved

        # --- stage R: render outputs (only the connected ones)
        need = [k for k, slot in {**RENDER_SLOTS, **KIT_SLOTS}.items() if _output_used(prompt, unique_id, slot)]
        rend = {}
        from .render import pipeline as RP
        if path:
            n_src = (video_info or {}).get("count") or len((state.get("animation") or {}).get("frames") or []) or frame_count
            pose_frames = _pose_frames(ui_pose)
            src_images = images if (video_info and video_info.get("source") == "input") else None
            try:
                rend = RP.build(_render_model_path(path), state, need, images=src_images, upload=None if src_images is not None else upload,
                                src_fps=out_fps, src_count=n_src, pose_frames=pose_frames, progress=_progress(need), audio=audio)
            except FileNotFoundError as e:
                if need:
                    raise
                print(f"[3D Face Rig] {e}")
        state["render_out"] = {k: rend.get(k) for k in ("fps", "count", "range", "size", "clips")}
        if path:
            try:
                state["render_out"].update(RP.media_facts(state, _render_model_path(path), upload=None if images is not None else upload, audio=audio))
            except Exception as e:  # the prompt just can't use them
                print(f"[3D Face Rig] media facts: {e}")
        from .render import prompts as PR
        pos, neg = PR.build(state, out_fps) if any(_output_used(prompt, unique_id, s) for s in PROMPT_SLOTS) else ("", "")
        h3p = PR.build_h3_reference(state, out_fps)[0] if _output_used(prompt, unique_id, H3_PROMPT_SLOT) else ""
        blank_mask = _blank_mask()
        outs = [rend.get(k) if rend.get(k) is not None else (blank_mask if k == "head_mask" else _blank_image()) for k in RENDER_SLOTS]
        from .render import h3kit as K
        kit = [rend.get(k) if rend.get(k) is not None else (K.silent_audio(1.0) if k == "audio" else _blank_image()) for k in KIT_SLOTS]
        return {"ui": ui, "result": (path, json.dumps(state), out_images, out_fps, *outs, pos, neg, float(rend.get("fps") or out_fps), *kit, h3p)}


class FaceRig3DClip:
    """Cut the render outputs into clips the video model can take (valid length, a few frames of overlap)."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "rig_state": ("STRING", {"forceInput": True, "tooltip": "From the 3D Face Rig node: tells which video model (fps, valid lengths)."}),
                "clip": ("INT", {"default": 0, "min": 0, "max": 9999, "tooltip": "Which clip: 0 = the first. clip_count says how many there are."}),
                "length": ("INT", {"default": 0, "min": 0, "max": 100000, "tooltip": "Frames per clip; 0 = the model's usual length (Wan 81, H3 124, LTX 121). Rounded to a valid length."}),
                "overlap": ("INT", {"default": 8, "min": 0, "max": 1000, "tooltip": "Frames shared with the previous clip, to join the clips smoothly."}),
            },
            "optional": {
                "video": ("IMAGE",), "head_over_video": ("IMAGE",), "head_mask": ("MASK",),
                "depth": ("IMAGE",), "normal": ("IMAGE",), "face_points": ("IMAGE",),
                # H3 kit (added after the others)
                "head_cam_video": ("IMAGE",), "audio": ("AUDIO",),
            },
        }

    RETURN_TYPES = ("IMAGE", "IMAGE", "MASK", "IMAGE", "IMAGE", "IMAGE", "INT", "INT", "INT", "IMAGE", "AUDIO", "STRING", "INT", "INT")
    RETURN_NAMES = ("video", "head_over_video", "head_mask", "depth", "normal", "face_points", "clip_count", "start_frame", "frames",
                    "head_cam_video", "audio", "h3_prompt", "width", "height")
    FUNCTION = "run"
    CATEGORY = "FaceRig3D"
    DESCRIPTION = "Cut the 3D Face Rig render outputs into clips of a length the video model accepts, with overlap."

    def run(self, rig_state, clip, length, overlap, **batches):
        from .render import presets as P

        st = _state_to_dict(rig_state)
        key = ((st.get("render") or {}).get("model")) or "wan_vace"
        n = max([int(b.shape[0]) for b in batches.values() if b is not None and hasattr(b, "shape")]
                or [int((st.get("render_out") or {}).get("count") or 1)])
        cl = P.clips(key, n, length or None, overlap)
        i = min(max(int(clip), 0), len(cl) - 1)
        start, ln = cl[i]
        outs = []
        for k in ("video", "head_over_video", "head_mask", "depth", "normal", "face_points", "head_cam_video"):
            b = batches.get(k)
            if b is None:
                outs.append(_blank_mask() if k == "head_mask" else _blank_image())
            else:
                part = b[start: start + ln]
                if part.shape[0] < ln:  # a shorter batch: repeat its last frame
                    import torch
                    part = torch.cat([part, part[-1:].repeat(ln - part.shape[0], *([1] * (part.dim() - 1)))])
                outs.append(part)
        from .render import h3kit as K
        from .render import prompts as PR
        ro = st.get("render_out") or {}
        fps_out = float(ro.get("fps") or P.out_fps(key, float((st.get("animation") or {}).get("fps") or 24)))
        aud = batches.get("audio")
        clip_audio = K.audio_cut(aud, start / fps_out, ln / fps_out) if aud is not None else K.silent_audio(ln / fps_out)
        # the prompt for this clip's own frames
        src_fps = float((st.get("animation") or {}).get("fps") or 24)
        n_src = len((st.get("animation") or {}).get("frames") or []) or 1
        r0 = int((ro.get("range") or [0, 0])[0] or 0)
        T = P.times(key, src_fps, n_src)
        times = T[r0 + start: r0 + start + ln] or T[-1:]
        h3p = PR.build_h3_reference(st, src_fps, times)[0]
        ref = next((b for b in (batches.get("video"), batches.get("head_mask"), batches.get("head_over_video")) if b is not None), None)
        if ref is not None:
            hh, ww = int(ref.shape[1]), int(ref.shape[2])
        else:
            ww, hh = (ro.get("size") or [1344, 768])[:2]
        head_cam = outs.pop()  # head_cam_video was cut with the others
        return (*outs, len(cl), start, ln, head_cam, clip_audio, h3p, int(ww), int(hh))


class FaceRig3DComposite:
    """Paste only the new head back onto your video: the video model's frames inside the mask, your video outside."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "original": ("IMAGE", {"tooltip": "Your video (the Clip node's video)."}),
                "generated": ("IMAGE", {"tooltip": "The video model's frames (e.g. H3's VAE Decode)."}),
                "mask": ("MASK", {"tooltip": "Where the new head goes (the Clip node's head_mask)."}),
                "edge_soften": ("INT", {"default": 6, "min": 0, "max": 64, "tooltip": "Extra blur on the mask edge (px), so the seam disappears."}),
                "color_match": ("BOOLEAN", {"default": True, "tooltip": "Match the new head's colour and brightness to your video around the edge."}),
            },
        }

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("video",)
    FUNCTION = "run"
    CATEGORY = "FaceRig3D"
    DESCRIPTION = "Paste the video model's new head back onto your original video, with a soft edge and colour matching."

    def run(self, original, generated, mask, edge_soften=6, color_match=True):
        import torch
        import torch.nn.functional as F

        n = min(int(original.shape[0]), int(generated.shape[0]), int(mask.shape[0]) if mask.shape[0] > 1 else int(original.shape[0]))
        H, W = int(original.shape[1]), int(original.shape[2])
        out = torch.empty((n, H, W, 3), dtype=torch.float32)
        for i in range(0, n, 8):  # a few frames at a time
            o = original[i: i + 8, ..., :3].float()
            k = o.shape[0]
            g = generated[i: i + k, ..., :3].float().permute(0, 3, 1, 2)
            if g.shape[2] != H or g.shape[3] != W:
                g = F.interpolate(g, size=(H, W), mode="bilinear", align_corners=False)
            g = g.permute(0, 2, 3, 1)
            m = (mask[i: i + k] if mask.shape[0] > 1 else mask[:1].expand(k, -1, -1)).float()[:, None]
            if m.shape[2] != H or m.shape[3] != W:
                m = F.interpolate(m, size=(H, W), mode="bilinear", align_corners=False)
            if edge_soften > 0:
                r = int(edge_soften)
                kk = torch.exp(-(torch.arange(-2 * r, 2 * r + 1, dtype=torch.float32) ** 2) / (2 * r * r))
                kk = kk / kk.sum()
                m = F.conv2d(F.pad(m, (2 * r, 2 * r, 0, 0), mode="replicate"), kk.view(1, 1, 1, -1))
                m = F.conv2d(F.pad(m, (0, 0, 2 * r, 2 * r), mode="replicate"), kk.view(1, 1, -1, 1))
            m = m[:, 0, ..., None].clamp(0, 1)
            if color_match:
                ring = ((m > 0.15) & (m < 0.85)).float()  # the seam: both pictures should look the same there
                cnt = ring.sum((1, 2, 3)).clamp(min=1)
                mo = (o * ring).sum((1, 2)) / cnt[:, None]; mg = (g * ring).sum((1, 2)) / cnt[:, None]
                so = (((o - mo[:, None, None]) ** 2) * ring).sum((1, 2)) / cnt[:, None]
                sg = (((g - mg[:, None, None]) ** 2) * ring).sum((1, 2)) / cnt[:, None]
                scale = (so.sqrt() / sg.sqrt().clamp(min=1e-4)).clamp(0.7, 1.4)
                ok = (cnt > 50).float()[:, None]
                scale = scale * ok + (1 - ok); shift = (mo - mg * scale) * ok
                g = (g * scale[:, None, None] + shift[:, None, None]).clamp(0, 1)
            out[i: i + k] = o * (1 - m) + g * m
        return (out,)


NODE_CLASS_MAPPINGS = {"FaceRig3D": FaceRig3D, "FaceRig3DClip": FaceRig3DClip, "FaceRig3DComposite": FaceRig3DComposite}
NODE_DISPLAY_NAME_MAPPINGS = {"FaceRig3D": "3D Face Rig", "FaceRig3DClip": "3D Face Rig · Clip",
                              "FaceRig3DComposite": "3D Face Rig · Composite"}

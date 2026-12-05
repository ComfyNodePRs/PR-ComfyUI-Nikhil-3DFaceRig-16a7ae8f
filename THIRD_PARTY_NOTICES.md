# Third-party parts included in ComfyUI-Nikhil-3DFaceRig

The node's own code is © its author, under the GNU GPL v3 or later (see COPYRIGHT.md and LICENSE). These parts come from others,
under their own licences, and are included as allowed by those licences:

| Part | Where | Licence |
|---|---|---|
| **three.js** (3D drawing in the browser), with its OrbitControls, TransformControls, GLTFLoader, FBXLoader, OBJLoader, MTLLoader and GLTFExporter add-ons | `web/lib/facerig_three.js` | MIT, © 2010-2026 three.js authors — see `web/lib/THREE_LICENSE.txt` |
| **fflate** 0.8.3 (decompression, used by three.js' FBX loader; bundled in the same file) | `web/lib/facerig_three.js` | MIT, © Arjun Barrett — see `licenses/fflate-MIT.txt` |
| **MediaPipe Face Landmarker model** (Google) — face points and 52 expression values | `models/face_landmarker.task` | Apache License 2.0 (as stated on Google's model card) — full text in `licenses/Apache-2.0.txt`. Unmodified. © Google LLC. |
| **MakeHuman / MPFB2 assets** — base mesh, shape targets, expression units, face rig weights used to build the Woman / Man heads, their expressions and the face-shape sliders | `assets/head_female.npz`, `assets/head_male.npz`, `assets/Woman.glb`, `assets/Man.glb` | CC0 1.0 (public domain dedication; text in `licenses/CC0-1.0.md`). Source: the MPFB2 repository's `src/mpfb/data` (base mesh, targets incl. expression units, standard rig weights), whose LICENSE.md puts all assets under CC0 and claims nothing over output made from them. No MakeHuman/MPFB2 *code* (GPLv3) is included. |

The MediaPipe Python package itself is not included; it is installed separately by the user (Apache 2.0).

Generated here (no third-party content): teeth, gums, eyeballs, mouth interior, lip colour, and the expression
shapes not provided by MakeHuman (eye turns, cheek puff, lip rolls, mouth close, tongue out, jaw side/forward).

Also our own, made for this project: the average 68-point 3D face (`web/tracker.js`, from the Woman / Man heads
above), the MediaPipe angle correction table (`DRIFT` in `web/tracker.js`: measured by running the MediaPipe model on
renders of random heads built from the CC0 MakeHuman / MPFB2 data, default skin), the table matching MediaPipe's
face points to the 68-point numbering used by DWPose / OpenPose (`MP68` in `trackdata.py`), and everything in
`facesource.py` (finding faces, gap bridging).

## Stage R (render)

- Three.js GLTFExporter (MIT, © Three.js authors) — part of the bundled `web/lib/facerig_three.js`; used only to save a
  GLB render copy of FBX models.
- Wan's default negative prompt text (`render/prompts.py`, `WAN_NEGATIVE`) — from the Wan 2.1 / 2.2 code
  (`wan/configs/shared_config.py`, © the Alibaba Wan Team authors), Apache 2.0 (text in `licenses/Apache-2.0.txt`).
- The renderer, presets, prompt writer and exporters are our own code. The Live Link Face CSV layout is a plain
  column layout (names of the 52 ARKit shapes + head / eye angles); no Epic code or files are included.

## Not included, installed by the user (their own licences apply)

PyTorch (BSD-3), NumPy / SciPy (BSD-3), Pillow (MIT-CMU), OpenCV (Apache 2.0; used for gap bridging), MediaPipe (Apache 2.0), PyAV (BSD-3; its
wheels carry FFmpeg under LGPL/GPL), aiohttp (Apache 2.0) and ComfyUI itself (GPL-3.0). If the face model file is missing,
the node downloads Google's `face_landmarker.task` (Apache 2.0) from Google's own server.

## Names

ARKit is a trademark of Apple Inc.; Unreal Engine, MetaHuman and Live Link are trademarks of Epic Games, Inc.; Maya is a
trademark of Autodesk, Inc.; Blender is a trademark of the Blender Foundation; MiniMax, Wan, LTX, DWPose and OpenPose
belong to their owners. They are named only to say what this node works with. This project is not affiliated with or
endorsed by any of them.

## Your own files

Models, photos and videos you load (your own 3D models, photos, footage) stay yours and are never included in this
package. Characters you save are written to your own ComfyUI folders.

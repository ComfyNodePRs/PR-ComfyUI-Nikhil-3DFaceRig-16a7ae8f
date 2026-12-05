# 3D Face Rig for ComfyUI (ComfyUI-Nikhil-3DFaceRig)

**Swap a person's head in a video for a 3D head, keeping every turn, nod and expression.**
The node finds the face in each frame, moves a rigged 3D head the same way, copies the expressions, and renders
guide videos (head, mask, depth, face points…) for video models such as **MiniMax H3** and **Wan VACE**.

![Head swap demo: the original on the left, the replaced head on the right](docs/images/head_swap.gif)

*Left: a test clip. Right: a different head, driven only by what the node read from the left video
(made from public-domain heads — no real person).*

**What you can do with it**

- Use the two ready-made, fully rigged heads (**Woman** and **Man**, 23 expressions each).
- **Track** a head through a video — fast turns, deep bows, profiles — and fix it where needed.
- **Edit** the motion: keyframes, layers and a **graph editor** for the head's curves.
- **Copy facial expressions** from the video onto the character.
- **Render** the pictures your video model needs, and get a ready-made MiniMax H3 workflow.

---

## Contents

1. [What you need](#1-what-you-need)
2. [Install](#2-install)
3. [Add the node](#3-add-the-node)
4. [Your first head swap, step by step](#4-your-first-head-swap-step-by-step)
5. [Tips: several shots, starting over, undo](#5-tips)
6. [Something's wrong? (troubleshooting)](#6-troubleshooting)
7. [Licence and credits](#7-licence-and-credits)

The full reference for every button is in **[docs/GUIDE.md](docs/GUIDE.md)**.

---

## 1. What you need

- **ComfyUI** (a recent version). Portable or normal install both work.
- **A video** with one person's face in it (any length; short clips are quicker to try).
- About **2 GB of free disk space** and a few minutes. A graphics card helps but isn't required for the node itself.
- Optional: a **pose node** (DWPose / ViTPose). Not needed — the node finds faces by itself.

## 2. Install

Pick **one** of these three ways.

**A. ComfyUI Manager (easiest)**
1. In ComfyUI, open **Manager → Custom Nodes Manager**.
2. Search for **3D Face Rig** (or *ComfyUI-Nikhil-3DFaceRig*) and press **Install**.
3. Restart ComfyUI, then refresh your browser with **Ctrl + F5**.

**B. Download the zip**
1. Go to the **[Releases](../../releases)** page and download `ComfyUI-Nikhil-3DFaceRig-v1.0.0.zip`.
2. Unzip it into `ComfyUI/custom_nodes/`, so you end up with `ComfyUI/custom_nodes/ComfyUI-Nikhil-3DFaceRig/`.
   *(If you had an older version, delete its folder first.)*
3. Install the extra Python packages (next step), restart ComfyUI, then refresh your browser with **Ctrl + F5**.

**C. git**
```
cd ComfyUI/custom_nodes
git clone https://github.com/nikhil4179643/ComfyUI-Nikhil-3DFaceRig.git
```

### Install the extra Python packages (needed for B and C)

The node needs **MediaPipe** (it finds the face points) and a few small helpers. Install them into **ComfyUI's own Python**:

- **Portable ComfyUI (Windows)** — open a command window in the `ComfyUI_windows_portable` folder and run:
  ```
  python_embeded\python.exe -m pip install -r ComfyUI\custom_nodes\ComfyUI-Nikhil-3DFaceRig\requirements.txt
  ```
- **Normal install** — activate ComfyUI's Python environment, then:
  ```
  pip install -r custom_nodes/ComfyUI-Nikhil-3DFaceRig/requirements.txt
  ```

**Check it worked:** after you press Run (section 4), the ComfyUI console should show a line like
`[3D Face Rig] face points: 124 of 136 frames (… built-in …)`. If it says *"Best of all needs MediaPipe"*, MediaPipe
isn't installed in the Python that ComfyUI uses — run the command above again with the right Python.

## 3. Add the node

**Quickest start:** drag [`example_workflows/3D_FaceRig_head_swap.json`](example_workflows/3D_FaceRig_head_swap.json) into ComfyUI
(or find it under **Workflow → Browse templates** after installing). It has the video loader, the optional helpers,
the 3D Face Rig node and a video saver already wired, with a note on every step. Or add the node by hand:


1. In ComfyUI, **double-click** an empty part of the canvas.
2. Type **3D Face Rig** and choose **3D Face Rig**.
3. On the node, press **Open editor** (or double-click the node's picture). The editor fills the screen.

The editor has **6 tabs along the top**, used left to right: **Setup → Line up → Track → Animate → Face → Render**.
A green tick means a tab is done. The yellow bar under the tabs always tells you what to do next, and the green
**Next →** button on the right takes you to the next tab.

---

## 4. Your first head swap, step by step

### Step 1 — Setup: choose the head and the video

![Setup tab](docs/images/01_setup.png)

1. **Model:** pick a head — `facerig3d/Woman.glb` or `facerig3d/Man.glb`.
2. **Video:** press **Upload video** and choose your clip — or connect video frames to the node's `images` input in ComfyUI.
3. **Lens:** leave it at 35 mm unless you know the camera's lens.
4. Press **Queue / Run** in ComfyUI once. The node reads the video and finds the face in every frame
   (the first time takes a little while; it's remembered afterwards). The timeline at the bottom fills with colours.

**Map face (only if your head isn't Woman or Man).** The node must know where the eyes, nose, mouth and chin are on the
3D head. Woman and Man already know (the button shows **Map face ✓**). For any other model, press **Map face**, then
**Find it for me** — or click the 10 points on the model in the order shown (1–4 eye corners, 5 nose tip, 6–7 mouth
corners, 8 chin, 9–10 ears, optional). Drag to turn the model; **Front view** turns it back. Press **Done**.
It's done once per model and saved with it.

![Map face on the 3D head](docs/images/02a_map_face.png)

### Step 2 — Line up: put the head on the face

![Line up tab](docs/images/02_line_up.png)

1. Go to a frame where the face looks **straight at the camera** (drag the timeline, or use the ◀ ▶ buttons).
2. Press **✦ Auto line-up**. The 3D head jumps onto the face in the 2D view (right).
3. Check it: the purple dots should sit on the eye corners, nose, mouth corners and chin.
   If something is a little off, drag the coloured arrows (move), or use the rotate / scale tools on the left.

> Tip: the **Face** slider at the top fades the 3D head in and out over the video, so you can compare.

**Auto line-up missed the face?** (very dark frame, side view, odd lighting.) Press **Mark face** and click the same
10 points on the person's face in the video — **Skip** the ones you can't see. **Find it for me** and **Use pose dots**
place them for you; drag any point to correct it. Press **Done**, then **✦ Auto line-up** again. You can mark more
than one frame: change frame and mark it too. This also helps tracking on hard stretches.

![Mark face on a video frame](docs/images/03a_mark_face.png)


### Step 3 — Track: follow the head through the whole video

![Track tab](docs/images/03_track.png)

1. Keep **Face from: best of all (recommended)**.
2. Press **▶ Track**. It takes a few seconds.
3. Read the **timeline colours** under the frames:
   - **green** = followed well · **yellow** = a bit unsure · **orange** = filled in by following the skin (no face found)
   - **red** = please check · **grey** = no face there (the head is guessed between the good frames)
4. Press **Check ▶** to jump to the next frame that needs a look. If the head is off there, fix it by hand
   (drag/rotate it onto the face) and press **⦿ Set anchor**. The track bends to every anchor.
   Most clips need **one to three** anchors.
5. Play the video (the ▶ button at the bottom) and watch the 2D view.

**Good to know**
- The status line should say **"MediaPipe-calibrated face"**. If it says *"face learned"*, MediaPipe isn't being used — see [troubleshooting](#6-troubleshooting).
- **Turn smooth / Move smooth / Depth smooth** calm the motion. Raise **Depth smooth** if the head grows and shrinks; switch on **Keep distance** if the person never really comes closer or goes further.
- **⊘ Hidden** marks frames where the face is covered (a hand, an object) so the tracker ignores them.

### Step 4 — Animate: fine-tune the motion (optional)

![Graph editor](docs/images/04_graph_editor.png)

- **Keys and layers:** the tracked motion lives on the *Tracking* layer. Your own fixes go on the *Fixes* layer above it,
  so the track stays untouched. Move the head, press **◆ Set Key** — done.
- **Graph editor:** press **Graph editor** to open the head's curves (Turn, Bow, Tilt, Left/right, Up/down, Forward/back)
  in a panel at the side. The dots are what the tracker measured; the line is what the head does.
  - **Drag across the graph** to select frames, then press **Smooth**, **Remove spikes**, **Hold still** or **Back to tracked**.
  - **Drag the line** itself to reshape it; **mouse wheel** zooms, **right-drag** pans, **Fit** shows everything.
  - The 3D head updates while you edit. Your edits survive tracking again.

### Step 5 — Face: copy the expressions

![Face tab](docs/images/05_face_simple.png)

1. Press **✦ Read expressions**. The node reads the person's expressions in every frame and puts them on the character.
2. Go to a frame where the face is **relaxed** and press **Neutral = this frame** (or leave **Auto neutral** on).
3. Play it back. To change an expression on a frame, click one of the big buttons (**Happy, Sad, Angry, Surprised…**)
   or drag a slider, then press **◆ Set key**. **Fixes on** turns your changes on or off.

For finer control, switch to **Advanced → Face board** and drag the boxes on the face (brows, eyes, cheeks, lips, jaw):

![Face board](docs/images/06_face_board.png)

### Step 6 — Render: make the pictures for your video model

![Render tab](docs/images/07_render.png)

1. **Made for:** choose your video model (for example *Wan 2.1 / 2.2 VACE* or *MiniMax H3*) and the size.
2. Press **▶ Preview frame** to see each picture: **Head over video, Head mask, Depth, Normal, Face points**.
3. Back in ComfyUI, connect the node's outputs you need (for example `head_over_video` and `head_mask`) to your
   video model's nodes, plus `prompt` if you like, and press **Run**. Only connected pictures are made, so it stays fast.
4. **MiniMax H3:** press **⇩ H3 workflow** to get a ready-made workflow with everything wired up.

That's it — your first head swap. 🎉

---

## 5. Tips

- **Several videos in one node:** each video you upload keeps its own work (line-up, track, keys, edits, expressions).
  Pick another video and it opens fresh (*"new shot, press Run"*); pick the old one again and everything is back.
- **Start over:** **Reset shot ▾** (top bar) → *Reset this shot* or *Reset everything*. **Ctrl + Z** undoes either.
- **Undo / redo:** Ctrl + Z / Ctrl + Y work everywhere in the editor.
- **Shortcuts:** press **?** in the editor for the full list.
- Everything is saved **inside the node**, so it's saved with your ComfyUI workflow.

## 6. Troubleshooting

| What you see | What to do |
|---|---|
| Console says *"Best of all needs MediaPipe"*, or Track says *"face learned"* | MediaPipe isn't installed in ComfyUI's Python. Run the install command in [step 2](#install-the-extra-python-packages-needed-for-b-and-c) with ComfyUI's Python, restart, press Run again. |
| The head drifts away from the face on turns or bows | Make sure the status says *"MediaPipe-calibrated face"*. Then add an anchor where it drifts (fix the head by hand → **⦿ Set anchor**), or shape the curve in the **graph editor**. |
| The head grows and shrinks | Raise **Depth smooth**, or switch on **Keep distance** (if the person doesn't really move closer / further). |
| Nothing happens after Upload video | Press **Run** in ComfyUI once — the node reads the video when it runs. |
| The first Run is slow | Normal: the node looks at every frame several ways. It's saved afterwards, so later runs are quick. |
| The old video's work is still there | Make sure you're on v1.0.0 or newer; switching videos now opens each shot separately. Or use **Reset shot ▾**. |
| Out of memory while rendering | Render fewer frames at once (**Render → Frames → One clip**), or a smaller size. |

Still stuck? Open an [issue](../../issues) with a screenshot of the editor and the console lines starting with `[3D Face Rig]`.

## 7. Licence and credits

- **Licence:** GPL-3.0-or-later, © 2026 Nikhil Krishnan — see [LICENSE](LICENSE) and [COPYRIGHT.md](COPYRIGHT.md).
- **Built with** (see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)): three.js (MIT), Google's MediaPipe face model (Apache-2.0),
  and the MakeHuman / MPFB2 public-domain (CC0) head data. No MetaHuman, Autodesk FBX SDK or non-commercial face models are used.
- Your own models, photos and videos stay yours and are never included in this package.
- The demo clip in [docs/demo_clip.mp4](docs/demo_clip.mp4) and the pictures above use only the public-domain heads.

*Names such as MiniMax, Wan, ComfyUI, Tripo and Trellis belong to their owners; this project isn't affiliated with them.*

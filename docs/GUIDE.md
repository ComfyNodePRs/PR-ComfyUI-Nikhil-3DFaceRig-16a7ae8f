# 3D Face Rig — full guide (every tab and button)

> The full reference: every tab, button and setting, roughly in the order they were added (the "stage" names are
> the development steps). **New here? Start with the [README](../README.md)** — it walks you through one shot step by step.


A custom node that loads your 3D face model and lets you line it up by hand,
inside the node:

- **3D view** – orbit around the face and move / rotate / scale it with handles
- **2D view** – exactly what the output frame will look like; you can drag the face here too

Stage 3 adds **your video behind the face**, lining-up helpers and **DWPose dots**; 3.1 adds
Maya-style **animation layers**; 3.2 tidies everything into a **big editor window with workflow tabs**.
**Stage 4 tracks the head automatically** from DWPose, OpenPose, SDPose or ViTPose (turn, position, closer /
further). **Stage R renders** the head for video models (Wan VACE, MiniMax H3, LTX) when you press Queue,
writes a prompt from your animation, and exports the animation for Blender / Maya / Unreal.

## Face fix and the new node card (stage F1)

**Face fix.** Expressions from the video often come in several at once (in a pained laugh: smile, stretch, upper lip
up and lower lip down all near 100%). Added together, those shapes pulled the mouth corners out twice and broke the
mouth. Now, in the editor, the node preview and every render output:

- **Combination rules** make them combine like a real face: smile + stretch don't pull the corners out twice, a wide
  mouth thins the lips over the teeth and keeps the lower lip near them, a smile lifts the cheeks, lowered brows knit.
  Face tab → bottom of the panel → **Combination rules** (0% = off, 100% = normal, 200% = strong; saved per workflow).
  The GLB and Live Link exports get the rules too (they only change the values).
- **Stacking limit**: each point of skin moves at most about as far as the strongest single shape moves it (soft),
  shared with its neighbours so nothing crumples; the shading follows the change smoothly.
- **Clean lips**: the lip colour is drawn per pixel from a smooth outline (Cupid's bow, tapered corners), not along
  the mesh's points, so the edge no longer zig-zags. Works for Woman and Man.

**Node card (design A).** On the canvas the node now shows: your character's name and what to do next (Add a video ·
Not tracked · Read the face · Ready) · a big preview with **Head / Mask / Depth / Normal / Points** buttons (the outputs
are rendered by the server exactly as on Run) · badges for this frame's tracking and expression · a three-lane
timeline (**Track** quality, **Face** expressions, **Keys** + anchors) · **Open editor** · **Auto setup** (finds her
clearest face, lines the head up, tracks the whole video and reads the expressions in one go; needs the video and
the pose data connected and one Run). Output dots are coloured by group: blue pictures, green mask, purple H3 kit,
grey data.

The node preview also shows the video again when the editor was closed on the Render tab.

**Tongue out (F1.4).** The old shape slid the tongue straight forward under the lower teeth, so it came out through the
lower lip as a dark slab. Now the jaw opens enough, the tongue goes over the lower teeth and lies on the lower lip with
a rounded tip, in a proper tongue colour. With Combination rules on, tongue out stops at 120%.

**Video kept across restarts (F1.1).** The video frames, pose data, masks and read expressions used to live in ComfyUI's
temp folder, which ComfyUI empties every time it starts, so after a restart the editor asked for a new Run before it
could read expressions or track. They now live in `ComfyUI/user/facerig3d_cache` and survive restarts. The longest-unused
videos are cleared when the cache passes 4 GB (set `FACERIG3D_CACHE_GB` to change it); you can also delete the folder at
any time. If the frames are ever missing, the node says **Press Run** (not "Add a video").

## Install / update

1. Close ComfyUI. If you have the stage 1 folder, delete `ComfyUI/custom_nodes/ComfyUI-3DFaceRig` first.
2. Unzip so you have `ComfyUI/custom_nodes/ComfyUI-3DFaceRig/` (with `__init__.py` directly inside it).
3. Start ComfyUI, then hard-refresh the browser (Ctrl+F5).

No extra Python packages are needed. Three.js is bundled in `web/lib/`, so it works offline.



## MiniMax H3 kit (stage H3)

Pick **MiniMax H3** under *Made for* in the Render tab. H3's **Reference to Video** node copies a performance onto a
character when you give it one clear source per job — and this node makes all of them:

| Output | Goes into H3 as | What it does |
|---|---|---|
| `head_cam_video` | `ref_video` → `<Video 1>` | A steady close-up of the head on every frame: **Real face** (cropped with the rig's tracking) or **3D head** (your Face tab expressions, on grey). H3 copies expressions, mouth, eyes and head motion from it. |
| `character_sheet` | `ref_image` → `<Picture 1>` | Front / ¾ / side views and expression heads of your 3D character, plus **your own photos** (+ Add your photos). Keeps the identity through head turns. |
| `audio` | `ref_video_audio` → `<Audio 1>` | Your video's sound, cut to exactly the rendered frames: lip sync and timing. Also the sound of the saved video. |
| `h3_prompt` | `prompt` | Written in the six parts of MiniMax's reference prompt guide (subject_definitions, summary, retention_analysis, detailed_description, overall_soundscape, non_diegetic_music), for each clip, with the face from `<Picture 1>`, acting from `<Video 1>`, sound from `<Audio 1>`. Optional `Faceswap` trigger word for the FaceSwap LoRA. |
| `head_mask` | mask (Fun ControlNet route) / Composite | H3 preset: grow 36 px, soften 8, neck + hair area, **held steady over 4 frames** (no flicker). |

Settings in the tab: **H3 setup**:
- **Replace the head in my video** (default): H3 repaints only the head inside your own footage — Fun ControlNet gets
  your video, the head mask and the face points (needs the Fun ControlNet Union file) — and the Composite node pastes it
  back. Use this for head swaps: the result lines up with your video.
- **New shot from this performance**: H3 makes a new shot of your character doing the same acting (Reference to Video
  only, no Composite). H3 picks the framing, so it won't line up with your video.

Also: **Head-cam** (Real face / 3D head, Framing), **Character sheet** (views, expressions, photos),
**Audio** on/off, **Mask edge** (H3 preset / Custom with a Steady slider).

**⇩ H3 workflow** saves your current graph plus everything H3 needs, wired to this node — drag the file into ComfyUI:
3D Face Rig · Clip → MiniMax H3 Reference to Video (sheet, head-cam + its audio, per-clip prompt, size, length) →
sampler (res_multistep, beta, 30 steps, BasicGuider = guidance 1.0, no turbo) → VAE Decode →
(replace: Model Patch Loader + Apply MiniMax H3 Fun ControlNet with face points, head mask and your video, then
**3D Face Rig · Composite**) → Create Video → Save Video. The sound is your video's; a video without sound gets H3's own
(VAE Decode Audio) and the prompt leaves `<Audio 1>` out.
Node names and inputs follow ComfyUI's own MiniMax H3 nodes. Model files it expects (from Comfy-Org/MiniMax-H3):
`minimax_h3_ref2va_pruned_int8_convrot`, `qwen3vl_32b_minimax_h3_nvfp4_awq`, `minimax_h3_video_vae_int8_convrot`,
`minimax_h3_audio_vae_fp32`, and for the ControlNet route `minimax_h3_fun_controlnet_union_pruned_int8_convrot`.

**Long videos:** the workflow does one clip per Queue. Change the Clip node's `clip` number (0, 1, 2…) and Queue again;
each clip gets its own frames, sound and prompt, with 8 frames of overlap.

**How the H3 prompt reads the face** (fixed after testing on a real struggle shot):
- A grimace is not a smile: lip corners pulled *with* brows pulled down or the mouth stretched sideways is a grimace
  (lips pressed, teeth clenched, teeth bared wide, eyes squeezed shut — each change is said with its time).
- Frames where the face is lost (no face found, turned away, or a short glimpse of another face) are "hidden from view":
  nothing is made up there.
- When the rig isn't tracked, the head's turn comes from the face reader's own angles.
- One face change, one glance and one head move per moment; no camera claims (replace: "framing and camera stay as in
  the source video").
- She / he comes from your Character text, else from the 3D model (our heads know if they're female or male).
- A video without sound: no `<Audio 1>`, no lip-sync wording (the tab says so).

**3D Face Rig · Composite** (new node): original video + generated frames + mask → your video with only the new head
pasted in (soft edge, colour matched at the seam). Everything outside the head stays exactly as filmed.

**Clip node** now also outputs `head_cam_video`, `audio` (cut to the clip), `h3_prompt` (for the clip's own frames),
`width` and `height`.

Not tested here: MiniMax H3 itself (it can't run in this environment). The node's outputs, the prompt format and the
workflow's nodes and sockets are checked against ComfyUI's H3 node definitions.

## Render tab (stage R) — pictures for the video models

Tab **7 · Render**. Pick the video model, connect the outputs you need, press **Queue**: the node draws the
head for every frame on your GPU (our own renderer in PyTorch — nothing to install).

| Output | What it is | Typical use |
|---|---|---|
| `video` | your video, resized / re-timed to the model's fps and size | the base video |
| `head_over_video` | the 3D head drawn over your video | reference / first frame |
| `head_mask` (MASK) | white where the head is (grow, soften, neck, hair area) | the area to repaint (VACE / H3 inpaint) |
| `depth`, `normal` | control pictures of the head | depth / normal control |
| `face_points` | 68 face points + pupils (white), + the body from the pose input (OpenPose colours) | pose / landmark control |
| `prompt`, `negative_prompt` | text made from your animation (smiles, glances, head turns…) in the model's own style | join with yours (a concatenate node) or feed the text encoder |
| `render_fps` | the fps of the outputs | Video Combine / the sampler |

Only **connected** outputs are made (the tab shows which are). The preview on the tab is one small frame of each,
drawn on the server exactly as on Run.

**Made for** sets the size, fps and frame count each model takes:

- **Wan 2.1 / 2.2 VACE** — 16 fps, sizes ×16, frames 4n+1 (81 per clip), 480p or 720p. Negative: Wan's own default.
- **MiniMax H3** — 24 fps, sizes ×32, frames 17k+5 (124 per clip), about 1 MP (max 1344 × 768). Prompt in H3's three fields.
- **LTX-2.5 / 2.3** — 24 fps, sizes ×32, frames 8n+1 (121 per clip), 720p / 1080p / 512p. One present-tense paragraph.
- **Custom** — your video's own fps and size.

**Frames:** *Whole video* makes every output as long as your video; then put the **3D Face Rig · Clip** node after it
(clip number, length, overlap) to cut clips the model takes. *One clip* makes just one clip right away. The tab shows
about how much memory one output takes — long videos at 1 MP need a lot; use One clip or a smaller size then.

**Mask edge:** Grow (room for hair and a new jaw line), Soften (blend), Include neck, Include hair area (grows upward).

**Prompt:** type your character (and a scene if you like); the rest comes from the animation of the frames being
rendered. Copy buttons on the tab; on Run it comes out of `prompt` / `negative_prompt`.

**Exports** (buttons on the tab):

- **GLB animation** — the head (shapes, colours, textures), its move / turn / size per frame, all face-shape weights per
  frame, and the render camera. Opens in Blender (File → Import → glTF) and Maya (glTF importer). Checked with the
  official Khronos glTF validator.
- **Live Link CSV** — the layout of Live Link Face's recordings: `Timecode, BlendShapeCount`, the 52 ARKit values, then
  head yaw / pitch / roll and both eyes' yaw / pitch / roll (radians), one row per frame. For Unreal's
  LiveLinkFaceImporter / MetaHuman.

**FBX models:** Python can't read FBX without Autodesk's SDK, so when you open the editor with an FBX model it saves a
GLB copy (three.js exporter, MIT) in `input/3d/.facerig_render/` and renders that. If you Queue an FBX model before
opening the editor once, the node tells you to open it.

**Recipes** (the video model nodes are your own choice — these could not be tested here):

- *Wan VACE head swap:* `video` → VACE's control video, `head_mask` → its mask, your character photo → reference
  image, `prompt` → the text encoder, `render_fps` → Video Combine.
- *MiniMax H3 inpaint:* `video` + `head_mask` into the inpaint inputs, `prompt` as the description.
- *LTX (IC-LoRA / union control):* `depth` or `face_points` as the control video, `prompt` → the text encoder.

## The editor (stage UX1)

- **Numbered tabs** 1 Setup › 2 Line up › 3 Track › 4 Animate › 5 Face › 6 Render. A green ✓ = that step is done.
  A faded tab says (on hover, and when you open it) what it needs first, e.g. "Tracking needs a video".
- **💡 line** under the buttons always says the next thing to do. **Next: … →** (green when the tab is done) goes to
  the next tab. **⟲ Reset this tab** puts the tab back to the start (Line up: the face's pose · Animate: the selected
  layer's keys · Face: your fixes and the expression settings); the message has an **Undo**.
- Each tab's **main button** is blue (Upload video, ✦ Auto line-up, ▶ Track, ✦ Read expressions…).
- **View strip** (top of the views, in every tab): **3D | 2D · 3D · 2D** (each tab remembers its own; V cycles),
  **👁 Face** see-through (the eye or **T** flips between solid and your value; **hold Q** hides the face for a
  moment), **Dim** the video, **⇔ Wipe** (B): a line across the 2D view, the real video on the left, the 3D face on
  the right; drag it.
- **⚙ menu**: **Beginner / Expert** (Beginner, the default: the main things only, the rest under **More ▾**; layers,
  exact numbers, axis locks and a few expert switches are hidden. Expert: everything, as before) · **UI size**
  S / M / L · **Keys and mouse…** · **Replay the tour** · **Keyboard shortcuts**.
- **First time**: a 6-step tour points at the tabs, the 💡 line, the view strip, the timeline and ⚙.
- **Messages** pop up at the bottom and fade (warnings stay longer; errors until you close them).
  **✓ Saved in node** lights up when a change is kept in the node (save the workflow to keep it on disk).
- **No video yet**: the 2D view says "Drop your video here" (drop a file, or click to choose).
- **Timeline**: bigger ▶, **1× / ½×** speed (H), **Loop** (L); **Shift+drag** on the timeline = loop only that part
  (Shift+click = the whole clip again). **⚠ Next problem · N left** (J) jumps to the next frame that needs you
  (Track: red / lost tracking · Face: no face found or turned too far).

### Keys and mouse: Our own · Maya · Blender · Custom

⚙ → **Keys and mouse…** Pick a preset with one click; it changes the keys **and** how the mouse moves the 3D view.

| | Our own (default) | Maya | Blender |
|---|---|---|---|
| Move / Rotate / Scale / Pivot | G / R / S / P | W / E / R / D | G / R / S / P |
| Set key · Delete key | K or I · Shift+K | S · Shift+S | I · Alt+I |
| Previous / next key | ↓ / ↑ | , / . | ↓ / ↑ |
| Play | Space | Alt+V | Space |
| Previous / next frame | ← / → (Shift = 10) | Alt+, / Alt+. | ← / → |
| First / last frame | Home / End | Home / End | Shift+← / Shift+→ |
| Redo | Ctrl+Y | Shift+Z | Ctrl+Shift+Z |
| Fit view | F | F | Home or F |
| 3D view: orbit · pan · zoom | left · right/middle · wheel | Alt+left · Alt+middle · Alt+right / wheel | middle · Shift+middle · Ctrl+middle / wheel |

The same in all three: T see-through · hold Q hide face · B wipe · V layout · L loop · H half speed · J next problem ·
N numbers · ? shortcuts · 1–6 tabs · A / Shift+A anchors · X / Y / Z axis lock · Ctrl+C / Ctrl+V pose · Ctrl+Z undo.
In the Face tab, Set key / Delete key / next key work on the face fixes.

**Custom**: click any key and press the new one (a key that's already used is caught: **Swap them** or **Use it
here**); **+** adds a second key; right-click a key removes it. **Export keys** saves a small file, **Import keys**
loads it on another computer. Everything is saved in this browser and used in every workflow.

## Zoom in the 2D view (B1b.1)

In every tab with a 2D view: **mouse wheel = zoom the view** toward the mouse (up to 800%; a trackpad pinch works
too) · **right-drag or middle-drag = move around** · **F** or **⤢ Fit view** (bottom right of the 2D view) = the whole
frame again. Zooming only changes how you look at it: the face, the keys and the output are not touched.
**Alt + wheel** makes the face bigger / smaller (what the wheel used to do); the Scale tool (S) does it too.
The node's small preview always shows the whole frame; your zoom is kept when you open the editor again.

## Face tab (stage B1b) — the face rig: fix any expression by hand

The heads (Woman, Man) now have **113 shapes**: the 52 standard ones plus 61 of our own
(our own design): each brow in 3 parts (inner / middle / outer), upper and lower lid of each eye,
nostril flare, cheek puff / suck per side, mouth corner wide / narrow / pinch, each lip quarter up / down / roll in /
roll out / purse / push, whole mouth up / down, jaw back / clench, chin raise, tongue up / down / left / right / curl /
wide. Your edits **add on top of the video** (a **face fixes** layer, like the rotation Fixes).

- **Simple | Advanced** (top of the panel). Both drive the same shapes.
  - **Simple**: 8 expression tiles (Happy, Sad, Angry, Surprised, Scared, Disgust, Scream, **Neutral** = cancel the
    video's expression on this frame). Click = on for this frame, easing in and out over 12 frames; click again =
    off; set its amount under the tiles. 12 sliders (Smile, Frown, Mouth open, Teeth show, Pucker, Cheeks puff,
    Brows up, Brows angry, Eyes wide, Blink, Squint, Sneer). **Look** box: drag where the eyes look (tick **Each eye
    separately** for one box per eye).
  - **Advanced**: **Face board** (boxes placed on a face: drag a box; up/down and sideways each move a shape),
    **Big board** (bigger, with the selected box's numbers you can type; the video and the head are stacked on the
    left), **Sliders** (all 113, with **Moving now / Keyed / All 113** and search). **Mirror L↔R** moves both sides;
    **Link eyes** turns both eyes together.
- Colours: **purple** = what the video says · **yellow** = the final value. **Double-click** a box or slider = back
  to the video on this frame.
- **Limit 100% / 200%**: 200% lets every control go past normal for extreme expressions.
- **Keys**: **Auto-key** is on (every change keys this frame; yellow diamonds on the timeline). With it off, changes
  wait for **◆ Set key** (and go away on another frame). **✕ Key** deletes this frame's keys (only the selected
  control's if one is selected); ◀ ▶ jump between face keys. Ctrl+Z / Ctrl+Y undo and redo.
- **Fixes on / muted** and the strength slider: see the video alone, or tone all your fixes down / up. **Clear**
  removes them all (Ctrl+Z brings them back).
- **Eye fix**: where the eyes look is now centred on her resting look (or the Neutral frame) and boosted ×2 (its own
  **Gaze** strength under *From the video*; blinks aren't affected). The lids follow the eye up and down; the half
  "blink" MediaPipe reads when she looks down is taken out, and a closed lid stays closed when the eye looks up or
  down.

Saved characters are updated to the new shapes automatically when ComfyUI starts (shape and skin are kept).

## Face tab (stage B1a) — expressions from the video

Tab order: **Setup → Line up → Track → Animate → Face → Render**.

1. Pick a model with expression shapes — **Woman** or **Man** (in `facerig3d/`) (any model
   whose shapes use the 52 standard ARKit names works too) — and a video in **Setup**.
2. **Face** tab → **✦ Read expressions**. MediaPipe reads the 52 expression values and the head turn on every frame
   (about a minute per 1000 frames, in the background; done once per video and kept). The model now copies the
   face as you scrub or play.
3. **Neutral**: go to a frame with a relaxed face and press **Neutral = this frame**, so a face that naturally looks a
   bit sad or smiley isn't read as an expression. **Auto neutral** (the default) uses each expression's usual low.
4. **Panel** (right): **Strength** (100% = as read; MediaPipe under-reads a few expressions, so these get a built-in
   boost first: brows down ×2.5, eyes wide ×3, jaw open ×1.6, frown ×1.8; nose sneer follows the upper lip lifting) and **Smoothing** (in frames; Eyes start low so blinks stay sharp) for each group: Brows, Eyes, Cheeks,
   Nose, Jaw, Mouth, Tongue. Double-click a slider to reset it. **This frame** lists the strongest expressions.
5. **Timeline strip** (just above the tracking strip): green = read well · yellow = unsure (turned 30–50° or a small
   face) · red = turned too far · grey = no face. Red and grey frames hold the last expression; short gaps are
   bridged smoothly, long ones ease into the next good frame.
6. **Show on model** turns the expressions off/on in the editor (the output keeps them).

B1a.2: the jaw now also follows how far apart her lips really are (measured from the face points on every frame), so
bared teeth, grimaces and wide-open mouths open the jaw even when MediaPipe's own jawOpen stays low; a full open mouth
(AH, scream) shows both rows of teeth and the dark inside of the mouth (teeth, gums, tongue are shaded darker deeper
in). The lower lip covers the lower teeth in smiles and small openings, as on real faces. Videos read with B1a need
**✦ Read expressions** once more (the reading now includes the lip gap).

B1a.1: the heads' lip and brow shapes were rebuilt — upper lip up / lower lip down now bare the teeth (snarls,
grimaces, crying), brows down also knits the brows (frown furrow). Characters you saved before are updated to the
new shapes automatically when ComfyUI starts (shape and skin are kept).

Output: `rig_state` gets `"expressions"` with two sets, both the **final** values (video + your fixes):
`"names"` / `"frames"`: the standard 52 (ARKit), 0..1 per frame (clipped, for other tools) · `"names_full"` /
`"frames_full"`: all 113 shapes, 0..2 (extreme values kept). Also the settings and your face keys (`fixes`).
The tongue isn't read from video (MediaPipe has no tongue value): it's 0 unless you set it.

## The editor (stage 3.2)

On the ComfyUI canvas the node is a small card: a **preview** of the output frame, **play controls**
(⏮ first · ◀ previous · ▶ play/pause · ▶| next · ⏭ last, with the frame number and time), a **mini
timeline** (click or drag to scrub; keys of every layer shown in their colours, a green strip for loaded video
frames), a one-line summary (model · video · keys) and **⤢ Open editor** (or double-click the preview).
So you can check the animation without opening the editor. The editor opens as a
big window over ComfyUI; **Esc** or **✕ Close** closes it. While it's open, keyboard shortcuts go to the
editor, not to ComfyUI.

| Part | What's there |
|---|---|
| **Tabs** — Setup · Line up · Track · Animate | One row of controls that changes per tab. **Track**: see *Tracking* below. **Setup**: model, video, lens, view layout, Frame model. **Line up**: Dim, Face opacity, Dots, Video in 3D, Global/Local, Center pivot, Reset. **Animate**: Smooth/Linear/Hold for the key on this frame, Copy/Paste pose. |
| **Steps bar** | Model → Video → Line up → Animate, ticks what's done and says what to do next. Click a step to jump to its tab. |
| **Tool shelf** (left of the 3D view) | Move · Rotate · Scale · Pivot icons, and X / Y / Z axis lock. |
| **N panel** (**N** key) | Exact move / rotate / scale numbers (yellow = keyed, orange = not keyed yet) and the output frame: width, height, frames, fps. |
| **?** | The keyboard shortcut sheet. |
| Top right | Undo / Redo, N, ?, Close. Timeline + Layers stay at the bottom as before. |

frame_width / frame_height / frame_count / fps are hidden on the node (they follow the video, or you set
them in the N panel). If your ComfyUI version still shows them, they simply mirror the editor.

## Loading a model

Click **Upload model** or drag files onto the viewer.
`.glb`, `.gltf`, `.fbx`, `.obj` are supported (for `.obj` also select its `.mtl` and textures;
for `.gltf` its `.bin` and textures). `.abc` is planned (needs Blender).
Files go into `ComfyUI/input/3d/` and appear in the `model_file` dropdown.

## Lining up the face

**Tools** (tool shelf, the Line up tab, or keys):

| Button / key | What it does |
|---|---|
| **Move (G)** | Arrows move the face. |
| **Rotate (R)** | Rings rotate the face around the pivot. |
| **Scale (S)** | Grab any scale handle: drag right/up = bigger, left/down = smaller. Always uniform. |
| **Pivot (P)** | Move the orange dot — the point the face turns around. The face itself stays put. |
| **X / Y / Z** | Lock the handles to one axis. Press again to unlock. |
| **Global / Local** | Handles follow the world, or the face's own direction. |
| **Esc** | Cancel the drag you're in the middle of. |
| **Ctrl+Z / Ctrl+Y** | Undo / redo. |
| **Center pivot** | Pivot back to the middle of the model. |
| **Reset** | No move, no rotation, scale 1. |

**Number boxes** (N panel): type exact values and press Enter.
Rotate X = nod (up/down), Y = turn (left/right), Z = tilt (ear to shoulder).

**3D view mouse:** left-drag orbit · right-drag, middle-drag or Shift+left-drag pan · wheel zoom ·
drag a handle to edit.

**2D view handles** — switch with **Box | 3D | Off** in the 2D view's top-right corner.
They are only drawn on screen and never become part of the output.

| Mode | How it works |
|---|---|
| **Box** (default) | Photoshop-style box around the face. **Corners** scale around the pivot · **top knob** tilts (drag around it) · **left/right arrows** turn · **bottom arrow** nods · **orange dot** moves the pivot · drag anywhere else to move. |
| **3D** | The same handles as the 3D view (follows the Move/Rotate/Scale/Pivot tool), seen through the output camera. |
| **Off** | Clean preview. Mouse editing still works: drag = move, wheel = scale, Shift+drag = turn/nod, Alt+drag = tilt. |

**Navigation ball** (top-right of the 3D view, like Blender): click **X / Y / Z** (or the faded
balls for the opposite side) to look straight along that axis — Front, Right, Top, Back, Left,
Bottom. Drag the ball to orbit.

Everything (model, pose, pivot, camera, layout, tool) is saved with the workflow.

## Video (stage 3)

The **Setup** tab (video list, Upload video, Lens) and the **Line up** tab (Dim, Face, Dots, Video in 3D). Two ways to bring footage in — a connected input wins when both are there:

1. **Connect frames** — plug any video loader's IMAGE output (VHS Load Video, Load Video, …) into the node's
   `images` input and press **Run** once. The node makes small previews and the timeline fills with your
   footage. These are exactly the frames ComfyUI uses (good for DWPose later). After restarting ComfyUI,
   press Run again (previews live in ComfyUI's temp folder).
2. **Upload video** — the button (or the dropdown of videos you uploaded before, in
   `ComfyUI/input/facerig_videos`). Shows up right away, no Run needed. Needs PyAV (`pip install av`,
   ComfyUI usually has it) or OpenCV.

When a video is in, **frame_count, fps, frame_width and frame_height follow it automatically**
(for connected frames set `fps` yourself — IMAGE frames don't carry it). A thin strip under the timeline shows
which frames are loaded (green) or still on the way (grey).

| Helper | What it does |
|---|---|
| **Dim** | Darken the video so the 3D face stands out |
| **Face** | Face opacity — lower it to see the video through the face while lining up |
| **Lens** | Render-camera lens (full-frame mm, 14–200). Match how the video was shot; **set it before keying** |
| **Dots** | Show / hide the DWPose dots |
| **Video in 3D** | The current frame as a screen behind the face in the 3D view |

**Pose dots:** connect a pose node (see *Tracking*) and Run. Red = nose, orange = eyes/ears/neck, cyan = face
points of the person being tracked (purple for anyone else).

The video, dots, handles and ghosts are only drawn in the viewer — never part of the output.

## Timeline & keyframes

The strip under the views. Frames count from **0** (like ComfyUI image batches).
`frame_count` and `fps` on the node set its length and speed (later they'll follow your video).

| Control | What it does |
|---|---|
| Click / drag the ruler | Scrub to a frame |
| ⏮ ◆◀ ◀ ▶ ▶ ▶◆ ⏭ | First frame · previous key · previous frame · play/pause · next frame · next key · last frame |
| **◆ Set Key** (K) | Store the face's move/rotate/scale on this frame |
| **Delete Key** (Shift+K) | Remove the key on this frame |
| **● Auto-key** | When red, every change you make is keyed on the current frame |
| **Loop / Ghosts / Fit** | Loop playback · faint previous (blue) and next (green) key poses in the 2D view · show the whole timeline |
| Drag a ◆ | Move that key to another frame |
| Right-click a ◆ | **Smooth** (ease in/out, default) · **Linear** (constant speed) · **Hold** (jump) · copy · paste · delete |
| Wheel over the timeline | Zoom · Shift+wheel or middle-drag: pan |

**Number box colours:** yellow = this frame is keyed · orange = you changed the face but haven't keyed it
(the **Set Key** button turns orange too). Moving to another frame drops un-keyed changes, like in Blender.

**Keys (click inside the viewer first):** K / I set key · Shift+K delete · Space play/pause · ← → frame
(Shift = 10) · ↑ ↓ next/previous key · Home / End · Ctrl+C / Ctrl+V copy/paste a pose (paste makes a key).

The pivot is **not** animated: moving it applies to the whole shot, and every key is adjusted so the face
stays exactly where it was.

## Animation layers (stage 3.1)

The **Layers** panel left of the timeline. The top row is the top layer; **Base** is always at the bottom.
Your earlier keys (and older workflows) live in Base.

**Everything you key goes into the selected layer** (highlighted row): Set Key, Auto-key, handles, the 2D
box, number boxes, copy/paste, Smooth/Linear/Hold and dragging diamonds. The node works out what that
layer must hold so the face ends up **exactly where you put it**. The number boxes show the final pose.

| Control | What it does |
|---|---|
| **+ Add** | New additive layer above the selected one |
| **Dup / Del / ↑ ↓** | Duplicate (with keys) · delete · reorder (Base stays at the bottom) |
| **Merge ↓** | Bake the selected layer into the one below and remove it — the result stays the same |
| **M / S / L** | Mute · Solo (only soloed layers + Base play) · Lock (no edits) |
| Name | Double-click to rename |
| **Add / Ovr** | **Additive**: adds on top of the layers below (move + offset, scale × factor, turns relative to where the head faces — a nod stays a nod). **Override**: replaces the layers below, blended by weight. Switching keeps the pose on its keys. |
| Weight slider | 0–100 %. With no weight keys it's one value for the whole shot |
| **◆** (weight) | Key the weight on this frame (right-click: delete that key). Keyed weights fade smoothly; moving the slider on a keyed weight turns ◆ orange until you key it (Auto-key keys it for you) |

On the timeline: the selected layer's keys in its colour (◆ Smooth, ◆ with a bar = Linear, ■ Hold),
other layers' keys small and faint, weight keys as small dots near the top.

Moving the pivot keeps the face in place on every keyed frame (with several layers keyed on different
frames, the frames in between can shift slightly — turning around a new pivot takes a slightly different path).

## Tracking (stage 4)

### Which pose nodes work

| Pose node | Connect to | Notes |
|---|---|---|
| **DWPose** (comfyui_controlnet_aux) | `pose_keypoints` | Turn on *detect_face*. The usual choice. |
| **OpenPose** (comfyui_controlnet_aux) | `pose_keypoints` | Turn on face detection; without it only nose / eyes / ears are used (nodding is weaker). |
| **SDPose** (ComfyUI built-in) | `pose_keypoints` | |
| **ViTPose** via a DWPose-style node (e.g. SCAIL's) | `pose_keypoints` | |
| **ViTPose** from Wan Animate's *Pose and Face Detection* | `pose_data` | The node reads the **original** detections, not the retargeted ones (those are reshaped to another body and would make the head drift). It keeps only the **biggest person** on each frame, so when someone bigger passes in front it hands over *their* head — Look check / a mask (below) take care of that. |
| **Best of all** (default, recommended) | optional | Track tab → *Face from: best of all*, then Run. The node looks at every frame several ways — MediaPipe on the whole frame, zoomed in on the head, mirrored, turned ±25°, wider — plus your pose input's face if one is connected, and keeps the points that fit a real head and look like your person (eye lashes, lips compared with her clean frames). Hands over the face are marked so those points count less. Bowed heads, profiles and fast turns are found far more often (Shot_007: 41 → 71 tracked frames). Needs `pip install mediapipe`; without it the pose input is used alone. The result is cached, so only the first Run takes longer. |
| | | **Gaps:** where no face is found (a hand over it, blur, a fast turn), best of all follows her skin into the gap from the good frame before it and the one after it (up to 30 frames; 8 at the clip's start or end) and blends the two. These frames show **orange** on the timeline and in the graph editor. Shot_007: 74 → 99 of 103 frames have a face. |
| **Built-in** (no pose node) | — | Track tab → *Face from: built-in (MediaPipe)*, then Run. The node finds faces itself. Needs `pip install mediapipe` in ComfyUI's Python; the small face model (~4 MB) downloads once into `ComfyUI/models/facerig3d/`. |

The node works out the layout by itself (OpenPose-18, COCO-17, BODY_25, COCO-WholeBody; 68 or 70 face
points; 0–1 or pixel coordinates; DWPose's padded canvas). If both inputs are connected, `pose_keypoints` is used.
Feed the pose node **the same frames** you connect to `images`.

### Map the face (once per model)

**Setup → Map face** (also in the Track tab, and the *Face map* step). The 3D view shows only your model, front-on,
with a panel listing 10 points: **1–4** the eye corners (outer / inner, the model's **right** eye is on **your
left**), **5** nose tip, **6–7** mouth corners, **8** bottom of the chin, **9–10** the ear holes (optional: turn the
model by dragging, then click the ear). Click each point on the model; a drag turns the view instead. **Find it for
me** shows the model's face to the built-in face finder (MediaPipe, `pip install mediapipe`) and places 1–8 for
you — check them, click a row to redo one. **Undo**, **Skip**, **Front view**, **Done** (needs at least 5 face
points), **Cancel** / Esc. The map is saved with the node *and* for the model file (`models/facerig3d/facemaps`),
so next time you load that model it's mapped already. **Auto line-up** then matches these points to her face
(turn from eyes, nose, mouth; the middle of the head from the ears; size from the eye spacing), and tracking uses
your model's real face proportions. Old "Fit to my model" points are converted.

### Mark her face on a frame

**Mark face** (Line up or Track tab) is Map face for the **video**: the same 10 points, clicked on her face on the
frame you're on, in the 2D view (the model is hidden while you mark, so you see her face). Use it where the pose
node got her face wrong, or missed it (blur, half hidden). Click only what you can see and **Skip** the rest —
3 points are enough (e.g. an eye, the nose tip, an ear), more is better. **Find it for me** runs the built-in face
finder on the frame (check its points are on HER face: on a half-hidden face it guesses the hidden ones);
**Use pose dots** starts from the pose node's dots so you only fix the wrong ones. Drag a point to move it; change
frame to mark another frame; **Done** keeps the points and tracks again. On marked frames your points *are* her face
(they replace the pose dots, and win over a ⊘ Hidden stretch): the frame is tracked (**purple** on the strip). With
a face map, your **model's own mapped points are fitted onto your marks** there, exactly (keeping the model's size),
and that pose is used like an anchor — the motion around bends to meet it. Marks are saved with the node. **Clear frame** removes them.

### How to track

1. **Setup**: set the **Lens** to match the video (it matters for depth), connect frames + pose, press **Run**.
2. Go to a frame where the face is clear. **Line up** the model over the face in the 2D view — or press
   **✦ Auto line-up** (Line up or Track tab): the model jumps onto her head (place, size, angle) from her face
   dots, or from her tracked head on a tracked frame. Nudge if needed. It finds the head on your model by itself
   (a bust or body is cut at the neck) and assumes the face looks along **+Z**; if your model faces another way,
   turn it once or use **Map face** (then it uses your marked points exactly). It keeps the model's current
   distance and sets the size to match (a video can't tell big-and-far from small-and-near).
3. **Track** tab → **⦿ Set anchor** (or **A**) → **▶ Track**. About half a second for a few hundred frames.
4. Look at the coloured strip under the timeline (also on the node card): **green** good · **yellow** so-so
   (e.g. only nose/eyes/ears found) · **red** check this · **grey** your person's face is hidden / not found
   (filled in smoothly from the frames either side — someone passing in front is never followed).
   **Check ▶ / ◀ Check** jump to the next / previous frame to check.
5. Fix a bad frame: line the face up there and press **⦿ Set anchor** again — the tracking now passes exactly
   through every anchor and bends smoothly between them. Small touch-ups: just move the face and press **K** —
   it goes into the **Fixes** layer; re-tracking keeps your fixes.

What Track makes: a **Tracking** layer (one pose per tracked frame, made by Track, can't be hand-edited) above
Base, and a **Fixes** layer above that for your touch-ups. Outside the tracked range the layers below play.

| Control | What it does |
|---|---|
| **⦿ Set anchor / ✕** | Use what you see on this frame as a lined-up frame (a fix key on this frame becomes part of it) / remove it. Anchor chips: click to go there. |
| **▶ Track · Frames … – … · All** | Track the whole clip or just a range. |
| **Turn smooth / Move smooth** | Live. Raise if the face shakes, lower if it lags on fast moves. Move smooth also calms depth. |
| **Depth smooth** (6) | Smooths how near / far the head is, i.e. its size, on its own (Move smooth is now just the place on screen). Raise it if the model swells and shrinks. |
| **Keep distance** (off) | Holds the head at her usual distance in the shot: only its place and turn follow the video. For shots where she doesn't really come closer or go further (not for zooms or reframes). |
| **Learn face** (on) | Learns this person's face shape from the video while the head turns. About 3× more accurate than the average face. For MediaPipe points (best of all / built-in) it is skipped: the tracker uses a face measured against MediaPipe instead (the status says *MediaPipe-calibrated face*). MediaPipe draws bowed and turned faces as if they faced the camera a bit more than they do; the tracker now corrects that drift, measured on renders of our own heads at known angles. On a test shot with bows to 65° the error dropped from 11.3° to 7.3° on average (19° → 11.6° on the big bows and turns). |
| **Map face** | See *Map the face* below. **✕** forgets the map. |
| **Pick person** | Then click someone in the 2D view: follow them from this frame on (several people in shot). By default the person under your lined-up face is followed. |
| **Fit check** | Rings where the tracked face points land on your model, lines to the detected points (green = close). |
| **Face from** | *best of all* (default), *pose input* (DWPose / OpenPose / SDPose / ViTPose) or *built-in (MediaPipe)* — changing it needs a Run. Workflows saved before Stage T2.1 with *pose input* open as *best of all* (it uses the pose input too); pick *pose input* again to keep the old behaviour. |
| **Look check** (on) | When a head is picked up anew (after being hidden, or a different head), it must look like your person — the colours of hair, skin, hat around the head, compared with how they looked on the frames you confirmed. Following the same head frame to frame, the look may change (blur, an arm nearby). |
| **⊘ Hidden** | Click on the first frame where your person's head is hidden, then on the last one: no head is used there (chips list the ranges; click a chip to un-mark it). |

### When someone gets in the way

The tracker never follows a head that was on screen *at the same time* as your lined-up person, judges every
head (where, how big, how far, which way it faces, how face-like, how it looks) and may answer **hidden**
instead of following someone else. Hidden frames are grey: the model carries on your person's last movement
and eases out (between two tracked stretches, a smooth curve that keeps the speed going in and out).

- **⇄ Move with** (when the face is hidden behind / leaning on someone else's head, e.g. an embrace): go to a grey
  frame, click **⇄ Move with**, click that other head in the 2D view. Over that hidden stretch your person's head
  moves with that head (fully), turns with it (**Turn with**, 50% by default — turns read from the back of a head
  are rough; 100% = they turn as one) and swings around it. If your person shows again after the stretch, it
  meets the real track exactly (her own blend + his wiggles). Those frames are **blue** on the timeline and the
  head she moves with is drawn with **blue dots** — check they stay on the right head. Chips list the stretches
  (click to remove). Only frames where that head was really found turn blue; the message says how many
  (e.g. *found on 24 of 31 frames*). If it can't find that head anywhere in the stretch (e.g. its dots are missing
  when seen from behind) nothing is added and it says so — use a few anchors there instead.
- **Anchors on hidden frames are your guesses.** Line the face up by eye on a hidden frame and press ⦿ Set anchor:
  the model is exactly there, the hidden stretch around it leads into it (a ⇄ Move with stretch bends through it),
  and the tracked frames don't change. This is the way to correct the estimate: nudge, then ⦿.
- **Subject mask** (`subject_mask` input): a mask of your person on every frame, e.g. ComfyUI's built-in
  **SAM 3** video segmentation with a prompt like *"woman's face"*, *"woman's head"* or *"woman with curly hair"*.
  A head clearly off the mask is never followed. A **face or head** mask also keeps the head's **place on screen**
  while the face points are missing but the mask still shows (smoothed; the distance from the camera never comes
  from the mask — a mask's size changes when the head turns). A whole-person mask is recognised and only used to filter.
  **Masks break sometimes** (a hole, half missing, gone for a frame or two): those frames are found by comparing
  with the neighbouring frames, marked with small **orange** ticks on the timeline, drawn orange in the 2D view,
  and ignored by tracking. **Mask** (Line up tab) shows / hides the mask overlay.

Changing the lens, the model or the pose data marks the tracking **out of date** — press ▶ Track again.

## Outputs

- `model_path` — full path of the model file
- `images` — the video frames: the connected input passed through, or the uploaded video decoded at full size
  (only when something is connected to this output — long full-HD videos use a lot of memory; use VHS's
  frame limits for those)
- `fps` — the timeline's frames per second (the uploaded video's own fps)
- `rig_state` — JSON with the current pose (`rig.position`, `rig.offset`, `rig.rotation_deg` (YXZ),
  `rig.quaternion`, `rig.scale`, `rig.pivot`), the `layers` (with their keys), and `animation.frames`: one
  row per frame `[px, py, pz, qx, qy, qz, qw, scale]` of the **final** pose (all layers combined, tracking
  included), and `tracking` (anchors and settings), and `expressions` (see the Face tab: the 52 standard values and
  the full 113 per frame), and `render` (the Render tab's settings).
- Stage R outputs: see **Render tab** above.

## Fixed

- 4.8: marked frames are exact (your model's own points onto your marks, used like anchors); Auto line-up fine-tunes
  the same way onto her face dots / marks; Map face warns about a point that looks out of place.
- 4.7: **Mark face** on video frames (same 10 points; Find it for me / Use pose dots; tracked, purple on the strip).
- 4.6: **Map face** replaces "Fit to my model" (10 points incl. ears, clicked in the 3D view, Find it for me,
  saved per model); Auto line-up no longer drifts in depth when pressed again.
- 4.5: pose points just past the frame edge (1.02, -0.01) no longer make a whole frame read as pixels (that
  lost the face on those frames); ⇄ Move with says honestly how many frames it found the other head on, and
  adds nothing if none; hidden (hatched) frames keep their colour visible; **✦ Auto line-up**.
- 4.4: ⇄ Move with for hidden stretches; jumpy detections of the other head are calmed (outliers out, held where lost).
- 4.3: a subject mask that breaks for a few frames no longer pushes the model back and forth or throws good frames
  away (broken frames are ignored; a head is only rejected when it's clearly off a healthy mask; the mask gives
  place on screen only, never distance).
- 4.2: with ViTPose (one person per frame) the head no longer turns towards someone passing in front: Look check
  (on by default), the optional subject mask and ⊘ Hidden. Anchors on hidden frames no longer bend the tracked
  frames. Hidden stretches keep the motion going instead of stopping dead.
- 4.1: tracking no longer jumps to someone else's head when they pass in front or hide your person's face.
  It decides who your person is over the whole clip (position, size, distance, which way the head faces,
  how face-like the points are), never follows anyone who was on screen *at the same time* as your
  lined-up person, and marks frames where your person is hidden grey (the model keeps their last movement).
- 4: older saved workflows keep working (the new `pose_data` input was added at the end).
- 3: older saved workflows keep working (new inputs/outputs were added at the end).
- 2.3: older saved workflows keep working (new inputs were added at the end).
- 2.2: the 2D-view outline was misplaced when the ComfyUI canvas was zoomed.
- 2.1: the 3D view didn't move at all in some ComfyUI setups. 3D navigation is now our own code that
  only listens on the 3D view itself (the same way as the 2D view), instead of three.js OrbitControls.
- 2.1: a handle drag could stop halfway when the browser started a text-selection drag.
- 2.0: the 3D view no longer keeps turning when you just move the mouse after a click.

## Troubleshooting

- **Outputs come out as small black 64 × 64 pictures (versions before H3.2):** ComfyUI had reused an earlier run made before
  those outputs were connected. Fixed in H3.2: the node now saves which outputs are connected, so connecting one re-renders.

- **Out of memory on Run (Render):** connect fewer picture outputs, choose One clip, or a smaller size.
- **'open the node's editor once' (FBX):** open the editor with the FBX model so it saves its render copy, then Queue.

- **Old-looking node / no handles:** hard-refresh the browser (Ctrl+F5).
- **Keys do nothing:** click inside the viewer first so it has keyboard focus.
- **Face is off-screen in the 3D view:** click **Frame model**.
- **Model is black:** its textures weren't uploaded with it (upload them together).
- **Track is greyed out:** no pose data yet — connect a pose node and press Run.
- **Tracking follows the wrong person:** Track tab → Pick person → click the right one. With ViTPose, keep
  **Look check** on, or connect a SAM 3 mask of your person to `subject_mask`.
- **Built-in face tracker says MediaPipe is missing:** `pip install mediapipe` in ComfyUI's Python and restart.
- **The face drifts in depth / looks too small later:** check the Lens; raise Move smooth.
- Errors appear in the node's status bar and the browser console (F12).

## Credits

- Three.js (MIT) — bundled in `web/lib/` (incl. its GLTFExporter, used for the FBX render copy).
- Wan's default negative prompt is from the Wan 2.1 repository (Apache 2.0).
- The average 3D face used by tracking (68 points) is our own, measured on this node's Woman and Man heads (MPFB2 CC0
  data); each clip then fits it to its own face points (learned from head turns, or calibrated when the head is still).

## Licence

ComfyUI-3DFaceRig is free software under the **GNU General Public License v3 or later** (see `COPYRIGHT.md` and
`LICENSE`), the same family of licence as ComfyUI. Parts made by others keep their own, GPL-compatible licences: see
`THIRD_PARTY_NOTICES.md`. For a commercial licence outside the GPL, contact the copyright holder.


## Several shots in one node, and starting over

Each video you upload keeps its own work: line-up, track, anchors, keys, graph edits, expression fixes, face points
and mask. Pick another video and it opens clean (status: *new shot, press Run*) — or as you left it, if you worked on
it before. The model, its face map and your settings stay. The node remembers the last 8 videos, saved with the
workflow.

**Reset shot ▾** (top bar, next to Undo): *Reset this shot* clears its track, anchors, keys, graph edits, expression
fixes and marks (face points and mask stay, so no new Run); *Reset everything* also resets the line-up, face map and
all settings, like a new node. Ctrl+Z undoes either.

## Graph editor (Animate tab)

**Animate → Graph editor** opens a panel at the right side of the screen (drag its title to move it, the bottom-left
corner to resize). It shows the tracked head as six curves: **Turn, Bow, Tilt** (degrees) and **Left / right, Up / down,
Forward / back**. Dots are what the tracker measured, coloured like the timeline (green found, yellow unsure, orange
bridged, grey guessed); the line is what the head does now. The 3D view and the video overlay update as you edit.

| Do | How |
|---|---|
| Select frames | Drag on an empty part of the graph (double-click clears it). Tools work on the selection, or on all frames. |
| Go to a frame | Click the graph. |
| Zoom / pan | Mouse wheel zooms round the mouse; Alt-drag or right-drag pans; *Fit* shows the whole clip again. |
| Smooth | Smooths the selection; *Strength* = how much. The ends ease in, so there's no step. |
| Remove spikes | Puts single-frame jumps back in line; higher *Strength* catches smaller ones. |
| Hold still | Keeps the head still over the selection (its average), easing in and out. |
| Back to tracked | Removes your edits on the selection (or everywhere). |
| Sculpt | Drag the line itself: neighbouring frames follow (wider with higher *Strength*). |
| All 6 | The tools act on all six curves at once. |

Edits are kept as changes on top of the track, so ▶ Track again or the smoothing sliders keep them. They're saved with
the workflow, and Undo / Redo work. Keyframe mode and expression curves (jaw, blink, brows) come later.

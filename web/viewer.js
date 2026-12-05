// FaceRig3D viewer: one WebGL canvas drawing two views of the same scene.
//   3D view  - free orbit camera with a move/rotate/scale gizmo
//   2D view  - the fixed "render camera" = what the output frame will look like;
//              you can also drag the face directly here.
//
// Scene graph for the face:
//   rig (position = pivot in world, rotation YXZ, uniform scale)
//     └ offset (position = -pivot, in model space)
//         └ model (centred on its bounding box)
// so the face always turns and scales around the pivot.

import {
  THREE,
  TransformControls,
  GLTFLoader,
  FBXLoader,
  OBJLoader,
  MTLLoader,
} from "./lib/facerig_three.js";
import { Nav3D, GIZMO_SIZE, GIZMO_MARGIN } from "./nav3d.js";
import { BoxHandles2D } from "./box2d.js";
import { LayerStack, poseFrom } from "./layers.js";
import { LayerPanel } from "./layerpanel.js";
import { Timeline } from "./timeline.js";
import { FrameSource, VideoLayer } from "./video.js";
import { TrackController } from "./trackpanel.js";
import { GraphEditor } from "./grapheditor.js";
import { MaskSet } from "./mask.js";
import { QUALITY_COLORS } from "./tracker.js";
import { ExpressionController } from "./faceexpr.js";
import { RenderPanel, modelBodyNode, modelBodyOn } from "./render.js";
import { NodeCard, CARD_CSS } from "./card.js";

const LAYER_3D_ONLY = 1; // grid + render-camera drawing: 3D view only
const ACCEPT = ".glb,.gltf,.fbx,.obj,.mtl,.bin,.png,.jpg,.jpeg,.webp,.bmp,.tga,.tif,.tiff";
const LAYOUTS = ["split", "3d", "2d"];
const TOOLS = { move: "translate", rotate: "rotate", scale: "scale", pivot: "translate" };
const DEG = THREE.MathUtils.RAD2DEG;
const RAD = THREE.MathUtils.DEG2RAD;
const SHOTS_KEPT = 8; // videos whose work the node remembers
const UNDO_LIMIT = 60;
const HANDLES_2D = ["box", "3d", "off"];
const LENSES = [14, 18, 24, 28, 35, 50, 70, 85, 105, 135, 200]; // mm, full-frame equivalent (long side = 36 mm)
const VIDEO_ACCEPT = ".mp4,.mov,.webm,.mkv,.avi,.m4v,.gif";
const TABS = [["setup", "Setup"], ["line", "Line up"], ["track", "Track"], ["anim", "Animate"], ["face", "Face"], ["render", "Render"]];
const ICONS = {
  move: "M8 1.5v13M1.5 8h13M8 1.5 6 3.5M8 1.5l2 2M8 14.5l-2-2M8 14.5l2-2M1.5 8l2-2M1.5 8l2 2M14.5 8l-2-2M14.5 8l-2 2",
  rotate: "M13 8a5 5 0 1 1-1.6-3.7M13.2 1.8v3h-3",
  scale: "M2.5 13.5 13.5 2.5M13.5 2.5h-4M13.5 2.5v4M2.5 13.5h4M2.5 13.5v-4",
  pivot: "M8 1v3.5M8 11.5V15M1 8h3.5M11.5 8H15M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5",
};
const svgIcon = (d) => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const SHORTCUTS = [
  ["Tools", [["G / R / S / P", "Move / Rotate / Scale / Pivot"], ["X / Y / Z", "Lock to one axis (again to unlock)"], ["Esc", "Cancel a drag · close panels · close the editor"]]],
  ["Keys", [["K or I", "Set key (selected layer)"], ["Shift+K", "Delete key"], ["Ctrl+C / Ctrl+V", "Copy / paste a pose"], ["Ctrl+Z / Ctrl+Y", "Undo / redo"]]],
  ["Track", [["A", "Set a tracking anchor on this frame"], ["Shift+A", "Remove the anchor on this frame"], ["Esc", "Stop picking a person / fit points / marking hidden frames / Move with"]]],
  ["Time", [["Space", "Play / pause"], ["← / →", "Previous / next frame (Shift = 10)"], ["↑ / ↓", "Next / previous key"], ["Home / End", "First / last frame"]]],
  ["Views", [["Left-drag", "3D: orbit · 2D: move the face"], ["Right / middle / Shift-drag", "3D: pan"], ["Wheel", "3D: zoom · 2D: scale the face"], ["N", "Exact numbers panel"], ["?", "This sheet"]]],
];
const HELP_2D = {
  box: "Drag: move · Corners: scale · Top knob: tilt · Side arrows: turn · Bottom arrow: nod · Orange dot: pivot · Wheel: zoom view · Right-drag: pan · Alt+wheel: face size",
  "3d": "Drag handles to edit (tool from the toolbar) · Drag elsewhere: move · Wheel: zoom view · Right-drag: pan · Alt+wheel: face size",
  off: "Drag: move · Shift+drag: turn/nod · Alt+drag: tilt · Wheel: zoom view · Right-drag: pan · Alt+wheel: face size",
};
const ZOOM_MAX = 8;
const ACTION_HOLD = new Set(["view.peek", "view.see", "view.wipe", "help", "panel.numbers", "loop", "speed", "view.layout"]);

injectStyles();

import { keymap, MOUSE } from "./keymap.js";
import { UX } from "./ux.js";

export class FaceRigViewer {
  /**
   * @param {object} opts
   * @param {(route:string)=>string} opts.apiURL   builds a server URL
   * @param {(names:string[], select?:string)=>void} opts.onModelsChanged  update the dropdown
   * @param {()=>void} opts.onStateChanged  something worth saving changed
   */
  constructor(opts) {
    this.opts = opts;
    this.modelName = null;
    this.modelRoot = null;
    this.modelRadius = 1;
    this.layout = "split";
    this.outSize = [1280, 720]; // output frame size (2D view)
    this.pendingState = null;
    this.loadToken = 0;
    this.disposed = false;
    this.renderQueued = false;

    this.tool = "move";
    this.space = "world";
    this.axisLock = null; // "X" | "Y" | "Z" | null
    this.pivot = new THREE.Vector3(); // pivot in model space (0 = model centre)
    this.undoStack = [];
    this.redoStack = [];
    this.gizmoStart = null; // snapshot when a gizmo drag starts (for Esc + undo)
    this.drag2d = null;
    this.lastWheelUndo = 0;
    this.cssScale = 1;
    this.frameRect = null;
    this.zoom2d = { z: 1, px: 0, py: 0 }; // 2D view zoom (only how you look at it; the output frame is unchanged)
    this.wipe = { on: false, x: 0.5 }; // before / after line in the 2D view: video on the left, face on the right
    this.peek = false; // hold Q: hide the face for a moment
    this.seeThrough = 50; // the face's see-through value for the eye button / T
    this.speed = 1; // playback speed (1 or 0.5)
    this.loopRange = null; // [first, last] frames to loop, or null = the whole clip
    this.tabLayouts = {}; // 3D | 2D / 3D / 2D, remembered per tab
    this.handles2d = "box";

    // animation
    this.layers = new LayerStack(); // animation layers; Base = layer 0
    this.frame = 0;
    this.frameCount = 120;
    this.fps = 24;
    this.autoKey = false;
    this.loop = true;
    this.ghost = false;
    this.clipboard = null;
    this.playing = false;

    // video (stage 3)
    this.video = { upload: null, inputFrames: null, pose: null, mask: null, maskShow: true, dim: 0, faceOpacity: 100, lens: 35, dots: true, video3d: true };
    this.maskSet = null;
    this.inputLinked = false;
    this.lastVideoInfo = null;

    this.buildDom();
    this.buildScene();
    this.tracker.init();
    this.frames = new FrameSource(this.opts.apiURL, (why, i) => this.onFramesChanged(why, i));
    this.videoLayer = new VideoLayer(this);
    this.pane2d.append(this.videoLayer.dots);
    this.box2d = new BoxHandles2D(this, this.pane2d);
    this.pane2d.append(this.h2dSeg); // keep the toggle on top of the box layer
    this.setHandles2D("box", false);
    this.setLayout("split", false);
    this.setTool("move", false);
    this.updateToolsEnabled();
    this.syncVideoControls();
    this.dotsBtn.disabled = true;
    this.refreshVideoList();

    // the editor lives off-screen until opened; the node shows a small card
    this.editorOpen = false;
    this.holder = document.createElement("div");
    this.holder.className = "fr3d-holder";
    this.holder.append(this.root);
    document.body.append(this.holder);
    this.buildCard();
    this.applyScreens();
    this.applyLayoutStyles();
    this.ux = new UX(this);
    this.setTab("setup", false);
    this.onWindowKey = (e) => this.routeWindowKey(e);
    window.addEventListener("keydown", this.onWindowKey, true);
    this.onWindowKeyUp = (e) => { if (this.peek) this.onKeyUp(e); };
    window.addEventListener("keyup", this.onWindowKeyUp, true);
    this.onWindowBlur = () => this.setPeek(false);
    window.addEventListener("blur", this.onWindowBlur);

    this.resizeObserver = new ResizeObserver(() => this.onResize());
    this.resizeObserver.observe(this.stage);
  }

  // ---------------------------------------------------------------- DOM ----
  buildDom() {
    const el = (tag, cls, text) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text) e.textContent = text;
      return e;
    };
    const btn = (label, title, onclick) => {
      const b = el("button", "fr3d-btn", label);
      b.type = "button";
      if (title) b.title = title;
      b.onclick = onclick;
      return b;
    };

    this.root = el("div", "facerig3d");
    this.root.tabIndex = 0; // so it can take keyboard shortcuts

    // --- row 1: file + layout -------------------------------------------
    const bar = el("div", "fr3d-bar");
    this.uploadBtn = btn("Upload model", "Upload .glb / .gltf / .fbx / .obj (select its textures, .mtl or .bin at the same time)", () => this.fileInput.click());
    this.fileInput = el("input");
    this.fileInput.type = "file";
    this.fileInput.multiple = true;
    this.fileInput.accept = ACCEPT;
    this.fileInput.style.display = "none";
    this.fileInput.onchange = () => {
      if (this.fileInput.files.length) this.upload([...this.fileInput.files]);
      this.fileInput.value = "";
    };
    const seg = el("div", "fr3d-seg");
    this.layoutBtns = {};
    for (const [key, label] of [["split", "3D | 2D"], ["3d", "3D"], ["2d", "2D"]]) {
      const b = btn(label, "", () => this.setLayout(key));
      seg.append(b);
      this.layoutBtns[key] = b;
    }
    const fitBtn = btn("Frame model", "Point the 3D view at the whole model again", () => {
      this.fit3DCamera();
      this.opts.onStateChanged?.();
    });
    this.status = el("span", "fr3d-status", "");
    this.mapFaceBtn = btn("Map face", "Mark the eyes, nose, mouth, chin (and ears) on your model once, so Auto line-up and tracking know where its face is", () => (this.tracker?.mode === "map" ? this.tracker.setMode(null) : this.tracker?.openMap()));
    bar.append(this.uploadBtn, seg, fitBtn, this.status, this.fileInput);

    // --- row 2: transform tools -----------------------------------------
    const tools = el("div", "fr3d-bar fr3d-tools");
    const toolSeg = el("div", "fr3d-seg");
    this.toolBtns = {};
    for (const [key, title] of [
      ["move", "Move the face (G)"],
      ["rotate", "Rotate the face around its pivot (R)"],
      ["scale", "Make the face bigger or smaller (S)"],
      ["pivot", "Move the point the face turns around (P)"],
    ]) {
      const b = btn("", title, () => this.setTool(key));
      b.innerHTML = svgIcon(ICONS[key]);
      b.setAttribute("aria-label", title);
      toolSeg.append(b);
      this.toolBtns[key] = b;
    }
    this.axisBtns = {};
    const axisSeg = el("div", "fr3d-seg");
    for (const a of ["X", "Y", "Z"]) {
      const b = btn(a, `Lock to the ${a} axis (key ${a}). Click again to unlock.`, () => this.toggleAxis(a));
      b.classList.add(`fr3d-axis-${a}`);
      axisSeg.append(b);
      this.axisBtns[a] = b;
    }
    this.spaceBtn = btn("Global", "Handles follow the world (Global) or the face's own direction (Local)", () => this.toggleSpace());
    this.undoBtn = btn("↶ Undo", "Undo (Ctrl+Z)", () => this.undo());
    this.redoBtn = btn("Redo ↷", "Redo (Ctrl+Y / Ctrl+Shift+Z)", () => this.redo());
    this.centerPivotBtn = btn("Center pivot", "Put the pivot back in the middle of the model (the face doesn't move)", () => {
      this.pushUndo();
      this.setPivotModelSpace(new THREE.Vector3());
      this.onRigChanged();
    });
    this.resetBtn = btn("Reset", "Back to no move, no rotation, scale 1", () => {
      this.pushUndo();
      this.resetRig(false);
      this.afterEdit();
    });
    tools.append(toolSeg, axisSeg, this.spaceBtn, this.undoBtn, this.redoBtn, this.centerPivotBtn, this.resetBtn);

    // --- row 3: exact numbers -------------------------------------------
    const nums = el("div", "fr3d-bar fr3d-nums");
    this.numsRow = nums;
    this.numInputs = {};
    const group = (label, keys, title) => {
      const g = el("div", "fr3d-numgroup");
      g.title = title;
      g.append(el("span", "fr3d-numlabel", label));
      for (const [key, axis] of keys) {
        const wrap = el("label", `fr3d-num fr3d-axis-${axis}`);
        wrap.append(el("span", "", axis));
        const input = el("input");
        input.type = "number";
        input.step = "any";
        input.addEventListener("change", () => this.applyNumbers());
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { input.blur(); }
        });
        wrap.append(input);
        g.append(wrap);
        this.numInputs[key] = input;
      }
      return g;
    };
    nums.append(
      group("Move", [["px", "X"], ["py", "Y"], ["pz", "Z"]], "How far the face has moved from where it started"),
      group("Rotate °", [["rx", "X"], ["ry", "Y"], ["rz", "Z"]], "X = nod (up/down) · Y = turn (left/right) · Z = tilt (ear to shoulder)"),
      group("Scale", [["s", "×"]], "1 = original size"),
    );

    // --- stage -----------------------------------------------------------
    this.stage = el("div", "fr3d-stage");
    this.canvas = el("canvas", "fr3d-canvas");
    this.pane3d = el("div", "fr3d-pane");
    this.pane2d = el("div", "fr3d-pane fr3d-pane2d");
    this.label3d = el("div", "fr3d-label", "3D view");
    this.label2d = el("div", "fr3d-label", "2D view");
    this.help3d = el("div", "fr3d-help", "Drag: orbit · Wheel: zoom · ? shortcuts");
    this.help2d = el("div", "fr3d-help", "");
    this.frameBox = el("div", "fr3d-framebox");
    this.empty = el("div", "fr3d-empty", "Drop a .glb, .gltf, .fbx or .obj here, or click Upload model");
    this.pane3d.append(this.label3d, this.help3d);
    // exact area of the output frame: the 2D view's 3D-style handles live here
    this.frameHit = el("div", "fr3d-framehit");
    this.h2dSeg = el("div", "fr3d-seg fr3d-h2dseg");
    this.h2dBtns = {};
    for (const [key, label, title] of [
      ["box", "Box", "Photoshop-style box handles"],
      ["3d", "3D", "The same move/rotate/scale handles as the 3D view"],
      ["off", "Off", "No handles: clean preview (mouse editing still works)"],
    ]) {
      const b = btn(`${label}`, `2D view handles: ${title}`, () => this.setHandles2D(key));
      this.h2dSeg.append(b);
      this.h2dBtns[key] = b;
    }
    this.zoomBadge = el("div", "fr3d-zoombadge");
    const zb = (t, title, fn) => { const b = btn(t, title, fn); b.classList.add("fr3d-zbtn"); return b; };
    this.zoomOut = zb("−", "Zoom out (wheel)", () => this.zoom2DBy(1 / 1.25));
    this.zoomVal = el("span", "fr3d-zval", "100%");
    this.zoomIn = zb("+", "Zoom in (wheel over the spot you want)", () => this.zoom2DBy(1.25));
    this.zoomFit = zb("⤢ Fit view", "Show the whole frame again (F)", () => this.fit2DView());
    this.zoomBadge.append(this.zoomOut, this.zoomVal, this.zoomIn, this.zoomFit);
    this.pane2d.append(this.frameHit, this.label2d, this.help2d, this.zoomBadge);
    this.stage.append(this.canvas, this.frameBox, this.pane3d, this.pane2d, this.empty);
    // --- row 4: video ---------------------------------------------------
    const vbar = el("div", "fr3d-bar fr3d-vbar");
    vbar.append(el("span", "fr3d-numlabel", "Video"));
    this.videoSelect = el("select", "fr3d-select");
    this.videoSelect.title = "Videos you uploaded (ComfyUI/input/facerig_videos)";
    this.videoSelect.addEventListener("change", () => this.chooseUpload(this.videoSelect.value || null));
    this.videoUploadBtn = btn("Upload video", "Upload a video (.mp4 .mov .webm .mkv .avi .gif). A video connected to the 'images' input wins over this.", () => this.videoFileInput.click());
    this.videoFileInput = el("input");
    this.videoFileInput.type = "file";
    this.videoFileInput.accept = VIDEO_ACCEPT;
    this.videoFileInput.style.display = "none";
    this.videoFileInput.onchange = () => {
      const f = this.videoFileInput.files[0];
      this.videoFileInput.value = "";
      if (f) this.uploadVideo(f);
    };
    this.videoStatus = el("span", "fr3d-status fr3d-vstatus", "No video");
    const slider = (label, title, key, min, max) => {
      const wrap = el("label", "fr3d-slider");
      wrap.title = title;
      wrap.append(el("span", "fr3d-numlabel", label));
      const r = el("input");
      r.type = "range";
      r.min = String(min);
      r.max = String(max);
      r.step = "1";
      const val = el("span", "fr3d-sliderval");
      r.addEventListener("input", () => {
        this.video[key] = Number(r.value);
        val.textContent = `${r.value}%`;
        this.requestRender();
      });
      r.addEventListener("change", () => this.opts.onStateChanged?.());
      wrap.append(r, val);
      return { wrap, r, val };
    };
    this.dimCtl = slider("Dim", "Darken the video so the 3D face stands out", "dim", 0, 90);
    this.faceCtl = slider("Face", "Face opacity: lower it to see the video through the 3D face", "faceOpacity", 0, 100);
    this.lensSelect = el("select", "fr3d-select");
    this.lensSelect.title = "Lens of the render camera (full-frame mm). Match it to how the video was shot; set it before keying.";
    for (const mm of LENSES) {
      const o = el("option", "", `${mm} mm`);
      o.value = String(mm);
      this.lensSelect.append(o);
    }
    this.lensSelect.addEventListener("change", () => this.setLens(Number(this.lensSelect.value)));
    const lensWrap = el("label", "fr3d-slider");
    lensWrap.append(el("span", "fr3d-numlabel", "Lens"), this.lensSelect);
    this.dotsBtn = btn("Dots", "Show / hide the pose dots over the video", () => this.toggleVideoOption("dots"));
    this.maskBtn = btn("Mask", "Show / hide the subject mask (connect a mask of your person to the node's subject_mask input and Run). Orange = a frame where the mask looks broken; tracking ignores it there.", () => this.toggleVideoOption("maskShow"));
    this.maskBtn.disabled = true;
    this.video3dBtn = btn("Video in 3D", "Show the video as a screen behind the face in the 3D view", () => this.toggleVideoOption("video3d"));
    vbar.append(this.videoSelect, this.videoUploadBtn, this.videoStatus, this.dimCtl.wrap, this.faceCtl.wrap, lensWrap, this.dotsBtn, this.video3dBtn, this.videoFileInput);
    this.vbar = vbar;

    this.timeline = new Timeline({
      onFrame: (f) => this.setFrame(f),
      onJumpKey: (dir) => this.jumpKey(dir),
      onPlay: () => this.togglePlay(),
      onSetKey: () => this.setKey(),
      onDeleteKey: (f) => this.deleteKey(f ?? this.frame),
      onToggle: (name) => this.toggleTimelineOption(name),
      onMoveKey: (a, b) => this.moveKey(a, b),
      onInterp: (f, mode) => this.setInterp(f, mode),
      onCopy: (f) => this.copyPose(f),
      onPaste: (f) => this.pastePose(f),
      onViewChanged: () => this.opts.onStateChanged?.(),
      onLoopRange: (r) => this.setLoopRange(r),
      onSpeed: () => this.setSpeed(this.speed === 1 ? 0.5 : 1),
      onScrubEnd: () => this.opts.onStateChanged?.(),
    });
    this.layerPanel = new LayerPanel({
      onSelect: (i) => this.selectLayer(i),
      onToggle: (i, prop) => this.toggleLayer(i, prop),
      onMode: (i) => this.toggleLayerMode(i),
      onWeightStart: (i) => this.layerWeightStart(i),
      onWeight: (i, v, final) => this.layerWeight(i, v, final),
      onWeightKey: (i) => this.layerWeightKey(i),
      onWeightKeyDelete: (i) => this.layerWeightKeyDelete(i),
      onRename: (i, name) => this.renameLayer(i, name),
      onAdd: () => this.addLayer(),
      onDuplicate: () => this.duplicateLayer(),
      onDelete: () => this.deleteLayer(),
      onMove: (dir) => this.moveLayer(dir),
      onMerge: () => this.mergeLayer(),
    });
    const tlWrap = el("div", "fr3d-tlwrap");
    tlWrap.append(this.layerPanel.root, this.timeline.root);

    // ---------------- layout (stage 3.2): tabs, one context row, steps ----
    // top row: workflow tabs · status · undo/redo · N · ? · close
    const top = el("div", "fr3d-bar fr3d-top");
    const tabs = el("div", "fr3d-tabs");
    this.tabBtns = {};
    for (const [key, label] of TABS) {
      const b = btn(label, `${label} tab`, () => this.setTab(key));
      b.classList.add("fr3d-tab");
      tabs.append(b);
      this.tabBtns[key] = b;
    }
    this.nBtn = btn("N", "Exact numbers and output-frame settings (N)", () => this.toggleNPanel());
    this.helpBtn = btn("?", "Keyboard shortcuts (?)", () => this.toggleHelp());
    this.closeBtn = btn("✕ Close", "Close the editor (Esc)", () => this.closeEditor());
    this.closeBtn.classList.add("fr3d-close");
    this.resetMenuBtn = btn("Reset shot ▾", "Start this shot over, or everything (Ctrl+Z undoes either)", () => this.toggleResetMenu());
    top.append(tabs, this.status, this.undoBtn, this.redoBtn, this.resetMenuBtn, this.nBtn, this.helpBtn, this.closeBtn);

    // context row: only the selected tab's controls are shown
    const ctx = el("div", "fr3d-bar fr3d-ctx");
    this.sections = [];
    const section = (key, ...children) => {
      const sec = el("div", "fr3d-sec");
      sec.dataset.tab = key;
      sec.append(...children);
      ctx.append(sec);
      this.sections.push(sec);
      return sec;
    };
    this.modelSelect = el("select", "fr3d-select");
    this.modelSelect.title = "3D model (ComfyUI/input/3d)";
    this.modelSelect.addEventListener("change", () => this.opts.onModelSelect?.(this.modelSelect.value));
    // video controls stay together in .fr3d-vbar: video list, upload, lens, status
    vbar.innerHTML = "";
    vbar.append(el("span", "fr3d-numlabel", "Video"), this.videoSelect, this.videoUploadBtn, lensWrap, this.videoStatus, this.videoFileInput);
    vbar.className = "fr3d-vbar fr3d-group";
    const modelGroup = el("div", "fr3d-group");
    modelGroup.append(el("span", "fr3d-numlabel", "Model"), this.modelSelect, this.uploadBtn, this.fileInput);
    const viewGroup = el("div", "fr3d-group");
    viewGroup.append(seg, fitBtn, this.mapFaceBtn);
    section("setup", modelGroup, vbar, viewGroup);
    this.autoLineBtn = document.createElement("button");
    this.autoLineBtn.className = "fr3d-btn";
    this.autoLineBtn.type = "button";
    this.autoLineBtn.textContent = "✦ Auto line-up";
    this.autoLineBtn.title = "Put the model on her head on this frame: place, size and angle, from her face dots. Then nudge if needed";
    this.autoLineBtn.onclick = () => this.tracker?.autoLineUp();
    this.markFaceBtn = document.createElement("button");
    this.markFaceBtn.className = "fr3d-btn";
    this.markFaceBtn.type = "button";
    this.markFaceBtn.textContent = "Mark face";
    this.markFaceBtn.title = "Mark her face on this frame (eyes, nose, mouth, chin, ears): where the pose node got it wrong or her face is half hidden";
    this.markFaceBtn.onclick = () => (this.tracker?.mode === "vmark" ? this.tracker.setMode(null) : this.tracker?.openMarks());
    section("line", this.autoLineBtn, this.markFaceBtn, this.dimCtl.wrap, this.faceCtl.wrap, this.dotsBtn, this.maskBtn, this.video3dBtn, this.spaceBtn, this.centerPivotBtn, this.resetBtn);
    this.tracker = new TrackController(this); // stage 4: the Track tab
    section("track", ...this.tracker.controls);
    this.interpBtns = {};
    const interpSeg = el("div", "fr3d-seg");
    for (const [mode, label] of [["smooth", "Smooth"], ["linear", "Linear"], ["hold", "Hold"]]) {
      const b = btn(label, `In-between mode of the key on this frame: ${label}`, () => this.setInterp(this.frame, mode));
      interpSeg.append(b);
      this.interpBtns[mode] = b;
    }
    section("anim",
      el("span", "fr3d-numlabel", "Key on this frame"), interpSeg,
      btn("Copy pose", "Copy the selected layer's pose on this frame (Ctrl+C)", () => this.copyPose()),
      btn("Paste pose", "Paste it here as a key (Ctrl+V)", () => this.pastePose()),
      (this.graphBtn = btn("Graph editor", "The tracked head as curves (turn, bow, tilt, position) in a panel at the side: smooth, remove spikes, hold still, or drag the curve. The 3D view updates as you edit.", () => this.graph.toggle())),
      el("span", "fr3d-hint", "Keys go into the selected layer"));
    this.graph = new GraphEditor(this);
    this.expr = new ExpressionController(this); // stages B1a + B1b: the Face tab (expressions from the video + your fixes)
    section("face", ...this.expr.controls);
    this.renderPanel = new RenderPanel(this); // stage R: the Render tab (pictures for the video models, prompt, exports)
    section("render", ...this.renderPanel.controls);

    // guided steps
    this.stepsBar = el("div", "fr3d-steps");

    // tool shelf inside the 3D view
    const shelf = el("div", "fr3d-shelf");
    toolSeg.className = "fr3d-shelfgroup";
    axisSeg.className = "fr3d-shelfgroup";
    shelf.append(toolSeg, axisSeg);
    this.pane3d.append(shelf);

    // N panel: exact numbers + output frame settings
    this.npanel = el("div", "fr3d-npanel");
    const nHead = el("div", "fr3d-nhead");
    nHead.append(el("span", "fr3d-ntitle", "Exact values"), btn("✕", "Close (N)", () => this.toggleNPanel(false)));
    nums.className = "fr3d-nums";
    const outTitle = el("div", "fr3d-nsub", "Output frame");
    this.outInputs = {};
    const outGrid = el("div", "fr3d-outgrid");
    for (const [name, label, step] of [["frame_width", "Width", 8], ["frame_height", "Height", 8], ["frame_count", "Frames", 1], ["fps", "FPS", 0.001]]) {
      const wrap = el("label", "fr3d-num");
      wrap.append(el("span", "", label));
      const input = el("input");
      input.type = "number";
      input.step = String(step);
      input.addEventListener("change", () => this.opts.onSetWidget?.(name, Number(input.value)));
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") input.blur(); });
      wrap.append(input);
      outGrid.append(wrap);
      this.outInputs[name] = input;
    }
    this.outNote = el("div", "fr3d-hint", "");
    this.npanel.append(nHead, el("div", "fr3d-nsub", "Transform (move · rotate ° · scale)"), nums, outTitle, outGrid, this.outNote);
    this.npanel.style.display = "none";

    // ? shortcut sheet
    this.helpSheet = el("div", "fr3d-helpsheet");
    const hs = el("div", "fr3d-helpinner");
    const hHead = el("div", "fr3d-nhead");
    hHead.append(el("span", "fr3d-ntitle", "Keyboard shortcuts"), btn("✕", "Close (Esc)", () => this.toggleHelp(false)));
    hs.append(hHead);
    for (const [title, rows] of SHORTCUTS) {
      hs.append(el("div", "fr3d-nsub", title));
      for (const [keys, what] of rows) {
        const r = el("div", "fr3d-hsrow");
        r.append(el("kbd", "", keys), el("span", "", what));
        hs.append(r);
      }
    }
    this.helpSheet.append(hs);
    this.helpSheet.style.display = "none";
    this.helpSheet.addEventListener("pointerdown", (e) => { if (e.target === this.helpSheet) this.toggleHelp(false); });

    this.stage.append(this.npanel, this.helpSheet);
    this.tlWrap = tlWrap;
    this.root.append(top, ctx, this.stepsBar, this.renderPanel.root, this.stage, tlWrap);

    // Keep mouse/keyboard inside the viewer: don't drag, select or zoom the graph.
    for (const type of ["pointerdown", "mousedown", "wheel", "contextmenu", "dblclick", "keydown", "keyup"]) {
      this.root.addEventListener(type, (e) => {
        e.stopPropagation();
        if (type === "contextmenu") e.preventDefault();
      });
    }
    this.root.addEventListener("keydown", (e) => this.onKeyDown(e));
    this.root.addEventListener("keyup", (e) => this.onKeyUp(e));
    // Track the mouse in the 3D view (registered before the gizmo, so the
    // position is already known when a gizmo drag starts).
    this.pointerStart = { x: 0, y: 0 };
    this.pointerNow = { x: 0, y: 0 };
    this.pane3d.addEventListener("pointerdown", (e) => {
      e.preventDefault(); // no text selection / native drag (it cancels handle drags)
      this.lastPointerId = e.pointerId;
      this.pointerStart = { x: e.clientX, y: e.clientY };
      this.pointerNow = { x: e.clientX, y: e.clientY };
    });
    this.pane3d.addEventListener("pointermove", (e) => { this.pointerNow = { x: e.clientX, y: e.clientY }; });
    this.pane3d.addEventListener("pointerenter", () => { this.lastPane = "3d"; });
    this.pane2d.addEventListener("pointerenter", () => { this.lastPane = "2d"; });
    this.frameHit.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this.lastPointerId = e.pointerId;
      this.pointerStart = { x: e.clientX, y: e.clientY };
      this.pointerNow = { x: e.clientX, y: e.clientY };
    });
    this.frameHit.addEventListener("pointermove", (e) => { this.pointerNow = { x: e.clientX, y: e.clientY }; });
    this.stage.addEventListener("pointerdown", () => {
      this.root.focus({ preventScroll: true });
      if (this.playing) this.stopPlay(); // editing pauses playback
    });
    this.root.addEventListener("dragstart", (e) => e.preventDefault());
    this.root.addEventListener("selectstart", (e) => { if (e.target?.tagName !== "INPUT") e.preventDefault(); });

    // Drag & drop upload.
    this.stage.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); this.stage.classList.add("fr3d-drop"); });
    this.stage.addEventListener("dragleave", () => this.stage.classList.remove("fr3d-drop"));
    this.stage.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.stage.classList.remove("fr3d-drop");
      const files = [...(e.dataTransfer?.files || [])];
      if (files.length) this.upload(files);
    });

    // 2D view: drag the face directly.
    this.pane2d.addEventListener("pointerdown", (e) => this.on2DPointerDown(e));
    this.pane2d.addEventListener("pointermove", (e) => this.on2DPointerMove(e));
    this.pane2d.addEventListener("pointerup", (e) => this.end2DDrag(e));
    this.pane2d.addEventListener("pointercancel", (e) => this.end2DDrag(e));
    this.pane2d.addEventListener("wheel", (e) => this.on2DWheel(e), { passive: false });

    // THE FIX for "the view turns when I just move the mouse":
    // ComfyUI can swallow the mouse-up event before it reaches the 3D controls,
    // so they think the button is still held. We listen on the window in the
    // capture phase (nothing can block that) and also end any drag the moment
    // a mouse moves with no button pressed.
    this.onWindowPointerUp = (e) => this.endStuckDrags(e);
    this.onWindowPointerMove = (e) => {
      if (e.pointerType === "mouse" && e.buttons === 0) this.endStuckDrags(e);
    };
    window.addEventListener("pointerup", this.onWindowPointerUp, true);
    window.addEventListener("pointercancel", this.onWindowPointerUp, true);
    window.addEventListener("pointermove", this.onWindowPointerMove, true);
    window.addEventListener("blur", this.onWindowPointerUp);
  }

  endStuckDrags(e) {
    const ev = e && "pointerId" in e ? e : { pointerId: this.lastPointerId ?? 1, button: 0, clientX: 0, clientY: 0, pointerType: "mouse", type: "blur" };
    if (this.controls?.dragging) this.controls.endDrag({ ...ev, type: "blur" });
    for (const g of this.gizmos || []) if (g.t.dragging) this.releaseTransform(ev, g);
    if (this.drag2d) this.end2DDrag(ev);
    if (this.box2d?.dragging) this.box2d.onUp({ ...ev, type: "blur" });
  }

  /** End a gizmo drag even if the real mouse-up never reached it. */
  releaseTransform(ev, g = this.gizmos.find((x) => x.t.dragging) || this.gizmos[0]) {
    const t = g.t;
    try { g.el.releasePointerCapture(ev.pointerId); } catch { /* not captured */ }
    g.el.removeEventListener("pointermove", t._onPointerMove);
    t.pointerUp({ x: 0, y: 0, button: 0 }); // fires mouseUp + dragging-changed
    this.controls.enabled = true;
  }

  // -------------------------------------------------------------- scene ----
  buildScene() {
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setScissorTest(true);
    this.renderer.autoClear = false; // we clear each area ourselves; overlays draw on top

    this.scene = new THREE.Scene();
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 1.8);
    key.position.set(1, 1.5, 2.5);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xffffff, 0.6);
    rim.position.set(-2, 1, -2);
    this.scene.add(rim);

    this.rig = new THREE.Group();
    this.rig.name = "FaceRig";
    this.rig.rotation.order = "YXZ"; // turn, then nod, then tilt
    this.offset = new THREE.Group();
    this.rig.add(this.offset);
    this.scene.add(this.rig);

    this.grid = new THREE.GridHelper(4, 20, 0x666666, 0x3a3a3a);
    this.grid.layers.set(LAYER_3D_ONLY);
    this.scene.add(this.grid);

    // pivot marker (3D view only)
    this.pivotMarker = new THREE.Mesh(
      new THREE.SphereGeometry(1, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xff9b3d, depthTest: false, transparent: true, opacity: 0.9 }),
    );
    this.pivotMarker.renderOrder = 999;
    this.scene.add(this.pivotMarker);

    // 3D view camera
    this.cam3d = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
    this.cam3d.layers.enable(LAYER_3D_ONLY);
    this.cam3d.position.set(1.5, 1, 3);

    // Gizmo first, so it sees the click before the orbit controls do.
    this.transform = new TransformControls(this.cam3d, this.pane3d);
    this.transform.size = 0.9;
    this.gizmo = this.transform.getHelper();
    this.scene.add(this.gizmo);
    this.wireGizmo(this.transform);
    this.transform.addEventListener("dragging-changed", (e) => { if (this.controls) this.controls.enabled = !e.value; });

    // Our own navigation (works where three.js OrbitControls got blocked).
    this.controls = new Nav3D(this.cam3d, this.pane3d, {
      onChange: () => this.requestRender(),
      onEnd: () => this.opts.onStateChanged?.(),
      shouldIgnore: (e) => this.isOverGizmoHandle(e),
      onViewName: (name) => { this.label3d.textContent = `3D view · ${name}`; },
      onUserMove: () => { this.label3d.textContent = "3D view"; },
    });
    // 2D view camera = the render camera (fixed, looking at the front of the model)
    this.cam2d = new THREE.PerspectiveCamera(30, 16 / 9, 0.01, 1000);
    this.cam2d.position.set(0, 0, 5);
    this.cam2d.lookAt(0, 0, 0);

    // Small frustum drawing of the render camera, shown only in the 3D view.
    this.camProxy = this.cam2d.clone();
    this.camHelper = new THREE.CameraHelper(this.camProxy);
    this.camHelper.layers.set(LAYER_3D_ONLY);
    this.scene.add(this.camHelper);

    // 2D view: the same kind of handles, seen through the render camera. They
    // live in their own overlay scene, drawn on top of the output frame only
    // for display, so they never become part of the output.
    this.overlay2d = new THREE.Scene();
    this.pivotMarker2 = new THREE.Mesh(this.pivotMarker.geometry, this.pivotMarker.material);
    this.pivotMarker2.renderOrder = 999;
    this.overlay2d.add(this.pivotMarker2);
    this.transform2 = new TransformControls(this.cam2d, this.frameHit);
    this.transform2.size = 0.9;
    this.gizmo2 = this.transform2.getHelper();
    this.overlay2d.add(this.gizmo2);
    this.wireGizmo(this.transform2);

    this.gizmos = [
      { t: this.transform, el: this.pane3d, marker: this.pivotMarker },
      { t: this.transform2, el: this.frameHit, marker: this.pivotMarker2 },
    ];
  }

  wireGizmo(t) {
    t.addEventListener("change", () => this.requestRender());
    t.addEventListener("mouseDown", () => { this.activeGizmo = t; this.gizmoStart = this.snapshot(); });
    t.addEventListener("objectChange", () => this.onGizmoChange());
    t.addEventListener("mouseUp", () => {
      const committed = !!this.gizmoStart; // null when Esc cancelled the drag
      if (this.gizmoStart) this.pushUndo(this.gizmoStart);
      this.gizmoStart = null;
      if (committed) this.afterEdit({ pivot: this.tool === "pivot" });
      else this.onRigChanged();
    });
  }

  get anyGizmoDragging() {
    return (this.gizmos || []).some((g) => g.t.dragging) || !!this.box2d?.dragging;
  }

  setHandles2D(mode, notify = true) {
    if (!HANDLES_2D.includes(mode)) mode = "box";
    if (this.anyGizmoDragging) return;
    this.handles2d = mode;
    for (const [k, b] of Object.entries(this.h2dBtns)) b.classList.toggle("fr3d-on", k === mode);
    this.transform2.enabled = mode === "3d";
    this.frameHit.style.pointerEvents = mode === "3d" ? "auto" : "none";
    this.box2d?.setVisible(mode === "box");
    this.help2d.textContent = HELP_2D[mode];
    this.requestRender();
    if (notify) this.opts.onStateChanged?.();
  }

  /** Is the mouse over one of the move/rotate/scale handles? (then don't orbit) */
  isOverGizmoHandle(e) {
    const t = this.transform;
    if (!this.modelRoot || !t.object || !t.enabled) return false;
    const r = this.pane3d.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const x = ((e.clientX - r.left) / r.width) * 2 - 1;
    const y = -((e.clientY - r.top) / r.height) * 2 + 1;
    this.cam3d.updateMatrixWorld(true);
    t.pointerHover({ x, y, button: 0 });
    return t.axis !== null;
  }

  // -------------------------------------------------------------- tools ----
  setTool(tool, notify = true) {
    if (!TOOLS[tool]) tool = "move";
    if (this.anyGizmoDragging) return;
    this.tool = tool;
    for (const [k, b] of Object.entries(this.toolBtns)) b.classList.toggle("fr3d-on", k === tool);
    for (const g of this.gizmos) g.t.setMode(TOOLS[tool]);
    this.attachGizmo();
    this.updatePivotMarker();
    this.requestRender();
    if (notify) this.opts.onStateChanged?.();
  }

  attachGizmo() {
    for (const g of this.gizmos) {
      if (!this.modelRoot || this.tracker?.mode === "map") g.t.detach();
      else g.t.attach(this.tool === "pivot" ? g.marker : this.rig);
    }
  }

  toggleAxis(axis) {
    this.axisLock = this.axisLock === axis ? null : axis;
    this.applyAxisLock();
  }

  applyAxisLock() {
    const a = this.axisLock;
    for (const g of this.gizmos) {
      g.t.showX = !a || a === "X";
      g.t.showY = !a || a === "Y";
      g.t.showZ = !a || a === "Z";
    }
    for (const [k, b] of Object.entries(this.axisBtns)) b.classList.toggle("fr3d-on", k === a);
    this.requestRender();
  }

  toggleSpace() {
    this.space = this.space === "world" ? "local" : "world";
    for (const g of this.gizmos) g.t.setSpace(this.space);
    this.spaceBtn.textContent = this.space === "world" ? "Global" : "Local";
    this.spaceBtn.classList.toggle("fr3d-on", this.space === "local");
    this.requestRender();
    this.opts.onStateChanged?.();
  }

  updateToolsEnabled() {
    const on = !!this.modelRoot;
    const all = [...Object.values(this.toolBtns), ...Object.values(this.axisBtns), this.spaceBtn,
      this.centerPivotBtn, this.resetBtn, ...Object.values(this.numInputs)];
    for (const b of all) b.disabled = !on;
    this.undoBtn.disabled = !on || !this.undoStack.length;
    this.redoBtn.disabled = !on || !this.redoStack.length;
    this.pane2d.classList.toggle("fr3d-editable", on);
    if (this.timelineEnabled !== on) {
      this.timelineEnabled = on;
      this.timeline?.setEnabled(on);
      this.layerPanel?.setEnabled(on);
    }
  }

  onKeyDown(e) {
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (this.ux?.capturingKey) return; // the keys dialog is waiting for a key
    const k = e.key.toLowerCase();
    if (k === "escape") {
      // cancel a drag, else close the top-most thing that's open
      if (this.ux?.closeTop()) { /* a menu / dialog / tour closed */ }
      else if (this.tracker.mode || this.tracker.hideStart !== null) { this.tracker.setMode(null); this.setStatus("Cancelled"); }
      else if (!this.cancelDrag()) {
        if (this.helpOpen) this.toggleHelp(false);
        else if (this.npanelOpen) this.toggleNPanel(false);
        else if (this.editorOpen) this.closeEditor();
      }
      e.preventDefault();
      return;
    }
    const id = keymap.match(e);
    if (!id) return;
    if (e.repeat && ACTION_HOLD.has(id)) { e.preventDefault(); return; }
    if (this.runAction(id, e) !== false) e.preventDefault();
  }

  onKeyUp(e) {
    if (this.peek && keymap.match(e) === "view.peek") this.setPeek(false);
  }

  /** Do a keymap action. Returns false when it doesn't apply here (the key then does what it normally does). */
  runAction(id, e = null) {
    const face = this.tab === "face" && this.expr;
    const needModel = () => !!this.modelRoot;
    switch (id) {
      case "help": this.toggleHelp(); return;
      case "panel.numbers": this.toggleNPanel(); return;
      case "undo": this.undo(); return;
      case "redo": this.redo(); return;
      case "pose.copy": this.copyPose(); return;
      case "pose.paste": this.pastePose(); return;
      case "view.fit":
        if (this.viewLayout === "3d" || (this.viewLayout === "split" && this.lastPane === "3d")) this.fit3DCamera();
        else this.fit2DView();
        return;
      case "view.see": this.toggleSeeThrough(); return;
      case "view.peek": this.setPeek(true); return;
      case "view.wipe": this.toggleWipe(); return;
      case "view.layout": this.setLayout(LAYOUTS[(LAYOUTS.indexOf(this.layout) + 1) % LAYOUTS.length]); return;
      case "problem.next": this.nextProblem(); return;
      case "loop": this.toggleTimelineOption("loop"); this.setStatus(this.loop ? "Loop on" : "Loop off"); return;
      case "speed": this.setSpeed(this.speed === 1 ? 0.5 : 1); return;
      default: break;
    }
    if (id.startsWith("tab.")) { const t = TABS[Number(id.slice(4)) - 1]; if (t) this.setTab(t[0]); return; }
    if (!needModel()) return false;
    switch (id) {
      case "anchor.set": this.tracker.setAnchor(); return;
      case "anchor.remove": this.tracker.removeAnchor(); return;
      case "key.set": if (face) this.expr.setKeyNow(); else this.setKey(); return;
      case "key.delete": if (face) this.expr.deleteKeyNow(); else this.deleteKey(this.frame); return;
      case "key.prev": if (face) this.expr.jumpKey(-1); else this.jumpKey(-1); return;
      case "key.next": if (face) this.expr.jumpKey(1); else this.jumpKey(1); return;
      case "play": this.togglePlay(); return;
      case "frame.prev": this.setFrame(this.frame - 1); return;
      case "frame.next": this.setFrame(this.frame + 1); return;
      case "frame.back10": this.setFrame(this.frame - 10); return;
      case "frame.fwd10": this.setFrame(this.frame + 10); return;
      case "frame.first": this.setFrame(0); return;
      case "frame.last": this.setFrame(this.frameCount - 1); return;
      case "tool.move": this.setTool("move"); return;
      case "tool.rotate": this.setTool("rotate"); return;
      case "tool.scale": this.setTool("scale"); return;
      case "tool.pivot": this.setTool("pivot"); return;
      case "axis.x": this.toggleAxis("X"); return;
      case "axis.y": this.toggleAxis("Y"); return;
      case "axis.z": this.toggleAxis("Z"); return;
      default: return false;
    }
  }

  // ------------------------------------------------------- view helpers ----
  /** Eye button / T: solid ↔ your see-through value. */
  toggleSeeThrough() {
    if (this.video.faceOpacity < 100) { this.seeThrough = this.video.faceOpacity; this.video.faceOpacity = 100; }
    else this.video.faceOpacity = Math.min(90, Math.max(5, this.seeThrough || 50));
    this.syncVideoControls();
    this.requestRender();
    this.opts.onStateChanged?.();
    this.setStatus(this.video.faceOpacity < 100 ? `Face see-through: ${this.video.faceOpacity}%` : "Face solid");
  }

  setPeek(on) {
    if (this.peek === !!on) return;
    this.peek = !!on;
    this.ux?.syncStrip();
    this.requestRender();
  }

  toggleWipe(on = !this.wipe.on) {
    this.wipe.on = !!on;
    if (this.wipe.on && this.viewLayout === "3d") this.setLayout("split");
    this.ux?.syncStrip();
    this.requestRender();
    if (this.wipe.on && !this.frames?.meta) this.setStatus("The wipe compares the face with the video: add a video in Setup", "warn");
  }

  /** Frames that need you in this tab: no face / turned too far (Face), red / grey tracking (other tabs). */
  problemFrames() {
    if (this.tab === "face") {
      const q = this.expr?.quality;
      return q ? (f) => q[f] === 1 || q[f] === 4 : null; // EXPR_QUALITY: NONE (no face) / TURNED (too far)
    }
    const q = this.tracker?.quality;
    if (!q || !q.length || this.layers.trackIndex < 0) return null;
    return (f) => q[f] === 4 || q[f] === 1;
  }

  /** Problem stretches after frame f: [start frames]. */
  problemStarts(from = this.frame) {
    const bad = this.problemFrames();
    if (!bad) return [];
    const out = [];
    for (let f = Math.max(1, from + 1); f < this.frameCount; f++) if (bad(f) && !bad(f - 1)) out.push(f);
    return out;
  }

  nextProblem() {
    const starts = this.problemStarts();
    if (!starts.length) {
      const bad = this.problemFrames();
      this.setStatus(bad ? "No more problems after this frame" : this.tab === "face" ? "Read expressions first" : "Nothing to check yet (track the face first)");
      return;
    }
    this.setFrame(starts[0]);
    this.setStatus(`Problem at frame ${starts[0]}${this.tab === "face" ? ": no face found or turned too far, the expression is held here" : ": tracking is unsure or lost here"} · ${starts.length - 1} more after it`, "warn");
  }

  /** Esc: undo the drag in progress (or just clear the axis lock). */
  cancelDrag() {
    const g = this.gizmos.find((x) => x.t.dragging);
    if (g && this.gizmoStart) {
      const start = this.gizmoStart;
      this.gizmoStart = null; // so mouseUp doesn't record an undo step
      this.releaseTransform({ pointerId: this.lastPointerId ?? 1 }, g);
      this.restore(start);
      this.onRigChanged();
    } else if (this.box2d.cancel()) {
      /* box handle drag cancelled */
    } else if (this.drag2d) {
      const start = this.drag2d.start;
      this.drag2d = null;
      this.restore(start);
      this.onRigChanged();
    } else if (this.axisLock) {
      this.axisLock = null;
      this.applyAxisLock();
    } else {
      return false;
    }
    return true;
  }

  onGizmoChange() {
    if (this.tool === "scale" && this.gizmoStart) {
      // Uniform, predictable scaling from any scale handle:
      // drag right/up = bigger, left/down = smaller (about 2x per 140 px).
      // (three.js' own scale maths explodes when you grab near the centre.)
      const dx = (this.pointerNow.x - this.pointerStart.x) * this.cssScale;
      const dy = (this.pointerNow.y - this.pointerStart.y) * this.cssScale;
      const v = Math.min(Math.max(this.gizmoStart.scale * Math.exp((dx - dy) * 0.005), 1e-4), 1e4);
      this.rig.scale.set(v, v, v);
    } else if (this.tool === "pivot") {
      const marker = this.activeGizmo === this.transform2 ? this.pivotMarker2 : this.pivotMarker;
      this.setPivotWorld(marker.position.clone(), false);
    }
    this.updatePivotMarker();
    this.updateNumbers();
  }

  // ---------------------------------------------------------------- rig ----
  setPivotWorld(worldPoint, moveMarker = true) {
    this.rig.updateMatrixWorld(true);
    const d = this.rig.worldToLocal(worldPoint.clone()); // = newPivot - oldPivot (model space)
    this.layers.shiftPivot(d); // the face stays put on every key of every layer
    this.tracker?.shiftPivot(d); // ... and on every tracking anchor
    this.pivot.add(d);
    this.rig.position.copy(worldPoint);
    this.offset.position.copy(this.pivot).negate();
    if (moveMarker) this.updatePivotMarker();
  }

  setPivotModelSpace(p) {
    this.rig.updateMatrixWorld(true);
    const world = this.rig.localToWorld(p.clone().sub(this.pivot));
    this.setPivotWorld(world);
  }

  resetRig(resetPivot) {
    if (resetPivot) this.pivot.set(0, 0, 0);
    this.offset.position.copy(this.pivot).negate();
    this.rig.position.copy(this.pivot);
    this.rig.rotation.set(0, 0, 0, "YXZ");
    this.rig.scale.set(1, 1, 1);
    this.updatePivotMarker();
  }

  updatePivotMarker() {
    const r = this.modelRadius * (this.tool === "pivot" ? 0.045 : 0.03);
    for (const g of this.gizmos || []) {
      if (!(g.t.dragging && this.tool === "pivot")) g.marker.position.copy(this.rig.position);
      g.marker.scale.setScalar(r);
      g.marker.visible = !!this.modelRoot && this.tracker?.mode !== "map";
    }
  }

  snapshot() {
    return {
      position: this.rig.position.toArray(),
      quaternion: this.rig.quaternion.toArray(),
      scale: this.rig.scale.x,
      pivot: this.pivot.toArray(),
      layers: this.layers.toJSON(),
      ...(this.tracker ? { track: this.tracker.snapshot() } : {}),
      ...(this.expr ? { face: this.expr.snapshotFix() } : {}),
    };
  }

  restore(s) {
    if (s.full) { this.setState(s.full); this.applyPendingState(); this.updateToolsEnabled(); return; }
    if (s.layers) this.layers = LayerStack.fromJSON(s.layers);
    if (s.track) this.tracker.restore(s.track);
    if (s.face && this.expr) this.expr.restoreFix(s.face);
    this.pivot.fromArray(s.pivot);
    this.offset.position.copy(this.pivot).negate();
    this.rig.position.fromArray(s.position);
    this.rig.quaternion.fromArray(s.quaternion);
    this.rig.scale.setScalar(s.scale);
    this.updatePivotMarker();
  }

  pushUndo(snap = this.snapshot()) {
    const top = this.undoStack[this.undoStack.length - 1];
    if (top && JSON.stringify(top) === JSON.stringify(snap)) return;
    this.undoStack.push(snap);
    if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
    this.redoStack.length = 0;
    this.updateToolsEnabled();
  }

  undo() {
    if (!this.undoStack.length || this.anyGizmoDragging) return;
    if (this.playing) this.stopPlay();
    const s = this.undoStack.pop();
    this.redoStack.push(s.full ? { full: this.getState() } : this.snapshot());
    this.restore(s);
    this.onRigChanged();
  }

  redo() {
    if (!this.redoStack.length || this.anyGizmoDragging) return;
    if (this.playing) this.stopPlay();
    const s = this.redoStack.pop();
    this.undoStack.push(s.full ? { full: this.getState() } : this.snapshot());
    this.restore(s);
    this.onRigChanged();
  }

  /** Something changed the face: refresh numbers, marker, view, and save. */
  onRigChanged(notify = true) {
    this.updatePivotMarker();
    this.updateNumbers();
    this.refreshTimeline();
    this.updateToolsEnabled();
    this.requestRender();
    if (notify) this.opts.onStateChanged?.();
  }

  updateNumbers() {
    const off = this.rig.position.clone().sub(this.pivot);
    const rot = this.rig.rotation; // YXZ
    const vals = {
      px: off.x, py: off.y, pz: off.z,
      rx: rot.x * DEG, ry: rot.y * DEG, rz: rot.z * DEG,
      s: this.rig.scale.x,
    };
    const digits = { px: 3, py: 3, pz: 3, rx: 1, ry: 1, rz: 1, s: 3 };
    for (const [k, input] of Object.entries(this.numInputs)) {
      if (document.activeElement === input) continue;
      input.value = this.modelRoot ? round(vals[k], digits[k]) : "";
    }
    // yellow = this frame is keyed, orange = changed but not keyed yet
    const changed = this.poseChanged();
    this.numsRow.classList.toggle("fr3d-changed", changed);
    this.numsRow.classList.toggle("fr3d-keyed", !changed && !!this.anim.get(this.frame));
  }

  applyNumbers() {
    if (!this.modelRoot) return;
    const v = (k, fallback) => {
      const n = parseFloat(this.numInputs[k].value);
      return Number.isFinite(n) ? n : fallback;
    };
    this.pushUndo();
    const off = this.rig.position.clone().sub(this.pivot);
    const rot = this.rig.rotation;
    this.rig.position.set(v("px", off.x), v("py", off.y), v("pz", off.z)).add(this.pivot);
    this.rig.rotation.set(v("rx", rot.x * DEG) * RAD, v("ry", rot.y * DEG) * RAD, v("rz", rot.z * DEG) * RAD, "YXZ");
    this.rig.scale.setScalar(Math.max(v("s", this.rig.scale.x), 1e-4));
    this.afterEdit();
  }

  // ------------------------------------------------- tabs, steps, panels ----
  /**
   * Render has its own screen in place of the 3D / 2D views, but only in the open editor:
   * with the editor closed the node's preview is copied from the 2D view, so that must always be drawn.
   */
  applyScreens() {
    const own = this.editorOpen !== false && this.tab === "render";
    if (this.stage) this.stage.style.display = own ? "none" : "";
    this.root?.classList.toggle("fr3d-closed", this.editorOpen === false);
  }

  setTab(key, notify = true) {
    if (!TABS.some(([k]) => k === key)) key = "setup";
    this.tab = key;
    if (this.tabLayouts[key] && this.tabLayouts[key] !== this.layout) {
      this.layout = this.tabLayouts[key];
      for (const [k, b] of Object.entries(this.layoutBtns)) b.classList.toggle("fr3d-on", k === this.layout);
      this.applyLayoutStyles();
    }
    for (const [k, b] of Object.entries(this.tabBtns)) b.classList.toggle("fr3d-on", k === key);
    for (const sec of this.sections) sec.style.display = sec.dataset.tab === key ? "" : "none";
    const own = key === "render"; // tabs with their own screen in place of the 3D / 2D views
    this.applyScreens();
    if (this.tlWrap) this.tlWrap.style.display = "";
    this.expr?.show(key === "face");
    this.renderPanel?.show(key === "render");
    if (!own && this.stage) requestAnimationFrame(() => this.onResize());
    if (key !== "track" && this.tracker?.mode && this.tracker.mode !== "map" && this.tracker.mode !== "vmark") this.tracker.setMode(null);
    this.tracker?.updateMarkers();
    this.updateSteps();
    this.ux?.onTab(key);
    if (notify) this.opts.onStateChanged?.();
  }

  /** Model → Video → Line up → Animate, with the next step highlighted. */
  updateSteps() {
    if (!this.stepsBar) return;
    if (this.tab === "face" && this.expr) return this.renderSteps(this.expr.steps().map((st) => ({ ...st, tab: "face" })),
      "Expressions follow the video");
    if (this.tab === "render" && this.renderPanel) return this.renderSteps(this.renderPanel.steps().map((st) => ({ ...st, tab: "render" })),
      this.renderPanel.s.model === "minimax_h3" ? "Press Queue: one clip at a time (the Clip node's clip number picks which)" : "Press Queue in ComfyUI: the node makes the pictures");
    const hasModel = !!this.modelRoot;
    const hasVideo = !!this.frames?.meta && !this.frames.meta.gone;
    const keys = this.layers.layers.reduce((n, l) => n + (l.isTrack ? 0 : l.anim.size), 0);
    const hasPose = !!this.videoLayer?.pose?.frames?.length;
    const tracked = this.layers.trackIndex >= 0;
    const isChar = /(^|\/)facerig3d\/characters\//.test(this.modelName || "");
    const steps = hasPose
      ? [
          { label: "Model", tab: "setup", done: hasModel, hint: "Pick or upload a 3D model in Setup" },
          { label: "Face map", tab: "setup", done: !!this.tracker?.fit, optional: true, run: () => this.tracker?.openMap(), hint: "Map face (Setup): mark the eyes, nose, mouth, chin and ears on your model once, so Auto line-up finds its face" },
          { label: "Video", tab: "setup", done: hasVideo, optional: true, hint: "Add a video in Setup (or connect frames to the node and Run)" },
          { label: "Line up", tab: "line", done: keys > 0 || this.tracker.anchors.length > 0, hint: "On a clear frame, line the face up over the video in the 2D view" },
          { label: "Track", tab: "track", done: tracked, hint: "In Track: press ⦿ Set anchor, then ▶ Track" },
          { label: "Fix", tab: "track", done: tracked && !this.tracker.quality.some((q) => q === 4), optional: true, hint: "Check red / grey frames (Check ▶): fix the face there and set another anchor" },
        ]
      : [
          { label: "Model", tab: "setup", done: hasModel, hint: "Pick or upload a 3D model in Setup" },
          { label: "Video", tab: "setup", done: hasVideo, optional: true, hint: "Add a video in Setup (or skip it and line up on a plain frame)" },
          { label: "Line up", tab: "line", done: keys > 0, hint: "Line the face up in the 2D view, then press K to key it" },
          { label: "Animate", tab: "anim", done: keys > 1, hint: "Go to another frame, adjust the face, press K. Connect a pose node to track it automatically" },
        ];
    this.renderSteps(steps, "All set: keep keying, or use layers for fixes");
  }

  renderSteps(steps, doneHint) {
    let next = steps.findIndex((st) => !st.done && !(st.optional && steps.slice(steps.indexOf(st) + 1).some((x) => x.done)));
    this.stepNextHint = next >= 0 ? steps[next].hint : doneHint;
    this.ux?.refresh();
    const sig = JSON.stringify([this.tab, steps.map((x) => [x.label, x.done]), next]);
    if (sig === this.stepsSig) return;
    this.stepsSig = sig;
    this.stepsBar.innerHTML = "";
    steps.forEach((st, i) => {
      if (i) this.stepsBar.append(Object.assign(document.createElement("span"), { className: "fr3d-stepsep", textContent: "›" }));
      const b = document.createElement("button");
      b.type = "button";
      b.className = `fr3d-step${st.done ? " fr3d-done" : ""}${i === next ? " fr3d-next" : ""}`;
      b.textContent = `${st.done ? "✓" : i + 1} ${st.label}`;
      b.title = st.hint;
      b.onclick = () => { this.setTab(st.tab); st.run?.(); };
      this.stepsBar.append(b);
    });
    const hint = document.createElement("span");
    hint.className = "fr3d-stephint";
    hint.textContent = next >= 0 ? `Next: ${steps[next].hint}` : doneHint;
    this.stepsBar.append(hint);
  }

  toggleNPanel(open = !this.npanelOpen, notify = true) {
    this.npanelOpen = !!open;
    this.npanel.style.display = open ? "" : "none";
    this.nBtn.classList.toggle("fr3d-on", this.npanelOpen);
    if (notify) this.opts.onStateChanged?.();
  }

  toggleHelp(open = !this.helpOpen) {
    this.helpOpen = !!open;
    this.helpSheet.style.display = open ? "" : "none";
    this.helpBtn.classList.toggle("fr3d-on", this.helpOpen);
  }

  /** Show `el` if it's in a hidden tab or the N panel (used by tests and links). */
  revealElement(el) {
    if (this.ux?.reveal(el)) return;
    const sec = el?.closest?.(".fr3d-sec");
    if (sec && sec.dataset.tab !== this.tab) this.setTab(sec.dataset.tab, false);
    if (el?.closest?.(".fr3d-npanel") && !this.npanelOpen) this.toggleNPanel(true, false);
  }

  syncOutInputs(vals) {
    for (const [k, v] of Object.entries(vals)) {
      const input = this.outInputs?.[k];
      if (input && document.activeElement !== input) input.value = String(+Number(v).toFixed(3));
    }
    if (this.outNote) {
      const vid = !!this.frames?.meta && !this.frames.meta.gone;
      this.outNote.textContent = vid ? "These follow your video (fps: set it yourself for connected frames)." : "";
    }
  }

  setModelList(names, current) {
    if (!this.modelSelect) return;
    const list = names.length ? names : ["none"];
    this.modelSelect.innerHTML = "";
    for (const n of list) {
      const o = document.createElement("option");
      o.value = n;
      o.textContent = n === "none" ? "(no model yet)" : n;
      this.modelSelect.append(o);
    }
    this.modelSelect.value = current && list.includes(current) ? current : list[0];
  }

  // ----------------------------------------------- editor window + card ----
  buildCard() {
    this.cardUI = new NodeCard(this);
    this.card = this.cardUI.el;
    this.updateCard();
  }

  /** The card's timeline (kept under this name: other parts call it). */
  drawMiniTimeline() { this.cardUI?.drawTimeline(); }

  updateCard() {
    if (!this.cardUI) return;
    this.cardUI.update();
    if (this.cardShownFrame !== this.frame) { this.cardShownFrame = this.frame; this.cardUI.requestPic(); }
  }

  /** Copy the output frame from the (off-screen) viewer into the node's preview. */
  updatePreview(frect) {
    const c = this.previewCanvas;
    if (!c || !frect || frect.w < 2) return;
    const pr = this.renderer.getPixelRatio();
    const W = 480;
    const H = Math.round((W * this.outSize[1]) / this.outSize[0]);
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const g = c.getContext("2d");
    g.drawImage(this.canvas, frect.x * pr, frect.y * pr, frect.w * pr, frect.h * pr, 0, 0, W, H);
  }

  openEditor() {
    if (this.editorOpen || this.disposed) return;
    if (!this.overlay) {
      this.overlay = document.createElement("div");
      this.overlay.className = "fr3d-overlay";
      this.editorBox = document.createElement("div");
      this.editorBox.className = "fr3d-editorbox";
      this.overlay.append(this.editorBox);
      for (const type of ["pointerdown", "mousedown", "wheel", "contextmenu", "keydown", "keyup"]) {
        this.overlay.addEventListener(type, (e) => e.stopPropagation());
      }
    }
    document.body.append(this.overlay);
    this.editorBox.append(this.root);
    this.editorOpen = true;
    this.root.classList.add("fr3d-in-editor");
    this.applyScreens();
    this.applyLayoutStyles();
    this.onResize();
    this.updateCard();
    this.root.focus({ preventScroll: true });
    this.requestRender();
    this.ux?.onOpen();
    this.opts.onEditorChange?.(true);
  }

  closeEditor() {
    this.graph?.close();
    if (!this.editorOpen) return;
    if (this.playing) this.stopPlay();
    this.toggleHelp(false);
    this.ux?.closeMenu();
    this.ux?.closeKeys();
    if (this.ux?.tourEl) this.ux.endTour(false);
    this.setPeek(false);
    this.editorOpen = false;
    this.root.classList.remove("fr3d-in-editor");
    this.holder.append(this.root);
    this.overlay?.remove();
    this.applyScreens();
    this.applyLayoutStyles();
    this.onResize();
    this.updateCard();
    this.requestRender();
    this.opts.onEditorChange?.(false);
  }

  /** While the editor is open, keys pressed outside it still go to the editor, not ComfyUI. */
  routeWindowKey(e) {
    if (!this.editorOpen || this.overlay?.contains(e.target)) return;
    e.stopPropagation();
    this.root.focus({ preventScroll: true });
    this.onKeyDown(e);
  }

  /** Keys of the selected layer (Set Key, timeline, copy/paste all work on it). */
  get anim() { return this.layers.activeLayer.anim; }

  // -------------------------------------------------------------- video ----
  /** Pick the frame image for the current frame and keep reading ahead. */
  updateVideoFrame() {
    const f = this.frame;
    const img = this.frames.get(f) || this.frames.nearest(f);
    this.videoLayer.showFrame(img);
    this.frames.prefetch(f);
    this.videoLayer.place3D(this.cam2d, this.screenDist || 10, this.video.video3d, 1 - this.video.dim / 100);
  }

  onFramesChanged(why, i) {
    if (why === "frame") {
      if (Math.abs(i - this.frame) <= 1 || !this.videoLayer.image) this.requestRender();
      this.timeline?.draw();
      if (!this.editorOpen) this.drawMiniTimeline();
      return;
    }
    if (why === "meta" || why === "set" || why === "gone") this.applyVideoMeta();
    this.updateVideoStatus();
    this.requestRender();
  }

  /** frame count / fps / size follow the video (through the node's widgets). */
  applyVideoMeta() {
    const m = this.frames.meta;
    if (!m || m.gone || m.error) return;
    const info = {
      count: Math.max(m.count || 0, m.ready || 0) || null,
      fps: m.fps || null,
      width: m.width || null,
      height: m.height || null,
    };
    const key = JSON.stringify(info);
    if (key === this.lastVideoInfo) return;
    this.lastVideoInfo = key;
    this.opts.onVideoInfo?.(info);
  }

  updateVideoStatus() {
    const m = this.frames.meta;
    let text = "No video";
    let kind = "";
    if (this.inputLinked) {
      if (!this.video.inputFrames) { text = "Frames connected · press Run once to show them"; kind = "hint"; }
      else if (m?.gone) { text = "Connected frames are gone (ComfyUI restarted) · press Run again"; kind = "hint"; }
      else if (m) text = `Connected frames · ${this.frames.count} frames${m.width ? ` · ${m.width}×${m.height}` : ""}`;
      if (this.video.upload) text += " · (wins over the uploaded video)";
    } else if (this.video.upload) {
      if (m?.error) { text = `${this.video.upload}: ${m.error}`; kind = "error"; }
      else if (m) text = `${this.video.upload} · ${this.frames.count} frames · ${m.fps ? `${+m.fps.toFixed(3)} fps` : ""}${m.width ? ` · ${m.width}×${m.height}` : ""}`;
      else text = `${this.video.upload} · preparing…`;
    }
    if (m && !m.done && !m.gone) text += ` · preparing ${m.ready || 0}/${m.count || "?"}`;
    this.videoStatus.textContent = text;
    this.videoStatus.dataset.kind = kind;
  }

  /** Which frames to show: a connected input wins over an uploaded video. */
  async refreshVideoSource() {
    const token = (this.sourceToken = (this.sourceToken || 0) + 1);
    if (this.inputLinked) {
      const id = this.video.inputFrames;
      if (!id) { this.frames.set(null); this.updateVideoStatus(); return; }
      try {
        const res = await fetch(this.opts.apiURL(`/facerig3d/frameset/${id}/meta`));
        if (token !== this.sourceToken) return;
        this.frames.set(res.ok ? await res.json() : { id, done: true, gone: true, count: 0, ready: 0 });
      } catch { /* offline */ }
    } else if (this.video.upload) {
      try {
        const res = await fetch(this.opts.apiURL("/facerig3d/video/prepare"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: this.video.upload }),
        });
        if (token !== this.sourceToken) return;
        if (res.ok) this.frames.set(await res.json());
        else { this.frames.set(null); this.setStatus(`Video not found: ${this.video.upload}`, "error"); }
      } catch { /* offline */ }
    } else {
      this.frames.set(null);
    }
    this.updateVideoStatus();
    this.requestRender();
  }

  setInputLinked(linked) {
    linked = !!linked;
    if (linked === this.inputLinked) return;
    this.inputLinked = linked;
    this.refreshVideoSource();
  }

  /** The workflow ran: the node tells us its frame set / pose set. */
  onRunResult(info) {
    if (!info) return;
    const v = info.video;
    if (v?.source === "input" && v.frames) this.video.inputFrames = v.frames;
    if (info.pose !== undefined) this.loadPose(info.pose);
    this.video.pose = info.pose || null;
    if (info.mask !== undefined) this.loadMask(info.mask);
    this.video.mask = info.mask || null;
    if (info.builtin_error) this.setStatus(info.builtin_error, "error");
    this.refreshVideoSource();
    this.opts.onStateChanged?.();
  }

  async loadPose(id) {
    if (!id) { this.videoLayer.pose = null; this.dotsBtn.disabled = true; this.requestRender(); return; }
    try {
      const res = await fetch(this.opts.apiURL(`/facerig3d/pose/${id}`));
      this.videoLayer.pose = res.ok ? await res.json() : null;
    } catch {
      this.videoLayer.pose = null;
    }
    this.dotsBtn.disabled = !this.videoLayer.pose;
    this.tracker.syncUI();
    this.updateSteps();
    this.requestRender();
  }

  async loadMask(id) {
    if (!id) { this.maskSet = null; this.maskBtn.disabled = true; this.syncVideoControls(); this.tracker.syncUI(); this.requestRender(); return; }
    if (this.maskSet?.id === id) return;
    try {
      this.maskSet = await MaskSet.load(this.opts.apiURL, id);
    } catch {
      this.maskSet = null;
    }
    this.maskBtn.disabled = !this.maskSet;
    this.syncVideoControls();
    this.tracker.syncUI();
    this.requestRender();
  }

  async refreshVideoList(select) {
    try {
      const res = await fetch(this.opts.apiURL("/facerig3d/videos"));
      const list = (await res.json()).videos || [];
      this.videoSelect.innerHTML = "";
      const none = document.createElement("option");
      none.value = "";
      none.textContent = "(no video)";
      this.videoSelect.append(none);
      for (const n of list) {
        const o = document.createElement("option");
        o.value = n;
        o.textContent = n;
        this.videoSelect.append(o);
      }
      if (select !== undefined) this.video.upload = select;
      if (this.video.upload && !list.includes(this.video.upload)) {
        const o = document.createElement("option");
        o.value = this.video.upload;
        o.textContent = `${this.video.upload} (missing)`;
        this.videoSelect.append(o);
      }
      this.videoSelect.value = this.video.upload || "";
    } catch { /* offline */ }
  }

  chooseUpload(name) {
    const oldKey = this.shotKey();
    if (oldKey && (name || null) !== this.video.upload) this.rememberShot(oldKey);
    this.video.upload = name || null;
    this.lastVideoInfo = null;
    const key = this.shotKey();
    if (oldKey && key !== oldKey) this.openShot(key);
    this.refreshVideoSource();
    this.opts.onStateChanged?.();
  }

  // ------------------------------------------------------------------ shots ----
  // Each uploaded video keeps its own work (line-up, track, keys, graph edits, expression fixes, face points, mask);
  // the model, its face map and your settings stay. Switching back brings the shot back as you left it.
  shotKey() { return this.video.upload ? "upload:" + this.video.upload : null; }

  shotPart() {
    return {
      rig: { position: this.rig.position.toArray(), quaternion: this.rig.quaternion.toArray(), scale: this.rig.scale.x, pivot: this.pivot.toArray() },
      layers: this.layers.toJSON(),
      tracking: this.tracker.toJSON(),
      face: this.expr ? { neutral: this.expr.settings.neutral, fixes: this.expr.snapshotFix() } : null,
      pose: this.video.pose, mask: this.video.mask, frame: this.frame,
    };
  }

  rememberShot(key) {
    this.shots = this.shots || {};
    delete this.shots[key];
    this.shots[key] = this.shotPart();
    const keys = Object.keys(this.shots);
    while (keys.length > SHOTS_KEPT) delete this.shots[keys.shift()];   // the oldest go first
  }

  /** Open a shot's saved work, or start it clean (null / never seen). */
  openShot(key, { clean = false } = {}) {
    const p = !clean && key ? this.shots?.[key] : null;
    if (p) {
      delete this.shots[key]; // it's the open shot now (saved with the node as such)
      this.restore({ ...p.rig, layers: p.layers });
      this.tracker.fromJSON(p.tracking);
      if (this.expr && p.face) { this.expr.settings.neutral = p.face.neutral ?? null; this.expr.restoreFix(p.face.fixes); }
      this.video.pose = p.pose || null; this.video.mask = p.mask || null;
      this.loadPose(this.video.pose); this.loadMask(this.video.mask);
      this.setFrame(p.frame || 0, { quiet: true });
      this.setStatus(`${this.video.upload}: your work on this shot is back`);
    } else {
      this.layers = LayerStack.fromKeys(null, this.currentPose());
      this.tracker.fromJSON(this.tracker.freshJSON());
      if (this.expr) { this.expr.settings.neutral = null; this.expr.restoreFix({ keys: {}, strength: 1, mute: false }); }
      if (!clean || !key) { this.video.pose = null; this.video.mask = null; this.loadPose(null); this.loadMask(null); }
      this.setFrame(0, { quiet: true });
      if (!clean) this.setStatus(`${this.video.upload || "New video"}: new shot, press Run`);
    }
    this.tracker.syncUI?.();
    this.expr?.recompute?.();
    this.onRigChanged(false);
  }

  toggleResetMenu() {
    if (this.resetMenu) { this.resetMenu.remove(); this.resetMenu = null; return; }
    const m = document.createElement("div"); m.className = "fr3d-resetmenu";
    const item = (label, tip, fn) => { const b = document.createElement("button"); b.className = "fr3d-btn"; b.textContent = label; b.type = "button"; b.title = tip; b.onclick = () => { this.toggleResetMenu(); fn(); }; m.append(b); };
    item("Reset this shot", "Clears this shot's track, anchors, keys, graph edits, expression fixes and marks (face points and mask stay, so no new Run). Ctrl+Z undoes.", () => this.resetShot(false));
    item("Reset everything", "Also the line-up, face map and all settings, back to a new node. Ctrl+Z undoes.", () => this.resetShot(true));
    const r = this.resetMenuBtn.getBoundingClientRect(), host = this.root.getBoundingClientRect();
    m.style.left = r.left - host.left + "px"; m.style.top = r.bottom - host.top + 2 + "px";
    this.root.append(m);
    this.resetMenu = m;
  }

  resetShot(all) {
    this.pushUndo({ full: this.getState() });
    if (all) {
      this.shots = {};
      this.tracker.fromJSON({});
      this.tracker.fit = null;
      this.expr?.fromJSON({});
      this.renderPanel?.fromJSON({});
      this.resetRig(true);
      this.openShot(this.shotKey(), { clean: true });
      this.setStatus("Everything reset (Ctrl+Z brings it back)");
    } else {
      this.openShot(this.shotKey(), { clean: true });
      this.setStatus("This shot reset: line it up and track again (Ctrl+Z brings it back)");
    }
    this.opts.onStateChanged?.();
  }

  async uploadVideo(file) {
    const form = new FormData();
    form.append("file", file, file.name);
    this.videoStatus.textContent = `Uploading ${file.name}…`;
    try {
      const res = await fetch(this.opts.apiURL("/facerig3d/video/upload"), { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `server said ${res.status}`);
      await this.refreshVideoList(data.name);
      this.chooseUpload(data.name);
    } catch (err) {
      this.videoStatus.textContent = `Upload failed: ${err?.message || err}`;
      this.videoStatus.dataset.kind = "error";
    }
  }

  setLens(mm, notify = true) {
    if (!Number.isFinite(mm) || mm <= 0) return;
    this.video.lens = mm;
    if (![...this.lensSelect.options].some((o) => Number(o.value) === mm)) {
      const o = document.createElement("option");
      o.value = String(mm);
      o.textContent = `${mm} mm`;
      this.lensSelect.append(o);
    }
    this.lensSelect.value = String(mm);
    this.fit2DCamera();
    if (this.tracker?.raw) this.setStatus("Lens changed: press ▶ Track again so the tracking uses it");
    this.tracker?.syncUI();
    this.requestRender();
    if (notify) this.opts.onStateChanged?.();
  }

  toggleVideoOption(name) {
    this.video[name] = !this.video[name];
    this.syncVideoControls();
    this.requestRender();
    this.opts.onStateChanged?.();
  }

  syncVideoControls() {
    this.ux?.syncStrip();
    this.dimCtl.r.value = String(this.video.dim);
    this.dimCtl.val.textContent = `${this.video.dim}%`;
    this.faceCtl.r.value = String(this.video.faceOpacity);
    this.faceCtl.val.textContent = `${this.video.faceOpacity}%`;
    this.dotsBtn.classList.toggle("fr3d-on", this.video.dots);
    this.video3dBtn.classList.toggle("fr3d-on", this.video.video3d);
    this.maskBtn.classList.toggle("fr3d-on", this.video.maskShow && !!this.maskSet);
    if (this.lensSelect.value !== String(this.video.lens)) this.lensSelect.value = String(this.video.lens);
  }

  // ---------------------------------------------------- timeline & keys ----
  setTiming(frameCount, fps) {
    this.frameCount = Math.max(1, Math.round(Number(frameCount) || 120));
    this.fps = Math.max(0.1, Number(fps) || 24);
    this.syncOutInputs({ frame_count: this.frameCount, fps: this.fps });
    if (this.frame > this.frameCount - 1) this.setFrame(this.frameCount - 1, { quiet: true });
    else this.refreshTimeline();
  }

  syncTimeline() { this.refreshTimeline(); }

  refreshTimeline() {
    this.ux?.updateProblem();
    if (!this.timeline) return;
    this.tracker?.syncUI();
    this.refreshLayerPanel();
    this.updateSteps();
    this.updateCard();
    const k = this.anim.get(this.frame);
    for (const [m, b] of Object.entries(this.interpBtns || {})) b.classList.toggle("fr3d-on", !!k && k.interp === m);
    this.timeline.update({
      frame: this.frame,
      frameCount: this.frameCount,
      fps: this.fps,
      keys: this.anim.keys.map((k) => ({ frame: k.frame, interp: k.interp })),
      keyColor: this.layers.activeLayer.color,
      otherKeys: this.layers.layers.flatMap((l, i) => (i === this.layers.active ? [] : l.anim.keys.map((k) => ({ frame: k.frame, color: l.color })))),
      weightKeys: this.layers.active > 0 ? this.layers.activeLayer.weightTrack.keys.map((k) => k.frame) : [],
      auto: this.autoKey,
      loop: this.loop,
      loopRange: this.loopRange,
      speed: this.speed,
      ghost: this.ghost,
      playing: this.playing,
      canPaste: !!this.clipboard,
      changed: this.poseChanged(),
      videoCount: this.frames?.meta ? this.frames.count : 0,
      quality: this.tracker.quality,
      exprQuality: this.expr?.quality,
      faceKeys: this.expr ? this.expr.keyFrames() : [],
      hiddenRanges: this.tracker.hiddenRanges,
      maskBroken: this.maskSet ? [...this.maskSet.analyse()].map((x, f) => (x ? f : -1)).filter((f) => f >= 0) : [],
      anchors: this.tracker.anchors.map((a) => a.frame),
      frameState: (f) => (this.frames.has(f) ? 2 : this.frames.ready(f) ? 1 : 0),
    });
  }

  currentPose() {
    return { position: this.rig.position.toArray(), quaternion: this.rig.quaternion.toArray(), scale: this.rig.scale.x };
  }

  applyPose(p) {
    if (!p) return;
    this.rig.position.copy(p.position);
    this.rig.quaternion.copy(p.quaternion);
    this.rig.scale.setScalar(p.scale);
  }

  /** Has the face been changed on this frame without keying it? */
  poseChanged() {
    if (!this.modelRoot || !this.layers.anyKeys()) return false;
    const e = this.layers.evaluate(this.frame);
    const tol = 1e-5 * Math.max(1, this.modelRadius);
    return this.rig.position.distanceTo(e.position) > tol
      || this.rig.quaternion.angleTo(e.quaternion) > 1e-4
      || Math.abs(this.rig.scale.x - e.scale) > 1e-5;
  }

  setFrame(f, { quiet = false } = {}) {
    const last = Math.max(0, this.frameCount - 1);
    const nf = Math.min(Math.max(Math.round(Number(f) || 0), 0), last);
    if (nf !== this.frame) this.layers.clearPending(); // un-keyed weight changes don't travel
    this.frame = nf;
    if (this.modelRoot && this.layers.anyKeys() && !this.anyGizmoDragging && !this.drag2d) {
      this.applyPose(this.layers.evaluate(this.frame));
    }
    this.onRigChanged(false);
    this.tracker?.onFrameChanged?.(nf);
    this.expr?.onFrameChanged(nf);
    this.renderPanel?.onFrameChanged(nf);
    if (!quiet && !this.playing) this.opts.onStateChanged?.();
  }

  jumpKey(dir) {
    const f = dir < 0 ? this.anim.prevKey(this.frame) : this.anim.nextKey(this.frame);
    if (f !== null) this.setFrame(f);
  }

  /** Called when the user finishes changing the face (drag end, typed number, ...). */
  afterEdit({ pivot = false } = {}) {
    if (pivot) {
      // moving the pivot isn't a pose change; snap back onto the animation
      if (this.layers.anyKeys()) this.applyPose(this.layers.evaluate(this.frame));
    } else if (!this.layers.anyKeys()) {
      this.layers.rest = poseFrom(this.currentPose()); // no animation yet: this is the pose
      if (this.autoKey && this.modelRoot) this.keyCurrentPose();
    } else if (this.autoKey && this.modelRoot) {
      this.keyCurrentPose();
    }
    this.onRigChanged();
  }

  /** Key what you see into the selected layer (it works out the layer's value). */
  keyCurrentPose() {
    if (this.layers.activeLayer.isTrack) {
      // the Tracking layer is made by Track: hand edits go into Fixes, above it
      this.layers.active = this.tracker.fixesIndex(true);
      this.setStatus(`Edits on tracked frames go into "${this.layers.activeLayer.name}"`);
    }
    if (!this.layers.anyKeys()) this.layers.rest = poseFrom(this.currentPose());
    const r = this.layers.solve(this.layers.active, this.frame, poseFrom(this.currentPose()));
    if (r.error) { this.setStatus(r.error, "error"); return false; }
    this.anim.set(this.frame, r.value);
    return true;
  }

  /** Refuse edits to a locked layer, with a message. */
  layerLocked() {
    const l = this.layers.activeLayer;
    if (!l.lock) return false;
    this.setStatus(`Layer "${l.name}" is locked`, "error");
    return true;
  }

  setKey() {
    if (!this.modelRoot) return;
    this.pushUndo();
    if (!this.keyCurrentPose()) { this.undoStack.pop(); return; }
    this.setStatus(`Key set on frame ${this.frame} (${this.layers.activeLayer.name})`);
    this.afterKeysChanged();
  }

  deleteKey(f = this.frame) {
    if (!this.anim.get(f) || this.layerLocked()) return;
    this.pushUndo();
    this.anim.remove(f);
    this.setStatus(`Key on frame ${f} deleted`);
    this.afterKeysChanged();
  }

  moveKey(from, to) {
    if (!this.anim.get(from) || this.layerLocked()) { this.refreshTimeline(); return; }
    this.pushUndo();
    this.anim.move(from, to);
    this.setStatus(`Key moved: frame ${from} → ${to}`);
    this.afterKeysChanged();
  }

  setInterp(f, mode) {
    if (!this.anim.get(f) || this.layerLocked()) return;
    this.pushUndo();
    this.anim.setInterp(f, mode);
    this.afterKeysChanged();
  }

  copyPose(f = this.frame) {
    if (!this.modelRoot) return;
    // copies the selected layer's own value (so pasting works inside the same kind of layer)
    const k = this.anim.get(f);
    if (k) this.clipboard = { position: [...k.position], quaternion: [...k.quaternion], scale: k.scale };
    else {
      const r = f === this.frame ? this.layers.solve(this.layers.active, f, poseFrom(this.currentPose()), { ignoreLock: true }) : {};
      this.clipboard = r.value || this.layers.layerValue(this.layers.active, f);
    }
    this.setStatus(`Copied the pose of frame ${f}`);
    this.refreshTimeline();
  }

  /** Paste = put the copied pose on that frame as a key. */
  pastePose(f = this.frame) {
    if (!this.modelRoot || !this.clipboard || this.layerLocked()) return;
    this.pushUndo();
    this.frame = Math.min(Math.max(Math.round(f), 0), this.frameCount - 1);
    this.anim.set(this.frame, this.clipboard);
    this.setStatus(`Pasted pose on frame ${this.frame}`);
    this.afterKeysChanged();
  }

  afterKeysChanged() {
    if (this.layers.anyKeys()) this.applyPose(this.layers.evaluate(this.frame));
    this.onRigChanged();
  }

  // ------------------------------------------------------------- layers ----
  refreshLayerPanel() {
    if (!this.layerPanel) return;
    const st = this.layers;
    this.layerPanel.update({
      active: st.active,
      layers: st.layers.map((l, i) => ({
        id: l.id,
        name: l.name,
        mode: l.isTrack ? "track" : l.mode,
        color: l.color,
        mute: l.mute,
        solo: l.solo,
        lock: l.lock,
        plays: st.plays(i),
        keyCount: l.anim.size,
        weight: i === 0 ? 1 : l.weightAt(this.frame),
        weightKeys: l.weightTrack.size,
        weightKeyHere: !!l.weightTrack.get(this.frame),
        weightPending: !!(l.pendingWeight && l.pendingWeight.frame === this.frame),
      })),
    });
  }

  /** Run a layer change as one undo step; fn may return {error}. */
  layerOp(fn, status) {
    this.pushUndo();
    const r = fn();
    if (r && r.error) {
      this.undoStack.pop();
      this.setStatus(r.error, "error");
      this.refreshTimeline();
      return;
    }
    if (status) this.setStatus(typeof status === "function" ? status(r) : status);
    this.afterKeysChanged();
  }

  selectLayer(i) {
    if (i === this.layers.active || !this.layers.layers[i]) return;
    this.layers.active = i;
    this.layers.clearPending();
    this.refreshTimeline();
    this.updateNumbers();
    this.opts.onStateChanged?.();
  }

  toggleLayer(i, prop) {
    const l = this.layers.layers[i];
    if (!l || (prop === "solo" && i === 0)) return;
    this.layerOp(() => { l[prop] = !l[prop]; });
  }

  /** Switch Additive <-> Override, keeping the result the same on its keys. */
  toggleLayerMode(i) {
    const st = this.layers;
    const l = st.layers[i];
    if (!l || i === 0) return;
    if (l.isTrack) { this.setStatus(`"${l.name}" is made by Track (it always replaces what's below it)`, "error"); return; }
    if (l.lock) { this.setStatus(`Layer "${l.name}" is locked`, "error"); return; }
    const to = l.mode === "additive" ? "override" : "additive";
    this.layerOp(() => {
      const force = new Set([i]);
      const targets = l.anim.keys.map((k) => [k, st.composite(k.frame, { force })]);
      l.mode = to;
      for (const [k, target] of targets) {
        const r = st.solve(i, k.frame, target, { force });
        if (r.value) Object.assign(k, { position: r.value.position, quaternion: r.value.quaternion, scale: r.value.scale });
      }
      l.anim._cache = null;
    }, `"${l.name}" is now ${to === "override" ? "Override" : "Additive"}`);
  }

  layerWeightStart(i) {
    const l = this.layers.layers[i];
    if (l && i > 0 && !l.lock && !l.weightTrack.size) this.pushUndo(); // one undo step per slider drag
  }

  layerWeight(i, percent, final) {
    const l = this.layers.layers[i];
    if (!l || i === 0 || l.lock) return;
    const v = percent / 100;
    if (!l.weightTrack.size) {
      l.weight = v; // one weight for the whole shot
    } else if (final && this.autoKey) {
      this.pushUndo();
      l.weightTrack.set(this.frame, v);
      l.pendingWeight = null;
    } else {
      l.pendingWeight = { frame: this.frame, value: v }; // shown orange until keyed
    }
    if (this.layers.anyKeys()) this.applyPose(this.layers.evaluate(this.frame));
    this.onRigChanged(final);
  }

  layerWeightKey(i) {
    const l = this.layers.layers[i];
    if (!l || i === 0) return;
    if (l.lock) { this.setStatus(`Layer "${l.name}" is locked`, "error"); return; }
    this.layerOp(() => {
      l.weightTrack.set(this.frame, l.weightAt(this.frame));
      l.pendingWeight = null;
    }, `Weight of "${l.name}" keyed on frame ${this.frame}`);
  }

  layerWeightKeyDelete(i) {
    const l = this.layers.layers[i];
    if (!l || i === 0 || l.lock || !l.weightTrack.get(this.frame)) return;
    this.layerOp(() => { l.weightTrack.remove(this.frame); }, `Weight key on frame ${this.frame} deleted`);
  }

  renameLayer(i, name) {
    const l = this.layers.layers[i];
    if (!l) return;
    this.layerOp(() => { l.name = name.slice(0, 40); });
  }

  addLayer() {
    if (!this.modelRoot) return;
    this.layerOp(() => this.layers.add(), (l) => `Added "${l.name}" (additive): keys you set now go into it`);
  }

  duplicateLayer() {
    if (!this.modelRoot) return;
    this.layerOp(() => this.layers.duplicate(), (l) => `Duplicated as "${l.name}"`);
  }

  deleteLayer() {
    const i = this.layers.active;
    if (i === 0) return;
    const name = this.layers.activeLayer.name;
    this.layerOp(() => { this.layers.remove(i); }, `Deleted layer "${name}"`);
  }

  moveLayer(dir) {
    const i = this.layers.active;
    if (i === 0) return;
    this.layerOp(() => (this.layers.move(i, dir) ? null : { error: "Can't move that layer further" }));
  }

  mergeLayer() {
    const i = this.layers.active;
    if (i === 0) return;
    const name = this.layers.activeLayer.name;
    const below = this.layers.layers[i - 1].name;
    this.layerOp(() => this.layers.mergeDown(i, { size: this.modelRadius }), (r) => `Merged "${name}" into "${below}" (${r.keys} keys)`);
  }


  toggleTimelineOption(name) {
    if (name === "auto") this.autoKey = !this.autoKey;
    else if (name === "loop") this.loop = !this.loop;
    else if (name === "ghost") this.ghost = !this.ghost;
    this.refreshTimeline();
    this.requestRender();
    this.opts.onStateChanged?.();
  }

  togglePlay() {
    if (this.playing) this.stopPlay();
    else this.startPlay();
  }

  /** The frames playback loops over: the loop part (if set and Loop is on) or the whole clip. */
  playRange() {
    const last = this.frameCount - 1;
    const r = this.loopRange;
    if (this.loop && r && r[1] > r[0]) return [Math.max(0, r[0]), Math.min(last, r[1])];
    return [0, last];
  }

  startPlay() {
    if (!this.modelRoot || this.frameCount < 2) return;
    const [lo0, hi0] = this.playRange();
    if (this.frame >= hi0 || this.frame < lo0) this.frame = lo0;
    this.playing = true;
    this.playT0 = performance.now();
    this.playF0 = this.frame;
    const tick = () => {
      if (!this.playing || this.disposed) return;
      const [lo, last] = this.playRange();
      let f = this.playF0 + Math.floor(((performance.now() - this.playT0) / 1000) * this.fps * this.speed);
      if (f > last) {
        if (this.loop) {
          this.playT0 = performance.now();
          this.playF0 = lo;
          f = lo;
        } else {
          this.setFrame(last, { quiet: true });
          this.stopPlay();
          return;
        }
      }
      if (f !== this.frame) this.setFrame(f, { quiet: true });
      this.playRaf = requestAnimationFrame(tick);
    };
    this.playRaf = requestAnimationFrame(tick);
    this.refreshTimeline();
  }

  setSpeed(sp) {
    this.speed = sp === 0.5 ? 0.5 : 1;
    if (this.playing) { this.playT0 = performance.now(); this.playF0 = this.frame; }
    this.refreshTimeline();
    this.setStatus(this.speed === 1 ? "Normal speed" : "Half speed: easier to check expressions");
  }

  setLoopRange(r) {
    this.loopRange = r && r[1] > r[0] ? [Math.round(r[0]), Math.round(r[1])] : null;
    if (this.loopRange && !this.loop) this.loop = true;
    this.refreshTimeline();
    this.setStatus(this.loopRange ? `Loops frames ${this.loopRange[0]}–${this.loopRange[1]} (Shift+click the timeline to loop everything again)` : "Loops the whole clip");
    this.opts.onStateChanged?.();
  }

  stopPlay() {
    if (!this.playing) return;
    this.playing = false;
    cancelAnimationFrame(this.playRaf);
    this.refreshTimeline();
    this.opts.onStateChanged?.();
  }

  /** Faint previous (blue) / next (green) key poses behind the face in the 2D view. */
  renderGhosts(r) {
    if (!this.ghostMats) {
      const ghost = (color) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.38, depthWrite: false, depthFunc: THREE.EqualDepth });
      this.ghostMats = { depth: new THREE.MeshBasicMaterial({ colorWrite: false }), prev: ghost(0x4da3ff), next: ghost(0x7bd463) };
    }
    const saved = { p: this.rig.position.clone(), q: this.rig.quaternion.clone(), s: this.rig.scale.x };
    const frames = [[this.anim.prevKey(this.frame), this.ghostMats.prev], [this.anim.nextKey(this.frame), this.ghostMats.next]];
    for (const [f, mat] of frames) {
      if (f === null) continue;
      this.applyPose(this.layers.evaluate(f));
      this.scene.updateMatrixWorld(true);
      r.clearDepth();
      this.scene.overrideMaterial = this.ghostMats.depth; // front surface only...
      r.render(this.scene, this.cam2d);
      this.scene.overrideMaterial = mat; // ...then tint it
      r.render(this.scene, this.cam2d);
    }
    this.scene.overrideMaterial = null;
    this.rig.position.copy(saved.p);
    this.rig.quaternion.copy(saved.q);
    this.rig.scale.setScalar(saved.s);
    this.scene.updateMatrixWorld(true);
    r.clearDepth(); // the real face draws on top of the ghosts
  }

  // ------------------------------------------------------- 2D-view edits ----
  on2DPointerDown(e) {
    if (e.target.closest?.("button, input, .fr3d-h2dseg")) return;
    if (e.button === 1 || e.button === 2) { // right / middle drag: pan the zoomed view
      e.preventDefault();
      this.pane2d.setPointerCapture?.(e.pointerId);
      this.pan2d = { x: e.clientX, y: e.clientY };
      this.pane2d.classList.add("fr3d-panning");
      return;
    }
    if (this.tracker.on2DClick(e)) return; // picking a person / clicking fit points
    if (!this.modelRoot || e.button !== 0) return;
    if (this.transform2.dragging || this.box2d.dragging) return; // a handle took this click
    if (e.target.closest?.("button, input, .fr3d-h2dseg")) return; // a button, not a drag
    e.preventDefault();
    this.pane2d.setPointerCapture?.(e.pointerId);
    this.drag2d = {
      mode: e.shiftKey ? "turn" : e.altKey ? "tilt" : "move",
      x: e.clientX,
      y: e.clientY,
      start: this.snapshot(),
    };
  }

  on2DPointerMove(e) {
    if (this.pan2d) {
      if (e.pointerType === "mouse" && e.buttons === 0) { this.end2DDrag(e); return; }
      const s = this.cssScale || 1;
      this.zoom2d.px += (e.clientX - this.pan2d.x) * s;
      this.zoom2d.py += (e.clientY - this.pan2d.y) * s;
      this.pan2d = { x: e.clientX, y: e.clientY };
      this.requestRender();
      return;
    }
    const d = this.drag2d;
    if (!d) return;
    if (e.pointerType === "mouse" && e.buttons === 0) { this.end2DDrag(e); return; }
    const dx = (e.clientX - d.x) * this.cssScale;
    const dy = (e.clientY - d.y) * this.cssScale;
    d.x = e.clientX;
    d.y = e.clientY;
    if (!dx && !dy) return;

    const cam = this.cam2d;
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0).normalize();
    const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1).normalize();
    const fwd = new THREE.Vector3();
    cam.getWorldDirection(fwd);

    if (d.mode === "move") {
      const depth = this.rig.position.clone().sub(cam.position).dot(fwd);
      const frameH = this.frameRect?.h || 1;
      const wpp = (2 * depth * Math.tan((cam.fov * RAD) / 2)) / frameH; // world units per pixel
      this.rig.position.addScaledVector(right, dx * wpp).addScaledVector(up, -dy * wpp);
    } else {
      const speed = 0.5 * RAD; // half a degree per pixel
      const q = new THREE.Quaternion();
      if (d.mode === "turn") {
        q.setFromAxisAngle(up, dx * speed);
        q.multiply(new THREE.Quaternion().setFromAxisAngle(right, dy * speed));
      } else {
        q.setFromAxisAngle(fwd, -dx * speed);
      }
      this.rig.quaternion.premultiply(q);
    }
    this.onRigChanged(false);
  }

  end2DDrag(e) {
    if (this.pan2d) {
      this.pan2d = null;
      this.pane2d.classList.remove("fr3d-panning");
      try { this.pane2d.releasePointerCapture?.(e.pointerId); } catch { /* gone */ }
      return;
    }
    const d = this.drag2d;
    if (!d) return;
    this.drag2d = null;
    try { this.pane2d.releasePointerCapture?.(e?.pointerId); } catch { /* not captured */ }
    this.pushUndo(d.start);
    this.afterEdit();
  }

  on2DWheel(e) {
    e.preventDefault();
    if (!e.altKey) { // the wheel zooms the view at the mouse (trackpad pinch too)
      const dy = e.deltaY || e.deltaX;
      const f = Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015));
      const b = this.stage.getBoundingClientRect();
      const s = this.cssScale || 1;
      this.zoom2DBy(f, (e.clientX - b.left) * s, (e.clientY - b.top) * s);
      return;
    }
    // Alt + wheel: make the face bigger / smaller (as the wheel did before)
    if (!this.modelRoot) return;
    const now = performance.now();
    if (now - this.lastWheelUndo > 600) this.pushUndo();
    this.lastWheelUndo = now;
    const f = Math.exp(-(e.deltaY || e.deltaX) * 0.0015);
    this.rig.scale.setScalar(Math.max(this.rig.scale.x * f, 1e-4));
    this.afterEdit();
  }

  /** Zoom the 2D view by `f`, keeping the point (cx, cy) (stage px) where it is; default: the view's middle. */
  zoom2DBy(f, cx, cy) {
    const zm = this.zoom2d, fr = this.frameRect, pane = this.pane2dRect;
    if (!fr || !pane) return;
    const z = Math.min(ZOOM_MAX, Math.max(1, zm.z * f));
    if (cx === undefined) { cx = pane.x + pane.w / 2; cy = pane.y + pane.h / 2; }
    const u = (cx - fr.x) / fr.w, v = (cy - fr.y) / fr.h; // the frame point under the mouse
    const k = z / zm.z;
    const w = fr.w * k, h = fr.h * k;
    zm.px = cx - u * w + w / 2 - (pane.x + pane.w / 2);
    zm.py = cy - v * h + h / 2 - (pane.y + pane.h / 2);
    zm.z = z;
    this.requestRender();
  }

  fit2DView() {
    this.zoom2d = { z: 1, px: 0, py: 0 };
    this.requestRender();
  }

  // ------------------------------------------------------------- layout ----
  setLayout(layout, notify = true) {
    if (!LAYOUTS.includes(layout)) layout = "split";
    this.layout = layout;
    if (this.tab) this.tabLayouts[this.tab] = layout;
    this.ux?.syncStrip();
    for (const [k, b] of Object.entries(this.layoutBtns)) b.classList.toggle("fr3d-on", k === layout);
    this.applyLayoutStyles();
    if (notify) this.opts.onStateChanged?.();
  }

  /** The layout actually drawn: while the editor is closed only the 2D frame (for the node's preview). */
  get viewLayout() { return this.editorOpen === false ? "2d" : this.layout; }

  applyLayoutStyles() {
    const layout = this.viewLayout;
    const show3d = layout !== "2d";
    const show2d = layout !== "3d";
    this.pane3d.style.display = show3d ? "" : "none";
    this.pane2d.style.display = show2d ? "" : "none";
    // Face tab: its panel is a column on the right; the big board stacks the video over the head
    const sp = this.tab === "face" && this.editorOpen !== false ? this.sidePanel : null;
    const R = sp ? sp.w : 0;
    const full = `calc(100% - ${R}px)`, half = `calc((100% - ${R}px) / 2)`;
    const stack = !!sp?.stack && layout === "split";
    for (const p of [this.pane3d, this.pane2d]) { p.style.top = "0"; p.style.bottom = ""; p.style.height = "100%"; }
    this.pane3d.style.left = "0";
    this.pane3d.style.width = layout === "split" && !stack ? half : full;
    this.pane2d.style.left = layout === "split" && !stack ? half : "0";
    this.pane2d.style.width = layout === "split" && !stack ? half : full;
    if (stack) {
      this.pane2d.style.height = "50%";
      this.pane3d.style.top = "50%";
      this.pane3d.style.height = "50%";
    }
    this.pane2d.classList.toggle("fr3d-divider", layout === "split" && !stack);
    this.pane3d.classList.toggle("fr3d-hdivider", stack);
    if (this.expr?.panel) this.expr.panel.style.visibility = this.editorOpen === false ? "hidden" : "";
    this.ux?.placeStrip();
    this.requestRender();
  }

  /** Output frame size shown in the 2D view. */
  setFrame2D(width, height) {
    const w = Math.max(1, Number(width) || 1280);
    const h = Math.max(1, Number(height) || 720);
    this.syncOutInputs({ frame_width: w, frame_height: h });
    this.outSize = [w, h];
    this.label2d.textContent = `2D view · output frame ${w}×${h}`;
    this.fit2DCamera();
    this.requestRender();
  }

  onResize() {
    const { clientWidth: w, clientHeight: h } = this.stage;
    if (w < 2 || h < 2) return;
    this.renderer.setSize(w, h, false);
    // resizing clears the canvas: draw again right away so nothing flashes blank
    this.renderNow();
  }

  // ------------------------------------------------------------- render ----
  requestRender() {
    if (this.renderQueued || this.disposed) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      if (!this.disposed) this.renderNow();
    });
  }

  renderNow() {
    const W = this.stage.clientWidth;
    const H = this.stage.clientHeight;
    if (W < 2 || H < 2) return;
    const r = this.renderer;
    const stageRect = this.stage.getBoundingClientRect();
    const scale = W / (stageRect.width || W); // undo any CSS zoom on the graph
    this.cssScale = scale;
    const rectOf = (pane) => {
      const b = pane.getBoundingClientRect();
      return { x: (b.left - stageRect.left) * scale, y: (b.top - stageRect.top) * scale, w: b.width * scale, h: b.height * scale };
    };
    const draw = (rect, camera, clearColor) => {
      const y = H - rect.y - rect.h; // WebGL counts from the bottom
      r.setViewport(rect.x, y, rect.w, rect.h);
      r.setScissor(rect.x, y, rect.w, rect.h);
      r.setClearColor(clearColor, 1);
      r.clear();
      if (camera) r.render(this.scene, camera);
    };

    draw({ x: 0, y: 0, w: W, h: H }, null, 0x151515);
    this.updateVideoFrame();

    const layout = this.viewLayout;
    if (layout !== "2d") {
      const rect = rectOf(this.pane3d);
      this.cam3d.aspect = rect.w / Math.max(1, rect.h);
      this.cam3d.updateProjectionMatrix();
      const mapping = this.tracker?.mode === "map"; // Map face: only the model and its points
      this.gizmo.visible = !!this.modelRoot && !mapping;
      this.pivotMarker.visible = !!this.modelRoot && !mapping;
      draw(rect, this.cam3d, 0x202020);
      const gTop = this.root.classList.contains("fr3d-hasstrip") && this.editorOpen !== false ? 42 : GIZMO_MARGIN; // below the view strip
      this.controls.renderGizmo(r, rect.x + rect.w - GIZMO_SIZE - GIZMO_MARGIN, rect.y + gTop, GIZMO_SIZE, H);
    }

    if (layout !== "3d") {
      const pane = rectOf(this.pane2d);
      draw(pane, null, 0x111111);
      const margin = 12;
      const top = 18;
      const aspect = this.outSize[0] / this.outSize[1];
      let fw = pane.w - margin * 2;
      let fh = fw / aspect;
      if (fh > pane.h - margin * 2 - top * 2) {
        fh = pane.h - margin * 2 - top * 2;
        fw = fh * aspect;
      }
      fw = Math.max(1, fw);
      fh = Math.max(1, fh);
      // zoom (editor only): the frame grows around the view's middle, moved by the pan; never leaves the view
      const zm = this.zoom2d;
      const zoomOn = this.editorOpen !== false;
      const z = zoomOn ? zm.z : 1;
      if (zm.z <= 1.0001) { zm.z = 1; zm.px = 0; zm.py = 0; }
      fw *= z; fh *= z;
      const lim = (p, size, view) => Math.max(-(size / 2 + view / 2 - 40), Math.min(size / 2 + view / 2 - 40, p));
      if (z > 1) { zm.px = lim(zm.px, fw, pane.w); zm.py = lim(zm.py, fh, pane.h); }
      const ox = z > 1 ? zm.px : 0, oy = z > 1 ? zm.py : 0;
      const frect = { x: pane.x + (pane.w - fw) / 2 + ox, y: pane.y + (pane.h - fh) / 2 + oy, w: fw, h: fh };
      this.frameRect = frect;
      this.pane2dRect = pane;
      this.zoomVal.textContent = `${Math.round(z * 100)}%`;
      this.zoomBadge.classList.toggle("fr3d-zoomed", z > 1);
      this.cam2d.aspect = aspect;
      this.cam2d.updateProjectionMatrix();
      // the output frame itself: no handles, no pivot dot
      this.gizmo.visible = false;
      this.pivotMarker.visible = false;
      // the frame may be bigger than the view (zoomed): draw it whole, cut to the view
      {
        const y = H - frect.y - frect.h;
        r.setViewport(frect.x, y, frect.w, frect.h);
        const x0 = Math.max(frect.x, pane.x), y0 = Math.max(frect.y, pane.y);
        const x1 = Math.min(frect.x + frect.w, pane.x + pane.w), y1 = Math.min(frect.y + frect.h, pane.y + pane.h);
        r.setScissor(x0, H - y1, Math.max(0, x1 - x0), Math.max(0, y1 - y0));
        r.setClearColor(0x3a3a3a, 1);
        r.clear();
      }
      const bright = 1 - this.video.dim / 100;
      const hasVideo = this.videoLayer.image !== null;
      if (hasVideo) this.videoLayer.draw(r, bright); // the video frame, behind everything
      // before / after wipe: the face only right of the line (the real video on the left)
      const wipeOn = this.wipe.on && hasVideo && !!this.modelRoot && this.editorOpen !== false;
      const clip = {
        x0: Math.max(frect.x, pane.x), y0: Math.max(frect.y, pane.y),
        x1: Math.min(frect.x + frect.w, pane.x + pane.w), y1: Math.min(frect.y + frect.h, pane.y + pane.h),
      };
      const scissor = (x0) => r.setScissor(x0, H - clip.y1, Math.max(0, clip.x1 - x0), Math.max(0, clip.y1 - clip.y0));
      const wx = Math.max(clip.x0, Math.min(clip.x1, frect.x + this.wipe.x * frect.w));
      if (wipeOn) scissor(wx);
      if (this.ghost && this.modelRoot && this.anim.size) this.renderGhosts(r);
      r.clearDepth();
      r.render(this.scene, this.cam2d);
      // face opacity: lay the video back over the face (same result as a see-through face)
      // (Mark face: the model is hidden, so you see her face where you click)
      const faceOp = this.tracker?.mode === "vmark" || this.peek ? 0 : this.video.faceOpacity;
      if (hasVideo && this.modelRoot && faceOp < 100) this.videoLayer.draw(r, bright, 1 - faceOp / 100);
      if (wipeOn) scissor(clip.x0);

      // display-only overlay on top of the frame (never part of the output)
      if (this.modelRoot && this.handles2d === "3d") {
        // handles are sized as a share of the view's height: grow them when the
        // frame is small so they look about as big as in the 3D view
        this.transform2.size = 0.9 * Math.min(Math.max(420 / Math.max(frect.h, 1), 1), 3.5);
        this.gizmo2.visible = true;
        this.pivotMarker2.visible = true;
        r.clearDepth();
        r.render(this.overlay2d, this.cam2d);
      }
      // rect values are already in unzoomed CSS px (the same units as `left`/`top`)
      const css = (rc) => ({ left: `${rc.x}px`, top: `${rc.y}px`, width: `${rc.w}px`, height: `${rc.h}px` });
      const clipT = Math.max(0, pane.y - frect.y), clipL = Math.max(0, pane.x - frect.x);
      const clipB = Math.max(0, frect.y + frect.h - pane.y - pane.h), clipR = Math.max(0, frect.x + frect.w - pane.x - pane.w);
      Object.assign(this.frameBox.style, { display: "block", ...css(frect), clipPath: z > 1 ? `inset(${clipT}px ${clipR}px ${clipB}px ${clipL}px)` : "" });
      const local = { x: frect.x - pane.x, y: frect.y - pane.y, w: frect.w, h: frect.h };
      Object.assign(this.frameHit.style, css(local));
      // the subject mask: light blue, orange where it looks broken (ignored by tracking)
      const maskImg = this.maskSet && this.video.maskShow
        ? this.maskSet.image(this.frame, this.maskSet.isBroken(this.frame) ? [255, 150, 40, 80] : undefined)
        : null;
      this.videoLayer.drawDots(local, this.frame, this.video.dots, {
        view: { x: 0, y: 0, w: pane.w, h: pane.h }, // only the part you can see (zoomed in, the frame is bigger)
        follow: this.tracker.followedAt(this.frame),
        carrier: this.tracker.carrierAt(this.frame),
        under: maskImg ? (g, rc) => { g.imageSmoothingEnabled = true; g.drawImage(maskImg, 0, 0, rc.w, rc.h); } : null,
        overlay: (this.tab === "track" && this.tracker.fitCheck) || this.tracker.mode === "vmark" || this.tracker.marks.has(this.frame)
          ? (g, rc) => {
            if (this.tab === "track" && this.tracker.fitCheck) this.tracker.drawOverlay(g, rc, this.frame);
            this.tracker.drawMarks(g, rc, this.frame);
          }
          : null,
      });
      this.box2d?.update(local);
      this.ux?.placeWipe(local, wipeOn);
      if (this.editorOpen === false) this.updatePreview(frect);
    } else {
      this.frameBox.style.display = "none";
    }
  }

  // ------------------------------------------------------------ cameras ----
  fit3DCamera() {
    // fit the face as it is now (after any move/rotate/scale)
    let r = this.modelRadius;
    const center = new THREE.Vector3();
    if (this.modelRoot) {
      this.scene.updateMatrixWorld(true);
      const sphere = new THREE.Box3().setFromObject(this.modelRoot).getBoundingSphere(new THREE.Sphere());
      if (Number.isFinite(sphere.radius) && sphere.radius > 0) { r = sphere.radius; center.copy(sphere.center); }
    }
    const fov = THREE.MathUtils.degToRad(this.cam3d.fov);
    const dist = (r / Math.sin(fov / 2)) * 1.15;
    const dir = new THREE.Vector3(0.55, 0.3, 1).normalize();
    this.controls.target.copy(center);
    this.cam3d.position.copy(center).addScaledVector(dir, dist);
    this.cam3d.near = Math.max(dist / 1000, 1e-4);
    this.cam3d.far = dist * 100;
    this.cam3d.updateProjectionMatrix();
    this.controls.update();
    this.requestRender();
  }

  fit2DCamera() {
    const r = this.modelRadius;
    const aspect = this.outSize[0] / this.outSize[1];
    this.cam2d.aspect = aspect;
    // lens (full-frame equivalent): the frame's long side covers 36 mm
    const longFov = 2 * Math.atan(18 / Math.max(this.video?.lens || 35, 1));
    const vfov = aspect >= 1 ? 2 * Math.atan(Math.tan(longFov / 2) / aspect) : longFov;
    this.cam2d.fov = THREE.MathUtils.radToDeg(vfov);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * aspect);
    const fov = Math.min(vfov, hfov);
    const dist = (r / Math.sin(fov / 2)) * 1.1;
    this.cam2d.position.set(0, 0, dist);
    this.cam2d.lookAt(0, 0, 0);
    this.cam2d.near = Math.max(dist / 1000, 1e-4);
    this.cam2d.far = dist * 100;
    this.cam2d.updateProjectionMatrix();
    this.cam2d.updateMatrixWorld(true);

    this.screenDist = dist * 1.8; // where the 3D view's video screen sits (behind the face)
    this.camProxy.copy(this.cam2d);
    this.camProxy.far = dist * 0.35;
    this.camProxy.near = dist * 0.02;
    this.camProxy.updateProjectionMatrix();
    this.camProxy.updateMatrixWorld(true);
    this.camHelper.update();
  }

  // -------------------------------------------------------------- state ----
  getState({ bake = false } = {}) {
    const state = {
      version: 2,
      model: this.modelName,
      layout: this.layout,
      tab_layouts: { ...this.tabLayouts },
      wipe_x: this.wipe.x,
      see_through: this.seeThrough,
      tool: this.tool,
      space: this.space,
      handles2d: this.handles2d,
      ui: { tab: this.tab, npanel: !!this.npanelOpen },
      cam3d: {
        position: this.cam3d.position.toArray(),
        target: this.controls.target.toArray(),
      },
      rig: this.modelRoot
        ? {
            // position = where the pivot is in the world; offset = how far it moved from the start
            position: this.rig.position.toArray().map((n) => round(n, 6)),
            offset: this.rig.position.clone().sub(this.pivot).toArray().map((n) => round(n, 6)),
            rotation_deg: [this.rig.rotation.x * DEG, this.rig.rotation.y * DEG, this.rig.rotation.z * DEG].map((n) => round(n, 4)),
            rotation_order: "YXZ",
            quaternion: this.rig.quaternion.toArray().map((n) => round(n, 7)),
            scale: round(this.rig.scale.x, 6),
            pivot: this.pivot.toArray().map((n) => round(n, 6)),
            model_center: (this.modelCenter || [0, 0, 0]).map((n) => round(n, 7)),
            model_radius: round(this.modelRadius, 7),
          }
        : null,
      layers: this.layers.toJSON(),
      shots: this.shots && Object.keys(this.shots).length ? this.shots : undefined, // your other videos' work
      keys: this.layers.base.anim.toJSON(), // Base keys (older readers)
      tracking: this.tracker.toJSON(),
      expressions: this.expr ? this.expr.toJSON(bake) : undefined,
      render: this.renderPanel ? this.renderPanel.toJSON() : undefined,
      video: {
        upload: this.video.upload,
        input_frames: this.video.inputFrames,
        pose: this.video.pose,
        mask: this.video.mask,
        mask_show: this.video.maskShow,
        dim: this.video.dim,
        face_opacity: this.video.faceOpacity,
        lens: this.video.lens,
        dots: this.video.dots,
        video3d: this.video.video3d,
      },
      timeline: {
        frame: this.frame,
        auto_key: this.autoKey,
        loop: this.loop,
        loop_range: this.loopRange,
        ghost: this.ghost,
        view: this.timeline.getView(),
      },
    };
    if (bake) {
      // for the workflow run: a ready-made pose for every frame
      state.animation = {
        fps: this.fps,
        frame_count: this.frameCount,
        row_format: ["px", "py", "pz", "qx", "qy", "qz", "qw", "scale"],
        frames: this.layers.bake(this.frameCount), // the final pose (all layers)
      };
    }
    return state;
  }

  setState(state) {
    if (!state || typeof state !== "object") return;
    this.pendingState = state;
    this.shots = state.shots && typeof state.shots === "object" ? { ...state.shots } : {};
    if (state.tab_layouts && typeof state.tab_layouts === "object") this.tabLayouts = { ...state.tab_layouts };
    if (Number.isFinite(state.wipe_x)) this.wipe.x = Math.min(0.95, Math.max(0.05, state.wipe_x));
    if (Number.isFinite(state.see_through)) this.seeThrough = state.see_through;
    if (state.layout) this.setLayout(state.layout, false);
    if (state.tool) this.setTool(state.tool, false);
    if (state.space && state.space !== this.space) this.toggleSpace();
    if (state.handles2d) this.setHandles2D(state.handles2d, false);
    if (state.ui?.tab) this.setTab(state.ui.tab, false);
    if (state.ui?.npanel) this.toggleNPanel(true, false);
    const vs = state.video;
    if (vs && typeof vs === "object") {
      this.video.dim = Number(vs.dim ?? 0);
      this.video.faceOpacity = Number(vs.face_opacity ?? 100);
      this.video.dots = vs.dots !== false;
      this.video.video3d = vs.video3d !== false;
      if (vs.lens) this.setLens(Number(vs.lens), false);
      this.video.inputFrames = vs.input_frames || null;
      this.video.pose = vs.pose || null;
      this.video.mask = vs.mask || null;
      this.video.maskShow = vs.mask_show !== false;
      this.video.upload = vs.upload || null;
      this.syncVideoControls();
      this.refreshVideoSource();
      this.loadPose(this.video.pose);
      this.loadMask(this.video.mask);
    }
    const tl = state.timeline;
    if (tl) {
      this.autoKey = !!tl.auto_key;
      this.loop = tl.loop !== false;
      this.loopRange = Array.isArray(tl.loop_range) && tl.loop_range.length === 2 ? tl.loop_range.map(Number) : null;
      this.ghost = !!tl.ghost;
      if (tl.view) this.timeline.setView(tl.view);
    }
    if (this.modelRoot && state.model === this.modelName) this.applyPendingState();
  }

  /** Apply saved camera + rig once the matching model is loaded. */
  applyPendingState() {
    const s = this.pendingState;
    this.pendingState = null;
    if (!s || s.model !== this.modelName) return false;
    const c = s.cam3d;
    if (Array.isArray(c?.position) && Array.isArray(c?.target)) {
      this.cam3d.position.fromArray(c.position);
      this.controls.target.fromArray(c.target);
      this.controls.update();
    }
    const rig = s.rig;
    if (rig && Array.isArray(rig.position) && Array.isArray(rig.pivot)) {
      this.restore({
        position: rig.position,
        quaternion: Array.isArray(rig.quaternion)
          ? rig.quaternion
          : new THREE.Quaternion().setFromEuler(new THREE.Euler(...(rig.rotation_deg || [0, 0, 0]).map((d) => d * RAD), "YXZ")).toArray(),
        scale: rig.scale ?? 1,
        pivot: rig.pivot,
      });
    }
    this.layers = s.layers ? LayerStack.fromJSON(s.layers) : LayerStack.fromKeys(s.keys, this.currentPose());
    this.tracker.fromJSON(s.tracking);
    this.expr?.fromJSON(s.expressions);
    this.renderPanel?.fromJSON(s.render);
    this.setFrame(s.timeline?.frame ?? 0, { quiet: true });
    this.requestRender();
    return !!(c && c.position);
  }

  setStatus(text, kind = "") {
    this.status.textContent = text;
    this.status.dataset.kind = kind;
    this.ux?.toast(text, kind);
  }

  // ------------------------------------------------------------ loading ----
  fileURL(name) {
    return this.opts.apiURL("/facerig3d/files/" + name.split("/").map(encodeURIComponent).join("/"));
  }

  /** A 3D-model character's body part follows the Render tab's "Your model's body" (so the views match the pictures). */
  syncModelBody() {
    const b = modelBodyNode(this);
    if (!b || !this.renderPanel) return;
    const on = modelBodyOn(this.renderPanel.s);
    if (b.visible !== on) { b.visible = on; this.requestRender?.(); }
  }

  async loadModel(name) {
    if (!name || name === "none") {
      ++this.loadToken; // cancel anything in flight
      this.clearModel();
      this.modelName = null;
      this.loadingName = null;
      this.empty.style.display = "";
      this.setStatus("No model yet");
      this.onRigChanged(false);
      return;
    }
    if (name === this.modelName && this.modelRoot) return;
    if (name === this.loadingName) return; // already on its way
    const token = ++this.loadToken;
    this.loadingName = name;

    const ext = name.split(".").pop().toLowerCase();
    const url = this.fileURL(name);
    this.setStatus(`Loading ${name}…`);
    try {
      let object;
      if (ext === "glb" || ext === "gltf") {
        object = (await new GLTFLoader().loadAsync(url)).scene;
      } else if (ext === "fbx") {
        object = await new FBXLoader().loadAsync(url);
      } else if (ext === "obj") {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`server said ${res.status}`);
        const text = await res.text();
        const loader = new OBJLoader();
        const mtl = await this.tryLoadMTL(name, text);
        if (mtl) loader.setMaterials(mtl);
        object = loader.parse(text);
      } else {
        throw new Error(`.${ext} files can't be opened yet`);
      }
      if (token !== this.loadToken || this.disposed) { disposeObject(object); return; }
      this.setModel(object, name);
    } catch (err) {
      if (token !== this.loadToken) return;
      console.error("[FaceRig3D] load failed", err);
      this.setStatus(`Could not load ${name}: ${err?.message || err}`, "error");
    } finally {
      if (token === this.loadToken) this.loadingName = null;
    }
  }

  /** Materials for an .obj: the file's own `mtllib` line first, then <same name>.mtl. */
  async tryLoadMTL(name, objText) {
    const folder = name.includes("/") ? name.slice(0, name.lastIndexOf("/") + 1) : "";
    const candidates = [];
    const m = /^\s*mtllib\s+(.+?)\s*$/m.exec(objText || "");
    if (m) candidates.push(folder + m[1].replace(/\\/g, "/"));
    candidates.push(name.replace(/\.obj$/i, ".mtl"));
    for (const mtlName of [...new Set(candidates)]) {
      try {
        const res = await fetch(this.fileURL(mtlName));
        if (!res.ok) continue;
        const loader = new MTLLoader();
        const mtlFolder = mtlName.includes("/") ? mtlName.slice(0, mtlName.lastIndexOf("/") + 1) : "";
        loader.setResourcePath(this.fileURL(mtlFolder).replace(/\/?$/, "/"));
        const mats = loader.parse(await res.text(), "");
        mats.preload();
        return mats;
      } catch {
        /* try the next candidate */
      }
    }
    return null;
  }

  clearModel() {
    for (const g of this.gizmos || []) g.t.detach();
    if (this.modelRoot) {
      this.offset.remove(this.modelRoot);
      disposeObject(this.modelRoot);
      this.modelRoot = null;
    }
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.requestRender();
  }

  setModel(object, name) {
    this.clearModel();
    this.modelName = name;
    this.modelRoot = object;

    // centre the model on its bounding box (the file itself is untouched)
    object.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(object);
    if (box.isEmpty()) throw new Error("the file has no visible geometry");
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    object.position.sub(center);
    this.modelLocalBox = new THREE.Box3(box.min.clone().sub(center), box.max.clone().sub(center));
    this.offset.add(object);
    this.modelRadius = Math.max(box.getBoundingSphere(new THREE.Sphere()).radius, 1e-6);
    this.modelCenter = center.toArray(); // the renderer on Run centres the model the same way

    // grid under the model, scaled to it
    this.scene.remove(this.grid);
    this.grid.geometry.dispose();
    this.grid = new THREE.GridHelper(this.modelRadius * 4, 20, 0x666666, 0x3a3a3a);
    this.grid.layers.set(LAYER_3D_ONLY);
    this.grid.position.y = -size.y / 2;
    this.scene.add(this.grid);

    this.resetRig(true);
    this.layers = new LayerStack();
    this.layers.rest = poseFrom(this.currentPose());
    this.fit2DCamera();
    if (!this.applyPendingState()) this.fit3DCamera();

    this.empty.style.display = "none";
    this.attachGizmo();
    const tris = countTriangles(object);
    this.setStatus(`${name} · ${tris.toLocaleString()} triangles`);
    this.onRigChanged();
    this.tracker?.onModelLoaded(name);
    this.expr?.onModelLoaded();
    this.renderPanel?.onModelLoaded();
    this.syncModelBody();
  }

  async upload(files) {
    const form = new FormData();
    for (const f of files) form.append("file", f, f.name);
    this.setStatus(`Uploading ${files.length} file${files.length > 1 ? "s" : ""}…`);
    try {
      const res = await fetch(this.opts.apiURL("/facerig3d/upload"), { method: "POST", body: form });
      if (!res.ok) throw new Error(`server said ${res.status}`);
      const data = await res.json();
      const rejected = (data.rejected || []).map((r) => `${r.name}: ${r.reason}`);
      const pick = data.models?.[0];
      this.opts.onModelsChanged?.(data.all_models || [], pick);
      if (pick) {
        this.modelName = null; // force reload even if the name matches
        await this.loadModel(pick);
      } else if (data.saved?.length) {
        this.setStatus(`Saved ${data.saved.join(", ")}`);
        const current = this.modelName; // textures may belong to the current model
        if (current) {
          this.pendingState = this.getState(); // keep the pose through the reload
          this.modelName = null;
          await this.loadModel(current);
        }
      }
      if (rejected.length) this.setStatus(rejected.join(" · "), "error");
    } catch (err) {
      console.error("[FaceRig3D] upload failed", err);
      this.setStatus(`Upload failed: ${err?.message || err}`, "error");
    }
  }

  dispose() {
    this.graph?.close();
    if (this.disposed) return;
    if (this.editorOpen) this.closeEditor();
    window.removeEventListener("keydown", this.onWindowKey, true);
    window.removeEventListener("keyup", this.onWindowKeyUp, true);
    window.removeEventListener("blur", this.onWindowBlur);
    this.ux?.dispose();
    this.holder?.remove();
    this.overlay?.remove();
    this.card?.remove();
    this.frames?.dispose();
    this.videoLayer?.dispose();
    this.stopPlay();
    this.disposed = true;
    this.timeline?.dispose();
    window.removeEventListener("pointerup", this.onWindowPointerUp, true);
    window.removeEventListener("pointercancel", this.onWindowPointerUp, true);
    window.removeEventListener("pointermove", this.onWindowPointerMove, true);
    window.removeEventListener("blur", this.onWindowPointerUp);
    this.resizeObserver?.disconnect();
    this.transform?.detach();
    this.transform?.dispose();
    this.transform2?.detach();
    this.transform2?.dispose();
    this.box2d?.dispose();
    this.controls?.dispose();
    this.clearModel();
    this.camHelper?.dispose?.();
    this.grid?.geometry?.dispose();
    this.pivotMarker?.geometry?.dispose();
    this.pivotMarker?.material?.dispose();
    this.renderer?.dispose();
    this.renderer?.forceContextLoss();
    this.root?.remove();
  }
}

// ------------------------------------------------------------- helpers ----
function round(n, d) {
  const f = 10 ** d;
  const v = Math.round(n * f) / f;
  return Object.is(v, -0) ? 0 : v;
}

function countTriangles(object) {
  let n = 0;
  object.traverse((o) => {
    const g = o.geometry;
    if (!o.isMesh || !g) return;
    n += g.index ? g.index.count / 3 : (g.attributes.position?.count || 0) / 3;
  });
  return Math.round(n);
}

function disposeObject(object) {
  object.traverse((o) => {
    o.geometry?.dispose?.();
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) {
      for (const v of Object.values(m)) if (v?.isTexture) v.dispose();
      m.dispose?.();
    }
  });
}

function injectStyles() {
  if (document.getElementById("facerig3d-styles")) return;
  const css = `
.facerig3d{user-select:none;-webkit-user-select:none;-webkit-user-drag:none;display:flex;flex-direction:column;width:100%;height:100%;min-height:300px;box-sizing:border-box;outline:none;
  font:12px/1.3 system-ui,sans-serif;color:var(--input-text,#ddd);background:#151515;border-radius:6px;overflow:hidden}
.facerig3d:focus-visible{box-shadow:0 0 0 1px #5b82bb inset}
.fr3d-bar{display:flex;align-items:center;gap:6px;padding:4px 6px;background:var(--comfy-menu-bg,#262626);flex:0 0 auto;flex-wrap:wrap}
.fr3d-tools,.fr3d-nums{border-top:1px solid rgba(255,255,255,.06)}
.fr3d-btn{background:var(--comfy-input-bg,#333);color:var(--input-text,#ddd);border:1px solid var(--border-color,#4a4a4a);
  border-radius:4px;padding:3px 8px;cursor:pointer;font:inherit}
.fr3d-btn:hover:not(:disabled){filter:brightness(1.25)}
.fr3d-btn:disabled{opacity:.4;cursor:default}
.fr3d-seg{display:flex}.fr3d-seg .fr3d-btn{border-radius:0;margin-left:-1px}
.fr3d-seg .fr3d-btn:first-child{border-radius:4px 0 0 4px;margin-left:0}.fr3d-seg .fr3d-btn:last-child{border-radius:0 4px 4px 0}
.fr3d-btn.fr3d-on{background:#4a6fa5;border-color:#5b82bb;color:#fff}
.fr3d-btn.fr3d-axis-X.fr3d-on{background:#b5403a;border-color:#d0554e}
.fr3d-btn.fr3d-axis-Y.fr3d-on{background:#4a8a3a;border-color:#5fa34d}
.fr3d-btn.fr3d-axis-Z.fr3d-on{background:#3a5fb5;border-color:#4e74d0}
.fr3d-status{opacity:.75;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1 1 120px;min-width:0}
.fr3d-status[data-kind=error]{color:#ff8a7a;opacity:1}
.fr3d-status[data-kind=warn]{color:#ffcf6b;opacity:1}
.fr3d-mappanel{position:absolute;right:10px;top:10px;width:330px;max-height:calc(100% - 20px);overflow:auto;background:rgba(22,23,27,.96);border:1px solid #464850;border-radius:12px;padding:12px 12px 10px;z-index:30;color:#e8e8ee;font-size:12.5px;box-shadow:0 6px 24px rgba(0,0,0,.45);cursor:default}
.fr3d-maphead b{display:block;font-size:17px}.fr3d-maphead span{opacity:.6;font-size:11.5px}
.fr3d-maptop{display:flex;gap:10px;align-items:flex-start;margin:8px 0 6px}.fr3d-maptop svg{flex:0 0 118px;width:118px;height:140px}.fr3d-mapnote{font-size:12px;line-height:1.35;opacity:.9}
.fr3d-maprows{display:flex;flex-direction:column;gap:1px;margin-bottom:8px}
.fr3d-maprow{all:unset;display:flex;align-items:center;gap:6px;padding:3px 6px;border-radius:6px;cursor:pointer;font-size:12.5px;color:#8a8c95}
.fr3d-maprow:hover{background:rgba(255,255,255,.06)}.fr3d-maprow b{width:16px;text-align:right}.fr3d-maprow i{margin-left:auto;font-style:normal;opacity:.6;font-size:11px}
.fr3d-mapmark{width:12px;text-align:center}.fr3d-map-done{color:#3de0ff}.fr3d-map-now{color:#fff;background:rgba(255,45,120,.22);outline:1px solid #ff2d78}.fr3d-map-skip{color:#55575f;text-decoration:line-through}
.fr3d-mapbtns{display:flex;gap:5px;flex-wrap:wrap;margin-top:5px}.fr3d-mapbtns .fr3d-primary{background:#2d69c8;border-color:#4a7fd6;color:#fff}
.fr3d-numgroup{display:flex;align-items:center;gap:3px;margin-right:6px}
.fr3d-numlabel{opacity:.7;margin-right:2px}
.fr3d-num{display:flex;align-items:center;gap:2px;font-size:11px}
.fr3d-num>span{font-weight:600}
.fr3d-num.fr3d-axis-X>span{color:#ff6b62}.fr3d-num.fr3d-axis-Y>span{color:#7bd463}.fr3d-num.fr3d-axis-Z>span{color:#6e9bff}
.fr3d-num input{user-select:text;-webkit-user-select:text;width:62px;background:var(--comfy-input-bg,#333);color:var(--input-text,#ddd);border:1px solid var(--border-color,#4a4a4a);
  border-radius:3px;padding:2px 3px;font:inherit}
.fr3d-num input:disabled{opacity:.4}
.fr3d-stage{position:relative;flex:1 1 auto;min-height:0}
.fr3d-stage.fr3d-drop{outline:2px dashed #5b82bb;outline-offset:-4px}
.fr3d-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none}
.fr3d-pane{position:absolute;top:0;bottom:0;box-sizing:border-box;touch-action:none}
.fr3d-pane.fr3d-divider{border-left:1px solid #000}
.fr3d-pane.fr3d-hdivider{border-top:1px solid #000}
.fr3d-pane2d.fr3d-editable{cursor:move}
.fr3d-navgizmo{position:absolute;top:6px;right:6px;width:100px;height:100px;border-radius:50%;cursor:grab;z-index:2;touch-action:none}
.fr3d-navgizmo:hover{background:rgba(255,255,255,.08)}
.fr3d-framehit{position:absolute;touch-action:none}
.fr3d-pane2d{overflow:hidden}
.fr3d-pane2d .fr3d-help{right:200px}
.fr3d-pane2d.fr3d-panning,.fr3d-pane2d.fr3d-panning *{cursor:grabbing!important}
.fr3d-zoombadge{position:absolute;right:8px;bottom:8px;z-index:4;display:flex;align-items:center;gap:2px;background:rgba(20,21,24,.82);border:1px solid #3a3c43;border-radius:7px;padding:2px;opacity:.55;transition:opacity .15s}
.fr3d-zoombadge:hover,.fr3d-zoombadge.fr3d-zoomed{opacity:1}
.fr3d-zoombadge .fr3d-zbtn{padding:1px 7px;min-width:0}
.fr3d-zval{min-width:42px;text-align:center;font-size:11px;color:#c4c7ce;font-variant-numeric:tabular-nums}
.fr3d-zoombadge:not(.fr3d-zoomed) .fr3d-zbtn:last-child{display:none}
.fr3d-h2dseg{position:absolute;top:3px;right:6px;z-index:3}
.fr3d-h2dseg .fr3d-btn{padding:1px 7px;font-size:11px}
.fr3d-box2d{position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none;z-index:2}
.fr3d-box2d-frame{fill:none;stroke:#7fb0ff;stroke-width:1.2;stroke-dasharray:5 4}
.fr3d-box2d-stem{stroke:#7fb0ff;stroke-width:1.2}
.fr3d-h{pointer-events:all}
.fr3d-h rect,.fr3d-h circle{fill:#fff;stroke:#3d7bff;stroke-width:1.5}
.fr3d-h:hover rect,.fr3d-h:hover circle{fill:#dbe8ff}
.fr3d-h .fr3d-glyph{fill:none;stroke:#1d3e80;stroke-width:1.6;stroke-linecap:round}
.fr3d-h-nw,.fr3d-h-se{cursor:nwse-resize}.fr3d-h-ne,.fr3d-h-sw{cursor:nesw-resize}
.fr3d-h-tilt{cursor:grab}.fr3d-h-turnL,.fr3d-h-turnR{cursor:ew-resize}.fr3d-h-nod{cursor:ns-resize}
.fr3d-h-pivot{cursor:move}
.fr3d-h .fr3d-pivot-dot{fill:#ff9b3d;stroke:#fff;stroke-width:1.5}
.fr3d-h .fr3d-pivot-tick{stroke:#ff9b3d;stroke-width:2}
.fr3d-box2d.fr3d-dragging .fr3d-h{opacity:.85}
.fr3d-nums.fr3d-keyed input{background:#4d4212;border-color:#c9a227}
.fr3d-nums.fr3d-changed input{background:#57300f;border-color:#e07b28}
.fr3d-timeline{position:relative;flex:0 0 auto;background:var(--comfy-menu-bg,#262626);border-top:1px solid rgba(255,255,255,.08)}
.fr3d-timeline.fr3d-disabled{opacity:.45}
.fr3d-tlrow{display:flex;align-items:center;gap:6px;padding:4px 6px;flex-wrap:wrap}
.fr3d-tlbtn{display:inline-flex;align-items:center;justify-content:center;min-height:22px}
.fr3d-tlbtn svg{display:block}
.fr3d-tlframe{width:56px;background:var(--comfy-input-bg,#333);color:var(--input-text,#ddd);border:1px solid var(--border-color,#4a4a4a);
  border-radius:3px;padding:2px 3px;font:inherit;user-select:text;-webkit-user-select:text}
.fr3d-tlinfo{opacity:.7;font-size:11px;white-space:nowrap}
.fr3d-tlspacer{flex:1 1 auto}
.fr3d-btn.fr3d-setkey{border-color:#c9a227}
.fr3d-btn.fr3d-setkey.fr3d-pending{background:#7a4a14;border-color:#e07b28;color:#fff}
.fr3d-btn.fr3d-auto.fr3d-rec{background:#a3262a;border-color:#d04044;color:#fff}
.fr3d-tltrack{position:relative;height:40px;margin:0 6px 6px;border-radius:4px;overflow:hidden;touch-action:none;cursor:col-resize}
.fr3d-tlcanvas{display:block;width:100%;height:40px}
.fr3d-tlmenu{position:absolute;z-index:20;min-width:200px;background:#2b2b2b;border:1px solid #4a4a4a;border-radius:5px;
  box-shadow:0 6px 18px rgba(0,0,0,.5);padding:4px 0;font-size:12px}
.fr3d-tlmenu-head{padding:3px 10px;opacity:.55;font-size:11px}
.fr3d-tlmenu-item{padding:4px 10px;cursor:pointer;white-space:pre}
.fr3d-tlmenu-item:hover{background:#4a6fa5;color:#fff}
.fr3d-tlmenu-item.fr3d-off{opacity:.4;cursor:default}.fr3d-tlmenu-item.fr3d-off:hover{background:none;color:inherit}
.fr3d-tlmenu-sep{height:1px;background:#444;margin:3px 0}
.fr3d-vbar{border-top:1px solid rgba(255,255,255,.06)}
.fr3d-vstatus{flex:1 1 160px}
.fr3d-vstatus[data-kind=hint]{color:#ffcf6b;opacity:1}
.fr3d-resetmenu{position:absolute;z-index:60;display:flex;flex-direction:column;gap:4px;padding:6px;background:#202124;border:1px solid #444;border-radius:6px;box-shadow:0 6px 18px #0008}
.fr3d-select{background:var(--comfy-input-bg,#333);color:var(--input-text,#ddd);border:1px solid var(--border-color,#4a4a4a);
  border-radius:4px;padding:2px 4px;font:inherit;max-width:170px}
.fr3d-slider{display:flex;align-items:center;gap:4px}
.fr3d-slider input[type=range]{width:70px;accent-color:#5b82bb}
.fr3d-sliderval{font-size:10px;opacity:.7;min-width:28px}
.fr3d-dots{position:absolute;pointer-events:none;z-index:1;display:none}
.fr3d-tlwrap{display:flex;flex:0 0 auto;align-items:stretch;background:var(--comfy-menu-bg,#262626);border-top:1px solid rgba(255,255,255,.08)}
.fr3d-tlwrap .fr3d-timeline{flex:1 1 auto;min-width:0;border-top:none}
.fr3d-layers{flex:0 0 330px;display:flex;flex-direction:column;border-right:1px solid rgba(255,255,255,.08);padding:4px 4px 6px 6px;box-sizing:border-box;min-height:96px}
.fr3d-layers.fr3d-disabled{opacity:.45}
.fr3d-lphead{display:flex;align-items:center;gap:3px;margin-bottom:3px}
.fr3d-lptitle{font-weight:600;margin-right:auto;opacity:.85}
.fr3d-lpbtn{padding:1px 6px;font-size:11px}
.fr3d-lplist{overflow-y:auto;max-height:104px;display:flex;flex-direction:column;gap:2px}
.fr3d-lprow{display:flex;align-items:center;gap:3px;padding:2px 3px;border-radius:4px;border:1px solid transparent;cursor:pointer;background:rgba(255,255,255,.03)}
.fr3d-lprow.fr3d-active{border-color:var(--lpcolor,#888);background:rgba(255,255,255,.09)}
.fr3d-lprow.fr3d-muted .fr3d-lpname{opacity:.45;text-decoration:line-through}
.fr3d-lpswatch{width:6px;align-self:stretch;border-radius:2px;flex:0 0 6px}
.fr3d-lprow .fr3d-btn{padding:0 4px;font-size:10px;min-width:18px;line-height:16px}
.fr3d-lpm.fr3d-on{background:#a3262a;border-color:#d04044;color:#fff}
.fr3d-lps.fr3d-on{background:#b58a12;border-color:#d8a51c;color:#fff}
.fr3d-lpl.fr3d-on{background:#555;border-color:#888;color:#fff}
.fr3d-lpname{flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:11px}
.fr3d-lprename{width:100%;font:inherit;font-size:11px;background:var(--comfy-input-bg,#333);color:var(--input-text,#ddd);border:1px solid #5b82bb;border-radius:3px;padding:0 3px}
.fr3d-lpmode{min-width:30px!important}
.fr3d-lpmode.fr3d-ovr{background:#5a3d8a;border-color:#7a58b5;color:#fff}
.fr3d-lpw{width:58px;accent-color:var(--lpcolor,#5b82bb)}
.fr3d-lpwval{font-size:10px;opacity:.7;min-width:26px;text-align:right}
.fr3d-lpwk{color:#777}
.fr3d-lpwk.fr3d-haskeys{color:#d8c07a}
.fr3d-lpwk.fr3d-keyed{background:#4d4212;border-color:#c9a227;color:#ffd75a}
.fr3d-lpwk.fr3d-pending{background:#57300f;border-color:#e07b28;color:#ffb46b}
.facerig3d.fr3d-closed .fm-root,.facerig3d.fr3d-closed .rp-root{display:none!important}
.facerig3d.fr3d-closed .fr3d-stage{display:block!important}
.fr3d-holder{position:fixed;left:-30000px;top:0;width:1100px;height:760px;visibility:hidden;pointer-events:none}
.fr3d-overlay{position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.55);display:flex;align-items:stretch;justify-content:stretch;padding:2.5vh 2.5vw;box-sizing:border-box}
.fr3d-editorbox{flex:1 1 auto;display:flex;border-radius:10px;overflow:hidden;box-shadow:0 10px 40px rgba(0,0,0,.6);min-width:0;min-height:0}
.fr3d-editorbox>.facerig3d{border-radius:10px;min-height:0}
.fr3d-close{display:none}
.facerig3d.fr3d-in-editor .fr3d-close{display:inline-block}
${CARD_CSS}
.fr3d-top{gap:8px}
.fr3d-tabs{display:flex;gap:2px}
.fr3d-tab{border-radius:5px;padding:4px 12px}
.fr3d-tab.fr3d-on{background:#4a6fa5;border-color:#5b82bb;color:#fff}
.fr3d-ctx{min-height:34px}
.facerig3d .fr3d-btn{white-space:nowrap}
.fr3d-sec{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:1 1 auto}
.fr3d-group{display:flex;align-items:center;gap:5px;padding-right:8px;margin-right:2px;border-right:1px solid rgba(255,255,255,.08)}
.fr3d-group:last-child{border-right:none}
.fr3d-hint{font-size:11px;opacity:.6}
.fr3d-anchors{display:flex;gap:3px;align-items:center;max-width:240px;overflow-x:auto;scrollbar-width:thin}
.fr3d-chip{background:#163a42;color:#bff4ff;border:1px solid #2b7f90;border-radius:9px;padding:0 7px;font:11px/16px system-ui,sans-serif;cursor:pointer}
.fr3d-chip.fr3d-chip-hidden{background:#3a3a3a;color:#ddd;border-color:#777}
.fr3d-chip.fr3d-chip-carry{background:#1d3157;color:#cfe0ff;border-color:#5b8def}
.fr3d-chip.fr3d-on{background:#3de0ff;color:#002a33;border-color:#3de0ff}
.fr3d-rangein{width:58px;background:var(--comfy-input-bg,#222);color:inherit;border:1px solid var(--border-color,#4a4a4a);border-radius:4px;padding:2px 4px;font:inherit}
.fr3d-btn.fr3d-primary{background:#2f6d3a;border-color:#3f8f4f;color:#fff}
.fr3d-picking,.fr3d-picking canvas{cursor:crosshair !important}
.fr3d-steps{display:flex;align-items:center;gap:4px;padding:3px 8px;background:rgba(255,255,255,.03);border-top:1px solid rgba(255,255,255,.06);flex:0 0 auto;flex-wrap:wrap}
.fr3d-step{background:none;border:1px solid transparent;color:inherit;opacity:.6;font:inherit;font-size:11px;padding:1px 6px;border-radius:10px;cursor:pointer}
.fr3d-step.fr3d-done{opacity:.9;color:#8fd48a}
.fr3d-step.fr3d-next{opacity:1;border-color:#5b82bb;color:#9cc0ff}
.fr3d-stepsep{opacity:.35}
.fr3d-stephint{margin-left:8px;font-size:11px;opacity:.7}
.fr3d-shelf{position:absolute;left:6px;top:22px;display:flex;flex-direction:column;gap:6px;z-index:2}
.fr3d-shelfgroup{display:flex;flex-direction:column;gap:2px}
.fr3d-shelfgroup .fr3d-btn{width:28px;height:28px;padding:0;display:flex;align-items:center;justify-content:center;border-radius:5px}
.fr3d-npanel{position:absolute;left:44px;top:22px;z-index:6;width:310px;max-height:calc(100% - 36px);overflow:auto;background:#222;border:1px solid #444;border-radius:8px;padding:8px;box-sizing:border-box;box-shadow:0 6px 18px rgba(0,0,0,.45)}
.fr3d-nhead{display:flex;align-items:center;justify-content:space-between;margin-bottom:4px}
.fr3d-nhead .fr3d-btn{padding:0 6px}
.fr3d-ntitle{font-weight:600}
.fr3d-nsub{font-size:11px;opacity:.6;margin:8px 0 4px}
.fr3d-npanel .fr3d-nums{display:flex;flex-direction:column;gap:5px}
.fr3d-npanel .fr3d-numgroup{display:flex;gap:4px;margin:0}
.fr3d-npanel .fr3d-numgroup>.fr3d-numlabel{width:56px;flex:0 0 56px}
.fr3d-npanel .fr3d-num input{width:52px}
.fr3d-outgrid{display:grid;grid-template-columns:1fr 1fr;gap:5px}
.fr3d-outgrid .fr3d-num{justify-content:space-between}
.fr3d-outgrid .fr3d-num input{width:70px}
.fr3d-helpsheet{position:absolute;inset:0;z-index:8;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center}
.fr3d-helpinner{background:#242424;border:1px solid #484848;border-radius:10px;padding:12px 16px;min-width:340px;max-height:90%;overflow:auto}
.fr3d-hsrow{display:flex;gap:10px;padding:2px 0;font-size:12px}
.fr3d-hsrow kbd{flex:0 0 150px;font:11px ui-monospace,monospace;color:#cfe0ff}
.fr3d-label{position:absolute;top:4px;left:8px;opacity:.8;pointer-events:none;font-size:11px}
.fr3d-help{position:absolute;bottom:4px;left:8px;right:8px;opacity:.5;pointer-events:none;font-size:10px}
.fr3d-framebox{position:absolute;border:1px solid rgba(255,255,255,.35);pointer-events:none;box-sizing:border-box}
.fr3d-empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;
  padding:20px;opacity:.6;pointer-events:none}
`;
  const style = document.createElement("style");
  style.id = "facerig3d-styles";
  style.textContent = css;
  document.head.append(style);
}

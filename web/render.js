// Stage R: the Render tab. Settings for the pictures the node makes on Run (for Wan VACE / MiniMax H3 / LTX),
// a preview of one frame of each, the auto prompt, and exports (GLB animation, Live Link Face CSV).
import { GLTFExporter } from "./lib/facerig_three.js";
import { buildH3Workflow, downloadWorkflow, RIG_OUTS } from "./h3workflow.js";

const MODELS = [
  ["wan_vace", "Wan 2.1 / 2.2 VACE", { fps: 16, rule: "4n+1", clip: 81, sizes: ["480p", "720p"] }],
  ["minimax_h3", "MiniMax H3", { fps: 24, rule: "17k+5", clip: 124, sizes: ["1 MP", "0.4 MP"] }],
  ["ltx", "LTX-2.5 / 2.3", { fps: 24, rule: "8n+1", clip: 121, sizes: ["720p", "1080p", "512p"] }],
  ["custom", "Custom (the video's own fps and size)", { fps: 0, rule: "any", clip: 0, sizes: ["video"] }],
];
// [key, label, tip, output name, shown for: "h3" | "all" | "other" | "row" (H3 list row only, no picture)]
const PICS = [
  ["head_cam", "Head-cam", "A steady close-up of the head on every frame: H3 copies the acting from it (<Video 1>)", "head_cam_video", "h3"],
  ["character_sheet", "Character sheet", "Front, side and expression views of your character: H3 keeps the identity from it (<Picture 1>)", "character_sheet", "h3"],
  ["head_over_video", "Head over video", "The head drawn over your video (check the line-up; a reference / first frame for other models)", "head_over_video", "all"],
  ["head_mask", "Head mask", "White where the head is: the area the video model repaints (needed to replace only the head)", "head_mask", "all"],
  ["depth", "Depth", "Near = bright: a depth control picture", "depth", "all"],
  ["normal", "Normal", "Surface direction as colour: a normal control picture", "normal", "other"],
  ["face_points", "Face points", "The 68 face points (+ pupils), and the body from the pose input when you tick it", "face_points", "all"],
  ["audio", "Clip audio", "Your video's sound for the clip's frames (<Audio 1>, and the sound of the saved video)", "audio", "row"],
  ["h3_prompt", "H3 prompt", "The prompt for H3's Reference to Video node, per clip", "h3_prompt", "row"],
];
const VIEWS = [["front", "Front"], ["three_quarter", "¾"], ["side", "Side"]];
const EXPRS = [["smile", "Smile"], ["open", "Open mouth"], ["frown", "Frown"], ["closed", "Eyes closed"], ["surprise", "Surprise"], ["pucker", "Pucker"]];
const STYLE_NOTE = {
  wan_vace: "Wan style: one descriptive paragraph, things in order. The negative is Wan's own default (Chinese).",
  minimax_h3: "H3 Reference to Video style: the six parts of MiniMax's reference prompt guide, written for each clip. It says the face comes from <Picture 1>, the acting from <Video 1> and the sound from <Audio 1>.",
  ltx: "LTX style: one present-tense paragraph, actions in order, physical cues.",
  custom: "A plain descriptive paragraph.",
};
export const RENDER_DEFAULTS = {
  model: "wan_vace", size: null, mask: { grow: 24, soften: 8, neck: true, hair: false },
  range: { mode: "whole", clip: 0, length: 0, overlap: 8 }, body: true, character: "", scene: "",
  mask_preset: "h3",
  model_body: null, // a 3D-model character's body (shoulders, clothes): null = off for H3, on for the others
  h3: { route: "replace", cam: "real", framing: 45, views: ["front", "three_quarter", "side"], exprs: ["smile", "open", "frown", "closed"],
    photos: [], audio: true, faceswap: false },
};
const isH3 = (s) => s.model === "minimax_h3";
/** Does the picked character (made from a 3D model) carry its body (shoulders, clothes) as a separate part? */
export const modelBodyNode = (v) => v.modelRoot?.getObjectByName?.("body") || null;
export const modelBodyOn = (s) => (s.model_body === null || s.model_body === undefined ? !isH3(s) : !!s.model_body);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function button(text, title, fn, cls = "fr3d-btn") {
  const b = el("button", cls, text);
  b.type = "button";
  b.title = title || "";
  b.onclick = fn;
  return b;
}
const clone = (o) => JSON.parse(JSON.stringify(o));

export class RenderPanel {
  constructor(v) {
    this.v = v;
    this.s = clone(RENDER_DEFAULTS);
    this.pic = "head_over_video";
    this.images = {};
    this.info = null;
    this.prompt = { positive: "", negative: "" };
    this.visible = false;
    this.timer = null;
    this.seq = 0;
    injectCSS();
    this.buildControls();
    this.buildPanel();
  }

  api(p) { return this.v.opts.apiURL(p); }

  // ------------------------------------------------------------------ controls row ----
  buildControls() {
    this.previewBtn = button("▶ Preview frame", "Draw this frame of every picture (small) to check them", () => this.refresh(true));
    this.rangeLab = el("span", "fr3d-numlabel", "");
    this.copyBtn = button("Copy prompt", "Copy the prompt to paste it in your own text box", () => this.copy(this.prompt.positive, "Prompt copied"));
    this.h3Btn = button("⇩ H3 workflow", "Your graph plus MiniMax H3's Reference to Video, wired to this node (head-cam, character sheet, audio, prompt, Composite). Drag the file into ComfyUI", () => this.h3Workflow(), "fr3d-btn rp-primary");
    this.controls = [this.previewBtn, this.rangeLab, this.copyBtn, this.h3Btn];
  }

  // ------------------------------------------------------------------ the screen ----
  buildPanel() {
    this.root = el("div", "rp-root");
    this.root.style.display = "none";
    const main = el("div", "rp-main");
    this.big = el("div", "rp-big");
    this.bigLab = el("div", "rp-lab", "Preview");
    this.bigImg = el("img", "rp-img");
    this.bigImg.alt = "";
    this.bigEmpty = el("div", "rp-empty", "Press ▶ Preview frame to see this frame of every picture");
    this.busy = el("div", "rp-busy", "Drawing…");
    this.busy.style.display = "none";
    this.big.append(this.bigImg, this.bigLab, this.bigEmpty, this.busy);
    this.thumbs = el("div", "rp-thumbs");
    this.thumbEls = {};
    for (const [k, label, tip, , when] of PICS) {
      if (when === "row") continue;
      const t = el("div", "rp-thumb");
      t.title = tip;
      const img = el("img");
      img.alt = "";
      const lab = el("span", "rp-tlab", label);
      const on = el("span", "rp-on", "");
      t.append(img, lab, on);
      t.onclick = () => { this.pic = k; this.showPic(); };
      this.thumbs.append(t);
      this.thumbEls[k] = { t, img, on };
    }
    main.append(this.big, this.thumbs);

    const side = el("div", "rp-side");
    this.side = side;
    const head = (t, parent = side, isNew = false) => {
      const h = parent.appendChild(el("div", "rp-h", t));
      if (isNew) h.append(el("span", "rp-new", "H3"));
      return h;
    };
    head("Made for");
    this.modelSel = el("select", "rp-sel");
    for (const [k, label] of MODELS) this.modelSel.append(new Option(label, k));
    this.modelSel.onchange = () => {
      this.s.model = this.modelSel.value; this.s.size = null;
      this.pic = isH3(this.s) ? "head_cam" : "head_over_video";  // show what matters for this model first
      this.syncUI(); this.changed();
    };
    this.sizeSel = el("select", "rp-sel rp-size");
    this.sizeSel.title = "Picture size (about this many pixels, in your video's shape)";
    this.sizeSel.onchange = () => { this.s.size = this.sizeSel.value; this.changed(); };
    const mrow = el("div", "rp-row");
    mrow.append(this.modelSel, this.sizeSel);
    side.append(mrow);
    this.infoEl = el("div", "rp-info", "");
    side.append(this.infoEl);
    this.buildH3(side, head);

    head("Frames");
    this.rangeSeg = el("div", "fr3d-seg");
    this.rangeBtns = {};
    for (const [k, label, tip] of [["whole", "Whole video", "Every picture output holds the whole video (cut it into clips with the 3D Face Rig · Clip node)"],
      ["clip", "One clip", "The outputs hold one clip of a length the model takes"]]) {
      const b = button(label, tip, () => { this.s.range.mode = k; this.syncUI(); this.changed(); });
      this.rangeSeg.append(b);
      this.rangeBtns[k] = b;
    }
    side.append(this.rangeSeg);
    this.clipRow = el("div", "rp-row rp-cliprow");
    const num = (label, key, min, max, tip) => {
      const w = el("label", "rp-num", label);
      const i = el("input");
      i.type = "number"; i.min = String(min); i.max = String(max); i.title = tip;
      i.onchange = () => { this.s.range[key] = Math.max(min, Math.min(max, Math.round(Number(i.value) || 0))) - (key === "clip" ? 1 : 0); this.syncUI(); this.changed(); };
      w.append(i);
      this.clipRow.append(w);
      return i;
    };
    this.clipIn = num("Clip", "clip", 1, 999, "Which clip (1 = the start)");
    this.lenIn = num("Length", "length", 0, 2000, "Frames per clip (0 = the model's usual length). Rounded to a length the model takes");
    this.ovIn = num("Overlap", "overlap", 0, 64, "Frames shared by two clips in a row, so they join smoothly");
    side.append(this.clipRow);

    head("Pictures");
    this.picNote = el("div", "rp-note", "A picture is made only when its output is connected in ComfyUI.");
    side.append(this.picNote);
    this.picRows = {};
    for (const [k, label, , , when] of PICS) {
      const r = el("div", "rp-pic");
      r.dataset.when = when;
      const dot = el("span", "rp-dot");
      r.append(dot, el("span", "", label), el("span", "rp-dim", ""));
      r.onclick = () => { if (when !== "row") { this.pic = k; this.showPic(); } };
      side.append(r);
      this.picRows[k] = { r, dot, note: r.lastChild };
    }
    this.modelBodyRow = el("div", "");
    side.append(this.modelBodyRow);
    this.modelBodyChk = this.check(this.modelBodyRow, "Your model's body (shoulders, clothes)",
      "Your character came from a 3D model with a body. Off: the pictures show its head, hair and neck only, so the video's own body stays (best for a head swap; off by default for MiniMax H3). It stays in the character file either way",
      () => modelBodyOn(this.s), (on) => { this.s.model_body = on; this.v.syncModelBody?.(); this.changed(); });
    this.bodyChk = this.check(side, "Body from the pose input (on Face points)", "Draws the pose node's body (OpenPose colours) under the face points",
      () => this.s.body, (on) => { this.s.body = on; this.changed(); });

    head("Mask edge");
    this.maskSeg = this.seg(side, [["h3", "H3 preset"], ["custom", "Custom"]], () => this.s.mask_preset, (k) => { this.s.mask_preset = k; this.syncUI(); this.changed(); });
    this.maskNote = el("div", "rp-note", "Grow 36 px · soften 8 · neck and hair area · held steady over 4 frames (no flicker at the edge).");
    side.append(this.maskNote);
    this.maskCustom = el("div", "");
    side.append(this.maskCustom);
    const mside = this.maskCustom;
    this.growIn = this.slider(mside, "Grow", 0, 96, () => this.s.mask.grow, (x) => { this.s.mask.grow = x; }, "Make the mask bigger than the head (px at 720p): room for hair and a new jaw line");
    this.softIn = this.slider(mside, "Soften", 0, 48, () => this.s.mask.soften, (x) => { this.s.mask.soften = x; }, "Blur the mask edge (px at 720p) so the new head blends in");
    const crow = el("div", "rp-row");
    mside.append(crow);
    this.steadyIn = this.slider(mside, "Steady", 0, 12, () => this.s.mask.steady || 0, (x) => { this.s.mask.steady = x; }, "Hold the mask over this many frames before and after, so its edge doesn't flicker", " fr");
    this.neckChk = this.check(crow, "Include neck", "Off: the mask stops at the chin line", () => this.s.mask.neck, (on) => { this.s.mask.neck = on; this.changed(); });
    this.hairChk = this.check(crow, "Include hair area", "Grows the mask upward: room for a bigger hair style", () => this.s.mask.hair, (on) => { this.s.mask.hair = on; this.changed(); });

    head("Prompt for the video model");
    this.charIn = this.text(side, "Your character", "e.g. a young woman with short silver hair, freckles", "character");
    this.sceneIn = this.text(side, "Scene (optional)", "e.g. in a softly lit kitchen at night", "scene");
    this.faceswapRow = el("div", "");
    side.append(this.faceswapRow);
    this.faceswapChk = this.check(this.faceswapRow, "Add the Faceswap word (for H3's FaceSwap LoRA)", "Only when you load the FaceSwap LoRA for H3's Reference to Video model",
      () => this.s.h3.faceswap, (on) => { this.s.h3.faceswap = on; this.changed(false); });
    this.posBox = el("textarea", "rp-prompt");
    this.posBox.readOnly = true;
    this.posBox.rows = 8;
    this.posBox.title = "Made from your animation (smiles, glances, head turns...) for the frames being rendered. On Run it comes out of the 'prompt' output";
    side.append(this.posBox);
    const prow = el("div", "rp-row");
    prow.append(button("Copy prompt", "", () => this.copy(this.prompt.positive, "Prompt copied")),
      button("Copy negative", "", () => this.copy(this.prompt.negative, "Negative prompt copied")));
    side.append(prow);
    this.styleNote = el("div", "rp-note", "");
    side.append(this.styleNote);

    head("Export");
    const erow = el("div", "rp-row");
    this.glbBtn = button("⇩ GLB animation (Blender, Maya)", "The head with its motion and face shapes over time, and the render camera (glTF binary)", () => this.download("glb"));
    this.csvBtn = button("⇩ Live Link CSV (Unreal)", "52 face values + head and eye turns per frame, in Live Link Face's CSV layout (Unreal's LiveLinkFaceImporter)", () => this.download("csv"));
    this.h3Btn2 = button("⇩ H3 workflow", this.h3Btn.title, () => this.h3Workflow(), "fr3d-btn rp-primary");
    erow.append(this.h3Btn2, this.glbBtn, this.csvBtn);
    side.append(erow);
    this.msg = el("div", "rp-msg", "");
    side.append(this.msg);
    this.root.append(main, side);
    this.syncUI();
  }

  check(parent, label, tip, get, set) {
    const w = el("label", "rp-chk");
    w.title = tip;
    const i = el("input");
    i.type = "checkbox";
    i.onchange = () => set(i.checked);
    w.append(i, el("span", "", label));
    parent.append(w);
    i._get = get;
    return i;
  }

  slider(parent, label, min, max, get, set, tip, unit = " px") {
    const r = el("div", "rp-slider");
    r.title = tip;
    const i = el("input");
    i.type = "range"; i.min = String(min); i.max = String(max);
    const val = el("span", "rp-dim", "");
    i.oninput = () => { set(Number(i.value)); val.textContent = `${i.value}${unit}`; this.changed(); };
    r.append(el("span", "", label), i, val);
    parent.append(r);
    i._get = get;
    i._val = val;
    i._unit = unit;
    return i;
  }

  seg(parent, items, get, set) {
    const w = el("div", "fr3d-seg rp-seg");
    w._btns = {};
    for (const [k, label, tip] of items) {
      const b = button(label, tip || "", () => set(k));
      w.append(b);
      w._btns[k] = b;
    }
    w._get = get;
    parent.append(w);
    return w;
  }

  chips(parent, items, getList, setList) {
    const w = el("div", "rp-chips");
    w._btns = {};
    for (const [k, label] of items) {
      const b = button(label, "", () => {
        const cur = new Set(getList());
        if (cur.has(k)) cur.delete(k); else cur.add(k);
        setList(items.map(([x]) => x).filter((x) => cur.has(x)));
        this.syncUI();
        this.changed();
      }, "rp-chip");
      w.append(b);
      w._btns[k] = b;
    }
    w._get = getList;
    parent.append(w);
    return w;
  }

  // ------------------------------------------------------------------ the H3 kit ----
  buildH3(side, head) {
    const box = el("div", "rp-h3");
    this.h3Box = box;
    side.append(box);
    const H = () => this.s.h3;
    head("H3 setup", box, true);
    this.routeSeg = this.seg(box, [["replace", "Replace the head in my video", "H3 repaints only the head inside your own video (Fun ControlNet: your video + head mask + face points), then the Composite node pastes it back"],
      ["new", "New shot from this performance", "H3 makes a new shot of your character doing the same acting (Reference to Video only; it won't line up with your video)"]],
    () => H().route, (k) => { H().route = k; this.syncUI(); this.changed(false); });
    this.routeSeg.classList.add("rp-stack");
    this.routeNote = el("div", "rp-note", "");
    box.append(this.routeNote);
    head("Head-cam video", box, true);
    this.camSeg = this.seg(box, [["real", "Real face", "Her real face, cropped steady with the rig's tracking"],
      ["3d", "3D head", "The 3D head with your Face tab expressions, on grey"]], () => H().cam, (k) => { H().cam = k; this.pic = "head_cam"; this.syncUI(); this.changed(); });
    this.framingIn = this.slider(box, "Framing", 0, 100, () => H().framing, (x) => { H().framing = x; }, "How much room around the head: tight … loose", "");
    this.camNote = el("div", "rp-note", "");
    box.append(this.camNote);
    head("Character sheet", box, true);
    this.viewChips = this.chips(box, VIEWS, () => H().views, (l) => { H().views = l; });
    this.exprChips = this.chips(box, EXPRS, () => H().exprs, (l) => { H().exprs = l; });
    const prow = el("div", "rp-row");
    this.photoIn = el("input");
    this.photoIn.type = "file"; this.photoIn.accept = "image/*"; this.photoIn.multiple = true; this.photoIn.style.display = "none";
    this.photoIn.onchange = () => this.uploadPhotos([...this.photoIn.files]);
    this.addPhotoBtn = button("+ Add your photos", "Real photos of your character, placed next to the renders on the sheet", () => this.photoIn.click());
    prow.append(this.addPhotoBtn, this.photoIn);
    box.append(prow);
    this.photoList = el("div", "rp-photos");
    box.append(this.photoList);
    head("Audio", box, true);
    this.audioChk = this.check(box, "Use your video's sound, cut to each clip", "Goes to H3 as <Audio 1> (lip sync and timing) and onto the saved video",
      () => H().audio, (on) => { H().audio = on; this.changed(false); });
    this.audioNote = el("div", "rp-note rp-warn", "");
    box.append(this.audioNote);
  }

  syncH3() {
    const h3 = isH3(this.s);
    const H = this.s.h3;
    this.h3Box.style.display = h3 ? "" : "none";
    this.h3Btn.style.display = h3 ? "" : "none";
    this.h3Btn2.style.display = h3 ? "" : "none";
    this.faceswapRow.style.display = h3 ? "" : "none";
    this.maskSeg.style.display = h3 ? "" : "none";
    const preset = h3 && this.s.mask_preset !== "custom";
    this.maskNote.style.display = preset ? "" : "none";
    this.maskCustom.style.display = preset ? "none" : "";
    for (const w of [this.routeSeg, this.camSeg, this.maskSeg]) {
      const cur = w === this.routeSeg ? ({ ref_cn: "replace", ref: "replace" }[w._get()] || w._get()) : w._get();
      for (const [k, b] of Object.entries(w._btns)) b.classList.toggle("fr3d-on", k === cur);
    }
    for (const w of [this.viewChips, this.exprChips]) {
      const on = new Set(w._get());
      for (const [k, b] of Object.entries(w._btns)) b.classList.toggle("rp-on2", on.has(k));
    }
    this.framingIn.value = String(H.framing ?? 45);
    this.framingIn._val.textContent = H.framing < 34 ? "tight" : H.framing > 66 ? "loose" : "medium";
    this.audioChk.checked = H.audio !== false;
    this.faceswapChk.checked = !!H.faceswap;
    this.camNote.textContent = H.cam === "3d"
      ? "The 3D head with your Face tab edits, on grey. Use it when you changed or added expressions."
      : "Her real face, cropped steady with the rig's tracking. Best when you kept the video's own expressions.";
    const route = { ref_cn: "replace", ref: "replace" }[H.route] || H.route;
    this.routeNote.textContent = route === "new"
      ? "A new shot of your character doing the same acting. H3 chooses the framing, so it won't line up with your video (no Composite)."
      : "H3 repaints only the head inside your video: your video + head mask + face points (needs the Fun ControlNet Union file), then the Composite node pastes it back. Face from the sheet, acting from the head-cam.";
    const silent = this.info && this.info.has_audio === false;
    this.audioNote.textContent = silent ? "Your video has no sound, so H3 makes its own and the prompt leaves out <Audio 1>." : "";
    this.audioNote.style.display = silent ? "" : "none";
    this.photoList.replaceChildren(...(H.photos || []).map((n) => {
      const c = el("span", "rp-photo");
      const im = el("img");
      im.src = this.api(`/facerig3d/refphotos/${encodeURIComponent(n)}`);
      im.alt = "";
      const x = button("✕", "Take this photo off the sheet", () => { H.photos = H.photos.filter((p) => p !== n); this.syncUI(); this.changed(); }, "rp-x");
      c.append(im, x);
      return c;
    }));
    // the pictures and rows this model uses
    let n = 0;
    for (const [k, , , , when] of PICS) {
      const show = when === "all" || (when === "h3" && h3) || (when === "other" && !h3) || (when === "row" && h3);
      if (this.thumbEls[k]) { this.thumbEls[k].t.style.display = show ? "" : "none"; if (show) n++; }
      this.picRows[k].r.style.display = show ? "" : "none";
    }
    this.thumbs.style.gridTemplateColumns = `repeat(${n}, minmax(0, 1fr))`;
    const vis = (k) => this.thumbEls[k] && this.thumbEls[k].t.style.display !== "none";
    if (!vis(this.pic)) this.pic = h3 ? "head_cam" : "head_over_video";
  }

  async uploadPhotos(files) {
    if (!files.length) return;
    const fd = new FormData();
    for (const f of files) fd.append("file", f, f.name);
    try {
      const r = await (await fetch(this.api("/facerig3d/refphotos"), { method: "POST", body: fd })).json();
      const cur = new Set(this.s.h3.photos || []);
      for (const n of r.saved || []) cur.add(n);
      this.s.h3.photos = [...cur].slice(0, 6);
      this.syncUI();
      this.changed();
      this.v.ux?.toast(`${(r.saved || []).length} photo(s) added to the sheet`, "ok");
    } catch (e) {
      this.say(`Photo upload failed: ${e.message || e}`, "warn");
    }
    this.photoIn.value = "";
  }

  /** Your graph + MiniMax H3 wired to this node, as a workflow file to drag into ComfyUI. */
  h3Workflow() {
    const o = this.v.opts;
    let graph = o.graphJSON?.();
    let id = o.nodeId?.();
    if (!graph || id == null) {  // outside ComfyUI (or an old frontend): just this node
      id = 1;
      graph = { last_node_id: 1, last_link_id: 0, nodes: [{ id: 1, type: "FaceRig3D", pos: [0, 0], size: [640, 820], flags: {}, order: 0, mode: 0,
        inputs: [], outputs: RIG_OUTS.map(([name, type]) => ({ name, type, links: [] })), properties: {}, widgets_values: [] }], links: [], groups: [],
      config: {}, extra: {}, version: 0.4 };
    }
    const i = this.info || {};
    try {
      const route = { ref_cn: "replace", ref: "replace" }[this.s.h3.route] || this.s.h3.route;
      const g = buildH3Workflow(graph, id, { route, steps: 30, size: i.size, audio: i.has_audio !== false && this.s.h3.audio !== false,
        clip: this.s.range.mode === "clip" ? this.s.range.clip || 0 : 0 });
      const base = (this.v.modelName || "facerig").split("/").pop().replace(/\.[^.]+$/, "");
      const name = `${base}_H3_workflow.json`;
      this.lastWorkflow = g;
      downloadWorkflow(g, name);
      this.v.updateSteps?.();
      this.v.ux?.toast(`Saved ${name}: drag it into ComfyUI`, "ok");
    } catch (e) {
      this.say(`Workflow failed: ${e.message || e}`, "warn");
    }
  }

  text(parent, label, ph, key) {
    const w = el("label", "rp-text");
    const i = el("input");
    i.type = "text";
    i.placeholder = ph;
    i.oninput = () => { this.s[key] = i.value; this.changed(false); };
    w.append(el("span", "rp-dim", label), i);
    parent.append(w);
    return i;
  }

  syncUI() {
    const s = this.s;
    const m = MODELS.find(([k]) => k === s.model) || MODELS[0];
    this.modelSel.value = m[0];
    this.sizeSel.replaceChildren(...m[2].sizes.map((x) => new Option(x === "video" ? "Video size" : x, x)));
    this.sizeSel.value = s.size && m[2].sizes.includes(s.size) ? s.size : m[2].sizes[0];
    for (const [k, b] of Object.entries(this.rangeBtns)) b.classList.toggle("fr3d-on", k === s.range.mode);
    this.clipRow.style.display = "";
    this.clipIn.parentElement.style.display = s.range.mode === "clip" ? "" : "none";
    this.clipIn.value = String((s.range.clip || 0) + 1);
    this.lenIn.value = s.range.length ? String(s.range.length) : "";
    this.lenIn.placeholder = m[2].clip ? String(m[2].clip) : "all";
    this.ovIn.value = String(s.range.overlap ?? 8);
    for (const i of [this.growIn, this.softIn, this.steadyIn]) { i.value = String(i._get()); i._val.textContent = `${i.value}${i._unit}`; }
    for (const i of [this.bodyChk, this.neckChk, this.hairChk, this.modelBodyChk]) i.checked = !!i._get();
    this.modelBodyRow.style.display = modelBodyNode(this.v) ? "" : "none";
    this.v.syncModelBody?.();
    if (document.activeElement !== this.charIn) this.charIn.value = s.character || "";
    if (document.activeElement !== this.sceneIn) this.sceneIn.value = s.scene || "";
    this.styleNote.textContent = STYLE_NOTE[m[0]] + " Join it with your own prompt (a text concatenate node) or feed it straight to the text encoder.";
    this.syncH3();
    this.syncWired();
    this.showInfo();
    if (this.visible) this.v.updateSteps?.();
  }

  /** Which picture outputs are connected in the graph (only those are made on Run). */
  syncWired() {
    const w = this.v.opts.outputLinks?.() || null;
    for (const [k, , , out] of PICS) {
      const on = w ? !!w[out] : null;
      const row = this.picRows[k];
      row.dot.className = `rp-dot ${on ? "rp-wired" : on === false ? "rp-off" : ""}`;
      row.note.textContent = on ? "connected" : on === false ? "not connected" : "";
      row.r.classList.toggle("fr3d-on", k === this.pic);
      const th = this.thumbEls[k];
      if (!th) continue;
      th.on.textContent = on ? "on" : on === false ? "off" : "";
      th.on.classList.toggle("rp-onoff", on === false);
      th.t.classList.toggle("rp-sel", k === this.pic);
    }
  }

  showInfo() {
    const i = this.info;
    const m = (MODELS.find(([k]) => k === this.s.model) || MODELS[0])[2];
    if (!i) {
      this.infoEl.textContent = m.fps ? `${m.fps} fps · frame counts ${m.rule} · ${m.clip} frames per clip` : "The video's own fps and size";
      this.rangeLab.textContent = "";
      return;
    }
    const [W, H] = i.size;
    const sec = (n) => `${(n / i.fps).toFixed(1)} s`;
    const clip = this.s.range.mode === "clip";
    const what = clip
      ? `clip ${Math.min(this.s.range.clip + 1, i.clips)} of ${i.clips} (frames ${i.start}–${i.start + i.frames - 1}, counts ${m.rule})`
      : i.clips > 1 ? `the whole video: the 3D Face Rig · Clip node cuts it into ${i.clips} clips (counts ${m.rule})` : `the whole video (counts ${m.rule})`;
    const gb = i.gb_per_output;
    this.infoEl.innerHTML = "";
    this.infoEl.append(
      `${i.fps} fps → `, el("b", "", `${i.frames} frames (${sec(i.frames)}), ${W} × ${H}`), ` · ${what}. `,
      el("span", gb > 6 ? "rp-warn" : "", `About ${gb} GB of memory per picture output${gb > 6 ? ": use One clip, a smaller size, or fewer outputs" : ""}.`));
    this.rangeLab.textContent = `${i.frames} frames · ${W}×${H} · ${i.fps} fps`;
  }

  // ------------------------------------------------------------------ server ----
  body() {
    const v = this.v;
    const st = v.getState({ bake: true });
    return {
      state: st, frame: v.frame, frames_id: v.frames?.id || null,
      frame_size: v.outSize ? [v.outSize[0], v.outSize[1]] : undefined, fps: v.fps, count: v.frameCount,
    };
  }

  changed(redraw = true) {
    this.v.opts.onStateChanged?.();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(redraw), redraw ? 350 : 600);
  }

  async refresh(redraw = true) {
    if (!this.v.modelRoot) { this.say("Pick a 3D model in Setup first", "warn"); return; }
    const seq = ++this.seq;
    const body = this.body();
    try {
      const pr = fetch(this.api("/facerig3d/render/prompt"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
      if (redraw) this.busy.style.display = "";
      const pv = redraw
        ? fetch(this.api("/facerig3d/render/preview"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json())
        : null;
      const p = await pr;
      if (seq !== this.seq) return;
      if (!p.error) {
        this.info = p;
        this.prompt = { positive: p.positive, negative: p.negative };
        this.posBox.value = p.positive;
        this.showInfo();
        if (isH3(this.s)) this.syncH3();
      }
      if (pv) {
        const r = await pv;
        if (seq !== this.seq) return;
        this.busy.style.display = "none";
        if (r.error) { this.say(r.error, "warn"); return; }
        this.images = r.images || {};
        this.previewFrame = body.frame;
        this.showPic();
        this.v.updateSteps?.();
        this.say("");
      }
    } catch (e) {
      if (seq === this.seq) { this.busy.style.display = "none"; this.say(`Preview failed: ${e.message || e}`, "warn"); }
    }
  }

  showPic() {
    for (const [k] of PICS) if (this.images[k] && this.thumbEls[k]) this.thumbEls[k].img.src = this.images[k];
    const src = this.images[this.pic];
    this.bigImg.src = src || "";
    this.bigImg.style.display = src ? "" : "none";
    this.bigEmpty.style.display = src ? "none" : "";
    const label = PICS.find(([k]) => k === this.pic)[1];
    this.bigLab.textContent = `Preview · ${label}${src ? ` · frame ${this.previewFrame}` : ""}`;
    this.syncWired();
  }

  say(t, kind) {
    this.msg.textContent = t || "";
    this.msg.className = `rp-msg ${kind ? "rp-" + kind : ""}`;
    if (t) this.v.setStatus?.(t, kind);
  }

  copy(text, done) {
    if (!text) return;
    const ok = () => this.v.ux?.toast(done, "ok");
    navigator.clipboard?.writeText(text).then(ok, () => { this.posBox.select(); document.execCommand?.("copy"); ok(); });
  }

  async download(kind) {
    if (!this.v.modelRoot) { this.say("Pick a 3D model in Setup first", "warn"); return; }
    const b = kind === "glb" ? this.glbBtn : this.csvBtn;
    b.disabled = true;
    try {
      const r = await fetch(this.api(`/facerig3d/export/${kind}`), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(this.body()) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
      const blob = await r.blob();
      const name = (r.headers.get("Content-Disposition") || "").match(/filename="([^"]+)"/)?.[1] || `facerig.${kind}`;
      const a = el("a");
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      this.lastDownload = { name, size: blob.size };
      this.v.ux?.toast(`Saved ${name}`, "ok");
    } catch (e) {
      this.say(`Export failed: ${e.message || e}`, "warn");
    } finally {
      b.disabled = false;
    }
  }

  /** FBX can't be read in Python: save a GLB copy (three.js exporter) for rendering on Run. */
  async saveFbxCopy() {
    const v = this.v;
    const name = v.modelName || "";
    if (!/\.fbx$/i.test(name) || !v.modelRoot) return;
    try {
      // the file's own shapes (the face fix shapes the mesh on the CPU while the editor shows an expression)
      const run = async () => {
        const root = v.modelRoot.clone(true);
        root.position.set(0, 0, 0); root.quaternion.identity(); root.scale.set(1, 1, 1);
        root.updateMatrixWorld(true);
        return new GLTFExporter().parseAsync(root, { binary: true, onlyVisible: true });
      };
      const data = v.expr?.withRest ? await v.expr.withRest(run) : await run();
      const fd = new FormData();
      fd.append("model", name);
      fd.append("file", new Blob([data], { type: "model/gltf-binary" }), "copy.glb");
      const r = await fetch(this.api("/facerig3d/render/fbxcopy"), { method: "POST", body: fd });
      this.fbxCopied = r.ok ? name : null;
    } catch (e) {
      console.warn("[3D Face Rig] FBX render copy failed", e);
    }
  }

  // ------------------------------------------------------------------ hooks ----
  show(on) {
    this.visible = on;
    this.root.style.display = on ? "" : "none";
    if (on) { this.syncUI(); this.refresh(true); }
  }

  onModelLoaded() {
    if (this.modelBodyRow) this.modelBodyRow.style.display = modelBodyNode(this.v) ? "" : "none";
    this.info = null;
    this.images = {};
    this.saveFbxCopy();
    if (this.visible) this.refresh(true);
  }

  onFrameChanged() {
    if (!this.visible) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(true), 250);
  }

  steps() {
    const wired = this.v.opts.outputLinks?.() || {};
    if (isH3(this.s)) {
      return [
        { label: "Pick MiniMax H3", done: true, hint: "MiniMax H3 picked: check the head-cam and the character sheet" },
        { label: "Check head-cam + sheet", done: !!(this.images.head_cam && this.images.character_sheet), hint: "Look at the Head-cam and Character sheet pictures: the face should fill the head-cam" },
        { label: "Get the H3 workflow", done: !!this.lastWorkflow || !!wired.head_cam_video, hint: "Press ⇩ H3 workflow and drag the file into ComfyUI (or wire the H3 outputs yourself)" },
        { label: "Queue", done: false, hint: "Press Queue: one clip at a time (the Clip node's clip number picks which)" },
      ];
    }
    const any = PICS.some(([k, , , out]) => wired[out]) || wired.prompt;
    return [
      { label: "Pick the video model", done: true, hint: "Pick the video model: sizes, fps and frame counts follow it" },
      { label: "Connect the outputs", done: !!any, hint: "Connect the picture outputs you need (and 'prompt') to your video model's nodes in ComfyUI" },
      { label: "Queue", done: false, hint: "Press Queue in ComfyUI: the node makes the pictures on your GPU" },
    ];
  }

  toJSON() { return clone(this.s); }

  fromJSON(r) {
    const d = clone(RENDER_DEFAULTS);
    if (r && typeof r === "object") {
      for (const [k, val] of Object.entries(r)) {
        if (val && typeof val === "object" && !Array.isArray(val) && d[k] && typeof d[k] === "object") Object.assign(d[k], clone(val));
        else d[k] = val;
      }
    }
    this.s = d;
    this.syncUI();
  }
}

function injectCSS() {
  if (document.getElementById("rp-css")) return;
  const s = el("style");
  s.id = "rp-css";
  s.textContent = `
.rp-root{flex:1 1 auto;min-height:0;display:flex;gap:0;background:#1b1c20;border-top:1px solid rgba(255,255,255,.06)}
.rp-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:10px;padding:10px}
.rp-big{position:relative;flex:1 1 auto;min-height:0;background:#121316;border-radius:8px;display:flex;align-items:center;justify-content:center;overflow:hidden}
.rp-img{max-width:100%;max-height:100%;object-fit:contain}
.rp-lab{position:absolute;left:10px;top:10px;background:rgba(0,0,0,.6);color:#eee;font-size:12px;padding:3px 8px;border-radius:4px}
.rp-empty{color:#888;font-size:13px}
.rp-busy{position:absolute;right:10px;top:10px;background:rgba(40,90,200,.85);color:#fff;font-size:12px;padding:3px 8px;border-radius:4px}
.rp-thumbs{flex:0 0 auto;display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;height:120px}
.rp-new{font-size:9px;font-weight:600;color:#0d2a12;background:#7fd69a;border-radius:3px;padding:0 4px;margin-left:6px;letter-spacing:.04em;vertical-align:1px}
.rp-seg{display:flex;margin:4px 0}.rp-seg .fr3d-btn{flex:1}
.rp-seg.rp-stack{flex-direction:column}.rp-seg.rp-stack .fr3d-btn{text-align:left;padding:7px 10px}
.rp-chips{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0}
.rp-chip{background:#26272c;border:1px solid #3a3b42;border-radius:14px;padding:4px 10px;font-size:12px;color:#c9ccd4;cursor:pointer}
.rp-chip.rp-on2{background:#23345e;border-color:#4f86f7;color:#dfe8ff}
.rp-photos{display:flex;flex-wrap:wrap;gap:6px}
.rp-photo{position:relative;width:54px;height:54px;border-radius:6px;overflow:hidden;background:#121316}
.rp-photo img{width:100%;height:100%;object-fit:cover}
.rp-x{position:absolute;right:2px;top:2px;width:18px;height:18px;padding:0;border:0;border-radius:9px;background:rgba(0,0,0,.65);color:#fff;font-size:10px;cursor:pointer}
.fr3d-btn.rp-primary{background:#3567d6;border-color:#3567d6;color:#fff}
.rp-thumb{position:relative;background:#121316;border:2px solid transparent;border-radius:7px;overflow:hidden;cursor:pointer;display:flex;align-items:center;justify-content:center}
.rp-thumb.rp-sel{border-color:#4f86f7}
.rp-thumb img{max-width:100%;max-height:100%;object-fit:contain}
.rp-tlab{position:absolute;left:6px;bottom:5px;font-size:11px;color:#eee;background:rgba(0,0,0,.55);padding:1px 5px;border-radius:3px}
.rp-on{position:absolute;right:5px;top:5px;font-size:10px;color:#fff;background:#2f8f4f;padding:0 5px;border-radius:3px}
.rp-on:empty{display:none}
.rp-on.rp-onoff{background:#555}
.rp-side{flex:0 0 380px;overflow-y:auto;padding:10px 14px 16px;border-left:1px solid rgba(255,255,255,.06);color:#ddd;font-size:13px}
.rp-h{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#9aa;margin:14px 0 6px}
.rp-h:first-child{margin-top:2px}
.rp-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:4px 0}
.rp-sel{background:#26272c;color:#eee;border:1px solid #3a3b42;border-radius:6px;padding:6px 8px;flex:1 1 auto}
.rp-size{flex:0 0 96px}
.rp-info,.rp-note{color:#9a9ca4;font-size:12px;line-height:1.45;margin:4px 0}
.rp-info b{color:#ddd}
.rp-warn{color:#f0b35a}
.rp-num{display:flex;align-items:center;gap:4px;color:#aaa;font-size:12px}
.rp-num input{width:58px;background:#26272c;color:#eee;border:1px solid #3a3b42;border-radius:5px;padding:3px 5px}
.rp-pic{display:flex;align-items:center;gap:8px;padding:3px 6px;border-radius:5px;cursor:pointer}
.rp-pic:hover{background:rgba(255,255,255,.05)}
.rp-pic.fr3d-on{background:rgba(79,134,247,.18)}
.rp-pic .rp-dim{margin-left:auto}
.rp-dot{width:9px;height:9px;border-radius:50%;background:#555;flex:0 0 auto}
.rp-dot.rp-wired{background:#3fbf6a}
.rp-dim{color:#888;font-size:12px}
.rp-chk{display:flex;align-items:center;gap:6px;margin:4px 0;cursor:pointer}
.rp-slider{display:grid;grid-template-columns:60px 1fr 48px;align-items:center;gap:8px;margin:3px 0}
.rp-slider .rp-dim{text-align:right}
.rp-text{display:flex;flex-direction:column;gap:2px;margin:5px 0}
.rp-text input{background:#26272c;color:#eee;border:1px solid #3a3b42;border-radius:6px;padding:6px 8px}
.rp-prompt{width:100%;box-sizing:border-box;background:#202126;color:#ddd;border:1px solid #3a3b42;border-radius:6px;padding:8px;font:12px/1.45 system-ui,sans-serif;resize:vertical;margin-top:6px}
.rp-msg{font-size:12px;color:#9a9ca4;margin-top:8px}
.rp-msg.rp-warn{color:#f0b35a}
`;
  document.head.append(s);
}

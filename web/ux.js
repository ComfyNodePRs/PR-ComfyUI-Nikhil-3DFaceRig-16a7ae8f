// Stage UX1: the friendlier editor.
//   view strip (every tab): 3D | 2D · 3D · 2D, face see-through (eye / T), dim video, before / after wipe, hold Q to peek
//   numbered tabs (✓ when done, faded with a reason), one guidance sentence + Next step, Reset this tab
//   Beginner / Expert (Beginner: one main button per tab, the rest under More ▾, expert-only things hidden)
//   ⚙ menu: level, UI size, Keys and mouse (Our own / Maya / Blender / Custom), tour, shortcuts
//   fading messages, "Saved in node", empty states, Next problem, shortcuts sheet from the keymap

import { keymap, ACTIONS, PRESETS, MOUSE, prettyCombo, comboOf } from "./keymap.js";

const TAB_ORDER = ["setup", "line", "track", "anim", "face", "render"];
const TAB_NAME = { morph: "Face morph", setup: "Setup", line: "Line up", track: "Track", anim: "Animate", face: "Face", render: "Render" };
const LS = {
  get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
// Beginner: plainer words on a few buttons (the tooltips stay)
const PLAIN_WORDS = { "Map face": "Show face points", "Map face ✓": "Face points ✓", "Mapping…": "Marking points…" };
const PLAIN = [
  [(v) => v.expr?.neutralBtn, "Relaxed face = this frame"],
  [(v) => v.expr?.autoBtn, "Find relaxed face"],
  [(v) => v.expr?.showBtn, "Show video's expression"],
];

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}
function button(label, title, fn, cls = "") {
  const b = el("button", `fr3d-btn ${cls}`.trim(), label);
  b.type = "button";
  if (title) b.title = title;
  b.onclick = fn;
  return b;
}

export class UX {
  constructor(v) {
    this.v = v;
    injectCSS();
    this.level = LS.get("fr3d.level", "beginner") === "expert" ? "expert" : "beginner";
    this.size = ["s", "m", "l"].includes(LS.get("fr3d.size", "m")) ? LS.get("fr3d.size", "m") : "m";
    this.capturingKey = null;
    this.moved = []; // [{el, home (comment node)}] for Beginner's More menus
    this.buildStrip();
    this.buildWipe();
    this.buildToast();
    this.buildTopBar();
    this.buildGuide();
    this.buildEmpty();
    this.buildProblem();
    this.buildMore();
    this.wrapStateChanged();
    // the keys dialog waits for a key: catch it before the editor does
    this.onCaptureKey = (e) => {
      if (!this.capturingKey) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.gotKey(e);
    };
    window.addEventListener("keydown", this.onCaptureKey, true);
    this.offKeymap = keymap.onChange(() => this.applyKeymap());
    this.onDocDown = (e) => {
      if (this.menu && !this.menu.contains(e.target) && !e.target.closest?.(".fr3d-gear, .fr3d-morebtn")) this.closeMenu();
    };
    document.addEventListener("pointerdown", this.onDocDown, true);
    this.applyLevel();
    this.applySize();
    this.applyKeymap();
  }

  dispose() {
    window.removeEventListener("keydown", this.onCaptureKey, true);
    document.removeEventListener("pointerdown", this.onDocDown, true);
    this.offKeymap?.();
    clearTimeout(this.toastTimer);
  }

  // ================================================================ view strip ====
  buildStrip() {
    const v = this.v;
    const s = (this.strip = el("div", "fr3d-strip"));
    for (const t of ["pointerdown", "mousedown", "wheel", "dblclick"]) s.addEventListener(t, (e) => e.stopPropagation());
    // layout switch (moved here from Setup)
    const seg = v.layoutBtns.split.parentElement;
    seg.classList.add("fr3d-stripseg");
    v.layoutBtns.split.textContent = "3D | 2D";
    v.layoutBtns.split.title = "Both views (V)";
    v.layoutBtns["3d"].title = "Only the 3D view (V)";
    v.layoutBtns["2d"].title = "Only the 2D view: what the output looks like (V)";
    // face see-through
    this.eyeBtn = button("👁", "Face see-through on / off (T): flips between solid and your value", () => v.toggleSeeThrough(), "fr3d-eye");
    v.faceCtl.wrap.querySelector(".fr3d-numlabel").textContent = "Face";
    v.faceCtl.wrap.title = "How solid the 3D face is: lower it to see the video through it. T = quick switch · hold Q = hide it";
    v.faceCtl.r.addEventListener("input", () => this.syncStrip());
    const faceBox = el("div", "fr3d-stripitem");
    faceBox.append(this.eyeBtn, v.faceCtl.wrap);
    // video dim
    v.dimCtl.wrap.querySelector(".fr3d-numlabel").textContent = "Dim";
    v.dimCtl.wrap.title = "Darken the video so the 3D face stands out";
    // wipe
    this.wipeBtn = button("⇔ Wipe", "Before / after: drag the line across the 2D view. Left = the real video, right = the 3D face (B)", () => v.toggleWipe(), "fr3d-wipebtn");
    const sep = () => el("span", "fr3d-stripsep");
    s.append(seg, sep(), faceBox, sep(), v.dimCtl.wrap, sep(), this.wipeBtn);
    v.stage.append(s);
    // the view's labels / nav gizmo sit below the strip
    v.root.classList.add("fr3d-hasstrip");
  }

  /** Keep the strip centred over the views (not over the Face tab's panel). */
  placeStrip() {
    const sp = this.v.tab === "face" && this.v.editorOpen !== false ? this.v.sidePanel : null;
    const R = sp ? sp.w : 0;
    this.strip.style.left = `calc((100% - ${R}px) / 2)`;
  }

  syncStrip() {
    const v = this.v;
    if (!this.strip) return;
    const op = v.video.faceOpacity;
    this.eyeBtn.classList.toggle("fr3d-on", op < 100 || v.peek);
    this.eyeBtn.textContent = v.peek ? "🙈" : "👁";
    this.wipeBtn.classList.toggle("fr3d-on", v.wipe.on);
    this.placeStrip();
  }

  // ================================================================ wipe line ====
  buildWipe() {
    const v = this.v;
    const w = (this.wipeEl = el("div", "fr3d-wipe"));
    const knob = el("div", "fr3d-wipeknob", "⇔");
    const a = el("span", "fr3d-wipetag fr3d-wl", "video");
    const b = el("span", "fr3d-wipetag fr3d-wr", "3D face");
    w.append(knob, a, b);
    w.title = "Drag the line: left = the real video, right = the 3D face";
    let drag = null;
    w.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      drag = { id: e.pointerId };
      try { w.setPointerCapture(e.pointerId); } catch { /* fine */ }
    });
    w.addEventListener("pointermove", (e) => {
      if (!drag || !this.wipeLocal) return;
      if (e.buttons === 0) { drag = null; return; }
      const pr = v.pane2d.getBoundingClientRect();
      const s = v.cssScale || 1;
      const x = (e.clientX - pr.left) * s;
      const L = this.wipeLocal;
      v.wipe.x = Math.min(0.98, Math.max(0.02, (x - L.x) / L.w));
      v.requestRender();
    });
    const end = () => { if (drag) { drag = null; v.opts.onStateChanged?.(); } };
    w.addEventListener("pointerup", end);
    w.addEventListener("pointercancel", end);
    w.style.display = "none";
    v.pane2d.append(w);
  }

  placeWipe(local, on) {
    this.wipeLocal = local;
    if (!on) { this.wipeEl.style.display = "none"; return; }
    const pw = this.v.pane2d.clientWidth;
    const x = Math.min(pw, Math.max(0, local.x + this.v.wipe.x * local.w));
    Object.assign(this.wipeEl.style, { display: "block", left: `${x}px`, top: `${Math.max(0, local.y)}px`, height: `${Math.min(this.v.pane2d.clientHeight, local.y + local.h) - Math.max(0, local.y)}px` });
  }

  // =================================================================== toasts ====
  buildToast() {
    this.toastEl = el("div", "fr3d-toast");
    this.toastText = el("span", "fr3d-toasttext");
    this.toastBtn = button("Undo", "", null, "fr3d-toastbtn");
    this.toastX = button("✕", "Close", () => this.hideToast(), "fr3d-toastx");
    this.toastEl.append(this.toastText, this.toastBtn, this.toastX);
    this.toastEl.style.display = "none";
    this.v.stage.append(this.toastEl);
  }

  /** A short message that fades (warnings stay longer, errors until closed). action: {label, run}. */
  toast(text, kind = "", action = null) {
    if (!this.toastEl || !text) return;
    clearTimeout(this.toastTimer);
    this.toastText.textContent = text;
    this.toastEl.dataset.kind = kind || "";
    this.toastBtn.style.display = action ? "" : "none";
    if (action) {
      this.toastBtn.textContent = action.label;
      this.toastBtn.onclick = () => { action.run(); this.hideToast(); };
    }
    this.toastEl.style.display = "";
    this.toastEl.classList.remove("fr3d-fade");
    const ms = kind === "error" ? 0 : action ? 9000 : kind === "warn" ? 7000 : 3800;
    if (ms) this.toastTimer = setTimeout(() => this.toastEl.classList.add("fr3d-fade"), ms);
  }

  hideToast() { this.toastEl.style.display = "none"; }

  // ================================================================ top bar ====
  buildTopBar() {
    const v = this.v;
    const top = v.closeBtn.parentElement;
    this.saved = el("span", "fr3d-saved", "✓ Saved in node");
    this.saved.title = "Your changes are kept in this node. Save the workflow (Ctrl+S in ComfyUI) to keep them on disk";
    this.gearBtn = button("⚙", "Settings: Beginner / Expert, UI size, keys and mouse (Maya, Blender, your own), tour", () => this.toggleGear(), "fr3d-gear");
    top.insertBefore(this.saved, v.undoBtn);
    top.insertBefore(this.gearBtn, v.helpBtn);
    // numbered tabs: the number / ✓ is drawn by CSS (data-n), so the tab's text stays its name
    TAB_ORDER.forEach((k, i) => { const b = v.tabBtns[k]; if (b) b.dataset.n = String(i + 1); });
  }

  wrapStateChanged() {
    const v = this.v;
    const orig = v.opts.onStateChanged;
    v.opts.onStateChanged = (...a) => {
      const r = orig?.(...a);
      this.pingSaved();
      return r;
    };
  }

  pingSaved() {
    if (!this.saved) return;
    this.saved.classList.add("fr3d-flash");
    clearTimeout(this.savedTimer);
    this.savedTimer = setTimeout(() => this.saved.classList.remove("fr3d-flash"), 1200);
  }

  // =============================================================== guidance ====
  buildGuide() {
    const v = this.v;
    const g = (this.guide = el("div", "fr3d-guide"));
    this.guideIcon = el("span", "fr3d-guideicon", "💡");
    this.guideText = el("span", "fr3d-guidetext", "");
    this.resetBtn = button("⟲ Reset this tab", "", () => this.resetTab(), "fr3d-resettab");
    this.nextBtn = button("Next →", "", () => this.goNext(), "fr3d-nexttab");
    g.append(this.guideIcon, this.guideText, el("span", "fr3d-grow"), this.resetBtn, this.nextBtn);
    v.stepsBar.after(g);
    v.stepsBar.style.display = "none"; // still filled (the hints come from it), not shown
  }

  /** What each tab needs / has done. */
  tabState() {
    const v = this.v;
    const hasModel = !!v.modelRoot;
    const hasVideo = !!v.frames?.meta && !v.frames.meta.gone;
    const keys = v.layers.layers.reduce((n, l) => n + (l.isTrack ? 0 : l.anim.size), 0);
    const tracked = v.layers.trackIndex >= 0;
    const isChar = /(^|\/)facerig3d\/characters\//.test(v.modelName || "");
    const read = !!(v.expr?.raw && v.expr.framesId === v.expr.currentFramesId?.());
    return {
      morph: { done: isChar },
      setup: { done: hasModel && hasVideo },
      line: { done: keys > 0 || (v.tracker?.anchors?.length || 0) > 0, lock: !hasModel && "Pick a 3D model in Setup first" },
      track: { done: tracked, lock: !hasModel ? "Pick a 3D model in Setup first" : !hasVideo && "Tracking needs a video: add one in Setup" },
      anim: { done: keys > 1, lock: !hasModel && "Pick a 3D model in Setup first" },
      face: { done: read, lock: !hasModel ? "Pick a 3D model in Setup first" : !hasVideo && "Reading expressions needs a video: add one in Setup" },
      render: { done: false, lock: !hasModel && "Pick a 3D model in Setup first" },
    };
  }

  /** After anything changes: tabs, guidance sentence, Next, main button, empty state, Next problem. */
  refresh() {
    const v = this.v;
    if (!this.guide) return;
    const st = this.tabState();
    TAB_ORDER.forEach((k, i) => {
      const b = v.tabBtns[k];
      if (!b) return;
      const s = st[k];
      b.dataset.n = s.done ? "✓" : String(i + 1);
      b.classList.toggle("fr3d-tdone", !!s.done);
      b.classList.toggle("fr3d-tlock", !!s.lock && k !== v.tab);
      b.title = s.lock ? `🔒 ${s.lock}` : `${i + 1} · ${TAB_NAME[k]}${s.done ? " (done)" : ""}`;
    });
    const tab = v.tab;
    this.guideText.textContent = v.stepNextHint || "";
    const i = TAB_ORDER.indexOf(tab);
    const nk = TAB_ORDER[i + 1];
    this.nextBtn.style.display = nk ? "" : "none";
    if (nk) {
      this.nextBtn.textContent = `Next: ${TAB_NAME[nk]} →`;
      this.nextBtn.classList.toggle("fr3d-go", !!st[tab]?.done);
      this.nextBtn.title = st[tab]?.done ? `This tab is done: go to ${TAB_NAME[nk]}` : `Go to ${TAB_NAME[nk]} (this tab isn't finished yet)`;
    }
    const canReset = { morph: true, line: !!v.modelRoot, anim: !!v.modelRoot, face: !!v.expr, render: !!v.renderPanel };
    this.resetBtn.style.display = canReset[tab] ? "" : "none";
    this.resetBtn.title = {
      morph: "Put every shape slider back to the middle (Undo shape brings it back)",
      line: "Put the face back to no move, no turn, size 1 on this frame (Ctrl+Z brings it back)",
      anim: "Delete every key of the selected layer (Ctrl+Z brings them back)",
      face: "Remove your face fixes and put the expression settings back to the start (Ctrl+Z brings them back)",
      render: "Put the render settings back to the start (model, size, frames, mask edge, prompt text)",
    }[tab] || "";
    this.markMain(st);
    this.updateEmpty();
    this.updateProblem();
  }

  /** The tab's main button: blue and a bit bigger. */
  markMain(st) {
    const v = this.v;
    let main = null;
    const tab = v.tab;
    if (tab === "setup") main = !v.modelRoot ? v.uploadBtn : !(v.frames?.meta && !v.frames.meta.gone) ? v.videoUploadBtn : null;
    else if (tab === "line") main = st.line.done ? null : v.autoLineBtn;
    else if (tab === "track") main = st.track.done ? null : v.tracker?.trackBtn;
    else if (tab === "face") main = st.face.done ? null : v.expr?.readBtn;
    else if (tab === "render") main = v.renderPanel?.previewBtn || null;
    if (this.mainEl && this.mainEl !== main) this.mainEl.classList.remove("fr3d-primary");
    this.mainEl = main;
    main?.classList.add("fr3d-primary");
  }

  goNext() {
    const i = TAB_ORDER.indexOf(this.v.tab);
    const nk = TAB_ORDER[i + 1];
    if (nk) this.v.setTab(nk);
  }

  onTab(key) {
    const s = this.tabState()[key];
    if (s?.lock) this.toast(`${TAB_NAME[key]}: ${s.lock}`, "warn");
    this.closeMenu();
    this.placeStrip();
    this.refresh();
  }

  resetTab() {
    const v = this.v;
    const tab = v.tab;
    if (tab === "render") {
      const old = v.renderPanel.toJSON();
      v.renderPanel.fromJSON(null);
      v.renderPanel.changed();
      this.toast("Render settings back to the start", "", { label: "Undo", run: () => { v.renderPanel.fromJSON(old); v.renderPanel.changed(); } });
      this.refresh();
      return;
    }
    v.pushUndo();
    if (tab === "line") {
      v.resetRig(false);
      v.afterEdit();
      this.toast("Face put back to no move, no turn, size 1", "", { label: "Undo", run: () => v.undo() });
    } else if (tab === "anim") {
      const a = v.anim;
      const n = a.size;
      for (const k of [...a.keys]) a.remove(k.frame);
      v.onRigChanged();
      this.toast(`Deleted ${n} key${n === 1 ? "" : "s"} of the selected layer`, "", { label: "Undo", run: () => v.undo() });
    } else if (tab === "face") {
      const x = v.expr;
      x.fix = { keys: {}, strength: 1, mute: false };
      x.settings.neutral = null;
      x.settings.strength = {};
      x.settings.smooth = {};
      x.fromJSON({ ...x.toJSON(), strength: {}, smooth: {}, neutral: null, fixes: x.fix, limit: 1, gaze_boost: undefined });
      this.toast("Face tab reset: fixes and settings back to the start", "", { label: "Undo", run: () => v.undo() });
    }
    v.opts.onStateChanged?.();
    this.refresh();
  }

  // ============================================================ empty states ====
  buildEmpty() {
    const v = this.v;
    const card = (this.emptyCard = el("div", "fr3d-emptycard"));
    card.innerHTML = `<div class="fr3d-emptyicon">🎬</div><b>Drop your video here</b><span>or click to choose a file · or connect a video to the node's images input and Run</span>`;
    const x = button("✕", "Hide this (line up on a plain frame)", (e) => { e.stopPropagation(); this.emptyHidden = true; this.updateEmpty(); }, "fr3d-emptyx");
    card.append(x);
    card.title = "Add the video with the person whose head you are replacing";
    card.addEventListener("click", () => v.videoFileInput.click());
    card.addEventListener("pointerdown", (e) => e.stopPropagation());
    card.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); card.classList.add("fr3d-over"); });
    card.addEventListener("dragleave", () => card.classList.remove("fr3d-over"));
    card.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      card.classList.remove("fr3d-over");
      const f = [...(e.dataTransfer?.files || [])][0];
      if (f) v.uploadVideo(f);
    });
    v.pane2d.append(card);
    // the "no model" message: plainer
    v.empty.textContent = "";
    v.empty.innerHTML = `<div class="fr3d-emptyicon">🙂</div><b>Pick a 3D head</b><span>Setup → Model: Woman, Man, or Upload model (.glb .fbx .obj) · or drop the file here</span>`;
  }

  updateEmpty() {
    const v = this.v;
    const hasVideo = !!v.frames?.meta && !v.frames.meta.gone;
    const show = !hasVideo && !v.inputLinked && !this.emptyHidden && v.editorOpen !== false;
    this.emptyCard.style.display = show ? "" : "none";
    // with a model there's a face to drag: a slim banner at the bottom instead of a card over the middle
    this.emptyCard.classList.toggle("fr3d-banner", !!v.modelRoot);
  }

  // =========================================================== next problem ====
  buildProblem() {
    const v = this.v;
    this.problemBtn = button("⚠ Next problem", "Jump to the next frame that needs you (J)", () => v.nextProblem(), "fr3d-problem");
    const row = v.timeline.row;
    const spacer = row.querySelector(".fr3d-tlspacer") || v.timeline.setKeyBtn;
    row.insertBefore(this.problemBtn, spacer);
    v.timeline.playBtn.classList.add("fr3d-bigplay");
  }

  updateProblem() {
    const v = this.v;
    if (!this.problemBtn) return;
    const bad = v.problemFrames?.();
    if (!bad) { this.problemBtn.style.display = "none"; return; }
    const n = v.problemStarts().length;
    this.problemBtn.style.display = n ? "" : "none";
    this.problemBtn.textContent = `⚠ Next problem · ${n} left`;
  }

  // ================================================= Beginner / Expert, More ====
  buildMore() {
    const v = this.v;
    const T = v.tracker, X = v.expr;
    const grp = (e) => e?.closest?.(".fr3d-group") || e;
    // per tab: what goes under More ▾ in Beginner (rows) and what Beginner hides
    this.plan = {
      setup: { more: [[v.lensSelect.parentElement], [v.mapFaceBtn], [v.mapFaceBtn.previousElementSibling]] },
      line: { more: [[v.dotsBtn], [v.maskBtn], [v.video3dBtn]], expert: [v.spaceBtn, v.centerPivotBtn] },
      track: {
        more: [[grp(T.turnCtl.wrap)], [T.sourceSel], [grp(T.fitBtn)], [grp(T.hideBtn)], [grp(T.carryBtn)]],
        expert: [T.lookBtn, T.learnBtn, T.checkBtn],
      },
      anim: { more: [] },
      face: { more: [[X.neutralBtn, X.autoBtn], [X.showBtn]] },
      render: { more: [] },
    };
    // global expert-only things
    this.expertOnly = [v.layerPanel.root, v.nBtn, v.toolBtns.pivot, ...Object.values(v.axisBtns)];
    this.moreBtns = {};
    this.moreBoxes = {};
    for (const sec of v.sections) {
      const tab = sec.dataset.tab;
      const b = button("More ▾", "Less-used options", (e) => { e.stopPropagation(); this.toggleMore(tab); }, "fr3d-morebtn");
      sec.append(b);
      this.moreBtns[tab] = b;
      this.moreBoxes[tab] = el("div", "fr3d-menu fr3d-moremenu");
    }
    for (const [tab, p] of Object.entries(this.plan)) {
      p.more = (p.more || []).map((row) => row.filter(Boolean)).filter((r) => r.length);
      for (const row of p.more) for (const e of row) this.remember(e);
    }
    this.plainHome = PLAIN.map(([get, txt]) => { const e = get(v); return e ? { e, txt, orig: e.textContent } : null; }).filter(Boolean);
  }

  /** The Beginner wording of a label (or the label itself). */
  plain(t) { return this.level === "beginner" ? PLAIN_WORDS[t] ?? t : t; }

  remember(e) {
    if (!e || this.moved.some((m) => m.el === e)) return;
    const home = document.createComment("fr3d-home");
    e.parentNode?.insertBefore(home, e);
    this.moved.push({ el: e, home });
  }

  setLevel(level) {
    this.level = level === "expert" ? "expert" : "beginner";
    LS.set("fr3d.level", this.level);
    this.applyLevel();
    this.toast(this.level === "expert" ? "Expert: every option is shown" : "Beginner: the main things only (More ▾ has the rest)");
  }

  applyLevel() {
    const v = this.v;
    const beg = this.level === "beginner";
    v.root.classList.toggle("fr3d-beginner", beg);
    // move rows into / out of the More menus
    for (const [tab, p] of Object.entries(this.plan)) {
      const box = this.moreBoxes[tab];
      if (beg) {
        box.innerHTML = "";
        for (const row of p.more) {
          const r = el("div", "fr3d-morerow");
          for (const e of row) r.append(e);
          box.append(r);
        }
      } else {
        for (const row of p.more) for (const e of row) {
          const m = this.moved.find((x) => x.el === e);
          m?.home.parentNode?.insertBefore(e, m.home.nextSibling);
        }
        box.innerHTML = "";
      }
      for (const e of p.expert || []) e?.classList.toggle("fr3d-xhide", beg);
      const btn = this.moreBtns[tab];
      if (btn) btn.style.display = beg && p.more.length ? "" : "none";
    }
    for (const e of this.expertOnly) e?.classList.toggle("fr3d-xhide", beg);
    // the axis buttons' group and the pivot gizmo tool: hide the empty shelf group too
    for (const p of this.plainHome) p.e.textContent = beg ? p.txt : p.orig;
    v.tracker?.syncUI?.();
    v.onResize?.();
    this.closeMenu();
  }

  toggleMore(tab) {
    if (this.menu && this.menuFor === `more:${tab}`) { this.closeMenu(); return; }
    this.openMenu(this.moreBoxes[tab], this.moreBtns[tab], `more:${tab}`);
  }

  /** Is `e` inside a closed More menu? Open it (used when something needs to be shown). */
  reveal(e) {
    for (const [tab, box] of Object.entries(this.moreBoxes)) if (box.contains(e)) { this.openMenu(box, this.moreBtns[tab], `more:${tab}`); return true; }
    return false;
  }

  // ================================================================== menus ====
  openMenu(box, anchor, key) {
    this.closeMenu();
    const v = this.v;
    v.root.append(box);
    box.style.display = "";
    box.style.left = "0px";
    box.style.top = "0px";
    const { rr, s, W } = this.frameOf(box);
    const ar = anchor.getBoundingClientRect();
    box.style.top = `${(ar.bottom - rr.top) / s + 4}px`;
    const w = box.offsetWidth;
    box.style.left = `${Math.max(4, Math.min((ar.right - rr.left) / s - w, W - w - 4))}px`;
    this.menu = box;
    this.menuFor = key;
    anchor.classList.add("fr3d-on");
    this.menuAnchor = anchor;
  }

  /** The box an absolutely placed element is measured from (and the CSS zoom of the graph). */
  frameOf(elm) {
    const op = elm.offsetParent || this.v.root;
    const rr = op.getBoundingClientRect();
    const s = rr.width / (op.offsetWidth || rr.width) || 1;
    return { rr, s, W: op.offsetWidth, H: op.offsetHeight };
  }

  closeMenu() {
    if (!this.menu) return false;
    this.menu.style.display = "none";
    if (this.menuFor === "gear") this.menu.remove(); // rebuilt each time
    this.menuAnchor?.classList.remove("fr3d-on");
    this.menu = null;
    this.menuFor = null;
    return true;
  }

  /** Esc: the top-most thing of ours that's open. */
  closeTop() {
    if (this.capturingKey) { this.capturingKey = null; this.renderKeys(); return true; }
    if (this.keysDlg && this.keysDlg.style.display !== "none") { this.closeKeys(); return true; }
    if (this.tourEl) { this.endTour(); return true; }
    return this.closeMenu();
  }

  toggleGear() {
    if (this.menu && this.menuFor === "gear") { this.closeMenu(); return; }
    const m = el("div", "fr3d-menu fr3d-gearmenu");
    const lv = el("div", "fr3d-menurow");
    lv.append(el("span", "fr3d-menulabel", "Level"));
    const seg = el("div", "fr3d-seg");
    for (const [k, t, tip] of [["beginner", "Beginner", "The main things only; the rest under More ▾"], ["expert", "Expert", "Every option, layers, exact numbers, axis locks"]]) {
      const b = button(t, tip, () => { this.setLevel(k); this.toggleGear(); this.toggleGear(); });
      b.classList.toggle("fr3d-on", this.level === k);
      seg.append(b);
    }
    lv.append(seg);
    const sz = el("div", "fr3d-menurow");
    sz.append(el("span", "fr3d-menulabel", "UI size"));
    const seg2 = el("div", "fr3d-seg");
    for (const [k, t] of [["s", "S"], ["m", "M"], ["l", "L"]]) {
      const b = button(t, `UI size ${t}`, () => { this.setSize(k); this.toggleGear(); this.toggleGear(); });
      b.classList.toggle("fr3d-on", this.size === k);
      seg2.append(b);
    }
    sz.append(seg2);
    const item = (t, fn, tip = "") => { const b = button(t, tip, () => { this.closeMenu(); fn(); }, "fr3d-menuitem"); return b; };
    m.append(lv, sz,
      item(`⌨ Keys and mouse… (${keymap.isCustom ? "Custom" : PRESETS[keymap.preset].label})`, () => this.openKeys(), "Our own, Maya, Blender or your own keys"),
      item("▶ Replay the tour", () => this.startTour(true)),
      item("? Keyboard shortcuts", () => this.v.toggleHelp(true)));
    this.openMenu(m, this.gearBtn, "gear");
  }

  setSize(k) {
    this.size = ["s", "m", "l"].includes(k) ? k : "m";
    LS.set("fr3d.size", this.size);
    this.applySize();
  }

  applySize() {
    const r = this.v.root;
    for (const k of ["s", "m", "l"]) r.classList.toggle(`fr3d-size-${k}`, this.size === k);
    this.v.onResize?.();
  }

  // ================================================================= keymap ====
  applyKeymap() {
    const v = this.v;
    if (v.controls) v.controls.scheme = keymap.mouse;
    if (v.help3d) v.help3d.textContent = `${MOUSE[keymap.mouse].help3d} · ? shortcuts`;
    // tooltips that name a key follow the keymap
    const k = (id) => { const c = keymap.keys(id)[0]; return c ? ` (${prettyCombo(c)})` : ""; };
    const tips = [
      [v.timeline.playBtn, "Play / pause", "play"],
      [v.timeline.setKeyBtn, "Store the face's pose on this frame", "key.set"],
      [v.timeline.delKeyBtn, "Remove the key on this frame", "key.delete"],
      [v.toolBtns.move, "Move the face", "tool.move"],
      [v.toolBtns.rotate, "Rotate the face around its pivot", "tool.rotate"],
      [v.toolBtns.scale, "Make the face bigger or smaller", "tool.scale"],
      [v.toolBtns.pivot, "Move the point the face turns around", "tool.pivot"],
      [v.undoBtn, "Undo", "undo"],
      [v.redoBtn, "Redo", "redo"],
      [this.eyeBtn, "Face see-through on / off: flips between solid and your value", "view.see"],
      [this.wipeBtn, "Before / after: drag the line. Left = the real video, right = the 3D face", "view.wipe"],
      [this.problemBtn, "Jump to the next frame that needs you", "problem.next"],
    ];
    for (const [e, t, id] of tips) if (e) { e.title = t + k(id); if (e.getAttribute("aria-label")) e.setAttribute("aria-label", e.title); }
    this.renderHelp();
    if (this.keysDlg && this.keysDlg.style.display !== "none") this.renderKeys();
  }

  /** The ? sheet, from the keys you use now. */
  renderHelp() {
    const v = this.v;
    const inner = v.helpSheet.querySelector(".fr3d-helpinner");
    if (!inner) return;
    const head = inner.querySelector(".fr3d-nhead");
    inner.innerHTML = "";
    inner.append(head);
    head.querySelector(".fr3d-ntitle").textContent = `Keyboard shortcuts · ${keymap.isCustom ? "Custom" : PRESETS[keymap.preset].label}`;
    const groups = [...new Set(ACTIONS.map((a) => a.group))];
    const grid = el("div", "fr3d-hsgrid");
    for (const g of groups) {
      const col = el("div", "fr3d-hscol");
      col.append(el("div", "fr3d-nsub", g));
      for (const a of ACTIONS.filter((x) => x.group === g)) {
        const keys = keymap.keys(a.id);
        if (!keys.length) continue;
        const r = el("div", "fr3d-hsrow");
        const kb = el("span", "fr3d-hskeys");
        for (const c of keys) kb.append(el("kbd", "", prettyCombo(c)));
        r.append(kb, el("span", "", a.label));
        col.append(r);
      }
      grid.append(col);
    }
    const mc = el("div", "fr3d-hscol");
    mc.append(el("div", "fr3d-nsub", "Mouse · 3D view"));
    for (const [what, how] of MOUSE[keymap.mouse].nav3d) { const r = el("div", "fr3d-hsrow"); r.append(el("kbd", "", how), el("span", "", what)); mc.append(r); }
    mc.append(el("div", "fr3d-nsub", "Mouse · 2D view"));
    for (const [what, how] of MOUSE[keymap.mouse].nav2d) { const r = el("div", "fr3d-hsrow"); r.append(el("kbd", "", how), el("span", "", what)); mc.append(r); }
    const r = el("div", "fr3d-hsrow"); r.append(el("kbd", "", "Esc"), el("span", "", "Cancel a drag · close menus and panels")); mc.append(r);
    grid.append(mc);
    inner.append(grid);
    inner.append(button("⌨ Change keys…", "Our own, Maya, Blender or your own", () => { v.toggleHelp(false); this.openKeys(); }, "fr3d-hschange"));
  }

  openKeys() {
    if (!this.keysDlg) this.buildKeys();
    this.keysDlg.style.display = "";
    this.search = "";
    this.searchIn.value = "";
    this.renderKeys();
  }

  closeKeys() {
    this.capturingKey = null;
    this.conflict = null;
    if (this.keysDlg) this.keysDlg.style.display = "none";
  }

  buildKeys() {
    const v = this.v;
    const wrap = (this.keysDlg = el("div", "fr3d-keysbg"));
    for (const t of ["pointerdown", "mousedown", "wheel", "contextmenu", "dblclick"]) wrap.addEventListener(t, (e) => e.stopPropagation());
    wrap.addEventListener("pointerdown", (e) => { if (e.target === wrap) this.closeKeys(); });
    const d = el("div", "fr3d-keys");
    const hd = el("div", "fr3d-keyshd");
    hd.append(el("b", "", "Keys and mouse"), el("span", "fr3d-dim", "Saved in this browser · used in every workflow"), el("span", "fr3d-grow"), button("✕", "Close (Esc)", () => this.closeKeys()));
    this.presetBox = el("div", "fr3d-presets");
    const body = el("div", "fr3d-keysbody");
    this.mouseBox = el("div", "fr3d-keysmouse");
    const right = el("div", "fr3d-keysright");
    this.searchIn = el("input", "fr3d-keysearch");
    this.searchIn.placeholder = "Search an action or a key…";
    this.searchIn.oninput = () => { this.search = this.searchIn.value.trim().toLowerCase(); this.renderKeys(); };
    this.warnBox = el("div", "fr3d-keywarn");
    this.keysGrid = el("div", "fr3d-keysgrid");
    right.append(this.searchIn, this.warnBox, this.keysGrid);
    body.append(this.mouseBox, right);
    const ft = el("div", "fr3d-keysft");
    this.resetKeysBtn = button("⟲ Reset", "Back to the preset's keys", () => { keymap.resetToPreset(); this.toast("Keys back to the preset"); });
    const exp = button("⇩ Export keys", "Save your keys to a file (to use them on another computer)", () => this.exportKeys());
    const imp = button("⇧ Import keys", "Load keys from a file", () => this.importIn.click());
    this.importIn = el("input");
    this.importIn.type = "file";
    this.importIn.accept = ".json,application/json";
    this.importIn.style.display = "none";
    this.importIn.onchange = async () => {
      const f = this.importIn.files[0];
      this.importIn.value = "";
      if (!f) return;
      try { keymap.importJSON(await f.text()); this.toast("Keys loaded"); } catch (err) { this.toast(`Couldn't load keys: ${err.message || err}`, "error"); }
    };
    ft.append(this.resetKeysBtn, exp, imp, this.importIn, el("span", "fr3d-grow"),
      el("span", "fr3d-dim", "Click a key to change it · right-click a key to remove it · + adds another key"),
      button("Done", "Close", () => this.closeKeys(), "fr3d-primary"));
    d.append(hd, this.presetBox, body, ft);
    wrap.append(d);
    wrap.style.display = "none";
    v.root.append(wrap);
  }

  renderKeys() {
    if (!this.keysDlg) return;
    // presets
    this.presetBox.innerHTML = "";
    const cur = keymap.isCustom ? "custom" : keymap.preset;
    for (const [k, p] of [...Object.entries(PRESETS), ["custom", { label: "Custom", blurb: `Your own changes (starts from ${PRESETS[keymap.preset].label})` }]]) {
      const c = el("button", `fr3d-preset${cur === k ? " fr3d-on" : ""}`);
      c.type = "button";
      c.append(el("b", "", p.label), el("span", "", p.blurb));
      c.onclick = () => {
        if (k === "custom") { keymap.ensureCustom(); keymap.save(); this.toast("Custom: click any key below to change it"); }
        else { keymap.setPreset(k); this.toast(`Keys and mouse: ${p.label}`); }
      };
      c.dataset.preset = k;
      this.presetBox.append(c);
    }
    this.resetKeysBtn.textContent = `⟲ Reset to ${PRESETS[keymap.preset].label}`;
    this.resetKeysBtn.disabled = !keymap.isCustom;
    // mouse
    const M = MOUSE[keymap.mouse];
    this.mouseBox.innerHTML = "";
    this.mouseBox.append(el("div", "fr3d-nsub", "Mouse in the 3D view"));
    for (const [a, b] of M.nav3d) { const r = el("div", "fr3d-mrow"); r.append(el("span", "", a), el("span", "fr3d-mhow", b)); this.mouseBox.append(r); }
    this.mouseBox.append(el("div", "fr3d-nsub", "Mouse in the 2D view"));
    for (const [a, b] of M.nav2d) { const r = el("div", "fr3d-mrow"); r.append(el("span", "", a), el("span", "fr3d-mhow", b)); this.mouseBox.append(r); }
    this.mouseBox.append(el("p", "fr3d-dim", "The mouse follows the preset. In Custom you change keys; the mouse stays as its preset."));
    // warning
    const cf = this.conflict;
    this.warnBox.innerHTML = "";
    this.warnBox.style.display = cf ? "" : "none";
    if (cf) {
      const other = ACTIONS.find((a) => a.id === cf.other);
      this.warnBox.append(el("span", "fr3d-grow", `⚠ ${prettyCombo(cf.combo)} is already used by “${other?.label}”.`));
      if (cf.old) this.warnBox.append(button("Swap them", `“${other?.label}” gets ${prettyCombo(cf.old)}`, () => { keymap.assign(cf.id, cf.combo, cf.old, { swap: true }); this.conflict = null; this.renderKeys(); }));
      this.warnBox.append(button("Use it here", `Take it from “${other?.label}”`, () => { keymap.assign(cf.id, cf.combo, cf.old); this.conflict = null; this.renderKeys(); }));
      this.warnBox.append(button("Cancel", "", () => { this.conflict = null; this.renderKeys(); }));
    }
    // actions
    this.keysGrid.innerHTML = "";
    const q = this.search || "";
    const groups = [...new Set(ACTIONS.map((a) => a.group))];
    for (const g of groups) {
      const list = ACTIONS.filter((a) => a.group === g).filter((a) => !q || a.label.toLowerCase().includes(q) || keymap.keys(a.id).some((c) => c.toLowerCase().includes(q) || prettyCombo(c).toLowerCase().includes(q)));
      if (!list.length) continue;
      const col = el("div", "fr3d-keygroup");
      col.append(el("div", "fr3d-nsub", g));
      for (const a of list) {
        const r = el("div", "fr3d-keyrow");
        r.dataset.action = a.id;
        r.append(el("span", "fr3d-keylabel", a.label));
        const chips = el("span", "fr3d-chips");
        const keys = keymap.keys(a.id);
        const cap = this.capturingKey;
        for (const c of keys) {
          const waiting = cap && cap.id === a.id && cap.old === c;
          const chip = button(waiting ? "Press a key…" : prettyCombo(c), "Click to change · right-click to remove", () => this.startCapture(a.id, c), `fr3d-chip${waiting ? " fr3d-wait" : ""}`);
          chip.dataset.combo = c;
          chip.addEventListener("contextmenu", (e) => { e.preventDefault(); keymap.remove(a.id, c); });
          chips.append(chip);
        }
        const adding = cap && cap.id === a.id && !cap.old;
        chips.append(button(adding ? "Press a key…" : "+", "Add another key", () => this.startCapture(a.id, null), `fr3d-chip fr3d-add${adding ? " fr3d-wait" : ""}`));
        r.append(chips);
        col.append(r);
      }
      this.keysGrid.append(col);
    }
  }

  startCapture(id, old) {
    this.conflict = null;
    this.capturingKey = { id, old };
    this.renderKeys();
  }

  gotKey(e) {
    const cap = this.capturingKey;
    if (e.key === "Escape") { this.capturingKey = null; this.renderKeys(); return; }
    const combo = comboOf(e);
    if (!combo) return; // a lone Shift / Ctrl: keep waiting
    this.capturingKey = null;
    const other = keymap.usedBy(combo, cap.id);
    if (other) { this.conflict = { id: cap.id, combo, old: cap.old, other }; this.renderKeys(); return; }
    keymap.assign(cap.id, combo, cap.old);
    this.renderKeys();
  }

  exportKeys() {
    const blob = new Blob([keymap.exportJSON()], { type: "application/json" });
    const a = el("a");
    a.href = URL.createObjectURL(blob);
    a.download = "facerig3d-keymap.json";
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    this.toast("Keys saved to facerig3d-keymap.json");
  }

  // ==================================================================== tour ====
  onOpen() {
    this.refresh();
    if (LS.get("fr3d.tourDone", "") !== "1") setTimeout(() => this.startTour(), 400);
  }

  tourSteps() {
    const v = this.v;
    return [
      { at: () => v.tabBtns.setup.parentElement, title: "Six steps, left to right", text: "Each tab is one step. A green ✓ shows it's done; a faded tab tells you what it needs first." },
      { at: () => v.tabBtns.setup, title: "Start in Setup", text: "Pick a 3D head (Woman, Man or your own model) and add the video of the person whose head you replace." },
      { at: () => this.guide, title: "What to do next", text: "This line always says the next thing to do. When a tab is done, press the green Next button." },
      { at: () => this.strip, title: "How you look at it", text: "In every tab: both views or one, the face see-through (T), dim the video, and the before / after wipe. Hold Q to hide the face for a moment. Wheel = zoom the 2D view." },
      { at: () => v.timeline.root, title: "The timeline", text: "Play, step through frames, half speed and Loop. Shift+drag on it to loop just one part. ⚠ Next problem jumps to frames that need you." },
      { at: () => this.gearBtn, title: "Settings", text: "Beginner shows the main things only (More ▾ has the rest); Expert shows everything. Keys: Our own, Maya or Blender. ? lists all shortcuts." },
    ];
  }

  startTour(force = false) {
    if (this.tourEl) this.endTour(false);
    if (!force && LS.get("fr3d.tourDone", "") === "1") return;
    this.tourI = 0;
    this.tourEl = el("div", "fr3d-tour");
    for (const t of ["pointerdown", "mousedown", "wheel"]) this.tourEl.addEventListener(t, (e) => e.stopPropagation());
    this.v.root.append(this.tourEl);
    this.showTourStep();
  }

  showTourStep() {
    const steps = this.tourSteps();
    const st = steps[this.tourI];
    const t = this.tourEl;
    const v = this.v;
    if (st.at() === this.strip && this.v.tab === "morph") this.v.setTab("setup");
    t.innerHTML = "";
    t.append(el("div", "fr3d-dim", `Step ${this.tourI + 1} of ${steps.length}`), el("b", "", st.title), el("p", "", st.text));
    const row = el("div", "fr3d-tourrow");
    const dots = el("span", "fr3d-grow fr3d-dim", steps.map((_, i) => (i <= this.tourI ? "●" : "○")).join(" "));
    row.append(dots);
    if (this.tourI < steps.length - 1) row.append(button("Skip tour", "", () => this.endTour()), button("Next", "", () => { this.tourI++; this.showTourStep(); }, "fr3d-primary"));
    else row.append(button("Done", "", () => this.endTour(), "fr3d-primary"));
    t.append(row);
    // place it under (or above) the thing it talks about
    const a = st.at();
    const { rr, s, W, H } = this.frameOf(t);
    const ar = a.getBoundingClientRect();
    const tw = t.offsetWidth, th = t.offsetHeight;
    let top = (ar.bottom - rr.top) / s + 10;
    let arrowUp = true;
    if (top + th > H - 8) { top = (ar.top - rr.top) / s - th - 10; arrowUp = false; }
    const left = Math.max(8, Math.min((ar.left - rr.left) / s + Math.min(40, ar.width / s / 2) - 30, W - tw - 8));
    t.style.top = `${top}px`;
    t.style.left = `${left}px`;
    t.classList.toggle("fr3d-up", arrowUp);
    t.classList.toggle("fr3d-down", !arrowUp);
    this.tourTarget?.classList.remove("fr3d-tourhi");
    this.tourTarget = a;
    a.classList.add("fr3d-tourhi");
  }

  endTour(remember = true) {
    this.tourTarget?.classList.remove("fr3d-tourhi");
    this.tourTarget = null;
    this.tourEl?.remove();
    this.tourEl = null;
    if (remember) LS.set("fr3d.tourDone", "1");
  }
}

let cssDone = false;
function injectCSS() {
  if (cssDone) return;
  cssDone = true;
  const s = document.createElement("style");
  s.textContent = `
.facerig3d .fr3d-grow{flex:1}
.facerig3d .fr3d-dim{color:#8a8d96;font-size:11.5px}
.fr3d-xhide{display:none!important}
/* numbered tabs */
.facerig3d .fr3d-tab::before{content:attr(data-n);display:inline-flex;align-items:center;justify-content:center;width:17px;height:17px;border-radius:50%;border:1px solid #555a64;font-size:10px;margin-right:6px;line-height:1;vertical-align:1px}
.facerig3d .fr3d-tab.fr3d-tdone::before{background:#2f7a4a;border-color:#3f9a5e;color:#fff}
.facerig3d .fr3d-tab.fr3d-on::before{background:#3d6fd8;border-color:#6ea8ff;color:#fff}
.facerig3d .fr3d-tab.fr3d-tlock{opacity:.45}
/* main button */
.facerig3d .fr3d-btn.fr3d-primary{background:#3d6fd8;border-color:#5b8ae6;color:#fff;font-weight:600}
.facerig3d .fr3d-btn.fr3d-primary:hover{background:#4a7be0}
/* guidance row */
.fr3d-guide{display:flex;align-items:center;gap:8px;padding:4px 10px;background:rgba(255,255,255,.03);border-top:1px solid rgba(255,255,255,.06);border-bottom:1px solid rgba(255,255,255,.06);flex:0 0 auto;min-height:30px}
.fr3d-guidetext{color:#c9ccd3;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:0 1 auto}
.fr3d-guideicon{font-size:13px}
.facerig3d .fr3d-nexttab{font-weight:600}
.facerig3d .fr3d-nexttab.fr3d-go{background:#2f7a4a;border-color:#3f9a5e;color:#fff}
.facerig3d .fr3d-resettab{opacity:.8}
/* top bar */
.fr3d-saved{font-size:11.5px;color:#6f9a6f;white-space:nowrap;margin-right:4px;transition:color .3s}
.fr3d-saved.fr3d-flash{color:#9fe0a0}
.facerig3d .fr3d-top .fr3d-status{display:none}
/* view strip */
.fr3d-strip{position:absolute;top:6px;transform:translateX(-50%);z-index:5;display:flex;align-items:center;gap:4px;background:rgba(24,25,29,.92);border:1px solid #44474f;border-radius:9px;padding:3px 6px;white-space:nowrap}
.fr3d-strip .fr3d-slider{display:flex;align-items:center;gap:4px}
.fr3d-strip input[type=range]{width:84px}
.fr3d-strip .fr3d-seg{margin:0}
.fr3d-stripsep{width:1px;height:20px;background:#3a3c43;margin:0 3px}
.fr3d-stripitem{display:flex;align-items:center;gap:3px}
.facerig3d .fr3d-eye{padding:1px 6px;font-size:13px}
.fr3d-hasstrip .fr3d-pane2d .fr3d-label{top:40px}
.fr3d-hasstrip .fr3d-navgizmo{top:42px!important}
/* wipe */
.fr3d-wipe{position:absolute;width:14px;margin-left:-7px;z-index:3;cursor:ew-resize;touch-action:none}
.fr3d-wipe::before{content:"";position:absolute;left:6px;top:0;bottom:0;width:2px;background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.45)}
.fr3d-wipeknob{position:absolute;left:50%;top:50%;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50%;background:#fff;color:#222;display:flex;align-items:center;justify-content:center;font-size:14px;box-shadow:0 1px 4px rgba(0,0,0,.5)}
.fr3d-wipetag{position:absolute;top:8px;font-size:10.5px;background:rgba(0,0,0,.6);color:#eee;padding:1px 6px;border-radius:5px;white-space:nowrap;pointer-events:none}
.fr3d-wl{right:14px}.fr3d-wr{left:14px}
/* messages */
.fr3d-toast{position:absolute;left:50%;bottom:14px;transform:translateX(-50%);z-index:8;display:flex;align-items:center;gap:8px;max-width:min(720px,80%);background:#2a2c31;border:1px solid #4a4d56;border-radius:8px;padding:6px 8px 6px 12px;box-shadow:0 6px 18px rgba(0,0,0,.45);font-size:12.5px;color:#e4e6ea;transition:opacity .6s}
.fr3d-toast[data-kind=warn]{border-color:#a8842c;color:#ffe2a0}
.fr3d-toast[data-kind=error]{border-color:#a8452c;color:#ffb8a8}
.fr3d-toast.fr3d-fade{opacity:0;pointer-events:none}
.fr3d-toasttext{overflow:hidden;text-overflow:ellipsis}
.facerig3d .fr3d-toastx{padding:0 6px;background:none;border-color:transparent}
/* empty states */
.fr3d-emptycard{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:4;display:flex;flex-direction:column;align-items:center;gap:6px;padding:22px 30px;border:2px dashed #555a64;border-radius:14px;background:rgba(28,29,33,.9);color:#c4c7ce;cursor:pointer;text-align:center;max-width:80%}
.fr3d-emptycard:hover,.fr3d-emptycard.fr3d-over{border-color:#6ea8ff}
.fr3d-emptycard b{font-size:17px;color:#fff}
.fr3d-emptycard.fr3d-banner{top:auto;bottom:34px;transform:translateX(-50%);flex-direction:row;gap:10px;padding:7px 34px 7px 14px;border-width:1.5px;border-radius:10px;max-width:90%}
.fr3d-emptycard.fr3d-banner b{font-size:13px}
.fr3d-emptycard.fr3d-banner .fr3d-emptyicon{font-size:18px}
.fr3d-emptycard.fr3d-banner span{display:none}
.fr3d-emptycard.fr3d-banner .fr3d-emptyx{top:50%;transform:translateY(-50%)}
.fr3d-emptycard span{font-size:12px}
.fr3d-emptyicon{font-size:34px}
.facerig3d .fr3d-emptyx{position:absolute;right:6px;top:6px;padding:0 6px;background:none;border-color:transparent}
.facerig3d .fr3d-empty{display:flex;flex-direction:column;align-items:center;gap:6px;text-align:center}
.facerig3d .fr3d-empty b{font-size:17px;color:#fff}
/* playback */
.facerig3d .fr3d-bigplay{min-width:38px;height:28px;background:#3d6fd8;border-color:#5b8ae6;color:#fff}
.facerig3d .fr3d-problem{border-color:#a8842c;color:#ffd77a}
/* More menus, ⚙ menu */
.fr3d-menu{position:absolute;z-index:30;background:#24262b;border:1px solid #4a4d56;border-radius:9px;padding:6px;box-shadow:0 10px 28px rgba(0,0,0,.6);display:flex;flex-direction:column;gap:4px;min-width:220px}
.fr3d-morerow{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:2px}
.fr3d-morerow .fr3d-group{border:none;padding:0;margin:0;flex-wrap:wrap}
.fr3d-menurow{display:flex;align-items:center;gap:8px;padding:3px 4px}
.fr3d-menulabel{color:#9aa0ab;font-size:11.5px;width:56px}
.facerig3d .fr3d-menuitem{text-align:left;background:none;border-color:transparent;padding:6px 8px}
.facerig3d .fr3d-menuitem:hover{background:#2f3a4e}
/* UI size: the bars, not the views */
.fr3d-size-s .fr3d-top,.fr3d-size-s .fr3d-ctx,.fr3d-size-s .fr3d-guide{zoom:.9}
.fr3d-size-l .fr3d-top,.fr3d-size-l .fr3d-ctx,.fr3d-size-l .fr3d-guide,.fr3d-size-l .fr3d-strip{zoom:1.15}
/* help sheet */
.fr3d-hsgrid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px 22px}
.fr3d-hskeys{display:inline-flex;gap:3px;flex-wrap:wrap;min-width:96px}
.facerig3d .fr3d-hschange{margin-top:10px}
/* keys dialog */
.fr3d-keysbg{position:absolute;inset:0;z-index:40;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center}
.fr3d-keys{width:min(1080px,94%);max-height:92%;background:#24262b;border:1px solid #4a4d56;border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.7);display:flex;flex-direction:column;overflow:hidden}
.fr3d-keyshd{display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid #34363c}
.fr3d-keyshd b{font-size:16px;color:#fff}
.fr3d-presets{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;padding:10px 16px}
.fr3d-preset{text-align:left;border:1px solid #3a3c43;border-radius:10px;padding:8px 10px;background:#1f2024;color:#d8dade;cursor:pointer;font:inherit}
.fr3d-preset.fr3d-on{border:2px solid #4f80ea;background:#232b3a}
.fr3d-preset b{display:block;color:#fff;font-size:13.5px;margin-bottom:2px}
.fr3d-preset span{color:#9aa0ab;font-size:11.5px}
.fr3d-keysbody{display:flex;min-height:0;flex:1;overflow:hidden}
.fr3d-keysmouse{width:280px;border-right:1px solid #34363c;padding:8px 16px;overflow:auto}
.fr3d-mrow{display:flex;justify-content:space-between;gap:8px;padding:5px 0;border-bottom:1px solid #2e3036;font-size:12.5px}
.fr3d-mhow{color:#c9ccd3;text-align:right}
.fr3d-keysright{flex:1;padding:8px 16px;overflow:auto;min-width:0}
.fr3d-keysearch{width:100%;box-sizing:border-box;background:#1b1c20;border:1px solid #3a3c43;border-radius:7px;padding:6px 10px;color:#ddd;margin-bottom:6px}
.fr3d-keywarn{display:flex;align-items:center;gap:6px;background:#3a2a1e;border:1px solid #a8642c;border-radius:8px;padding:6px 10px;margin:4px 0 8px;font-size:12.5px;color:#ffc999}
.fr3d-keysgrid{columns:2;column-gap:26px}
.fr3d-keygroup{break-inside:avoid;margin-bottom:6px}
.fr3d-keyrow{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 0;border-bottom:1px solid #2e3036;font-size:12.5px}
.fr3d-chips{display:inline-flex;gap:3px;flex-wrap:wrap;justify-content:flex-end}
.facerig3d .fr3d-chip{padding:1px 7px;font-size:11.5px;border-bottom-width:2px;min-width:22px}
.facerig3d .fr3d-chip.fr3d-add{border-style:dashed;color:#8a8d96}
.facerig3d .fr3d-chip.fr3d-wait{background:#3a3220;border-color:#e8c547;color:#ffd77a}
.fr3d-keysft{display:flex;align-items:center;gap:8px;padding:10px 16px;border-top:1px solid #34363c}
/* tour */
.fr3d-tour{position:absolute;z-index:35;width:330px;background:#2b3040;border:1px solid #6ea8ff;border-radius:12px;padding:12px 14px;box-shadow:0 10px 30px rgba(0,0,0,.6);color:#e4e6ea}
.fr3d-tour b{display:block;font-size:15px;color:#fff;margin:2px 0 4px}
.fr3d-tour p{margin:0 0 10px;line-height:1.45;font-size:12.5px}
.fr3d-tourrow{display:flex;align-items:center;gap:6px}
.fr3d-tour::before{content:"";position:absolute;left:28px;width:12px;height:12px;background:#2b3040;transform:rotate(45deg)}
.fr3d-tour.fr3d-up::before{top:-7px;border-left:1px solid #6ea8ff;border-top:1px solid #6ea8ff}
.fr3d-tour.fr3d-down::before{bottom:-7px;border-right:1px solid #6ea8ff;border-bottom:1px solid #6ea8ff}
.fr3d-tourhi{outline:2px solid #6ea8ff!important;outline-offset:2px;border-radius:6px}
`;
  document.head.append(s);
}

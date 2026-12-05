// Keys and mouse: presets (Our own / Maya / Blender) and your own changes (Custom).
// Saved in this browser (localStorage), used in every workflow; Export / Import moves them to another PC.
//
// A key "combo" is written like "Ctrl+Shift+Z", "Alt+V", "Space", "ArrowLeft", "?", ",".

export const ACTIONS = [
  // group, id, label, [hold]
  ["Tools", "tool.move", "Move tool"],
  ["Tools", "tool.rotate", "Rotate tool"],
  ["Tools", "tool.scale", "Scale tool"],
  ["Tools", "tool.pivot", "Pivot tool"],
  ["Tools", "axis.x", "Lock to X"],
  ["Tools", "axis.y", "Lock to Y"],
  ["Tools", "axis.z", "Lock to Z"],
  ["Keys", "key.set", "Set key"],
  ["Keys", "key.delete", "Delete key"],
  ["Keys", "key.prev", "Previous key"],
  ["Keys", "key.next", "Next key"],
  ["Keys", "pose.copy", "Copy pose"],
  ["Keys", "pose.paste", "Paste pose"],
  ["Keys", "undo", "Undo"],
  ["Keys", "redo", "Redo"],
  ["Time", "play", "Play / pause"],
  ["Time", "frame.prev", "Previous frame"],
  ["Time", "frame.next", "Next frame"],
  ["Time", "frame.back10", "10 frames back"],
  ["Time", "frame.fwd10", "10 frames on"],
  ["Time", "frame.first", "First frame"],
  ["Time", "frame.last", "Last frame"],
  ["Time", "loop", "Loop on / off"],
  ["Time", "speed", "Half speed on / off"],
  ["View", "view.fit", "Fit view"],
  ["View", "view.see", "Face see-through on / off"],
  ["View", "view.peek", "Hide the face (hold)", true],
  ["View", "view.wipe", "Before / after wipe"],
  ["View", "view.layout", "3D | 2D → 3D → 2D"],
  ["View", "problem.next", "Next problem"],
  ["View", "panel.numbers", "Exact numbers panel"],
  ["View", "help", "Shortcuts sheet"],
  ["Tabs", "tab.1", "Tab 1: Setup"],
  ["Tabs", "tab.2", "Tab 2: Line up"],
  ["Tabs", "tab.3", "Tab 3: Track"],
  ["Tabs", "tab.4", "Tab 4: Animate"],
  ["Tabs", "tab.5", "Tab 5: Face"],
  ["Tabs", "tab.6", "Tab 6: Render"],
  ["Track", "anchor.set", "Set anchor"],
  ["Track", "anchor.remove", "Remove anchor"],
].map(([group, id, label, hold]) => ({ group, id, label, hold: !!hold }));
export const ACTION_BY = Object.fromEntries(ACTIONS.map((a) => [a.id, a]));

const common = {
  "pose.copy": ["Ctrl+C"], "pose.paste": ["Ctrl+V"], undo: ["Ctrl+Z"],
  loop: ["L"], speed: ["H"], "view.see": ["T"], "view.peek": ["Q"], "view.wipe": ["B"], "view.layout": ["V"],
  "problem.next": ["J"], "panel.numbers": ["N"], help: ["?"],
  "tab.1": ["1"], "tab.2": ["2"], "tab.3": ["3"], "tab.4": ["4"], "tab.5": ["5"], "tab.6": ["6"],
  "anchor.set": ["A"], "anchor.remove": ["Shift+A"], "axis.x": ["X"], "axis.y": ["Y"], "axis.z": ["Z"],
};

export const PRESETS = {
  ours: {
    label: "Our own", blurb: "G R S tools · K key · Space play",
    keys: {
      ...common,
      "tool.move": ["G"], "tool.rotate": ["R"], "tool.scale": ["S"], "tool.pivot": ["P"],
      "key.set": ["K", "I"], "key.delete": ["Shift+K"], "key.prev": ["ArrowDown"], "key.next": ["ArrowUp"],
      redo: ["Ctrl+Y", "Ctrl+Shift+Z"], play: ["Space"], "frame.prev": ["ArrowLeft"], "frame.next": ["ArrowRight"],
      "frame.back10": ["Shift+ArrowLeft"], "frame.fwd10": ["Shift+ArrowRight"], "frame.first": ["Home"], "frame.last": ["End"],
      "view.fit": ["F"],
    },
    mouse: "ours",
  },
  maya: {
    label: "Maya", blurb: "W E R tools · S key · Alt + mouse to look around",
    keys: {
      ...common,
      "tool.move": ["W"], "tool.rotate": ["E"], "tool.scale": ["R"], "tool.pivot": ["D"],
      "key.set": ["S"], "key.delete": ["Shift+S"], "key.prev": [","], "key.next": ["."],
      redo: ["Shift+Z", "Ctrl+Y"], play: ["Alt+V"], "frame.prev": ["Alt+,"], "frame.next": ["Alt+."],
      "frame.back10": [], "frame.fwd10": [], "frame.first": ["Home", "Alt+Shift+V"], "frame.last": ["End"],
      "view.fit": ["F"],
    },
    mouse: "maya",
  },
  blender: {
    label: "Blender", blurb: "G R S tools · I key · middle mouse to look around",
    keys: {
      ...common,
      "tool.move": ["G"], "tool.rotate": ["R"], "tool.scale": ["S"], "tool.pivot": ["P"],
      "key.set": ["I"], "key.delete": ["Alt+I"], "key.prev": ["ArrowDown"], "key.next": ["ArrowUp"],
      redo: ["Ctrl+Shift+Z", "Ctrl+Y"], play: ["Space"], "frame.prev": ["ArrowLeft"], "frame.next": ["ArrowRight"],
      "frame.back10": [], "frame.fwd10": [], "frame.first": ["Shift+ArrowLeft"], "frame.last": ["Shift+ArrowRight"],
      "view.fit": ["Home", "F"], "view.see": ["Alt+Z", "T"],
    },
    mouse: "blender",
  },
};

/** How the mouse moves the 3D view (orbit / pan / zoom) and the 2D view, per preset (shown in the settings). */
export const MOUSE = {
  ours: {
    nav3d: [["Orbit", "left drag"], ["Pan", "right or middle drag · Shift + left drag"], ["Zoom", "wheel"]],
    nav2d: [["Move the face", "left drag"], ["Pan the view", "right or middle drag"], ["Zoom the view", "wheel"], ["Face size", "Alt + wheel"]],
    help3d: "Drag: orbit · Right-drag: pan · Wheel: zoom",
  },
  maya: {
    nav3d: [["Orbit", "Alt + left drag"], ["Pan", "Alt + middle drag"], ["Zoom", "Alt + right drag · wheel"]],
    nav2d: [["Move the face", "left drag"], ["Pan the view", "Alt + middle drag · right drag"], ["Zoom the view", "wheel"], ["Face size", "Alt + wheel"]],
    help3d: "Alt+drag: orbit · Alt+middle: pan · Alt+right: zoom",
  },
  blender: {
    nav3d: [["Orbit", "middle drag (or Alt + left)"], ["Pan", "Shift + middle drag"], ["Zoom", "Ctrl + middle drag · wheel"]],
    nav2d: [["Move the face", "left drag"], ["Pan the view", "middle or right drag"], ["Zoom the view", "wheel"], ["Face size", "Alt + wheel"]],
    help3d: "Middle-drag: orbit · Shift+middle: pan · Wheel: zoom",
  },
};

const CODE_KEYS = { Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Minus: "-", Equal: "=", Backquote: "`", Backslash: "\\" };
const NAMED = { " ": "Space", Spacebar: "Space", Esc: "Escape" };

/** The combo a key press is (or null for a lone modifier). */
export function comboOf(e) {
  const k = e.key;
  if (["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"].includes(k)) return null;
  let key;
  const code = e.code || "";
  if (k === "?" || (code === "Slash" && e.shiftKey)) key = "?";
  else if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
  else if (CODE_KEYS[code]) key = CODE_KEYS[code];
  else if (NAMED[k]) key = NAMED[k];
  else if (k.length === 1) key = k.toUpperCase();
  else key = k; // ArrowLeft, Home, F1 ...
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey && key !== "?") parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

/** Pretty text for a combo: "Ctrl+Shift+Z" -> "Ctrl Shift Z", arrows as ← →. */
export function prettyCombo(c) {
  return c.replace(/ArrowLeft/g, "←").replace(/ArrowRight/g, "→").replace(/ArrowUp/g, "↑").replace(/ArrowDown/g, "↓").split("+").join(" ");
}

const STORE = "fr3d.keymap";

export class Keymap {
  constructor() {
    this.listeners = new Set();
    this.load();
  }

  load() {
    let s = null;
    try { s = JSON.parse(localStorage.getItem(STORE) || "null"); } catch { s = null; }
    this.preset = s && PRESETS[s.preset] ? s.preset : "ours"; // the preset (or what Custom started from)
    this.custom = s && s.custom && typeof s.custom === "object" ? s.custom : null; // {action: [combos]} when Custom
    this.rebuild();
  }

  save() {
    try { localStorage.setItem(STORE, JSON.stringify({ preset: this.preset, custom: this.custom })); } catch { /* private mode */ }
    this.rebuild();
    for (const f of this.listeners) f();
  }

  onChange(f) { this.listeners.add(f); return () => this.listeners.delete(f); }

  get isCustom() { return !!this.custom; }
  get mouse() { return PRESETS[this.preset].mouse; }

  /** The keys of an action now. */
  keys(id) {
    if (this.custom && this.custom[id]) return this.custom[id];
    return PRESETS[this.preset].keys[id] || [];
  }

  rebuild() {
    this.byCombo = new Map();
    for (const a of ACTIONS) for (const c of this.keys(a.id)) if (!this.byCombo.has(c)) this.byCombo.set(c, a.id);
  }

  /** The action a key press means (or null). */
  match(e) {
    const c = comboOf(e);
    return c ? this.byCombo.get(c) || null : null;
  }

  usedBy(combo, except) {
    for (const a of ACTIONS) if (a.id !== except && this.keys(a.id).includes(combo)) return a.id;
    return null;
  }

  setPreset(p) {
    if (!PRESETS[p]) return;
    this.preset = p;
    this.custom = null;
    this.save();
  }

  /** Start Custom from the current preset (if not already custom). */
  ensureCustom() {
    if (this.custom) return;
    this.custom = {};
    for (const a of ACTIONS) this.custom[a.id] = [...(PRESETS[this.preset].keys[a.id] || [])];
  }

  setKeys(id, list) {
    this.ensureCustom();
    this.custom[id] = [...new Set(list.filter(Boolean))];
    this.save();
  }

  /** Give `combo` to `id` (replacing `old`, or adding it). swap: the action that had it gets `old`. */
  assign(id, combo, old = null, { swap = false } = {}) {
    this.ensureCustom();
    const other = this.usedBy(combo, id);
    if (other) {
      const rest = this.custom[other].filter((c) => c !== combo);
      if (swap && old) rest.push(old);
      this.custom[other] = rest;
    }
    const mine = this.custom[id].filter((c) => c !== old && c !== combo);
    if (old) {
      const i = this.custom[id].indexOf(old);
      mine.splice(Math.max(0, i), 0, combo);
    } else mine.push(combo);
    this.custom[id] = mine;
    this.save();
  }

  remove(id, combo) {
    this.ensureCustom();
    this.custom[id] = this.custom[id].filter((c) => c !== combo);
    this.save();
  }

  resetToPreset() { this.custom = null; this.save(); }

  exportJSON() {
    const keys = {};
    for (const a of ACTIONS) keys[a.id] = this.keys(a.id);
    return JSON.stringify({ app: "ComfyUI-3DFaceRig keymap", version: 1, preset: this.preset, custom: !!this.custom, keys }, null, 2);
  }

  importJSON(text) {
    const d = JSON.parse(text);
    if (!d || typeof d !== "object" || !d.keys || typeof d.keys !== "object") throw new Error("Not a 3D Face Rig keymap file");
    this.preset = PRESETS[d.preset] ? d.preset : "ours";
    if (d.custom) {
      this.custom = {};
      for (const a of ACTIONS) {
        const v = d.keys[a.id];
        this.custom[a.id] = Array.isArray(v) ? v.filter((c) => typeof c === "string" && c.length < 40) : [...(PRESETS[this.preset].keys[a.id] || [])];
      }
    } else this.custom = null;
    this.save();
  }
}

export const keymap = new Keymap();

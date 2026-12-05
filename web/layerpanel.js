// The layers panel, left of the timeline (like Maya's animation layer editor).
// Top row = top layer; Base is always at the bottom. It only shows the layers
// and reports clicks; the viewer owns the LayerStack.
//
// Row:  ▌colour · M (mute) · S (solo) · L (lock) · name (double-click to rename)
//       · Add/Ovr (mode) · weight slider · ◆ (key the weight; right-click = delete that key)

export class LayerPanel {
  constructor(hooks) {
    this.h = hooks;
    const el = (tag, cls, text) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text !== undefined) e.textContent = text;
      return e;
    };
    const btn = (text, title, fn, cls = "") => {
      const b = el("button", `fr3d-btn fr3d-lpbtn ${cls}`, text);
      b.type = "button";
      b.title = title;
      b.onclick = (e) => { e.stopPropagation(); fn(); };
      return b;
    };
    this.el = el;
    this.btn = btn;

    this.root = el("div", "fr3d-layers");
    const head = el("div", "fr3d-lphead");
    head.append(el("span", "fr3d-lptitle", "Layers"));
    this.addBtn = btn("+ Add", "Add an additive layer above the selected one", () => this.h.onAdd?.());
    this.dupBtn = btn("Dup", "Duplicate the selected layer (with its keys)", () => this.h.onDuplicate?.());
    this.delBtn = btn("Del", "Delete the selected layer", () => this.h.onDelete?.());
    this.upBtn = btn("↑", "Move the selected layer up", () => this.h.onMove?.(1));
    this.downBtn = btn("↓", "Move the selected layer down", () => this.h.onMove?.(-1));
    this.mergeBtn = btn("Merge ↓", "Bake the selected layer into the layer below it and remove it (the result stays the same)", () => this.h.onMerge?.());
    head.append(this.addBtn, this.dupBtn, this.delBtn, this.upBtn, this.downBtn, this.mergeBtn);
    this.list = el("div", "fr3d-lplist");
    this.root.append(head, this.list);
    this.rows = [];
    this.state = null;
  }

  update(state) {
    this.state = state;
    const { layers, active } = state;
    // rebuild only when the set/order of layers changes; otherwise patch in place
    const sig = layers.map((l) => l.id).join("|");
    if (sig !== this.sig) {
      this.sig = sig;
      this.list.innerHTML = "";
      this.rows = [];
      for (let i = layers.length - 1; i >= 0; i--) this.rows[i] = this.buildRow(i);
      for (let i = layers.length - 1; i >= 0; i--) this.list.append(this.rows[i].row);
    }
    layers.forEach((l, i) => this.patchRow(this.rows[i], l, i === active, i));
    this.delBtn.disabled = active === 0;
    this.mergeBtn.disabled = active === 0;
    this.upBtn.disabled = active === 0 || active === layers.length - 1;
    this.downBtn.disabled = active <= 1;
  }

  setEnabled(on) {
    for (const b of this.root.querySelectorAll("button, input")) b.disabled = !on;
    this.root.classList.toggle("fr3d-disabled", !on);
    if (on && this.state) this.update(this.state);
  }

  buildRow(i) {
    const { el, btn } = this;
    const row = el("div", "fr3d-lprow");
    row.addEventListener("pointerdown", () => this.h.onSelect?.(i));
    const sw = el("span", "fr3d-lpswatch");
    const m = btn("M", "Mute: switch this layer off", () => this.h.onToggle?.(i, "mute"), "fr3d-lpm");
    const so = btn("S", "Solo: play only soloed layers (and Base)", () => this.h.onToggle?.(i, "solo"), "fr3d-lps");
    const lk = btn("L", "Lock: no edits to this layer", () => this.h.onToggle?.(i, "lock"), "fr3d-lpl");
    const name = el("span", "fr3d-lpname");
    name.title = "Double-click to rename";
    name.addEventListener("dblclick", (e) => { e.stopPropagation(); this.rename(i, name); });
    const mode = btn("Add", "Additive: adds on top of the layers below · Override: replaces them (blended by weight). Click to switch.", () => this.h.onMode?.(i), "fr3d-lpmode");
    const w = el("input", "fr3d-lpw");
    w.type = "range";
    w.min = "0";
    w.max = "100";
    w.step = "1";
    w.title = "Layer weight";
    w.addEventListener("pointerdown", (e) => { e.stopPropagation(); this.h.onSelect?.(i); this.h.onWeightStart?.(i); });
    w.addEventListener("input", () => this.h.onWeight?.(i, Number(w.value), false));
    w.addEventListener("change", () => this.h.onWeight?.(i, Number(w.value), true));
    const wval = el("span", "fr3d-lpwval");
    const wk = btn("◆", "Key the weight on this frame (right-click: delete the weight key here)", () => this.h.onWeightKey?.(i), "fr3d-lpwk");
    wk.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); this.h.onWeightKeyDelete?.(i); });
    row.append(sw, m, so, lk, name, mode, w, wval, wk);
    return { row, sw, m, so, lk, name, mode, w, wval, wk };
  }

  patchRow(r, l, active, i) {
    const base = i === 0;
    r.row.classList.toggle("fr3d-active", active);
    r.row.classList.toggle("fr3d-muted", l.mute || !l.plays);
    r.sw.style.background = l.color;
    r.row.style.setProperty("--lpcolor", l.color);
    r.m.classList.toggle("fr3d-on", l.mute);
    r.so.classList.toggle("fr3d-on", l.solo);
    r.so.style.visibility = base ? "hidden" : "";
    r.lk.classList.toggle("fr3d-on", l.lock);
    const count = l.mode === "track" ? (l.keyCount ? ` (${l.keyCount} fr)` : "") : l.keyCount ? ` (${l.keyCount})` : "";
    if (document.activeElement?.parentElement !== r.name) r.name.textContent = `${l.name}${count}`;
    r.mode.textContent = base ? "Base" : l.mode === "track" ? "Track" : l.mode === "override" ? "Ovr" : "Add";
    r.mode.disabled = base || l.mode === "track";
    r.mode.title = l.mode === "track" ? "Made by ▶ Track (Track tab): one pose per tracked frame. Fix things on the layer above it." : "Additive: adds on top of the layers below · Override: replaces them (blended by weight). Click to switch.";
    r.mode.classList.toggle("fr3d-ovr", l.mode === "override");
    for (const x of [r.w, r.wval, r.wk]) x.style.visibility = base ? "hidden" : "";
    if (document.activeElement !== r.w) r.w.value = String(Math.round(l.weight * 100));
    r.wval.textContent = `${Math.round(l.weight * 100)}%`;
    r.wk.classList.toggle("fr3d-keyed", l.weightKeyHere);
    r.wk.classList.toggle("fr3d-haskeys", l.weightKeys > 0 && !l.weightKeyHere);
    r.wk.classList.toggle("fr3d-pending", !!l.weightPending);
    r.w.disabled = l.lock;
    r.wk.disabled = l.lock;
  }

  rename(i, nameEl) {
    const current = this.state?.layers?.[i]?.name || "";
    const input = document.createElement("input");
    input.className = "fr3d-lprename";
    input.value = current;
    nameEl.textContent = "";
    nameEl.append(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const v = input.value.trim();
      input.remove();
      if (save && v && v !== current) this.h.onRename?.(i, v);
      else this.update(this.state);
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") finish(true);
      if (e.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
    input.addEventListener("pointerdown", (e) => e.stopPropagation());
  }
}

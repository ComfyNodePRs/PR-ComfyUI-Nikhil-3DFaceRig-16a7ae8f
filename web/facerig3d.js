// ComfyUI extension for the "3D Face Rig" node.
// Works on older ComfyUI (classic scripts/app.js) and newer frontends
// (window.comfyAPI), using the long-standing addDOMWidget + getCustomWidgets
// hooks that both support.

import { FaceRigViewer } from "./viewer.js";

async function getComfy() {
  const g = window.comfyAPI;
  if (g?.app?.app && g?.api?.api) return { app: g.app.app, api: g.api.api };
  const [{ app }, { api }] = await Promise.all([
    import("../../scripts/app.js"),
    import("../../scripts/api.js"),
  ]);
  return { app, api };
}

const { app, api } = await getComfy();

const NODE_NAME = "FaceRig3D";
const VIEWER_TYPE = "FACERIG3D_VIEWER";

const apiURL = (route) => (typeof api?.apiURL === "function" ? api.apiURL(route) : route);
const findWidget = (node, name) => (node.widgets || []).find((w) => w.name === name);

function markDirty(node) {
  node.setDirtyCanvas?.(true, true);
  node.graph?.setDirtyCanvas?.(true, true);
  app.graph?.setDirtyCanvas?.(true, true);
}

/** Chain a callback onto a widget so we hear user changes. */
function onWidgetChange(widget, fn) {
  if (!widget) return;
  const orig = widget.callback;
  widget.callback = function (value, ...rest) {
    const r = orig?.call(this, value, ...rest);
    fn(widget.value);
    return r;
  };
}

function createViewerWidget(node, inputName) {
  const viewer = new FaceRigViewer({
    apiURL,
    onStateChanged: () => markDirty(node),
    onVideoInfo: (info) => {
      // the timeline length, fps and the 2D frame follow the video
      const set = (name, v) => {
        const w = findWidget(node, name);
        if (w && v && Number.isFinite(v) && w.value !== v) w.value = v;
      };
      set("frame_count", info.count);
      set("fps", info.fps ? Math.round(info.fps * 1000) / 1000 : null);
      set("frame_width", info.width);
      set("frame_height", info.height);
      syncViewer(node);
      markDirty(node);
    },
    onModelsChanged: (names, select) => {
      const w = findWidget(node, "model_file");
      if (!w) return;
      const list = names.length ? names : ["none"];
      if (w.options) w.options.values = list;
      if (select) w.value = select;
      viewer.setModelList(list, w.value);
      markDirty(node);
    },
    // the editor's own model list picks the node's model_file
    onModelSelect: (name) => {
      const w = findWidget(node, "model_file");
      if (!w || !name) return;
      w.value = name;
      w.callback?.(name);
      syncViewer(node);
      markDirty(node);
    },
    // the N panel edits the (hidden) frame size / count / fps inputs
    onSetWidget: (name, value) => {
      const w = findWidget(node, name);
      if (!w || !Number.isFinite(value)) return;
      w.value = value;
      syncViewer(node);
      markDirty(node);
    },
    onEditorChange: () => markDirty(node),
    // the Render tab shows which picture outputs are connected (only those are made on Run)
    inputLinked: (name) => (node.inputs || []).some((i) => i.name === name && i.link != null),
    outputLinks: () => Object.fromEntries((node.outputs || []).map((o) => [o.name, !!(o.links && o.links.length)])),
    // the H3 workflow button adds H3's nodes to your current graph
    graphJSON: () => { try { return app.graph?.serialize?.() || null; } catch { return null; } },
    nodeId: () => node.id,
  });

  // on the canvas the node shows a small card (preview + "Open editor");
  // the full editor opens in a big window over ComfyUI
  const widget = node.addDOMWidget(inputName, VIEWER_TYPE, viewer.card, {
    serialize: true,
    hideOnZoom: false,
    getValue: () => viewer.getState(),
    setValue: (v) => viewer.setState(typeof v === "string" ? safeParse(v) : v),
    getMinHeight: () => 380,
    getHeight: () => 460,
  });
  widget.facerigViewer = viewer;
  // the workflow file keeps the keys; the run also gets a ready-made pose per frame
  // the queued value also lists the connected outputs: ComfyUI only re-runs a node when its inputs change, and the
  // node only draws the outputs that are connected, so connecting another one must count as a change
  widget.serializeValue = () => {
    const st = viewer.getState({ bake: true });
    st.wired = (node.outputs || []).filter((o) => o.links && o.links.length).map((o) => o.name).sort();
    return st;
  };
  const origRemove = widget.onRemove;
  widget.onRemove = function () {
    origRemove?.apply(this, arguments);
    viewer.dispose();
  };
  node.facerigViewer = viewer;
  return { widget };
}

function isImagesLinked(node) {
  const input = (node.inputs || []).find((i) => i.name === "images");
  return input?.link != null;
}

function safeParse(s) {
  try { return JSON.parse(s); } catch { return null; }
}

/**
 * frame size / count / fps are filled in by the video and edited in the editor's
 * N panel, so they're hidden on the node (best effort: newer ComfyUI honours
 * `hidden`, older versions the zero-size trick; if one still shows, it simply
 * mirrors the editor).
 */
const MANAGED = ["frame_width", "frame_height", "frame_count", "fps"];

// the node's look (design A): a teal title bar, output dots coloured by group
const NODE_COLOR = "#1d3a40", NODE_BG = "#25262b";
const OUT_GROUP = {
  pictures: ["images", "video", "head_over_video", "depth", "normal", "face_points"],
  mask: ["head_mask"],
  kit: ["head_cam_video", "character_sheet", "audio", "h3_prompt"],
};
const OUT_COLOR = { pictures: "#6ea8ff", mask: "#63c27a", kit: "#b48cff", data: "#8b8e97" };
function styleNode(node, fresh) {
  if (fresh) {
    if (!node.color) node.color = NODE_COLOR;
    if (!node.bgcolor) node.bgcolor = NODE_BG;
  }
  for (const o of node.outputs || []) {
    const grp = Object.keys(OUT_GROUP).find((g) => OUT_GROUP[g].includes(o.name)) || "data";
    o.color_on = o.color_off = OUT_COLOR[grp];
  }
}
function hideManagedWidgets(node) {
  for (const name of MANAGED) {
    const w = findWidget(node, name);
    if (!w || w.facerigHidden) continue;
    w.facerigHidden = true;
    w.hidden = true;
    w.options = { ...(w.options || {}), hidden: true };
    if (!window.comfyAPI) {
      w.origType = w.type;
      w.type = "hidden";
      w.computeSize = () => [0, -4];
    }
  }
}

/** Read the model + frame size widgets and push them into the viewer. */
function syncViewer(node) {
  const viewer = node.facerigViewer;
  if (!viewer) return;
  const mw = findWidget(node, "model_file");
  viewer.setModelList(mw?.options?.values || [], mw?.value);
  viewer.setInputLinked(isImagesLinked(node));
  const fw = findWidget(node, "frame_width")?.value;
  const fh = findWidget(node, "frame_height")?.value;
  viewer.setFrame2D(fw, fh);
  viewer.setTiming(findWidget(node, "frame_count")?.value, findWidget(node, "fps")?.value);
  viewer.loadModel(findWidget(node, "model_file")?.value);
}

app.registerExtension({
  name: "FaceRig3D.viewer",

  getCustomWidgets() {
    return {
      [VIEWER_TYPE](node, inputName) {
        return createViewerWidget(node, inputName);
      },
    };
  },

  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData?.name !== NODE_NAME) return;

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onNodeCreated?.apply(this, arguments);
      onWidgetChange(findWidget(this, "model_file"), () => syncViewer(this));
      onWidgetChange(findWidget(this, "frame_width"), () => syncViewer(this));
      onWidgetChange(findWidget(this, "frame_height"), () => syncViewer(this));
      onWidgetChange(findWidget(this, "frame_count"), () => syncViewer(this));
      onWidgetChange(findWidget(this, "fps"), () => syncViewer(this));
      hideManagedWidgets(this);
      styleNode(this, true);
      const [w, h] = this.size || [0, 0];
      this.setSize?.([Math.max(w, 440), Math.max(h, 560)]);
      // new node: load whatever the dropdown shows (after widgets settle)
      setTimeout(() => syncViewer(this), 0);
      return r;
    };

    // loaded from a saved workflow: widget values are restored, then we sync
    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const r = onConfigure?.apply(this, arguments);
      styleNode(this, false);
      setTimeout(() => syncViewer(this), 0);
      return r;
    };

    // the workflow ran: show the connected frames / DWPose dots it prepared
    const onExecuted = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (message) {
      const r = onExecuted?.apply(this, arguments);
      const info = message?.facerig?.[0];
      if (info) this.facerigViewer?.onRunResult(info);
      return r;
    };

    // connecting / disconnecting the images input switches the video source
    const onConnectionsChange = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function () {
      const r = onConnectionsChange?.apply(this, arguments);
      this.facerigViewer?.setInputLinked(isImagesLinked(this));
      return r;
    };

    const onRemoved = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function () {
      this.facerigViewer?.dispose();
      return onRemoved?.apply(this, arguments);
    };
  },
});

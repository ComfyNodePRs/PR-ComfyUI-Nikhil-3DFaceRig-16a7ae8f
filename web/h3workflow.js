// Stage H3: "⇩ H3 workflow" — your current graph plus everything H3 needs, wired to the 3D Face Rig node:
// 3D Face Rig · Clip -> MiniMax H3 Reference to Video (sheet = <Picture 1>, head-cam = <Video 1>, its sound = <Audio 1>,
// the per-clip prompt) -> sampler -> VAE Decode -> 3D Face Rig · Composite -> Create Video (your sound) -> Save Video.
// With "+ Fun ControlNet": the model goes through Apply MiniMax H3 Fun ControlNet (face points, head mask, your video).
// Node names and inputs follow ComfyUI's own MiniMax H3 nodes (comfy_extras/nodes_minimax_h3.py).

export const H3_FILES = {
  unet: "minimax_h3_ref2va_pruned_int8_convrot.safetensors",
  clip: "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
  vae: "minimax_h3_video_vae_int8_convrot.safetensors",
  audioVae: "minimax_h3_audio_vae_fp32.safetensors",
  control: "minimax_h3_fun_controlnet_union_pruned_int8_convrot.safetensors",
};

// the 3D Face Rig node's outputs, in order (nodes.py RETURN_NAMES)
export const RIG_OUTS = [["model_path", "STRING"], ["rig_state", "STRING"], ["images", "IMAGE"], ["fps", "FLOAT"], ["video", "IMAGE"],
  ["head_over_video", "IMAGE"], ["head_mask", "MASK"], ["depth", "IMAGE"], ["normal", "IMAGE"], ["face_points", "IMAGE"], ["prompt", "STRING"],
  ["negative_prompt", "STRING"], ["render_fps", "FLOAT"], ["head_cam_video", "IMAGE"], ["character_sheet", "IMAGE"], ["audio", "AUDIO"], ["h3_prompt", "STRING"]];

const CLIP_OUTS = [["video", "IMAGE"], ["head_over_video", "IMAGE"], ["head_mask", "MASK"], ["depth", "IMAGE"], ["normal", "IMAGE"],
  ["face_points", "IMAGE"], ["clip_count", "INT"], ["start_frame", "INT"], ["frames", "INT"], ["head_cam_video", "IMAGE"],
  ["audio", "AUDIO"], ["h3_prompt", "STRING"], ["width", "INT"], ["height", "INT"]];

/**
 * graph: a serialized ComfyUI graph (app.graph.serialize()); rigId: the 3D Face Rig node's id.
 * opts: {route: "replace" | "new", steps, clip, size: [w, h], audio}. Returns a new graph object (the input is not changed).
 *   replace: Fun ControlNet repaints only the head in your video (control = face points, mask, source = your video),
 *            then 3D Face Rig · Composite pastes it back.  new: a new shot from the performance (no ControlNet, no Composite).
 */
export function buildH3Workflow(graph, rigId, opts = {}) {
  const g = JSON.parse(JSON.stringify(graph || {}));
  g.nodes = g.nodes || [];
  g.links = g.links || [];
  g.groups = g.groups || [];
  let nid = Math.max(0, g.last_node_id || 0, ...g.nodes.map((n) => Number(n.id) || 0));
  let lid = Math.max(0, g.last_link_id || 0, ...g.links.map((l) => Number(l[0]) || 0));
  const rig = g.nodes.find((n) => String(n.id) === String(rigId));
  if (!rig) throw new Error("the 3D Face Rig node is not in the graph");
  rig.outputs = rig.outputs || [];
  const [rx, ry] = rig.pos || [0, 0];
  const x0 = rx + (rig.size?.[0] || 600) + 120;
  const W = opts.size?.[0] || 768, H = opts.size?.[1] || 1344;

  const add = (type, inputs, outputs, widgets, pos, size, title) => {
    const n = {
      id: ++nid, type, pos, size: size || [320, 120], flags: {}, order: g.nodes.length, mode: 0,
      inputs: inputs.map((i) => ({ ...i, link: null })),
      outputs: outputs.map(([name, type2]) => ({ name, type: type2, links: [] })),
      properties: { "Node name for S&R": type }, widgets_values: widgets,
    };
    if (title) n.title = title;
    g.nodes.push(n);
    return n;
  };
  const slotOut = (n, name) => {
    const i = n.outputs.findIndex((o) => o.name === name);
    if (i < 0) throw new Error(`${n.type} has no output ${name}`);
    return i;
  };
  const link = (from, outName, to, inName) => {
    const os = slotOut(from, outName);
    const is = to.inputs.findIndex((i) => i.name === inName);
    if (is < 0) throw new Error(`${to.type} has no input ${inName}`);
    const id = ++lid;
    const type = from.outputs[os].type;
    g.links.push([id, from.id, os, to.id, is, type]);
    to.inputs[is].link = id;
    from.outputs[os].links = [...(from.outputs[os].links || []), id];
  };
  const W_ = (name, type) => ({ name, type, widget: { name } });
  const auto = (prefix, name, type) => ({ label: name, name: `${prefix}.${name}`, shape: 7, type });

  // --- our nodes
  const clip = add("FaceRig3DClip",
    [{ name: "rig_state", type: "STRING" }, { name: "video", type: "IMAGE" }, { name: "head_over_video", type: "IMAGE" }, { name: "head_mask", type: "MASK" },
      { name: "depth", type: "IMAGE" }, { name: "normal", type: "IMAGE" }, { name: "face_points", type: "IMAGE" },
      { name: "head_cam_video", type: "IMAGE" }, { name: "audio", type: "AUDIO" }],
    CLIP_OUTS, [opts.clip || 0, 0, 8], [x0, ry], [300, 420], "3D Face Rig · Clip");
  link(rig, "rig_state", clip, "rig_state");
  for (const k of ["video", "head_mask", "face_points", "head_cam_video", "audio"]) link(rig, k, clip, k);

  // --- MiniMax H3 (ComfyUI's own nodes)
  const x1 = x0 + 380, x2 = x1 + 460, x3 = x2 + 380;
  const unet = add("UNETLoader", [], [["MODEL", "MODEL"]], [H3_FILES.unet, "default"], [x1, ry - 420], [400, 82]);
  const clipL = add("CLIPLoader", [], [["CLIP", "CLIP"]], [H3_FILES.clip, "minimax", "default"], [x1, ry - 310], [400, 106]);
  const vae = add("VAELoader", [], [["VAE", "VAE"]], [H3_FILES.vae], [x1, ry - 180], [400, 58]);
  const avae = add("VAELoader", [], [["VAE", "VAE"]], [H3_FILES.audioVae], [x1, ry - 100], [400, 58]);
  const ref = add("MiniMaxH3ReferenceToVideo",
    [{ name: "clip", type: "CLIP" }, { name: "vae", type: "VAE" }, { name: "audio_vae", type: "VAE" },
      auto("ref_images", "ref_image_0", "IMAGE"), auto("ref_images", "ref_image_1", "IMAGE"),
      auto("ref_videos", "ref_video_0", "IMAGE"), auto("ref_video_audios", "ref_video_audio_0", "AUDIO"),
      auto("ref_audios", "ref_audio_0", "AUDIO"),
      W_("prompt", "STRING"), W_("width", "INT"), W_("height", "INT"), W_("length", "INT")],
    [["positive", "CONDITIONING"], ["LATENT", "LATENT"]], ["", W, H, 124, "match"], [x1, ry], [420, 380]);
  link(clipL, "CLIP", ref, "clip");
  link(vae, "VAE", ref, "vae");
  link(avae, "VAE", ref, "audio_vae");
  link(rig, "character_sheet", ref, "ref_images.ref_image_0");
  link(clip, "head_cam_video", ref, "ref_videos.ref_video_0");
  const audio = opts.audio !== false;  // a silent video: H3 makes its own sound
  if (audio) link(clip, "audio", ref, "ref_video_audios.ref_video_audio_0");
  link(clip, "h3_prompt", ref, "prompt");
  link(clip, "width", ref, "width");
  link(clip, "height", ref, "height");
  link(clip, "frames", ref, "length");

  let model = unet, modelOut = "MODEL";
  const replace = opts.route !== "new";
  if (replace) {
    const patch = add("ModelPatchLoader", [], [["MODEL_PATCH", "MODEL_PATCH"]], [H3_FILES.control], [x1, ry + 420], [420, 58]);
    const cn = add("MiniMaxH3FunControlNetApply",
      [{ name: "model", type: "MODEL" }, { name: "model_patch", type: "MODEL_PATCH" }, { name: "vae", type: "VAE" },
        { name: "control_video", type: "IMAGE", shape: 7 }, { name: "mask", type: "MASK", shape: 7 }, { name: "source_video", type: "IMAGE", shape: 7 }],
      [["MODEL", "MODEL"]], [1, 0, 1], [x1, ry + 520], [420, 200]);
    link(unet, "MODEL", cn, "model");
    link(patch, "MODEL_PATCH", cn, "model_patch");
    link(vae, "VAE", cn, "vae");
    link(clip, "face_points", cn, "control_video");
    link(clip, "head_mask", cn, "mask");
    link(clip, "video", cn, "source_video");
    model = cn; modelOut = "MODEL";
  }
  const noise = add("RandomNoise", [], [["NOISE", "NOISE"]], [Math.floor(Math.random() * 1e15), "randomize"], [x2, ry - 300], [300, 82]);
  const ksel = add("KSamplerSelect", [], [["SAMPLER", "SAMPLER"]], ["res_multistep"], [x2, ry - 200], [300, 58]);
  const sched = add("BasicScheduler", [{ name: "model", type: "MODEL" }], [["SIGMAS", "SIGMAS"]], ["beta", opts.steps || 30, 1], [x2, ry - 120], [300, 106]);
  const guider = add("BasicGuider", [{ name: "model", type: "MODEL" }, { name: "conditioning", type: "CONDITIONING" }], [["GUIDER", "GUIDER"]], [], [x2, ry + 10], [300, 46]);
  const samp = add("SamplerCustomAdvanced",
    [{ name: "noise", type: "NOISE" }, { name: "guider", type: "GUIDER" }, { name: "sampler", type: "SAMPLER" },
      { name: "sigmas", type: "SIGMAS" }, { name: "latent_image", type: "LATENT" }],
    [["output", "LATENT"], ["denoised_output", "LATENT"]], [], [x2, ry + 100], [300, 110]);
  link(model, modelOut, sched, "model");
  link(model, modelOut, guider, "model");
  link(ref, "positive", guider, "conditioning");
  link(noise, "NOISE", samp, "noise");
  link(guider, "GUIDER", samp, "guider");
  link(ksel, "SAMPLER", samp, "sampler");
  link(sched, "SIGMAS", samp, "sigmas");
  link(ref, "LATENT", samp, "latent_image");
  const dec = add("VAEDecode", [{ name: "samples", type: "LATENT" }, { name: "vae", type: "VAE" }], [["IMAGE", "IMAGE"]], [], [x2, ry + 260], [300, 46]);
  link(samp, "output", dec, "samples");
  link(vae, "VAE", dec, "vae");

  // --- paste back (replace) and save with your own sound
  let last = dec, lastOut = "IMAGE";
  if (replace) {
    const comp = add("FaceRig3DComposite",
      [{ name: "original", type: "IMAGE" }, { name: "generated", type: "IMAGE" }, { name: "mask", type: "MASK" }],
      [["video", "IMAGE"]], [6, true], [x3, ry], [300, 130], "3D Face Rig · Composite");
    link(clip, "video", comp, "original");
    link(dec, "IMAGE", comp, "generated");
    link(clip, "head_mask", comp, "mask");
    last = comp; lastOut = "video";
  }
  const mk = add("CreateVideo", [{ name: "images", type: "IMAGE" }, { name: "audio", type: "AUDIO", shape: 7 }],
    [["VIDEO", "VIDEO"]], [24, "auto", "sRGB"], [x3, ry + 180], [300, 110]);
  link(last, lastOut, mk, "images");
  if (audio) {
    link(clip, "audio", mk, "audio");
  } else {  // H3's own sound, from the audio half of its output
    const da = add("VAEDecodeAudio", [{ name: "samples", type: "LATENT" }, { name: "vae", type: "VAE" }], [["AUDIO", "AUDIO"]], [], [x2, ry + 340], [300, 46]);
    link(samp, "output", da, "samples");
    link(avae, "VAE", da, "vae");
    link(da, "AUDIO", mk, "audio");
  }
  const save = add("SaveVideo", [{ name: "video", type: "VIDEO" }], [["video", "VIDEO"]], ["video/FaceRig3D_H3", "auto", "auto", "auto"],
    [x3, ry + 330], [400, 420]);
  link(mk, "VIDEO", save, "video");

  g.groups.push({ id: (g.groups.length || 0) + 1, title: "MiniMax H3 (3D Face Rig kit)", bounding: [x0 - 30, ry - 470, x3 + 450 - x0, 1300],
    color: "#3f5f9f", font_size: 24, flags: {} });
  g.last_node_id = nid;
  g.last_link_id = lid;
  return g;
}

/** Download the graph as a .json workflow file (drag it into ComfyUI to open). */
export function downloadWorkflow(g, name) {
  const blob = new Blob([JSON.stringify(g, null, 1)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

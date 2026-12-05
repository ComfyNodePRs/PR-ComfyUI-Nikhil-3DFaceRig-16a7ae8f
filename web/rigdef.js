// The detailed face rig (our own design): 113 shapes, the face-board controls, the Simple-mode
// sliders and the expression presets. Left = the person's left (shown on the image's right).

export const ARKIT = ["browDownLeft", "browDownRight", "browInnerUp", "browOuterUpLeft", "browOuterUpRight", "cheekPuff",
  "cheekSquintLeft", "cheekSquintRight", "eyeBlinkLeft", "eyeBlinkRight", "eyeLookDownLeft", "eyeLookDownRight",
  "eyeLookInLeft", "eyeLookInRight", "eyeLookOutLeft", "eyeLookOutRight", "eyeLookUpLeft", "eyeLookUpRight",
  "eyeSquintLeft", "eyeSquintRight", "eyeWideLeft", "eyeWideRight", "jawForward", "jawLeft", "jawOpen", "jawRight",
  "mouthClose", "mouthDimpleLeft", "mouthDimpleRight", "mouthFrownLeft", "mouthFrownRight", "mouthFunnel",
  "mouthLeft", "mouthLowerDownLeft", "mouthLowerDownRight", "mouthPressLeft", "mouthPressRight", "mouthPucker",
  "mouthRight", "mouthRollLower", "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper", "mouthSmileLeft",
  "mouthSmileRight", "mouthStretchLeft", "mouthStretchRight", "mouthUpperUpLeft", "mouthUpperUpRight",
  "noseSneerLeft", "noseSneerRight", "tongueOut"];

const sided = (list) => ["Left", "Right"].flatMap((s) => list.map((n) => n + s));
export const EXTRA = [
  ...sided(["browInnerUp", "browInnerDown", "browMidUp", "browMidDown", "browOuterDown", "browSqueeze"]),
  ...sided(["eyeUpperLidUp", "eyeUpperLidDown", "eyeLowerLidUp", "eyeLowerLidDown"]),
  ...["Left", "Right"].flatMap((s) => ["noseFlare", "cheekPuff", "cheekSuck", "mouthCornerNarrow", "mouthCornerPinch",
    "mouthUpperDown", "mouthLowerUp", "mouthRollUpper", "mouthRollLower", "mouthRollOutUpper", "mouthRollOutLower",
    "mouthPurseUpper", "mouthPurseLower", "mouthPushUpper", "mouthPushLower"].map((n) => n + s)),
  "mouthUp", "mouthDown", "jawBack", "jawClench", "chinRaise",
  "tongueUp", "tongueDown", "tongueLeft", "tongueRight", "tongueCurl", "tongueWide"];
export const ALL = [...ARKIT, ...EXTRA];
// correctives on the head only (never set by hand, not in the outputs): weight = min(blink, look up / down)
export const CORRECTIVE = ["Left", "Right"].flatMap((s) => ["Up", "Down"].map((d) => ({ name: `eyeBlinkLook${d}${s}`, a: `eyeBlink${s}`, b: `eyeLook${d}${s}` })));
export const IDX = Object.fromEntries(ALL.map((n, i) => [n, i]));

// plain names for the slider list (hand-written; the technical name is in each slider's tooltip). L / R = her left / right.
const NAMES = {
  browDown: "Brow down (frown)", browInnerUp: "Inner brow up", browOuterUp: "Outer brow up", browInnerDown: "Inner brow down",
  browMidUp: "Middle of brow up", browMidDown: "Middle of brow down", browOuterDown: "Outer brow down", browSqueeze: "Brows pull together",
  cheekPuff: "Puff cheeks", cheekSquint: "Cheek raise", cheekSuck: "Suck cheek in",
  eyeBlink: "Blink (close eye)", eyeLookDown: "Look down", eyeLookUp: "Look up", eyeLookIn: "Look in (toward nose)",
  eyeLookOut: "Look out (toward ear)", eyeSquint: "Squint", eyeWide: "Eye wide open", eyeUpperLidUp: "Upper lid up",
  eyeUpperLidDown: "Upper lid down", eyeLowerLidUp: "Lower lid up", eyeLowerLidDown: "Lower lid down",
  jawForward: "Jaw forward", jawLeft: "Jaw to her left", jawRight: "Jaw to her right", jawOpen: "Open jaw", jawBack: "Jaw back",
  jawClench: "Clench jaw", chinRaise: "Chin up (pushes lower lip up)",
  mouthClose: "Close lips (with jaw open)", mouthDimple: "Dimple", mouthFrown: "Corner down (frown)", mouthSmile: "Corner up (smile)",
  mouthStretch: "Corner out (wide mouth)", mouthFunnel: "Lips funnel (an 'oo')", mouthPucker: "Lips pucker (kiss)",
  mouthLeft: "Mouth to her left", mouthRight: "Mouth to her right", mouthUp: "Mouth up", mouthDown: "Mouth down",
  mouthLowerDown: "Lower lip down", mouthUpperUp: "Upper lip up", mouthUpperDown: "Upper lip down", mouthLowerUp: "Lower lip up",
  mouthPress: "Press lips together", mouthRollLower: "Roll lower lip in", mouthRollUpper: "Roll upper lip in",
  mouthRollOutUpper: "Roll upper lip out", mouthRollOutLower: "Roll lower lip out", mouthShrugLower: "Lower lip pout (shrug)",
  mouthShrugUpper: "Upper lip shrug", mouthCornerNarrow: "Corner in (narrow mouth)", mouthCornerPinch: "Corner pinch",
  mouthPurseUpper: "Purse upper lip", mouthPurseLower: "Purse lower lip", mouthPushUpper: "Push upper lip out",
  mouthPushLower: "Push lower lip out", noseSneer: "Nose wrinkle (sneer)", noseFlare: "Nostril flare",
  tongueOut: "Tongue out", tongueUp: "Tongue up", tongueDown: "Tongue down", tongueLeft: "Tongue to her left",
  tongueRight: "Tongue to her right", tongueCurl: "Curl tongue", tongueWide: "Widen tongue",
};
// shapes that exist both for both sides at once and per side: the both-sides one says so
const BOTH = new Set(["browInnerUp", "cheekPuff", "mouthRollUpper", "mouthRollLower"]);
export function niceName(n) {
  if (NAMES[n]) return BOTH.has(n) ? `${NAMES[n]} (both)` : NAMES[n];
  const m = n.match(/^(.*?)(Left|Right)$/);
  if (m && NAMES[m[1]]) return `${NAMES[m[1]]} · ${m[2] === "Left" ? "L" : "R"}`;
  return n.replace(/(Left|Right)$/, (x) => ` ${x === "Left" ? "L" : "R"}`).replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()
    .replace(/^./, (c) => c.toUpperCase());
}
export const GROUP_OF = (n) => (n.startsWith("brow") ? "Brows" : n.startsWith("eyeLook") ? "Gaze" : n.startsWith("eye") ? "Eyes"
  : n.startsWith("cheek") ? "Cheeks" : n.startsWith("nose") ? "Nose" : n.startsWith("jaw") || n === "chinRaise" ? "Jaw"
  : n.startsWith("tongue") ? "Tongue" : "Mouth");

// ---------------------------------------------------------------- face board ----
// A control is a box on the board (design space 340 × 470, centre x = 170): x, y, w, h. Axes ax (sideways) and ay
// (up / down), each a + direction and a − direction,
// each a shape (or null). `x`/`y` are in screen terms after `flip` (R-side boxes sit on the image's left).
// `pair`: its mirror twin (for Mirror L↔R).
function axis(pos, neg) { return { pos, neg }; }
export const BOARD = [];
for (const [S, sx] of [["Left", 1], ["Right", -1]]) {
  const t = S === "Left" ? "L" : "R";
  const o = S === "Left" ? "Right" : "Left";
  const X = (dx) => 170 + sx * dx; // person's left side sits on the image's right
  const side = (p) => (p === "out" ? (sx > 0 ? "right" : "left") : p === "in" ? (sx > 0 ? "left" : "right") : p);
  const add = (id, label, cx, y, w, h, ax, extra = {}) => BOARD.push({ id: id + S, label, side: S, pair: id + o, x: cx - w / 2, y, w, h, ax: ax.x || null, ay: ax.y || null, ...extra, lpos: side(extra.lpos) });
  // x axes are given as (away from the middle, toward the middle); flipped for the image's left side
  const out = (away, toward) => (sx > 0 ? axis(away, toward) : axis(toward, away));
  add("browInner", "inner", X(36), 34, 34, 34, { x: out(null, `browSqueeze${S}`), y: axis(`browInnerUp${S}`, `browInnerDown${S}`) }, { hint: "Inner brow: up / down · toward the middle = frown squeeze" });
  add("browMid", "mid", X(80), 30, 14, 40, { y: axis(`browMidUp${S}`, `browMidDown${S}`) });
  add("browOuter", "outer", X(112), 34, 14, 40, { y: axis(`browOuterUp${S}`, `browOuterDown${S}`) });
  // gaze: + x = toward the person's left (image right) for both eyes
  add("gaze", `look ${t}`, X(70), 102, 48, 36, { x: axis(S === "Left" ? "eyeLookOutLeft" : "eyeLookInRight", S === "Left" ? "eyeLookInLeft" : "eyeLookOutRight"), y: axis(`eyeLookUp${S}`, `eyeLookDown${S}`) }, { gaze: true, hint: "Where this eye looks" });
  add("lidUp", "blink", X(108), 90, 12, 30, { y: axis(`eyeWide${S}`, `eyeBlink${S}`) }, { hint: "Blink: drag down to close this eye · up = eyes wide" });
  add("lidLo", "squint", X(108), 124, 12, 22, { y: axis(`eyeSquint${S}`, `eyeLowerLidDown${S}`) }, { hint: "Squint (lower lid): up = squint · down = drop the lower lid", lpos: "below" });
  add("nose", "sneer", X(30), 160, 14, 34, { y: axis(`noseSneer${S}`, null) }, { hint: "Nose wrinkle (sneer): up = wrinkle" });
  add("flare", "nostril", X(30), 204, 32, 12, { x: out(`noseFlare${S}`, null) }, { hint: "Nostril flare: drag outward", lpos: "below" });
  add("cheek", "cheek", X(100), 164, 14, 38, { y: axis(`cheekSquint${S}`, null) }, { hint: "Cheek raise: up = raise", lpos: "in" });
  add("puff", "puff", X(100), 212, 36, 12, { x: out(`cheekPuff${S}`, `cheekSuck${S}`) }, { hint: "Cheek puff: out = puff · in = suck in", lpos: "out" });
  add("corner", `corner ${t}`, X(80), 244, 44, 44, { x: out(`mouthStretch${S}`, `mouthCornerNarrow${S}`), y: axis(`mouthSmile${S}`, `mouthFrown${S}`) }, { hint: "Mouth corner: up = smile · down = frown · out = wide · in = narrow" });
  add("pinch", "pinch · dimple", X(80), 294, 36, 10, { x: out(`mouthCornerPinch${S}`, `mouthDimple${S}`) }, { hint: "Mouth corner: out = pinch · in = dimple", lpos: "below" });
  add("lipUp", "upper lip", X(24), 240, 32, 30, { x: out(`mouthRollOutUpper${S}`, `mouthRollUpper${S}`), y: axis(`mouthUpperUp${S}`, `mouthUpperDown${S}`) }, { hint: "Upper lip quarter: up / down · out = roll out · in = roll in" });
  add("lipLo", "lower lip", X(24), 290, 32, 30, { x: out(`mouthRollOutLower${S}`, `mouthRollLower${S}`), y: axis(`mouthLowerUp${S}`, `mouthLowerDown${S}`) }, { hint: "Lower lip quarter: up / down · out = roll out · in = roll in", lpos: "below" });
}
const C = (id, label, x, y, w, h, ax, extra = {}) => BOARD.push({ id, label, x, y, w, h, ax: ax.x || null, ay: ax.y || null, ...extra });
C("mouthMove", "move", 156, 272, 28, 14, { x: axis("mouthLeft", "mouthRight"), y: axis("mouthUp", "mouthDown") }, { hint: "Move the whole mouth: left / right · up / down", lpos: "below" });
C("jaw", "jaw", 136, 346, 68, 56, { x: axis("jawLeft", "jawRight"), y: axis("jawClench", "jawOpen") }, { hint: "Jaw: down = open · sideways · up = clench" });
C("jawFwd", "jaw fwd", 214, 354, 12, 44, { y: axis("jawForward", "jawBack") }, { hint: "Jaw forward / back" });
C("chin", "chin", 114, 354, 12, 44, { y: axis("chinRaise", "mouthShrugLower") }, { hint: "Chin: up = chin raise · down = lower-lip shrug" });
C("pucker", "pucker", 54, 350, 12, 44, { y: axis("mouthPucker", null) }, { hint: "Lips pucker (kiss)" });
C("funnel", "funnel", 274, 350, 12, 44, { y: axis("mouthFunnel", null) }, { hint: "Lips funnel (an 'oo')" });
C("tongue", "tongue", 136, 420, 68, 40, { x: axis("tongueLeft", "tongueRight"), y: axis("tongueUp", "tongueDown") }, { hint: "Tongue: up / down / sideways (open the jaw to see it)" });
C("tongueOut", "tongue out", 214, 420, 12, 40, { y: axis(null, "tongueOut") }, { hint: "Tongue out (down = further out)" });

// plain headings on the board (not controls)
export const BOARD_TEXT = [{ text: "BROWS", x: 74, y: 8 }, { text: "BROWS", x: 266, y: 8 }];

// ---------------------------------------------------------------- Simple mode ----
const both = (n, w = 1) => ({ [`${n}Left`]: w, [`${n}Right`]: w });
export const SIMPLE = [
  { id: "smile", label: "Smile", w: { ...both("mouthSmile"), ...both("cheekSquint", 0.4), ...both("eyeSquint", 0.2) } },
  { id: "frown", label: "Frown", w: { ...both("mouthFrown"), mouthShrugLower: 0.3 } },
  { id: "open", label: "Mouth open", w: { jawOpen: 1 } },
  { id: "teeth", label: "Show teeth", w: { ...both("mouthUpperUp", 0.8), ...both("mouthLowerDown", 0.6) } },
  { id: "pucker", label: "Pucker", w: { mouthPucker: 1 } },
  { id: "puff", label: "Puff cheeks", w: { cheekPuff: 1 } },
  { id: "browsUp", label: "Brows up", w: { browInnerUp: 1, ...both("browOuterUp") } },
  { id: "browsAngry", label: "Brows down (angry)", w: { ...both("browDown"), ...both("browSqueeze", 0.6) } },
  { id: "wide", label: "Eyes wide", w: { ...both("eyeWide") } },
  { id: "blink", label: "Blink", w: { ...both("eyeBlink") } },
  { id: "squint", label: "Squint", w: { ...both("eyeSquint"), ...both("cheekSquint", 0.3) } },
  { id: "sneer", label: "Nose wrinkle (sneer)", w: { ...both("noseSneer"), ...both("mouthUpperUp", 0.35) } },
];

export const PRESETS = [
  { id: "happy", icon: "😊", label: "Happy", w: { ...both("mouthSmile", 0.9), ...both("cheekSquint", 0.6), ...both("eyeSquint", 0.35), jawOpen: 0.15, ...both("mouthUpperUp", 0.3) } },
  { id: "sad", icon: "😢", label: "Sad", w: { browInnerUp: 1, ...both("mouthFrown", 0.8), mouthShrugLower: 0.5, ...both("mouthPress", 0.2), ...both("eyeLookDown", 0.2) } },
  { id: "angry", icon: "😠", label: "Angry", w: { ...both("browDown"), ...both("browSqueeze", 0.8), ...both("eyeSquint", 0.5), ...both("noseSneer", 0.5), ...both("mouthPress", 0.5), ...both("mouthUpperUp", 0.2) } },
  { id: "surprised", icon: "😮", label: "Surprised", w: { browInnerUp: 1, ...both("browOuterUp"), ...both("eyeWide"), jawOpen: 0.5, mouthFunnel: 0.3 } },
  { id: "scared", icon: "😨", label: "Scared", w: { browInnerUp: 1, ...both("browOuterUp", 0.5), ...both("browSqueeze", 0.4), ...both("eyeWide"), ...both("mouthStretch", 0.6), jawOpen: 0.25, ...both("mouthLowerDown", 0.4) } },
  { id: "disgust", icon: "🤢", label: "Disgust", w: { ...both("noseSneer"), ...both("mouthUpperUp", 0.8), ...both("browDown", 0.5), ...both("eyeSquint", 0.5), ...both("mouthFrown", 0.3), mouthShrugUpper: 0.3 } },
  { id: "scream", icon: "😱", label: "Scream", w: { jawOpen: 1, ...both("mouthUpperUp", 0.9), ...both("mouthLowerDown", 0.9), ...both("mouthStretch", 0.7), browInnerUp: 0.8, ...both("browSqueeze", 0.5), ...both("eyeWide", 0.7), ...both("noseSneer", 0.4) } },
  { id: "neutral", icon: "😐", label: "Neutral", neutral: true },
];

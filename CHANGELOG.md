# Changelog

## v1.0.0 — Head swap (first public release)

- **Heads:** two ready-made, fully rigged heads (Woman and Man) with 23 expressions, built from public-domain data.
- **Line up:** Auto line-up from the face points; face maps for any model (with a check that rejects impossible maps).
- **Track:** "best of all" face points (MediaPipe on the frame, zoomed, mirrored, turned, plus your pose node), MediaPipe
  angle correction for bows and turns, gaps bridged by following the skin, reframes handled, hands over the face,
  several people; anchors, marks, hidden stretches; Turn / Move / Depth smooth and Keep distance.
- **Animate:** layers and keyframes; graph editor for the head's six curves (smooth, remove spikes, hold still,
  back to tracked, sculpt, zoom / pan).
- **Face:** expressions read from the video, neutral frame, fixes with keys, simple buttons and a face board.
- **Render:** head over video, head mask, depth, normal, face points, prompts; MiniMax H3 kit and workflow.
- **Shots:** each video keeps its own work; Reset shot ▾ (this shot / everything), undoable.

## Coming next

- **Face morph:** make a character from photos, or give your own 3D head model (Tripo, Trellis, scans, sculpts) a face rig.

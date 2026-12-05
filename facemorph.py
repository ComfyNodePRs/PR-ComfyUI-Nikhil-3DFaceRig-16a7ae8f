"""The built-in heads: put Woman.glb / Man.glb where Setup's model list finds them.

(Making characters from photos or from your own 3D model comes in a later release.)
"""

from __future__ import annotations

import hashlib
import os
import shutil

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(HERE, "assets")
SEXES = {"female": "Woman", "male": "Man"}


def _models_root() -> str:
    from .common import models_dir
    d = os.path.join(models_dir(), "facerig3d")
    os.makedirs(d, exist_ok=True)
    return d


def ensure_builtin_heads():
    """Put Woman.glb / Man.glb in input/3d/facerig3d so they show up in Setup's model list."""
    try:
        root = _models_root()
    except Exception:  # noqa: BLE001
        return
    for label in SEXES.values():
        src = os.path.join(ASSETS, f"{label}.glb")
        dst = os.path.join(root, f"{label}.glb")
        if not os.path.isfile(src):
            continue
        if not os.path.isfile(dst) or os.path.getsize(dst) != os.path.getsize(src) or _sha(dst) != _sha(src):
            shutil.copyfile(src, dst)


def _sha(p):
    h = hashlib.sha1()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

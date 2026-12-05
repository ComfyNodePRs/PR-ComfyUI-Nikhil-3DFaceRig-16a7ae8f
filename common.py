"""Shared helpers: where models live and which files are allowed."""

from __future__ import annotations

import os

import folder_paths

# Formats the viewer can open directly.
MODEL_EXTENSIONS = {".glb", ".gltf", ".fbx", ".obj"}

# Extra files a model may need next to it (textures, .mtl, .bin for .gltf).
COMPANION_EXTENSIONS = {
    ".bin", ".mtl",
    ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tga", ".tif", ".tiff", ".ktx2",
}

# Formats we recognise but cannot open yet (planned for a later stage).
PLANNED_EXTENSIONS = {".abc"}


def models_dir() -> str:
    """ComfyUI/input/3d (same folder the built-in Load3D node uses)."""
    path = os.path.join(folder_paths.get_input_directory(), "3d")
    os.makedirs(path, exist_ok=True)
    return path


def list_models() -> list[str]:
    """All loadable models under input/3d, as forward-slash relative paths."""
    root = models_dir()
    found = []
    for dirpath, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if not d.startswith(".")]  # e.g. .facerig_render: render copies of FBX models
        for name in files:
            if os.path.splitext(name)[1].lower() in MODEL_EXTENSIONS:
                rel = os.path.relpath(os.path.join(dirpath, name), root)
                found.append(rel.replace(os.sep, "/"))
    return sorted(found, key=str.lower)


def safe_model_path(rel_path: str) -> str | None:
    """Resolve a relative path inside input/3d, refusing anything that escapes it."""
    root = os.path.realpath(models_dir())
    full = os.path.realpath(os.path.join(root, rel_path))
    if full != root and full.startswith(root + os.sep):
        return full
    return None

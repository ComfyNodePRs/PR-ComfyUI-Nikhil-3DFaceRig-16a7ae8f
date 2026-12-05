"""ComfyUI-3DFaceRig: load a 3D face model and pose it interactively inside a node.

Stage 1: load .glb / .gltf / .fbx / .obj into a node with a 3D view and a 2D
(render camera) view. Tracking, keyframes and rendering come in later stages.
"""

from .nodes import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS
from . import routes  # noqa: F401  (registers the /facerig3d/* web routes)

WEB_DIRECTORY = "./web"

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]

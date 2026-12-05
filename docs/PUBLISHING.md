# Listing the node in ComfyUI Manager (Comfy Registry)

You only do this once; after that, each new version is one command.

1. Go to **https://registry.comfy.org**, sign in with GitHub, and create a **publisher** (pick an id, e.g. `nikhil4179643`).
2. In `pyproject.toml`, put that id in `PublisherId = "..."` and commit it.
3. On the registry site, create an **API key** for your publisher (keep it secret).
4. On your computer, in this repository's folder:
   ```
   pip install comfy-cli
   comfy node publish
   ```
   Paste the API key when it asks. The node appears in ComfyUI Manager's list a little later.
5. For a new version: raise `version` in `pyproject.toml`, add a line to `CHANGELOG.md`, commit, and run `comfy node publish` again.

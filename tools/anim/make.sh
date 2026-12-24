#!/usr/bin/env bash
# Rebuild the clip library from the CMU BVH files (see tools/anim/README.md for where to get them):
#   tools/anim/make.sh          (needs Blender running with the MCP add-on, and a keeper built in the scene)
# Builds Anna (for the rig and the grounding mesh), retargets every clip in clips.spec.json, exports and compresses.
set -euo pipefail
cd "$(dirname "$0")/../.."
python3 tools/keeper/bl.py tools/keeper/build.py anna | grep -v "Applied modifier\|WARN" | tail -1
python3 tools/keeper/bl.py tools/anim/build_clips.py SPEC=clips.spec.json EXPORT=1 PREVIEW= ONLY= | grep -v "^{"
mkdir -p src/assets/anim
cp tools/anim/out/clips.manifest.json src/assets/anim/clips.json
npx -y @gltf-transform/cli@4 optimize tools/anim/out/clips.raw.glb src/assets/anim/clips.glb \
  --compress meshopt --texture-compress false --simplify false --join false --instance false --palette false --flatten false \
  --prune-attributes false | tail -1
ls -la src/assets/anim

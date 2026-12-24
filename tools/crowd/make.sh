#!/usr/bin/env bash
# Build and compress the crowd spectators: tools/crowd/make.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
python3 tools/keeper/bl.py tools/crowd/build_crowd.py
mkdir -p src/assets/crowd
npx -y @gltf-transform/cli@4 optimize tools/crowd/out/crowd.raw.glb src/assets/crowd/crowd.glb \
  --compress meshopt --simplify false --join false --instance false --palette false --flatten false --prune-attributes false | tail -1

#!/usr/bin/env bash
# Build, export and compress one keeper character: tools/keeper/make.sh anna
set -euo pipefail
cd "$(dirname "$0")/../.."
c=${1:-anna}
python3 tools/keeper/bl.py tools/keeper/build.py "$c" | grep -v "Applied modifier\|WARN"
python3 tools/keeper/bl.py tools/keeper/export.py "$c" | tail -1
npx -y @gltf-transform/cli@4 sparse "tools/keeper/out/$c.raw.glb" "tools/keeper/out/$c.sparse.glb" | tail -1
npx -y @gltf-transform/cli@4 optimize "tools/keeper/out/$c.sparse.glb" "src/assets/keeper/$c.glb" \
  --compress meshopt --texture-compress webp --simplify false --join false --instance false --palette false --flatten false --prune-attributes false | tail -1

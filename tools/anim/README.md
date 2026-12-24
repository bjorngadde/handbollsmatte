# Motion capture clip library

`src/assets/anim/clips.glb` + `clips.json` hold ~30 short clips retargeted onto the MPFB `game_engine` rig (the same
53 bones and A-pose as `anna.glb`, armature `rig`). Rotation tracks are local bone quaternions, the pelvis has a
translation track in metres, 30 fps. Characters face -Y in Blender, +Z in glTF. `clips.json` lists category, side,
frames, contact frame, loop and rootMotion per clip.

## Source and license

Motion data: **CMU Graphics Lab Motion Capture Database** (http://mocap.cs.cmu.edu), in the BVH conversion by
Bruce Hahne (cgspeed), via the GitHub mirror https://github.com/una-dinosauria/cmu-mocap. CMU's terms allow the
data to be used in products, commercial or not, as long as the raw data itself is not resold or redistributed
("This data is free for use in research projects. You may include this data in commercially-sold products, but you
may not resell this data directly, even in converted form."). Only the retargeted, trimmed clips are committed, never
the BVH files. Clip sources are in the `source` field of each manifest entry (e.g. `cmu 90_16`). Credit: "The data used in
this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217."

## Rebuild

1. Download the BVH files listed in `clips.spec.json` (`src`) from the mirror into a scratch folder
   (`data/<subject>/<subject>_<take>.bvh`) and point `BVH_DIR` (top of `build_clips.py`) at it.
2. Start Blender with the MCP add-on, then `tools/anim/make.sh`. It builds Anna (rig and grounding mesh), retargets
   every clip, exports and compresses with gltf-transform.

`build_clips.py` retargets analytically: each mapped bone takes the CMU bone's world-space rotation, after aligning the
A-pose bone to the CMU T-pose bone direction; the pelvis follows the hip joints; every clip is lifted onto the floor
using Anna's skinned mesh. Mirrored `_l`/`_r` pairs are made by mirroring the baked quaternions. Loops are cut where the
pose matches the first frame and eased closed. `land_dive_*` is composed (take-off from a sideways hop, then a blend
into a captured side-lying pose), because CMU has no sideways goalkeeper dive. `preview` strips: set `PREVIEW=<dir>`.

## Mixamo clips

Goalkeeper, soccer and Victory animations from **Mixamo** (Adobe), downloaded by the owner as FBX. Mixamo's terms allow
the animations to be used inside games; the raw FBX files (and the "Soccer Game Pack" zip) must not be redistributed,
so only the converted clips are committed. `clips.spec.json` entries with `fbx` use these (`source` is
`mixamo <file>`); the FBX files are copied to a scratch folder (`FBX_DIR` in `build_clips.py`), imported into Blender
next to Anna, retargeted with the same world-space method as the CMU clips (`MixSrc`), and deleted again.
`reach` in the manifest is the hand position at `contact` (glTF axes: x left, y up, z forward, metres, relative to the
clip's start position); `contact` of saves is the frame where the hands are furthest from the chest.

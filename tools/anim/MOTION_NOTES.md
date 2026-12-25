# Motion notes (clips.glb, 61 clips)

Decision: captures do not drive saves or throws (those are code-driven IK); no retargeting/modifying. Clips are only for moments where nothing has to hit a target.
Measure with `node tools/anim/analyze_clips.mjs [clip...]` (`DETAIL=3` for per-frame joints). 30 fps, x = her left, z = forward, metres.

## Keep as-is (19)
- Ready idle: `idle_keeper`, `idle_keeper_b` (grounded, feet still).
- Celebrate: `celebrate_victory`, `celebrate_arms`, `react_cheer`.
- React: `react_sad`, `react_upset`, `react_shrug`, `react_duck`, `react_duck_r`, `react_miss` (contains a hop).
- After a fall: `lie_fallen`, `getup_side_l/r`, `getup_back` (float only 2-8 cm), `getup_stand` (8 cm), `getup_belly`, `getup_belly_r`, `getup_face` (**these 3 stand ~20 cm above the floor**: keep only if the runtime grounds them).

## Delete (42), once code no longer references them (check `keeper/clipdir.ts`)
- All `save_*` (14), `hop_side_l/r`, `land_dive_l/r`, `catch_chest`, `block_l/r`.
- All `step_*` (7), `throw_overhand`, `throw_in`.
- `land_face_l/r`, `fall_back`, `fall_sit`, `fall_trip`, `fall_tackle_a/b/c`.
- `idle_wait` (3.4 m/s jump at the loop end), `idle_look`, `idle_ready` (arm glitch; idle_keeper covers it), `react_directing` (floats, travels 2.9 m).

Not transferable to handball: `save_catch_high/jump` (soccer two-hand jump catch), `save_dive_*`, `save_block_body`, `save_scoop_low` (soccer dives/smothers/scoops). There is **no** handball leg kick, split, star jump or jump-shot/standing-shot throw capture.

## Numbers for IK

Ready stance (idle_keeper / side-step): pelvis y 0.91 idle, 0.78 low ready (leg ~0.93); ankles x ±0.31 idle, ±0.50 low; hands (±0.28, 0.83, 0.32); head 0.36-0.43 forward of pelvis. Idle sway: pelvis ±0.09 m, <0.4 m/s.

Side step (`step_side_b`, 0.53 s, 1.47 m): pelvis 0 -> 3 m/s in 0.17 s, holds 3.4-3.7 m/s, height 0.78-0.84. Trail foot closes first (0.07-0.3 s), then lead foot opens (0.25-0.5 s); foot peak 7 m/s; torso stays square (yaw <7 deg). `step_side` (1.2 m): 2.2-2.8 m/s. Hands travel with the pelvis (no lag).

Dive (`save_dive_high/low`, from first movement):
| t (s) | |
|---|---|
| 0-0.3 | weight shift; pelvis 0.1 m towards the ball, drops 0.1-0.16 m |
| 0.3-0.6 | near foot steps out 0.35 m and plants; hands leave ready at ~0.3 and lead the body |
| 0.63-0.7 | hand speed peak 6-7 m/s (pelvis only 2.5) |
| 0.85 | push off the near leg |
| 0.97 | full reach: hands 1.0 m beyond pelvis, 2.3 m from start; pelvis 1.5 m, pelvis speed 3 m/s |
| 1.3 / 1.47 | hands / pelvis hit floor |
| 1.8 | slide over |
A 12-13 m/s shot from 7 m gives ~0.55 s, so compress (commit->reach captured 0.6-0.7 s) or reach less.

Vertical jump (`save_catch_jump`): crouch 0.1-0.4 s (pelvis -0.15 m), extend 0.4-0.6, airborne 0.6-1.2 s, apex +0.48 m at 0.9; hands overhead by 0.7; landing absorbs to pelvis -0.25 m in 0.2 s.

Small hop (`hop_side`): 0.1 s gather, 0.6 m in 0.25 s.

Get-up from side: 3-6 s captured, far too slow for between shots unless sped up.

## Overarm throw (`throw_overhand`: goalkeeper distribution, sequence only)
| t before release (s) | |
|---|---|
| -1.1 to -0.7 | turn side-on (hips and shoulders 0 -> -90 deg, non-throwing side forward), step |
| -0.3 | hand lowest behind (y 1.0, z -0.1); free arm extended forward (z +1.0, y 1.5) |
| -0.25 | front foot plants; hand starts up and over |
| -0.15 | hips start to unwind; shoulders follow ~0.03 s later; free arm pulls down (y 1.5 -> 0.75) |
| -0.05 | elbow at shoulder height, hand behind/above it |
| 0 | release: hand 0.25 m above the head joint, ~0.55 m out to the throwing side, 0.35-0.6 m ahead of pelvis; hand speed 9.2 m/s (peak) |
| +0.1 to +0.2 | follow through down across the body (y 0.8); shoulders end +55 deg, hips +25 |
Peak turn rate: hips ~450 deg/s, shoulders ~700 deg/s. Real handball throws are roughly twice as fast; scale time, keep the order. Release belongs to the hand's position in the sequence, not to a wall-clock delay.

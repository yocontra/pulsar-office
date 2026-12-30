"""World dimensions shared by the prop builders, the character clips and the QA script.

All values are meters in Three.js / glTF space: +X = a seated character's left, +Y = up,
+Z = the direction a seated character faces. build_characters.py writes the values the
engine needs to web/src/engine/characterClips.generated.ts, so this file is the only
place to change them.
"""

FPS = 30

# --- Workstation -----------------------------------------------------------------
DESK_TOP_Y = 0.74  # FloorLayout.DESK_HEIGHT: terminal feet rest here
SEAT_TOP_Y = 0.46  # office-chair cushion top at the sit point
SEAT_TO_TERMINAL = 0.72  # seat origin -> terminal origin along the facing direction
# Terminal-local frame: screen and keyboard face +Z, origin on the desk under the CRT.
KEY_HOME_ROW_Z = 0.232  # home row centre, terminal-local +Z
KEY_HOME_ROW_TOP_Y = 0.066  # home row key tops above the desk
DESK_HALF = 1.36  # diamond desk half-width (slab edge) from the cluster centre
TERMINAL_FROM_CENTER = 0.90  # terminal origin from the cluster centre
ARMREST_TOP_Y = 0.655
ARMREST_X = 0.262

# --- Locomotion clips (in place; the engine moves the root at these speeds) -------
WALK_SPEED = 1.4
WALK_FRAMES = 28
SPRINT_SPEED = 4.6
SPRINT_FRAMES = 18

# --- Manila folder carried in the locomotion clips (width, thickness, depth) ------
FOLDER_SIZE = (0.28, 0.028, 0.22)

# Loop length of every baked clip, in frames at FPS (frame N repeats frame 0).
CLIP_FRAMES = {
    "SeatedTyping": 150,
    "SeatedIdle": 240,
    "SeatedAlertWave": 60,
    "SeatedTalking": 120,
    "WalkCarryFolder": WALK_FRAMES,
    "SprintCarryFolder": SPRINT_FRAMES,
    "StandAtBossDesk": 240,
    "StandTalking": 120,
    "StandCoffeeHold": 150,
}
CLIP_NAMES = tuple(CLIP_FRAMES)

# --- Boss desk ---------------------------------------------------------------------
BOSS_DESK_TOP_Y = 0.7725  # folder slots sit at 0.785 (folder half-thickness 0.011 + 1.5 mm)

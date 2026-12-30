# Changelog

## 0.2.0 — 2026-12-30

- **Natural neural TTS (`wasm` `q8`)**: Switched Kokoro TTS worker exclusively to multi-threaded SIMD `wasm` `q8` (with `fp32` fallback), silence trimming, and cosine fades to eliminate WebGPU shader distortion; added an in-memory 32-entry PCM cache.
- **Studio 48 kHz spatial SFX**: Added 27 physical-modeling MP3 SFX (`web/public/sfx/`), shared carpeted-office `ConvolverNode` reverb, broadcast vocal warmth EQ, round-robin jittered playback, shell-casing floor bounces, body-thud impacts, chair-kick spins, reload/dry-fire, and weapon equip foley.
- **First-person executive arms & combat feel**: Added articulated Blender `fp-arms.glb` rendered in a depth-cleared overlay scene (batched per material), hold-LMB heavy bat charge swing, feathered GLSL swing smear, soft Gaussian muzzle smoke sprites, brass casing ejection, staged pistol reload, brighter ADS fill lighting, interact gestures, and hitstop.
- **14-node Verlet ragdoll physics**: Replaced stiff knockdowns with PBD/Verlet ragdoll physics, basis-relative pelvis binding, safe sideways open-aisle ejection away from desk colliders, relaxed arms-down get-up recovery, close-up badge fade, and severance dissolve.
- **Lighting & environmental storytelling**: Added 4 Fresnel-softened volumetric light shafts, 1-draw-call instanced contact-shadow AO decals, rising espresso steam wisps, instanced desk props, live Reception CRT, ticking wall clocks, sliding elevator doors, ceiling HVAC grilles, floating dust motes, and refined PBR material contrast.
- **8 unique characters & photorealism pass**: Expanded Rocketbox cast from 4 to 8 unique avatars (`refiner-0..7.glb`) with collision-free unique Kokoro voices, `alphaMode: "MASK"` hair cards, smoothed walk/sprint clips (`foot slip <= 0.81 mm/f`), and PBR-textured props/weapons.
- **Interactive 3D model viewer**: Added in-browser Three.js GLB/GLTF previewer (`ModelPreview3D`) inside CRT/work artifacts (with wireframe, reset, and fullscreen lightbox) replacing `"click to download"`.
- **Live conference dashboards & real-time multiplayer**: Added lead-editable Conference Room board state (`POST /conference-screen`, `.office/conference.json`, inline `BOARD` editor) and real-time multi-human presence (`MESH_EXTENSION`/`MESH_SERVICE`, `BroadcastChannel` demo mode, rigged peer avatars, and radar diamonds).

## 0.1.2 — 2026-12-29

- Updated `README.md` with concise 3-step quick setup, controls table, and npm/GitHub-safe screenshot URLs.
- Refreshed all 8 `docs/media/` screenshots from the latest build and added the 1080p X launch video (`pulsar-office-x.mp4`).

## 0.1.1 — 2026-12-29

Initial public npm release of **pulsar-office** via Trusted Publishing (bump past staged `0.1.0` placeholder).

## 0.1.0 — 2026-12-29

Initial release of **pulsar-office**, a hyper-realistic 3D office game plugin for Pulsar.

- **Dynamic 3D floor & architecture**: Reception Lobby with live Fleet Board and original gallery oil paintings, dynamic 1..100+ agent project wings with balanced 2D cluster grids and curated landscape project wall art, Coffee Room lounge, Weapons Room, Boss's Office with executive leather chair and embedded Manager Web Console, dedicated Main Boardroom A, and dynamic side Conference Rooms B/C/... for concurrent subagent teams.
- **Hallway status blade signs**: Protruding double-sided backlit blade signs readable down the corridor with vivid color status indicators (`red` = needs attention, `green` = working, `grey` = all idle, `dark` = vacant).
- **Rigged characters & custom Blender pipeline**: Four Microsoft Rocketbox (MIT) refiner avatars with six baked looping animation clips (`SeatedTyping`, `SeatedIdle`, `SeatedAlertWave`, `WalkCarryFolder`, `SprintCarryFolder`, `StandAtBossDesk`), attentive listening poses, additive look-at, jaw lip-sync, and custom Draco-compressed prop GLBs (`dasher-terminal`, `diamond-desk`, `office-chair`, `reception-desk`, `boss-desk`, `weapon-bat`, `weapon-saw`, `weapon-gun`).
- **Spatial audio, voice & meetings**: HRTF spatial audio with wall occlusion, mechanical keystroke clicks, Kokoro WASM/WebGPU neural TTS, voice command parsing, barge-in Conference Room meetings (`[M]` wing meeting, `[L]` project leads sync), fast agent reply attribution with a targeted transcript-delta watcher, and spatialized subagent huddle coordination chatter.
- **Live artifacts, executive reports & approvals**: Live CRT context screens, KPI/chart/media work artifacts (with larger executive report dossiers when opened from the Boss's desk), verified human approval decisions, and safe Undoable termination.
- **FPS combat**: Full-body capsule hit detection for bat knockdown, saw, and 12-round pistol (`[R]` reload), with a safe KO Terminate/Spare confirmation modal that leaves live sessions untouched unless confirmed.
- **Performance**: 60 FPS at Retina 2× (`2880×1800`) using `InstancedMesh` workstation batching and 5-mesh instanced seated distant actor LOD.

# Changelog

## 0.6.0 — 2026-12-31

### Added

- Dedicated spaced standing slots in the Boss's Office (12 slots plus a 3-column overflow grid) so multiple agents delivering folders no longer stack on each other.
- Agent-to-agent crowd steering and pairwise collision separation across corridors and rooms while keeping seated agents pinned.

### Changed

- Faster load-in with a granular, byte-weighted progress bar across asset downloads, chunked world construction, live path-traced GI tile progress, and shader warmup.
- Split vendor bundles (`vendor-three`, `vendor-postfx`, `vendor-react`) and lazy-loaded UI modals; started asset loading in parallel with bridge startup.
- Skipped downloading and compiling the unused HDR environment map when path-traced lighting is active.

### Fixed

- Eliminated ~112 duplicate tone-mapped shader compilations during startup (`prewarm` and `drawEverythingOnce` now warm only the `HalfFloatType` offscreen targets actually used at runtime, dropping linked WebGL programs from 259 to 147 and removing all unused tone-mapped variants).
- Added missing `customProgramCacheKey` hooks on emergency lamp lenses, broken lamps, and smoke puffs, and stopped reallocating the emergency lens material on rebuilds.
- Skipped hidden full-scene `composer.render()` passes behind the loading screen while GI bakes, and reset `renderer.info` after warmup so first-frame draw stats are accurate.
- Hardened coffee-break routing guards so agents walking to the Boss's Office, sprinting back to their desks, or knocked out are not interrupted, and cleared stale Boss desk arrival timestamps before new deliveries.

## 0.5.2 — 2026-12-31

### Fixed

- Phones and tablets no longer get stuck on the loading screen after assets finish downloading. Mobile browsers now use the lighter lighting rig, skip heavy startup shader warmup and neural voice downloads, avoid unused multisampled render targets, and handle startup timeouts and lost WebGL contexts cleanly.

## 0.5.1 — 2026-12-31

### Fixed

- On a phone or tablet, dragging a finger now turns the view. One thumb can walk while the other looks around.

## 0.5.0 — 2026-12-30

### Added
- **Walls break**: the bat, the saw and the gun tear holes into every wall. Boards crack and splinter, studs show, and a section that nothing holds falls over. Walk, look and shoot through the holes, from room to room.
- **Ceilings break**: tiles fall one by one or in groups, and ducts, pipes and beams show above them.
- **Furniture breaks in stages**: desks, tables, chairs, sofas, cabinets, counters and machines dent, split and collapse. What stood on them falls.
- Door frames fall when their wall is gone. Pictures, boards and signs fall with the wall behind them. Lift doors take dents.
- Rubble stays on the floor. Blows and shots throw it around.
- Light, sound and sight follow the damage: lamps shine through a hole, and voices come through it.
- New sounds for breaking boards and falling walls.

### Changed
- Outer walls lose their finish and show concrete, but they stay shut.
- The damage lasts when the floor plan changes. A reload repairs the office.

### Fixed
- A swing of the bat near large furniture costs far less time.

## 0.4.0 — 2026-12-30

### Added
- **Jump on things**: tables, desks and other furniture hold the player.
- **Much more breaks**: laptops, terminals, boards, signs, phones, easels and wall fixtures. Bullets leave marks on walls, floors and furniture.
- **Conference room screens**: one new design for every state, readable from the chairs. Boards can send `decision` and a metric `trend`.
- **Laptops**: a new model with keys, ports, a hinge and a sharp screen.

### Changed
- People who fall use the Rapier physics library. Bodies keep their shape on the floor.
- Built-in spoken lines are plain speech. The voice reads numbers, units and file names as words, and joins short sentences.
- Voices have much less echo.
- The game starts with lighter effects and adds more only while the player stands still. The resolution never changes.

### Fixed
- Furniture stopped the player only for the first seconds of a game. It now always does.
- No wind noise in the rooms, and no repeated whoosh from the message tubes.
- No crackle when the player looks around. Sound positions no longer use HRTF, which clicked on every turn.
- The first run through the corridor no longer stutters: all rooms are prepared behind the loading screen.
- The first weapon in hand and the first shot no longer stop the picture for a quarter of a second.
- The quality control now sees late frames on displays faster than 60 Hz.
- The reception desk is solid from all sides.

## 0.3.0 — 2026-12-30

### Added
- **Traced lighting**: a path tracer in the browser computes the light of every lamp, with traced reflections, soft contact shadows, self-shading on people, and an eye that adapts to each room.
- **Power cut**: press `B`, or shoot three lamps, and the main breaker opens. Battery lamps light the way and go flat one after another. Only the lever at the far end of the corridor restores the power, and the outage log beside it keeps your times.
- **Breakable things**: mugs, glasses, carafes and small objects on tables and shelves shatter. Shot lamps burst and leave broken glass.
- **Voices and impacts**: people cry out when they are hit, each at their own pitch. The baseball bat has a wooden crack.
- New materials, furniture, weapons, props and room acoustics. People have new skin, hair, eyes, gaze and captured motion.
- A quality governor that removes effects when the machine is busy. It never lowers the resolution.

### Changed
- `B` only cuts the power. It no longer restores it.
- Door signs share one design. A dot shows the state, and a red plate means that someone needs you.
- The pneumatic tubes are one pipe network with glass bends and diverter boxes.

### Fixed
- A shot above a person's head no longer counts as a hit.
- Furniture, plants, carts and people now stop the player.
- Footsteps on carpet no longer sound like snow.
- Bodies no longer pass through chairs.
- Contact shadows are faster: the median frame is 0.3 to 2.4 ms shorter, depending on the room.
- The bat and the saw no longer reach people more than 2.6 m away.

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

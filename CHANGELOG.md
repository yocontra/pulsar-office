# Changelog

## Unreleased

- All six prop GLBs rebuilt at higher fidelity (Dasher D2 terminal with sculpted keycaps, diamond desk, swivel chair, reception desk, severance door, Lumon droplet), and four new GLBs added: `boss-desk.glb`, `weapon-bat.glb`, `weapon-saw.glb`, `weapon-gun.glb`. The Boss's Office desk, the weapons rack, and the first-person viewmodels now use them, with the procedural meshes kept as fallback. Rack weapons hang on brass stand-off posts.
- The four Rocketbox refiners now carry six baked looping clips (`SeatedTyping`, `SeatedIdle`, `SeatedAlertWave`, `WalkCarryFolder`, `SprintCarryFolder`, `StandAtBossDesk`) played through `THREE.AnimationMixer` with crossfades, speed-scaled locomotion, additive look-at, and jaw lip-sync. Skin weights are limited to four influences and materials are authored in Blender.
- New reproducible asset pipeline in `scripts/blender/` (`bun run assets`) with a QA gate (`qa_assets.py`) for sizes, node names, skin influences, joint smoothness, knee flexion, foot contact, and foot slip. It replaces `assets-src/blender/`.
- Agents walk to the Boss's Office at 1.4 m/s (was 1.95 m/s) to match the authored walk cycle. Desk chairs sit 0.10 m closer to the desks so hands reach the keyboard.

## 0.1.0 — 2026-12-29

Initial release of **pulsar-office**, a hyper-realistic *Severance*-inspired 3D office game plugin for Pulsar.

- Clinical white Lumon corridors, Reception Lobby with sapphire droplet sculpture & live Fleet Board, and one emerald-carpeted MDR wing per Pulsar project.
- Overhead backlit door signs that pulse crimson red with corridor bounce light whenever an agent needs approval or a reply.
- 6 custom Draco-compressed Blender prop GLBs (Dasher D2 CRT terminal with no Escape key, 4-pod diamond desk, swivel chair, reception desk, architectural door, Lumon droplet) and 4 rigged Microsoft Rocketbox (MIT) office workers with seated typing posture, alert hand-waving, look-at head IK, and RMS jaw lip-sync.
- Live GLSL CRT phosphor screens rendering each agent's raw streaming context.
- Overhead glass pneumatic tubes with brass ceiling hangers, glowing message capsules, and floating Lumon memo slips.
- HRTF spatial audio with wall occlusion, Dasher mechanical keystrokes, fluorescent hum, alert chimes, and near-instant voice loop (Cartesia / ElevenLabs / OpenAI / macOS `say` / browser fallback + Web Speech STT).
- Interactive manager controls: `WASD` walk, pointer lock or drag-look, `[V]` voice, `[F]` CRT inspector, `[E]` hire onto empty desk, `[X]` sever agent, `[C]` intercom, `[Tab]` floorplan fast-travel, and mobile touch controls.

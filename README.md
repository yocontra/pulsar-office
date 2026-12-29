# pulsar-office

A hyper-realistic, *Severance*-inspired 3D office game plugin for [Pulsar](https://github.com/yocontra/pulsar). Walk the severed floor, hear your agents typing in spatial audio with unique voices and looks, watch messages shoot overhead through glass pneumatic tubes, read live work artifacts and raw context straight off vintage Dasher D2 CRT screens, watch finished agents carry manila reports to the Boss's Office (and sprint back when given a new task), gather project teams in the Conference Room with live voice barge-in, see active subagents huddled on laptops, visit the Weapons Room, fire agents verbally, and open the real Pulsar Web UI from anywhere or the Manager's Computer.

## Preview

![Pulsar Office Walkthrough](docs/media/walkthrough.gif)

[Watch full 720p H.264 walkthrough (walkthrough.mp4)](docs/media/walkthrough.mp4)

| Reception Lobby | Alert Corridor |
| --- | --- |
| ![Reception Lobby](docs/media/01-lobby.jpg) | ![Alert Corridor](docs/media/02-corridor-alert.jpg) |

| MDR Project Wing | Live Perf Chart CRT |
| --- | --- |
| ![MDR Room](docs/media/03-mdr-room.jpg) | ![CRT Perf Chart](docs/media/04-crt-perf-chart.jpg) |

| Live Video CRT | Boss's Office (Folders & Manager PC) |
| --- | --- |
| ![CRT Video](docs/media/05-crt-video.jpg) | ![Boss Office](docs/media/06-boss-office.jpg) |

| Agent Sprinting Back With Folder | Work Artifacts Inspector |
| --- | --- |
| ![Agent Sprint](docs/media/07-agent-sprint.jpg) | ![Artifacts Inspector](docs/media/08-inspector-artifacts.jpg) |

| Weapons Room (Bat, Saw, Sidearm) | Manager's Embedded Pulsar Web UI |
| --- | --- |
| ![Weapons Room](docs/media/10-weapons-room.jpg) | ![Manager Web UI](docs/media/11-manager-webui.jpg) |

| Conference Room Meeting (Barge-In) | Subagent Laptop Huddle |
| --- | --- |
| ![Conference Room Meeting](docs/media/12-conference-room.jpg) | ![Subagent Laptop Huddle](docs/media/13-subagent-huddle.jpg) |

| Command Palette (`Cmd/Ctrl+K`) | Cutaway Floor Overview (`O`) |
| --- | --- |
| ![Command Palette](docs/media/14-command-palette.jpg) | ![Overview Cutaway](docs/media/15-overview-cutaway.jpg) |

![Interactive Floorplan Map](docs/media/09-floorplan.jpg)

## Features

- **AAA Blender 5.3.1 3D Assets**: 14 byte-deterministic Draco-compressed GLBs built from `scripts/blender/` (`bun run assets`) — Dasher D2 CRT terminal, diamond MDR desk, mid-century swivel chair, fluted marble reception desk, satin-aluminum severance door, transmissive sapphire droplet, executive walnut Boss's desk with brass banker's lamp, Walnut Bat, Severance Saw, Lumon Sidearm, and 4 rigged Rocketbox workers (`3.45 MB` total).
- **Smooth Baked Character Animation & Uniqueness**: Six looping NLA animation clips baked into every refiner (`SeatedTyping`, `SeatedIdle`, `SeatedAlertWave`, `WalkCarryFolder`, `SprintCarryFolder`, `StandAtBossDesk`) driven by `THREE.AnimationMixer`, plus additive look-at head IK and jaw-bone lip-sync. Every agent receives a unique cloned *Severance* suit palette, subtle stature variation, color-coded Lumon lanyard, and non-colliding voice profile with deterministic rate/pitch.
- **Conference Room Meetings & Live Voice Barge-In (`[M]`)**: Call any project wing into the North Conference Room around the walnut boardroom table with live whiteboard transcripts and glowing speakerphone puck. Agents discuss back and forth; start speaking anytime (continuous mic VAD + SpeechRecognition) to cut off TTS immediately and interrupt the room.
- **Subagent Laptop Huddles**: Agents with active subagents gather around the Conference Room table with their subagent NPCs seated at open glowing Lumon laptops running `SeatedTyping` animations, summarized on the boardroom whiteboard.
- **Operator Utility Suite**:
  - `Cmd/Ctrl+K` **Quick-Jump Command Palette** for agents, wings, meetings, Boss Inbox, and global `/p/web/` access
  - **`[G]` Next Blocker** + inline **Approve / Deny** buttons wired to real `/api/v1/approvals/:id/decide` (plus `[Y]`/`[N]` inside CRT inspector)
  - **`[O]` Cutaway Overview** isometric roof-off camera toggle
  - **Tactical Floorplan (`Tab`)** with clickable individual agent dots, hover tooltips, live handoff lines, and wing `CALL MEETING` triggers
  - **Broadcast Intercom & Tube Comms Log (`[C]`)** for single/wing/fleet broadcasts and scrollable history of pneumatic memos + persistent amber handoff beams
  - **Persistent Boss Inbox** (`ctx.storage` `boss-folders.json`), per-agent scoped artifacts (`artifacts.<agentId>.json` + `&v=` cache-busting), undoable 5s sever toast, and negation-safe verbal firing guard
- **Live Work Artifacts on Every CRT**: Every Dasher D2 terminal displays summaries, KPI metrics, live phosphor perf charts, looping H.264 videos, screenshot/asset previews, git branch tags, stale-idle cues, and raw streaming context (`<cwd>/.pulsar-office/artifacts.<agentId>.json`, `artifacts.json`, RPC `plugin.office.report_artifact`, `POST /api/plugins/office/artifacts`, and confined workspace media streaming with HTTP `Range`).
- **Weapons Room & Manager's Computer**: West armory with pickable Blender-modeled **Walnut Bat**, **Severance Saw**, and **Lumon Sidearm** (`[E]` pick up, `[1/2/3]` switch, `[Q]` holster, `Click`/`[X]` sever with stylized spark/paper FX). East Boss's Office houses the executive terminal (`[F]`) embedding `/p/web/` safely even when `office` is mounted at `/`.
- **Spatial Audio & In-Browser Neural TTS (Kokoro-82M)**: Zero-config natural neural speech powered by **Kokoro-82M (`kokoro-js`, Apache-2.0)** running inside a dedicated Web Worker on **WebGPU** (with automatic **WASM `q8`** fallback) and **28 distinct studio US/UK voices** cached in the browser — zero robotic OS voices, zero external API keys needed! Raw PCM feeds straight into HRTF 3D panning with wall occlusion and jaw-bone lip-sync. Optional cloud TTS (`Cartesia` / `ElevenLabs` / `OpenAI`) and server STT (`/api/plugins/office/stt` via `MediaRecorder`) activate automatically when API keys are set.

## Live Mode vs Demo Mode

- **Live Pulsar Mode (default)**: Connects directly to the running Pulsar daemon (`/api/plugins/office/state`, SSE events, real agent transcripts, real workspace artifacts, real approvals, real `spawn`/`stop`/`talk`, live meetings, and embedded `/p/web/`).
- **Offline Preview (`?demo=1`)**: Used strictly for standalone previewing and generating public GitHub screenshots/videos without exposing private local repositories.

## Install & Run

```bash
pulsar plugin install pulsar-office
pulsar office
```

Or mount it as Pulsar's default `/` UI:

```bash
pulsar plugin ui office
```

For local standalone demo exploration without a live daemon:

```bash
bun install
bun run build
bun run preview
# Open http://localhost:4178/?demo=1
```

## Development

```bash
bun run typecheck
bun test
bun run build
bun run verify:visuals
```

### 3D assets

Every GLB in `web/public/models/` is built by the Python scripts in `scripts/blender/` (Blender 5.3, headless):

```bash
bun run assets                          # props + characters + QA report
scripts/blender/build_all.sh props      # the ten prop GLBs (scripts/blender/props/*.py)
scripts/blender/build_all.sh characters # refiner-0..3 and web/src/engine/characterClips.generated.ts
scripts/blender/build_all.sh qa         # sizes, node names, skin influences, clip smoothness, foot slip
```

World dimensions shared by props, character clips, and the engine live in `scripts/blender/lib/specs.py`. The QA step exits non-zero when a model breaks a budget or a clip has a hitch, a knee lock, or foot slip.

## Publishing from CI

Pushing a version tag matching `package.json` (`vX.Y.Z`) runs [.github/workflows/publish.yml](./.github/workflows/publish.yml):

1. Validates tag matches `package.json` version and checks npm idempotency.
2. Runs `typecheck`, `bun test`, `bun run build`, and `npm pack --dry-run`.
3. Publishes to npm via **OIDC Trusted Publishing** (or `NPM_TOKEN` secret fallback if configured) with Sigstore provenance.
4. Creates the GitHub Release from `CHANGELOG.md`.

## Licenses

MIT — see [LICENSE](./LICENSE) and [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md).

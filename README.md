# pulsar-office

A hyper-realistic, *Severance*-inspired 3D office game plugin for [Pulsar](https://github.com/yocontra/pulsar). Walk the severed floor, hear your agents typing in spatial audio, watch messages shoot overhead through glass pneumatic tubes, read live work artifacts and raw context straight off vintage Dasher D2 CRT screens, watch finished agents carry manila reports to the Boss's Office (and sprint back when given a new task), visit the Weapons Room, fire agents verbally, and open the real Pulsar Web UI right from the Manager's Computer.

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

![Interactive Floorplan Map](docs/media/09-floorplan.jpg)

## Features

- **Severed Floor Architecture**: Clinical modular white corridors, emerald low-pile MDR turf carpet, coffered fluorescent light grids, framed corporate oil paintings, reception desk with sapphire droplet sculpture, and a live wall-mounted Fleet Board.
- **One Room Per Project**: Every Pulsar project gets its own Macrodata Refinement wing. Backlit overhead door signs glow clinical teal-white when calm and **pulse red** with corridor warning bounce light whenever an agent needs you.
- **Live Work Artifacts on Every CRT**: Every Dasher D2 terminal renders real agent summaries, KPI metric chips, live phosphor line/bar perf charts, looping H.264 gameplay videos, screenshot/asset previews, and raw streaming context. Live Pulsar mode pulls real data from:
  - `<cwd>/.pulsar-office/artifacts.json`
  - `plugin.office.report_artifact` RPC / `POST /api/plugins/office/artifacts`
  - Auto-scanned recent workspace images/videos/GLBs streamed via `GET /api/plugins/office/media` (strict `realpath` confinement + HTTP `Range` video support)
  - Real observed metrics extracted automatically from live agent transcripts
- **Boss's Office & Physical Work-Folder Delivery**: When an agent finishes (`busy -> idle`), they stand up, carry a 3D manila folder labeled with their summary to the Boss's walnut desk, and set it down. When given another task (`idle -> busy`), they grab their folder and sprint back at `4.6 m/s`.
- **Manager's Computer (Embedded Pulsar Web UI)**: Walk into the Boss's Office and press `[F]` on the executive terminal to open the real Pulsar Web UI (`/p/web/`) inside the game — safe even when `office` is mounted as the root `/` UI.
- **Weapons Room & Verbal Firing**: Off the West side of the Reception Lobby sits the **Weapons Room** with a pickable **Walnut Bat**, **Severance Saw**, and **Lumon Sidearm** rendered in first-person viewmodel (`[E]` pick up, `[1/2/3]` switch, `[Q]` holster, `Click` / `[X]` sever agent with stylized spark/paper burst and spatial chime). You can also fire an agent verbally via voice STT or text chat (for example, `"You're fired"` or `"Pack your desk"`).
- **Hyper-Realistic Rigged Agents**: Seated Microsoft Rocketbox (MIT) office workers with six baked animation clips (`SeatedTyping`, `SeatedIdle`, `SeatedAlertWave`, `WalkCarryFolder`, `SprintCarryFolder`, `StandAtBossDesk`) crossfaded by a `THREE.AnimationMixer`, plus additive look-at head IK and real-time jaw-bone lip-sync driven by Web Audio RMS.
- **Pneumatic Inter-Agent Messaging**: Messages between agents fire as glowing brass capsules through overhead glass pneumatic tubes with floating Lumon memo slips.
- **Spatial Audio & Near-Instant Voice**: HRTF 3D panning with wall occlusion, synthesized Dasher mechanical keystrokes, fluorescent ballast hum, and sentence-pipelined TTS (`Cartesia` / `ElevenLabs` / `OpenAI` / zero-setup macOS `say` / browser fallback) + streaming Web Speech STT.

## Live Mode vs Demo Mode

- **Live Pulsar Mode (default)**: Connects directly to the running Pulsar daemon (`/api/plugins/office/state`, SSE events, real agent transcripts, real workspace artifacts, real `spawn`/`stop`/`talk`, and live embedded `/p/web/`).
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

## Publishing Artifacts from an Agent

Agents can publish live charts, KPIs, videos, and screenshots either by writing `<cwd>/.pulsar-office/artifacts.json` or calling Pulsar RPC `plugin.office.report_artifact`:

```json
{
  "summary": "Reduced frame time p99 from 2.1ms to 0.93ms",
  "category": "perf",
  "metrics": [{ "label": "p99", "value": "0.93ms", "delta": "-56%", "status": "good" }],
  "charts": [
    {
      "id": "frametime",
      "title": "Frame Time",
      "unit": "ms",
      "kind": "line",
      "target": 1.2,
      "series": [{ "label": "p99", "points": [{ "x": "t0", "y": 2.1 }, { "x": "t1", "y": 0.93 }] }]
    }
  ],
  "media": [{ "title": "Build capture", "kind": "video", "url": "./docs/media/walkthrough.mp4" }]
}
```

## Voice Configuration

Zero config is required on macOS (uses built-in `/usr/bin/say` WAV synthesis locally). For cloud ultra-low-latency voices or Whisper STT, set any of:

- `CARTESIA_API_KEY`
- `ELEVENLABS_API_KEY`
- `OPENAI_API_KEY`
- `GROQ_API_KEY` / `DEEPGRAM_API_KEY` (STT)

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

World dimensions that the props, the character clips, and the engine share are in `scripts/blender/lib/specs.py`. The QA step exits non-zero when a model breaks a budget or a clip has a hitch, a knee lock, or foot slip.

## Publishing from CI

Pushing a version tag matching `package.json` (`vX.Y.Z`) runs [.github/workflows/publish.yml](./.github/workflows/publish.yml):

1. Validates tag matches `package.json` version and checks npm idempotency.
2. Runs `typecheck`, `bun test`, `bun run build`, and `npm pack --dry-run`.
3. Publishes to npm via **OIDC Trusted Publishing** (or `NPM_TOKEN` secret fallback if configured) with Sigstore provenance.
4. Creates the GitHub Release from `CHANGELOG.md`.

Re-run any existing tag manually with:

```bash
gh workflow run publish.yml -f tag=v0.1.0
```

## Licenses

MIT — see [LICENSE](./LICENSE) and [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md).

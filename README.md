# pulsar-office

A hyper-realistic, *Severance*-inspired 3D office game plugin for [Pulsar](https://github.com/yocontra/pulsar). Walk the severed floor, hear your agents typing in spatial audio, watch messages shoot overhead through glass pneumatic tubes, read raw context straight off vintage Dasher D2 CRT screens, and manage your fleet with near-instant voice chat.

## Features

- **Severed Floor Architecture**: Clinical modular white corridors, emerald low-pile MDR turf carpet, coffered fluorescent light grids, framed corporate oil paintings, reception desk with sapphire droplet sculpture, and a live wall-mounted Fleet Board.
- **One Room Per Project**: Every Pulsar project gets its own Macrodata Refinement wing. Backlit overhead door signs glow clinical teal-white when calm and **pulse red** with corridor warning bounce light whenever an agent needs you.
- **Hyper-Realistic Rigged Agents**: Seated Microsoft Rocketbox (MIT) office workers with procedural typing cadence, chair swivel, alert hand-waving, look-at head IK, and real-time jaw-bone lip-sync driven by Web Audio RMS.
- **Live CRT Contexts**: Every Dasher D2 terminal renders its agent's real streaming transcript, tool calls, diffs, and approval status through a custom CRT phosphor scanline shader.
- **Pneumatic Inter-Agent Messaging**: Messages between agents fire as glowing brass capsules through overhead glass pneumatic tubes with floating Lumon memo slips.
- **Spatial Audio & Near-Instant Voice**: HRTF 3D panning with wall occlusion, synthesized Dasher mechanical keystrokes, fluorescent ballast hum, and sentence-pipelined TTS (`Cartesia` / `ElevenLabs` / `OpenAI` / zero-setup macOS `say` / browser fallback) + streaming Web Speech STT.
- **Full Manager Controls**: Walk with `WASD`, look with pointer lock or mouse drag, press `V` to talk, `F` to lean in and inspect a CRT (with Approve/Deny buttons), `E` on an empty desk to hire a new agent, `X` to sever an agent, `C` for the intercom, and `Tab` for the interactive floorplan map.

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

## Licenses

MIT — see [LICENSE](./LICENSE) and [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md).

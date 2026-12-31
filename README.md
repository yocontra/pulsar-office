# pulsar-office

A hyper-realistic 3D office game plugin for [Pulsar](https://github.com/yocontra/pulsar). Walk the operations floor, hear your agents typing in spatial audio with unique voices and looks, watch messages shoot overhead through glass pneumatic tubes, inspect live charts and raw context straight off vintage terminals, call team meetings with voice barge-in, and manage your whole agent fleet like real coworkers.

[![Reception Lobby](https://raw.githubusercontent.com/yocontra/pulsar-office/main/docs/media/01-lobby.jpg)](https://github.com/yocontra/pulsar-office/raw/main/docs/media/pulsar-office-x.mp4)

**[Watch the 35s X Launch Video (`pulsar-office-x.mp4`)](https://github.com/yocontra/pulsar-office/raw/main/docs/media/pulsar-office-x.mp4)** · **[Full Launch Trailer (`pulsar-office-trailer.mp4`)](https://github.com/yocontra/pulsar-office/raw/main/docs/media/pulsar-office-trailer.mp4)**

## Quick Setup

Three commands to get into the 3D office with your live agents:

1. **Install Pulsar** (if you don't have it yet) and start your agents:
   ```bash
   npm install -g pulsar
   ```
2. **Install the `pulsar-office` plugin**:
   ```bash
   pulsar plugin install pulsar-office
   ```
3. **Open the office**:
   ```bash
   pulsar office
   ```

> **Optional — make the 3D office your default `/` dashboard:**
> ```bash
> pulsar plugin ui office
> ```
> Switch back to the standard web UI anytime with `pulsar plugin ui web`.

### Try it offline (demo mode)

Want to explore the office before connecting live agents? Clone and run with `?demo=1`:

```bash
git clone https://github.com/yocontra/pulsar-office.git
cd pulsar-office
bun install
bun run build
bun run preview
# Open http://localhost:4178/?demo=1
```

## Screenshots

| Reception Lobby & Live Fleet Board | Hallway Status Blade Signs |
| --- | --- |
| ![Reception Lobby](https://raw.githubusercontent.com/yocontra/pulsar-office/main/docs/media/01-lobby.jpg) | ![Hallway Status Blade Signs](https://raw.githubusercontent.com/yocontra/pulsar-office/main/docs/media/02-hallway-status.jpg) |

| Work Artifacts & Performance Charts | Boss's Office & Executive Manager Console |
| --- | --- |
| ![Work Artifacts](https://raw.githubusercontent.com/yocontra/pulsar-office/main/docs/media/03-work-artifacts.jpg) | ![Boss Office](https://raw.githubusercontent.com/yocontra/pulsar-office/main/docs/media/04-boss-office.jpg) |

| Boardroom | Subagent Laptop Huddle (Side Room) |
| --- | --- |
| ![Boardroom Meeting](https://raw.githubusercontent.com/yocontra/pulsar-office/main/docs/media/05-boardroom-meeting.jpg) | ![Subagent Laptop Huddle](https://raw.githubusercontent.com/yocontra/pulsar-office/main/docs/media/06-subagent-huddle.jpg) |

| Weapons Room (Bat, Saw, Sidearm) | Cutaway Floor Overview (`[O]`) |
| --- | --- |
| ![Weapons Room](https://raw.githubusercontent.com/yocontra/pulsar-office/main/docs/media/07-weapons-room.jpg) | ![Floor Overview](https://raw.githubusercontent.com/yocontra/pulsar-office/main/docs/media/08-floor-overview.jpg) |

| Power Cut (`B`) |
| --- |
| ![Power Cut](https://raw.githubusercontent.com/yocontra/pulsar-office/main/docs/media/09-power-cut.jpg) |

## Controls

| Key / Input | Action |
| --- | --- |
| `WASD` / Arrow keys | Walk around the floor (`Shift` sprint, `Space` jump) |
| Click canvas / drag | Look around (pointer lock or drag-look) |
| `V` | Toggle mic to talk directly to whoever you're looking at |
| `F` / `E` | Inspect CRT / report dossier, sit in Boss's chair, hire at empty desk, or pick up weapons |
| `M` | Call a wing meeting in **Boardroom A** (barge-in voice active) |
| `L` | Call a cross-project **Project Leads Sync** |
| `G` | Jump straight to the next blocked agent |
| `O` | Toggle cutaway roof-off floor overview |
| `B` | Cut the power. Only the lever at the far end of the corridor (`E`) brings it back, and the batteries run flat |
| `H` / `?` | Tap to show the toolbar and all controls, hold to look at them |
| `Esc` | Free the pointer and show the toolbar |
| `U` | Hide or show the whole interface |
| `Tab` | Open interactive floorplan map |
| `Cmd/Ctrl + K` | Quick-Jump command palette (agents, wings, meetings, Boss Inbox) |
| `C` | Broadcast intercom & pneumatic tube comms log |
| `1` / `2` / `3` / `Q` | Switch or holster Weapons Room gear (`Click` attack, `R` reload pistol) |

## Highlights

- **Real light**: A path tracer runs in the browser and bakes the light of every lamp while you play. Shoot a lamp and that part of the room goes dark. Cut the power and the building falls back to red battery lamps that go flat one by one.
- **A solid, breakable world**: You can take the whole office apart. Walls crack, tear open and fall, ceiling tiles come down, and desks, tables, chairs and cabinets split and collapse. Mugs, glasses and the small things on tables and shelves shatter. Lamps burst and drop their glass. Only the concrete shell stays up. Bullets must hit the body, and furniture, plants and people stop you.
- **Full native resolution**: The picture never renders below your display. When the machine is busy, effects step down and the resolution does not.
- **Dynamic 1..100+ agent floor**: Each project gets its own wing that automatically scales into a balanced 2D cluster grid as agents join, with curated landscape showcase art on the walls and original oil paintings in common spaces.
- **Hallway status blade signs**: Double-sided signs let you scan the whole corridor at a glance: a **red plate** (someone needs you), a **green dot** (working), a **white dot** (idle), a **dark dot** (vacant).
- **Dedicated Boardroom + side huddle rooms**: **Conference Room A** stays reserved exclusively for your meetings (`[M]` wing meeting, `[L]` project leads sync), while every agent leading active subagents gets its own side room (`B`, `C`, ...) with subagent NPCs typing on laptops and spatial coordination audio.
- **Boss's Office & executive reports**: Agents hand-deliver finished manila folders to your walnut desk. Open a folder for an enlarged report dossier, or sit in the executive leather chair (`[F]` / `[E]`) to open the embedded Manager Web Console.
- **Spatial audio & in-browser neural TTS**: Zero-config natural speech via **Kokoro-82M** (WebGPU / WASM fallback) with 3D panning, wall occlusion, mechanical keystrokes, listening animations, and jaw lip-sync. No external API keys required (optional Cartesia / ElevenLabs / OpenAI keys supported).
- **Approvals & safe FPS combat**: Click Approve / Deny inline on blocker cards using Pulsar's verified human approval flow. Grab a bat, saw, or 12-round pistol in the Weapons Room — unloading enough hits triggers a safe **Terminate / Spare** modal that never touches live agent state unless you confirm.
- **60 FPS at Retina 2×**: Instanced workstation batching and 5-mesh instanced seated distant actor LOD keep the floor smooth at native resolution.

## Live Work Artifacts

Agents can publish live KPIs, charts, screenshots, and videos straight to their CRT terminals and Boss's desk reports via:

- `<cwd>/.pulsar-office/artifacts.<agentId>.json` (or shared `artifacts.json`)
- Pulsar RPC `plugin.office.report_artifact`
- HTTP `POST /api/plugins/office/artifacts`

Curate custom project wing wall art with `<cwd>/.pulsar-office/gallery.json`.

## Development

The capture and check scripts need Playwright: install it, or set `PLAYWRIGHT_PATH` to an existing copy of `@playwright/test`.

```bash
bun run typecheck
bun test
bun run build
bun run verify:visuals
```

### Rebuilding 3D assets

All GLB models in `web/public/models/` are generated from headless Blender 5.3 scripts in `scripts/blender/`:

```bash
bun run assets                          # props + characters + QA checks
scripts/blender/build_all.sh props      # prop GLBs
scripts/blender/build_all.sh characters # rigged Rocketbox avatars + animation clips
scripts/blender/build_all.sh qa         # size, node, skin, and foot-slip budgets
```

## Publishing

Pushing a version tag matching `package.json` (`vX.Y.Z`) runs [.github/workflows/publish.yml](./.github/workflows/publish.yml), which validates the tag, runs `typecheck` / `bun test` / `build` / `npm pack --dry-run`, publishes to npm via **OIDC Trusted Publishing** with Sigstore provenance, and creates the GitHub Release from `CHANGELOG.md`.

## Licenses

MIT — see [LICENSE](./LICENSE) and [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md).

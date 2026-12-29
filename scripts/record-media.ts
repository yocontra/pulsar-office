import { mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("/Users/contra/Projects/pulsar/node_modules/@playwright/test");

const ROOT = join(import.meta.dir, "..");
const MEDIA_DIR = join(ROOT, "docs/media");
const FRAMES_DIR = join(ROOT, "tmp-frames");

await rm(FRAMES_DIR, { recursive: true, force: true });
await mkdir(MEDIA_DIR, { recursive: true });
await mkdir(FRAMES_DIR, { recursive: true });

const port = 4291;
const server = Bun.spawn(
	["bunx", "vite", "preview", "--config", "web/vite.config.ts", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
	{ cwd: ROOT, stdout: "pipe", stderr: "pipe" },
);

async function waitForServer(url: string, timeoutMs = 15_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			const res = await fetch(url);
			if (res.ok) return;
		} catch {}
		await Bun.sleep(200);
	}
	throw new Error(`Timed out waiting for preview server at ${url}`);
}

const waitFrames = async (page: any, count = 2) => {
	await page.evaluate(
		(n: number) =>
			new Promise<void>((resolve) => {
				let i = 0;
				const step = () => {
					if (++i >= n) resolve();
					else requestAnimationFrame(step);
				};
				requestAnimationFrame(step);
			}),
		count,
	);
};

interface Keyframe {
	t: number;
	pos: [number, number, number];
	look: [number, number, number];
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (t: number) => t * t * (3 - 2 * t);
function samplePath(keys: Keyframe[], u: number) {
	if (u <= keys[0]!.t) return { pos: keys[0]!.pos, look: keys[0]!.look };
	for (let i = 0; i < keys.length - 1; i++) {
		const a = keys[i]!;
		const b = keys[i + 1]!;
		if (u <= b.t) {
			const local = smoothstep((u - a.t) / (b.t - a.t));
			return {
				pos: [lerp(a.pos[0], b.pos[0], local), lerp(a.pos[1], b.pos[1], local), lerp(a.pos[2], b.pos[2], local)] as [number, number, number],
				look: [lerp(a.look[0], b.look[0], local), lerp(a.look[1], b.look[1], local), lerp(a.look[2], b.look[2], local)] as [number, number, number],
			};
		}
	}
	const last = keys[keys.length - 1]!;
	return { pos: last.pos, look: last.look };
}

try {
	const url = `http://127.0.0.1:${port}/?demo=1&notts=1`;
	await waitForServer(url);
	console.log("Preview server ready");

	const gpuArgs =
		process.platform === "darwin"
			? ["--use-gl=angle", "--use-angle=metal", "--ignore-gpu-blocklist", "--no-sandbox", "--mute-audio"]
			: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--no-sandbox", "--mute-audio"];

	const browser = await chromium.launch({ headless: true, args: gpuArgs });
	const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
	const page = await context.newPage();

	await page.goto(url, { waitUntil: "domcontentloaded" });
	await page.waitForFunction(() => Boolean((window as any).__PULSAR_OFFICE_DEBUG__?.getLayout()), { timeout: 30_000 });
	await page.waitForSelector(".office-loading", { state: "detached", timeout: 30_000 }).catch(() => {});
	await waitFrames(page, 10);

	const layout = await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.getLayout());
	const rooms = layout.rooms as any[];
	const pulsarRoom = rooms.find((r) => r.id === "pulsar") ?? rooms[0];
	const macroRoom = rooms.find((r) => r.id === "core-engine" || r.id === "macrodata") ?? rooms[0];
	const irvingDesk = pulsarRoom.desks.find((d: any) => d.agentId === "demo-irving") ?? pulsarRoom.desks.find((d: any) => d.agentId);
	const dylanDesk = macroRoom.desks.find((d: any) => d.agentId === "demo-dylan") ?? macroRoom.desks.find((d: any) => d.agentId);
	const alertRoom = rooms.find((r) => r.hasAlert) ?? rooms[0];
	const boss = layout.bossOffice;
	const weapons = layout.weaponsRoom;

	const overShoulder = (desk: any) => {
		const yaw = desk.facingYaw;
		return {
			pos: [
				desk.seatPos.x + Math.cos(yaw) * 0.56 - Math.sin(yaw) * 0.72,
				1.32,
				desk.seatPos.z - Math.sin(yaw) * 0.56 - Math.cos(yaw) * 0.72,
			] as [number, number, number],
			look: [desk.terminalPos.x, 0.96, desk.terminalPos.z] as [number, number, number],
		};
	};

	const shots: Array<[string, () => Promise<void>]> = [
		[
			"01-lobby.jpg",
			async () => {
				await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.setCamera([1.2, 1.72, 4.2], [0.0, 1.45, -4.5]));
			},
		],
		[
			"02-corridor-alert.jpg",
			async () => {
				const dz = alertRoom.door.pos.z;
				const dx = alertRoom.side === "west" ? 0.95 : -0.95;
				await page.evaluate(
					([cx, cz, tx, tz]: number[]) => (window as any).__PULSAR_OFFICE_DEBUG__.setCamera([cx, 1.68, cz], [tx, 2.25, tz]),
					[dx, dz + 5.2, alertRoom.door.pos.x, dz],
				);
			},
		],
		[
			"03-mdr-room.jpg",
			async () => {
				await page.evaluate(
					([vx, vz, lx, lz]: number[]) => {
						(window as any).__PULSAR_OFFICE_DEBUG__.setCamera([vx, 1.95, vz], [lx, 1.0, lz]);
						(window as any).__PULSAR_OFFICE_DEBUG__.triggerMessage();
					},
					[pulsarRoom.vantagePos.x, pulsarRoom.vantagePos.z, pulsarRoom.vantageLookAt.x, pulsarRoom.vantageLookAt.z],
				);
			},
		],
		[
			"04-crt-perf-chart.jpg",
			async () => {
				const os = overShoulder(irvingDesk);
				await page.evaluate(
					([px, py, pz, lx, ly, lz]: number[]) => (window as any).__PULSAR_OFFICE_DEBUG__.setCamera([px, py, pz], [lx, ly, lz]),
					[...os.pos, ...os.look],
				);
			},
		],
		[
			"05-crt-video.jpg",
			async () => {
				const os = overShoulder(dylanDesk);
				await page.evaluate(
					([px, py, pz, lx, ly, lz]: number[]) => (window as any).__PULSAR_OFFICE_DEBUG__.setCamera([px, py, pz], [lx, ly, lz]),
					[...os.pos, ...os.look],
				);
			},
		],
		[
			"06-boss-office.jpg",
			async () => {
				await page.evaluate(
					([vx, vz, lx, lz]: number[]) => (window as any).__PULSAR_OFFICE_DEBUG__.setCamera([vx, 1.72, vz], [lx, 0.92, lz]),
					[boss.vantagePos.x, boss.vantagePos.z, boss.deskPos.x, boss.deskPos.z],
				);
			},
		],
		[
			"13-subagent-huddle.jpg",
			async () => {
				await page.evaluate(() => {
					(window as any).__PULSAR_OFFICE_DEBUG__.equipWeapon(null);
					(window as any).__PULSAR_OFFICE_DEBUG__.teleportConference();
				});
			},
		],
		[
			"07-agent-sprint.jpg",
			async () => {
				await page.evaluate(() => {
					(window as any).__PULSAR_OFFICE_DEBUG__.triggerSprintBack("demo-mark", 0.56);
				});
				await waitFrames(page, 2);
				await page.evaluate(() => {
					const pos = (window as any).__PULSAR_OFFICE_DEBUG__
						.getAgentPositions()
						.find((p: any) => p.agentId === "demo-mark");
					if (pos) {
						const camZ = Math.min(-5.2, pos.z + 2.8);
						(window as any).__PULSAR_OFFICE_DEBUG__.setCamera(
							[pos.x + 0.55, 1.56, camZ],
							[pos.x, 1.05, pos.z],
						);
					}
				});
			},
		],
		[
			"08-inspector-artifacts.jpg",
			async () => {
				await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.openInspector("demo-irving"));
			},
		],
		[
			"09-floorplan.jpg",
			async () => {
				await page.evaluate(() => {
					(window as any).__PULSAR_OFFICE_DEBUG__.openInspector(null);
					(window as any).__PULSAR_OFFICE_DEBUG__.openMap(true);
				});
			},
		],
		[
			"10-weapons-room.jpg",
			async () => {
				await page.evaluate(
					([vx, vz, lx, lz]: number[]) => {
						(window as any).__PULSAR_OFFICE_DEBUG__.openMap(false);
						(window as any).__PULSAR_OFFICE_DEBUG__.equipWeapon("gun");
						(window as any).__PULSAR_OFFICE_DEBUG__.setCamera([vx, 1.58, vz], [lx, 1.24, lz]);
					},
					[weapons.vantagePos.x + 0.25, weapons.vantagePos.z - 0.5, weapons.vantageLookAt.x, weapons.vantageLookAt.z],
				);
			},
		],
		[
			"11-manager-webui.jpg",
			async () => {
				await page.evaluate(
					([vx, vz, lx, lz]: number[]) => {
						(window as any).__PULSAR_OFFICE_DEBUG__.equipWeapon(null);
						(window as any).__PULSAR_OFFICE_DEBUG__.setCamera([vx, 1.72, vz], [lx, 0.92, lz]);
						(window as any).__PULSAR_OFFICE_DEBUG__.openManagerWebUi(true);
					},
					[boss.vantagePos.x, boss.vantagePos.z, boss.deskPos.x, boss.deskPos.z],
				);
			},
		],
		[
			"12-conference-room.jpg",
			async () => {
				await page.evaluate(() => {
					(window as any).__PULSAR_OFFICE_DEBUG__.equipWeapon(null);
					(window as any).__PULSAR_OFFICE_DEBUG__.openManagerWebUi(false);
					(window as any).__PULSAR_OFFICE_DEBUG__.teleportConference();
					(window as any).__PULSAR_OFFICE_DEBUG__.startMeeting("pulsar");
				});
				await Bun.sleep(900);
			},
		],
		[
			"14-command-palette.jpg",
			async () => {
				await page.evaluate(() => {
					(window as any).__PULSAR_OFFICE_DEBUG__.openQuickJump(true);
				});
			},
		],
		[
			"15-overview-cutaway.jpg",
			async () => {
				await page.evaluate(() => {
					(window as any).__PULSAR_OFFICE_DEBUG__.openQuickJump(false);
					(window as any).__PULSAR_OFFICE_DEBUG__.toggleOverview(true);
				});
			},
		],
	];

	for (const [name, fn] of shots) {
		await fn();
		await waitFrames(page, name === "05-crt-video.jpg" ? 16 : 6);
		await page.screenshot({ path: join(MEDIA_DIR, name), type: "jpeg", quality: 88 });
		console.log("Saved screenshot:", name);
	}
	await page.evaluate(() => {
		(window as any).__PULSAR_OFFICE_DEBUG__.toggleOverview(false);
		(window as any).__PULSAR_OFFICE_DEBUG__.openQuickJump(false);
		(window as any).__PULSAR_OFFICE_DEBUG__.openMap(false);
		(window as any).__PULSAR_OFFICE_DEBUG__.openManagerWebUi(false);
		(window as any).__PULSAR_OFFICE_DEBUG__.equipWeapon(null);
	});

	// Record smooth cinematic walkthrough showcasing Boss's Office, sprint-back, perf CRT, & alert corridor!
	const dz = alertRoom.door.pos.z;
	const irv = overShoulder(irvingDesk);
	const roomV: [number, number, number] = [pulsarRoom.vantagePos.x, 1.9, pulsarRoom.vantagePos.z];
	const roomL: [number, number, number] = [pulsarRoom.vantageLookAt.x, 1.05, pulsarRoom.vantageLookAt.z];

	const segments: Array<{ frames: number; keys: Keyframe[]; onStart?: () => Promise<void> }> = [
		{
			frames: 60,
			keys: [
				{ t: 0, pos: [1.4, 1.72, 4.0], look: [-0.8, 1.4, -3.5] },
				{ t: 0.45, pos: [-4.2, 1.66, 0.8], look: [weapons.minX + 0.7, 1.2, 0] },
				{ t: 1.0, pos: [weapons.vantagePos.x, 1.62, weapons.vantagePos.z - 0.6], look: [weapons.minX + 0.7, 1.2, 0] },
			],
		},
		{
			frames: 60,
			keys: [
				{ t: 0, pos: [2.0, 1.75, 4.0], look: [1.5, 1.35, -2.5] },
				{ t: 0.55, pos: [4.2, 1.68, 1.2], look: [boss.deskPos.x, 1.05, 0] },
				{ t: 1.0, pos: [boss.vantagePos.x, 1.70, boss.vantagePos.z], look: [boss.deskPos.x, 0.92, 0] },
			],
		},
		{
			frames: 68,
			onStart: async () => {
				await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.triggerSprintBack("demo-mark", 0.35));
			},
			keys: [
				{ t: 0, pos: [0.35, 1.68, -4.6], look: [0, 1.35, -16] },
				{ t: 0.55, pos: [-0.25, 1.70, dz + 5.2], look: [alertRoom.door.pos.x, 2.0, dz] },
				{ t: 1.0, pos: [0.1, 1.68, dz + 1.5], look: [alertRoom.door.pos.x, 1.9, dz - 0.5] },
			],
		},
		{
			frames: 96,
			onStart: async () => {
				await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.triggerMessage());
			},
			keys: [
				{ t: 0, pos: roomV, look: roomL },
				{ t: 0.5, pos: [(roomV[0] + irv.pos[0]) * 0.5, 1.6, (roomV[2] + irv.pos[2]) * 0.5], look: irv.look },
				{ t: 1.0, pos: irv.pos, look: irv.look },
			],
		},
	];

	let frameIdx = 0;
	for (const seg of segments) {
		if (seg.onStart) await seg.onStart();
		for (let f = 0; f < seg.frames; f++) {
			const u = seg.frames > 1 ? f / (seg.frames - 1) : 1;
			const pose = samplePath(seg.keys, u);
			await page.evaluate(
				([px, py, pz, lx, ly, lz]: number[]) => (window as any).__PULSAR_OFFICE_DEBUG__.setCamera([px, py, pz], [lx, ly, lz]),
				[...pose.pos, ...pose.look],
			);
			await waitFrames(page, 1);
			await page.screenshot({
				path: join(FRAMES_DIR, `frame-${String(frameIdx).padStart(4, "0")}.jpg`),
				type: "jpeg",
				quality: 86,
			});
			frameIdx++;
		}
		console.log(`Segment done (total frames: ${frameIdx})`);
	}

	await browser.close();

	const mp4Path = join(MEDIA_DIR, "walkthrough.mp4");
	const ff = Bun.spawn(
		[
			"ffmpeg", "-y", "-framerate", "24",
			"-i", join(FRAMES_DIR, "frame-%04d.jpg"),
			"-c:v", "libx264", "-preset", "medium", "-crf", "24",
			"-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4Path,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	if ((await ff.exited) !== 0) throw new Error(await new Response(ff.stderr).text());

	const gif = Bun.spawn(
		[
			"ffmpeg", "-y", "-i", mp4Path,
			"-vf", "fps=8,scale=560:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=96[p];[s1][p]paletteuse=dither=bayer",
			join(MEDIA_DIR, "walkthrough.gif"),
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	await gif.exited;
	console.log("Encoded updated walkthrough.mp4 & walkthrough.gif!");
} finally {
	await rm(FRAMES_DIR, { recursive: true, force: true }).catch(() => {});
	server.kill();
}

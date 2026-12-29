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
	t: number; // 0..1 within segment
	pos: [number, number, number];
	look: [number, number, number];
}

function lerp(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

function smoothstep(t: number): number {
	return t * t * (3 - 2 * t);
}

function samplePath(keys: Keyframe[], u: number): { pos: [number, number, number]; look: [number, number, number] } {
	if (u <= keys[0]!.t) return { pos: keys[0]!.pos, look: keys[0]!.look };
	for (let i = 0; i < keys.length - 1; i++) {
		const a = keys[i]!;
		const b = keys[i + 1]!;
		if (u <= b.t) {
			const local = smoothstep((u - a.t) / (b.t - a.t));
			return {
				pos: [lerp(a.pos[0], b.pos[0], local), lerp(a.pos[1], b.pos[1], local), lerp(a.pos[2], b.pos[2], local)],
				look: [lerp(a.look[0], b.look[0], local), lerp(a.look[1], b.look[1], local), lerp(a.look[2], b.look[2], local)],
			};
		}
	}
	const last = keys[keys.length - 1]!;
	return { pos: last.pos, look: last.look };
}

try {
	const url = `http://127.0.0.1:${port}/?demo=1`;
	await waitForServer(url);
	console.log("Preview server ready");

	const gpuArgs =
		process.platform === "darwin"
			? ["--use-gl=angle", "--use-angle=metal", "--ignore-gpu-blocklist", "--no-sandbox"]
			: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--no-sandbox"];

	const browser = await chromium.launch({ headless: true, args: gpuArgs });
	const context = await browser.newContext({
		viewport: { width: 1280, height: 720 },
		deviceScaleFactor: 1,
	});
	const page = await context.newPage();

	await page.goto(url, { waitUntil: "domcontentloaded" });
	await page.waitForFunction(() => Boolean((window as any).__PULSAR_OFFICE_DEBUG__?.getLayout()), { timeout: 30_000 });
	await page.waitForSelector(".office-loading", { state: "detached", timeout: 30_000 }).catch(() => {});
	await waitFrames(page, 6);

	const layout = await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.getLayout());
	const rooms = layout.rooms as any[];
	const pulsarRoom = rooms.find((r) => r.id === "pulsar") ?? rooms[0];
	const occupiedDesk = pulsarRoom.desks.find((d: any) => d.agentId) ?? rooms[0].desks.find((d: any) => d.agentId);
	const alertRoom = rooms.find((r) => r.hasAlert) ?? rooms[0];

	// 1. Save crisp showcase JPEG screenshots for README / mobile viewing
	const shots: Array<[string, () => Promise<void>]> = [
		[
			"01-lobby.jpg",
			async () => {
				await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.setCamera([1.8, 1.72, 4.1], [0, 1.35, -3.5]));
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
			"04-agent-closeup.jpg",
			async () => {
				const yaw = occupiedDesk.facingYaw;
				const sideX = Math.cos(yaw) * 0.72 - Math.sin(yaw) * 0.92;
				const sideZ = -Math.sin(yaw) * 0.72 - Math.cos(yaw) * 0.92;
				await page.evaluate(
					([cx, cy, cz, lx, ly, lz]: number[]) => (window as any).__PULSAR_OFFICE_DEBUG__.setCamera([cx, cy, cz], [lx, ly, lz]),
					[occupiedDesk.seatPos.x + sideX, 1.38, occupiedDesk.seatPos.z + sideZ, occupiedDesk.terminalPos.x, 0.96, occupiedDesk.terminalPos.z],
				);
			},
		],
		[
			"05-floorplan.jpg",
			async () => {
				await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.openMap(true));
			},
		],
	];

	for (const [name, fn] of shots) {
		await fn();
		await waitFrames(page, name === "03-mdr-room.jpg" ? 12 : 4);
		await page.screenshot({ path: join(MEDIA_DIR, name), type: "jpeg", quality: 88 });
		console.log("Saved screenshot:", name);
	}
	await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.openMap(false));

	// 2. Record smooth cinematic walkthrough (24 fps x 11s = 264 frames)
	const dz = alertRoom.door.pos.z;
	const roomVantage: [number, number, number] = [pulsarRoom.vantagePos.x, 1.9, pulsarRoom.vantagePos.z];
	const roomLook: [number, number, number] = [pulsarRoom.vantageLookAt.x, 1.05, pulsarRoom.vantageLookAt.z];
	const yaw = occupiedDesk.facingYaw;
	const closePos: [number, number, number] = [
		occupiedDesk.seatPos.x + Math.cos(yaw) * 0.72 - Math.sin(yaw) * 0.92,
		1.38,
		occupiedDesk.seatPos.z - Math.sin(yaw) * 0.72 - Math.cos(yaw) * 0.92,
	];
	const closeLook: [number, number, number] = [occupiedDesk.terminalPos.x, 0.96, occupiedDesk.terminalPos.z];

	const segments: Array<{ frames: number; keys: Keyframe[]; triggerMsgAt?: number }> = [
		{
			frames: 68, // ~2.8s lobby -> corridor entrance past droplet
			keys: [
				{ t: 0, pos: [2.2, 1.78, 4.2], look: [0, 1.32, -3.5] },
				{ t: 0.65, pos: [0.4, 1.68, 0.8], look: [0, 1.55, -7.0] },
				{ t: 1.0, pos: [0.0, 1.68, -4.6], look: [0, 1.85, -16.0] },
			],
		},
		{
			frames: 72, // ~3.0s down clinical corridor past red alert door + overhead tube
			triggerMsgAt: 10,
			keys: [
				{ t: 0, pos: [0.15, 1.68, -5.2], look: [0.4, 2.0, -16.0] },
				{ t: 0.55, pos: [-0.35, 1.70, dz + 5.2], look: [alertRoom.door.pos.x, 2.15, dz] },
				{ t: 1.0, pos: [0.1, 1.68, dz + 1.5], look: [alertRoom.door.pos.x, 1.9, dz - 0.5] },
			],
		},
		{
			frames: 112, // ~4.7s wide MDR room -> smooth push-in over Mark-S's CRT while Helly waves
			triggerMsgAt: 24,
			keys: [
				{ t: 0, pos: roomVantage, look: roomLook },
				{ t: 0.45, pos: [(roomVantage[0] + closePos[0]) * 0.5, 1.65, (roomVantage[2] + closePos[2]) * 0.5], look: roomLook },
				{ t: 1.0, pos: closePos, look: closeLook },
			],
		},
	];

	let frameIdx = 0;
	for (const seg of segments) {
		for (let f = 0; f < seg.frames; f++) {
			if (seg.triggerMsgAt === f) {
				await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.triggerMessage());
			}
			const u = seg.frames > 1 ? f / (seg.frames - 1) : 1;
			const pose = samplePath(seg.keys, u);
			await page.evaluate(
				([px, py, pz, lx, ly, lz]: number[]) => (window as any).__PULSAR_OFFICE_DEBUG__.setCamera([px, py, pz], [lx, ly, lz]),
				[...pose.pos, ...pose.look],
			);
			await waitFrames(page, 1);
			const fname = join(FRAMES_DIR, `frame-${String(frameIdx).padStart(4, "0")}.jpg`);
			await page.screenshot({ path: fname, type: "jpeg", quality: 88 });
			frameIdx++;
		}
		console.log(`Segment done (total frames: ${frameIdx})`);
	}

	await browser.close();

	// Encode crisp H.264 MP4 compatible with iPhone Safari, GitHub, Slack, etc.
	const mp4Path = join(MEDIA_DIR, "walkthrough.mp4");
	const ff = Bun.spawn(
		[
			"ffmpeg",
			"-y",
			"-framerate",
			"24",
			"-i",
			join(FRAMES_DIR, "frame-%04d.jpg"),
			"-c:v",
			"libx264",
			"-preset",
			"medium",
			"-crf",
			"23",
			"-pix_fmt",
			"yuv420p",
			"-movflags",
			"+faststart",
			mp4Path,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	const exit = await ff.exited;
	if (exit !== 0) {
		console.error(await new Response(ff.stderr).text());
		throw new Error(`ffmpeg failed with code ${exit}`);
	}

	// Also generate a lightweight looping preview GIF for instant inline README rendering
	const gifPath = join(MEDIA_DIR, "walkthrough.gif");
	const gif = Bun.spawn(
		[
			"ffmpeg",
			"-y",
			"-i",
			mp4Path,
			"-vf",
			"fps=10,scale=720:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer",
			gifPath,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	await gif.exited;

	console.log("Encoded walkthrough.mp4 & walkthrough.gif cleanly!");
} finally {
	await rm(FRAMES_DIR, { recursive: true, force: true }).catch(() => {});
	server.kill();
}

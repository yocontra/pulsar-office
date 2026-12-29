import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
// Reuse Playwright installed in sibling pulsar repo if not installed locally
const { chromium } = require("/Users/contra/Projects/pulsar/node_modules/@playwright/test");

const ROOT = join(import.meta.dir, "..");
const OUT_DIR = process.env.OUT_DIR || join(ROOT, "tmp-captures");
await mkdir(OUT_DIR, { recursive: true });

// Start local Vite preview server serving dist/web
const port = 4288;
const server = Bun.spawn(
	["bunx", "vite", "preview", "--config", "web/vite.config.ts", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
	{
		cwd: ROOT,
		stdout: "pipe",
		stderr: "pipe",
	},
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

const waitFrames = async (page: any, count = 6) => {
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

try {
	const url = `http://127.0.0.1:${port}/?demo=1`;
	await waitForServer(url);
	console.log(`Preview server ready at ${url}`);

	const gpuArgs =
		process.platform === "darwin"
			? ["--use-gl=angle", "--use-angle=metal", "--ignore-gpu-blocklist", "--no-sandbox", "--mute-audio"]
			: [
					"--use-gl=angle",
					"--use-angle=swiftshader",
					"--enable-unsafe-swiftshader",
					"--ignore-gpu-blocklist",
					"--no-sandbox",
					"--mute-audio",
				];
	const browser = await chromium.launch({
		headless: true,
		args: gpuArgs,
	});

	const context = await browser.newContext({
		viewport: { width: 1280, height: 720 },
		deviceScaleFactor: Number(process.env.CAPTURE_DPR || 2),
	});
	const page = await context.newPage();

	const errors: string[] = [];
	page.on("pageerror", (e: Error) => {
		console.error("PAGEERROR:", e.message);
		errors.push(`PAGEERROR: ${e.message}`);
	});
	page.on("console", (msg: any) => {
		const txt = msg.text();
		if (msg.type() === "error" || msg.type() === "warning" || txt.includes("[office]")) {
			console.log(`[browser:${msg.type()}] ${txt}`);
		}
		if (msg.type() === "error") errors.push(`CONSOLE_ERROR: ${txt}`);
	});
	page.on("requestfailed", (req: any) => {
		console.error(`[reqfailed] ${req.url()} -> ${req.failure()?.errorText}`);
	});

	console.log("Navigating...");
	await page.goto(url, { waitUntil: "domcontentloaded" });
	console.log("Waiting for __PULSAR_OFFICE_DEBUG__...");
	await page.waitForFunction(() => Boolean((window as any).__PULSAR_OFFICE_DEBUG__?.getLayout()), {
		timeout: 30_000,
	});
	console.log("Debug hook ready, waiting for loading overlay...");
	// Wait for loading overlay to clear and models to finish uploading to GPU
	await page.waitForSelector(".office-loading", { state: "detached", timeout: 30_000 }).catch(() => {});
	console.log("Loading overlay detached, waiting 3 frames...");
	await waitFrames(page, 3);

	const stats = await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.getStats());
	console.log("Initial Engine Stats:", JSON.stringify(stats));

	const layout = await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.getLayout());
	const rooms = layout.rooms as any[];
	console.log("Rooms:", rooms.map((r) => `${r.id} (alert=${r.hasAlert}, agents=${r.agentCount})`).join(", "));

	const alertRoom = rooms.find((r) => r.hasAlert) ?? rooms[0];
	const pulsarRoom = rooms.find((r) => r.id === "pulsar") ?? rooms[0];
	const occupiedDesk = pulsarRoom.desks.find((d: any) => d.agentId) ?? alertRoom.desks.find((d: any) => d.agentId);

	// Lower frame wait count so software SwiftShader finishes quickly
	const waitSmall = 3;
	// Shot 1: Reception Lobby looking across desk & sapphire droplet down corridor
	await page.evaluate(() => {
		(window as any).__PULSAR_OFFICE_DEBUG__.setCamera([1.8, 1.72, 4.1], [0, 1.35, -3.5]);
	});
	await waitFrames(page, waitSmall);
	await page.screenshot({ path: join(OUT_DIR, "01-lobby.png") });
	console.log("Saved 01-lobby.png");

	// Shot 2: Clinical white Severance corridor showing red-glowing alert door sign & pneumatic tubes
	const dz = alertRoom.door.pos.z;
	const dx = alertRoom.side === "west" ? 0.95 : -0.95;
	await page.evaluate(
		([cx, cz, tx, tz]: number[]) => {
			(window as any).__PULSAR_OFFICE_DEBUG__.setCamera([cx, 1.68, cz], [tx, 2.25, tz]);
		},
		[dx, dz + 5.2, alertRoom.door.pos.x, dz],
	);
	await waitFrames(page, waitSmall);
	await page.screenshot({ path: join(OUT_DIR, "02-corridor-alert.png") });
	console.log("Saved 02-corridor-alert.png");

	// Shot 3: Wide shot inside MDR project room (emerald carpet, 4-pod diamond desk, seated refiners, paintings)
	await page.evaluate(
		([vx, vz, lx, lz]: number[]) => {
			(window as any).__PULSAR_OFFICE_DEBUG__.setCamera([vx, 1.95, vz], [lx, 1.0, lz]);
		},
		[
			pulsarRoom.vantagePos.x,
			pulsarRoom.vantagePos.z,
			pulsarRoom.vantageLookAt.x,
			pulsarRoom.vantageLookAt.z,
		],
	);
	await waitFrames(page, waitSmall);
	await page.screenshot({ path: join(OUT_DIR, "03-mdr-room.png") });
	console.log("Saved 03-mdr-room.png");

	// Shot 4: Close-up of seated realistic agent + Dasher D2 terminal showing raw CRT context
	if (occupiedDesk) {
		const yaw = occupiedDesk.facingYaw;
		// Side-rear 3/4 view over shoulder so both seated person AND CRT screen are clearly visible!
		const sideX = Math.cos(yaw) * 0.72 - Math.sin(yaw) * 0.92;
		const sideZ = -Math.sin(yaw) * 0.72 - Math.cos(yaw) * 0.92;
		await page.evaluate(
			([cx, cy, cz, lx, ly, lz]: number[]) => {
				(window as any).__PULSAR_OFFICE_DEBUG__.setCamera([cx, cy, cz], [lx, ly, lz]);
			},
			[
				occupiedDesk.seatPos.x + sideX,
				1.38,
				occupiedDesk.seatPos.z + sideZ,
				occupiedDesk.terminalPos.x,
				0.96,
				occupiedDesk.terminalPos.z,
			],
		);
		await waitFrames(page, waitSmall);
		await page.screenshot({ path: join(OUT_DIR, "04-agent-closeup.png") });
		console.log("Saved 04-agent-closeup.png");
	}

	// Shot 5: Mid-flight pneumatic message capsule in corridor
	await page.evaluate(() => {
		(window as any).__PULSAR_OFFICE_DEBUG__.setCamera([0.95, 1.95, -6.2], [0, 2.45, -18]);
		(window as any).__PULSAR_OFFICE_DEBUG__.triggerMessage();
		(window as any).__PULSAR_OFFICE_DEBUG__.triggerMessage();
	});
	await waitFrames(page, 6);
	await page.screenshot({ path: join(OUT_DIR, "05-pneumatic-message.png") });
	console.log("Saved 05-pneumatic-message.png");

	// Shot 6: Interactive Floorplan Map overlay
	await page.evaluate(() => {
		(window as any).__PULSAR_OFFICE_DEBUG__.openMap(true);
	});
	await waitFrames(page, 2);
	await page.screenshot({ path: join(OUT_DIR, "06-hud-floorplan.png") });
	console.log("Saved 06-hud-floorplan.png");

	const finalStats = await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.getStats());
	console.log("Final Engine Stats:", JSON.stringify(finalStats));
	console.log("Native DPR check:", finalStats.bufferWidth === finalStats.cssWidth * finalStats.dpr ? "PASS" : "FAIL");
	console.log("Console/Page errors:", errors.length, errors);

	await browser.close();
} finally {
	server.kill();
}

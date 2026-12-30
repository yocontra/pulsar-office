/** Shared browser harness: production-like server, seeded virtual clock, fixed views. */
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
export const { chromium } = require(
	process.env.PLAYWRIGHT_PATH || "/Users/contra/Projects/pulsar/node_modules/@playwright/test",
);

/** The CSP the daemon sends for this plugin (src/plugin/index.ts), so a blocked worker or WASM fails here too. */
const PLUGIN_CSP = [
	"default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self' blob:",
	"connect-src 'self' blob: data: https://huggingface.co https://*.huggingface.co https://*.hf.co",
	"media-src 'self' blob: data:", "img-src 'self' data: blob:", "frame-src 'self'",
	"style-src 'self' 'unsafe-inline'", "base-uri 'self'",
].join("; ");

/**
 * One GPU job at a time across every worktree. Frame times are meaningless when captures overlap,
 * and the machine is shared. The lock frees itself when its owner process is gone.
 */
export async function gpuLock(maxWaitMs = 240_000): Promise<() => void> {
	const dir = join(tmpdir(), "pulsar-office-gpu.lock");
	const deadline = Date.now() + maxWaitMs;
	let said = false;
	for (;;) {
		try {
			mkdirSync(dir);
			writeFileSync(join(dir, "pid"), String(process.pid));
			const release = () => { try { if (readFileSync(join(dir, "pid"), "utf8") === String(process.pid)) rmSync(dir, { recursive: true }); } catch {} };
			process.on("exit", release);
			return release;
		} catch {
			let alive = true;
			try { process.kill(Number(readFileSync(join(dir, "pid"), "utf8")), 0); } catch (e: any) { alive = e?.code === "EPERM" || (e?.code === "ENOENT" && Date.now() - (statSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? 0) < 3000); }
			if (!alive) { rmSync(dir, { recursive: true, force: true }); continue; }
			if (!said && (said = true)) console.log("waiting for the GPU lock");
			if (Date.now() > deadline) throw new Error("GPU lock is busy; try again later");
			await Bun.sleep(250);
		}
	}
}

/** Mirrors how the plugin serves the app: under /p/office/ and with the daemon's CSP. */
export function serveWeb(web: string, csp = PLUGIN_CSP) {
	return Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(req) {
			const path = decodeURIComponent(new URL(req.url).pathname).replace(/^\/p\/office/, "");
			const f = Bun.file(join(web, path === "" || path === "/" ? "index.html" : path));
			if (!(await f.exists())) return new Response("not found", { status: 404 });
			return new Response(f, { headers: { "Content-Security-Policy": csp } });
		},
	});
}

export const GPU_ARGS = [
	"--use-gl=angle", "--use-angle=metal", "--ignore-gpu-blocklist", "--mute-audio",
	"--disable-gpu-vsync", "--disable-frame-rate-limit",
];

/**
 * Runs in the page before any app code. Time only moves when the harness pumps frames, and
 * Math.random is seeded, so two captures of the same build show the same world state.
 * __H.mode = "live" passes real frames through for timing.
 */
export const VIRTUAL_CLOCK = `(() => {
	let s = 0x2f6e2b1;
	Math.random = () => { s |= 0; s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
	const realNow = performance.now.bind(performance), rRaf = window.requestAnimationFrame.bind(window), RDate = Date;
	const rST = window.setTimeout.bind(window), rCT = window.clearTimeout.bind(window), rCI = window.clearInterval.bind(window);
	const EPOCH = 1767200000000;
	const H = window.__H = { mode: "step", now: 1000, realNow, q: new Map(), timers: new Map() };
	let id = 1e9, liveBase = 0;
	const vnow = () => H.mode === "live" ? H.now + (realNow() - liveBase) : H.now;
	performance.now = vnow;
	window.Date = class extends RDate { constructor(...a) { a.length ? super(...a) : super(EPOCH + vnow()); } static now() { return EPOCH + vnow(); } };
	const run = () => { const q = [...H.q.values()]; H.q.clear(); const t = vnow(); for (const f of q) f(t); };
	const fire = () => { for (const [k, t] of [...H.timers]) { if (!H.timers.has(k) || vnow() < t.at) continue; if (t.every) t.at = vnow() + t.every; else H.timers.delete(k); t.f(); } };
	window.requestAnimationFrame = (f) => { const k = ++id; H.q.set(k, f); return k; };
	window.cancelAnimationFrame = (k) => { H.q.delete(k); };
	// Short timers belong to React and loaders, so they stay real. Gameplay timers follow the virtual clock.
	window.setTimeout = (f, ms = 0, ...a) => { if (ms < 50) return rST(f, ms, ...a); const k = ++id; H.timers.set(k, { f: () => f(...a), at: vnow() + ms }); return k; };
	window.setInterval = (f, ms = 0, ...a) => { const k = ++id; H.timers.set(k, { f: () => f(...a), at: vnow() + Math.max(4, ms), every: Math.max(4, ms) }); return k; };
	window.clearTimeout = (k) => { H.timers.delete(k) || rCT(k); };
	window.clearInterval = (k) => { H.timers.delete(k) || rCI(k); };
	H.pump = async (n, dt = 1000 / 60) => { for (let i = 0; i < n; i++) { H.now += dt; fire(); run(); if (i % 4 === 3) await new Promise((r) => rRaf(r)); } await new Promise((r) => rRaf(() => rRaf(r))); };
	H.sample = (n) => new Promise((res) => {
		const a = []; let last = 0; liveBase = realNow(); H.mode = "live";
		const f = () => { const t = realNow(); if (last) a.push(t - last); last = t; if (a.length >= n) { H.now = vnow(); H.mode = "step"; return res(a); } fire(); run(); rRaf(f); };
		rRaf(f);
	});
})();`;

export async function openOffice(browser: any, origin: string, w: number, h: number, dpr: number, errors: string[]) {
	const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
	const page = await ctx.newPage();
	page.on("pageerror", (e: Error) => errors.push(e.message));
	page.on("console", (m: any) => {
		if (m.type() === "error") errors.push(m.text());
		else if (/THREE|\[office\]/.test(m.text())) console.log("browser:", m.text().slice(0, 300));
	});
	await page.addInitScript(VIRTUAL_CLOCK);
	if (!process.argv.includes("--first-run")) await page.addInitScript(() => localStorage.setItem("pulsar-office.controls-seen", "1"));
	await page.goto(`${origin}/p/office/?demo=1`, { waitUntil: "domcontentloaded" });
	// Virtual time stands still until the world exists, so load speed cannot change the simulation.
	const deadline = Date.now() + 60_000;
	while (!(await page.evaluate(() => Boolean((window as any).__PULSAR_OFFICE_DEBUG__?.getLayout())))) {
			if (Date.now() > deadline) throw new Error(`world did not load: ${errors.join(" | ")}`);
		await page.evaluate(() => (window as any).__H.pump(1, 0));
		await Bun.sleep(50);
	}
	await page.evaluate(() => (window as any).__H.pump(150));
	return page;
}

/** Steps the game until the traced light is final. Returns the number of frames; 0 for builds without it. */
export async function settleLight(page: any): Promise<number> {
	let n = 0;
	while (n < 1800 && (await page.evaluate(() => Boolean((window as any).__PULSAR_OFFICE_DEBUG__.giBusy?.())))) {
		await page.evaluate(() => (window as any).__H.pump(30));
		n += 30;
	}
	return n;
}

export type View = [number[], number[]];
export const getViews = (page: any): Promise<Record<string, View>> =>
	page.evaluate(() => {
		const l = (window as any).__PULSAR_OFFICE_DEBUG__.getLayout();
		const pos = (window as any).__PULSAR_OFFICE_DEBUG__.getAgentPositions();
		const seated = new Set(pos.filter((p: any) => p.locomotion === "seated").map((p: any) => p.agentId));
		const room = l.rooms.find((r: any) => r.desks.some((d: any) => seated.has(d.agentId))) ?? l.rooms[0];
		const desk = room.desks.find((d: any) => seated.has(d.agentId)) ?? room.desks[0];
		const y = desk.facingYaw, s = desk.seatPos, t = desk.terminalPos;
		// +fwd points from the chair to the terminal; right is the seated person's right hand.
		const f = { x: (t.x - s.x), z: (t.z - s.z) };
		const n = Math.hypot(f.x, f.z); f.x /= n; f.z /= n;
		const r = { x: -f.z, z: f.x };
		const off = (fw: number, rt: number, h: number) => [s.x + f.x * fw + r.x * rt, h, s.z + f.z * fw + r.z * rt];
		const at = (q: any, h = 1.68) => [[q.vantagePos.x, h, q.vantagePos.z], [q.vantageLookAt.x, q.vantageLookAt.y ?? 1.0, q.vantageLookAt.z]];
		return {
			lobby: [[1.8, 1.72, 4.1], [0, 1.35, -3.5]],
			corridor: [[0.6, 1.68, l.corridor.maxZ - 1], [0, 1.45, l.corridor.minZ]],
			room: at(room),
			desk: [off(-0.92, 0.72, 1.38), [t.x, 0.96, t.z]],
			face: [off(0.62, 0.62, 1.3), off(0.05, 0, 1.2)],
			boss: at(l.bossOffice),
			weapons: at(l.weaponsRoom),
			coffee: at(l.coffeeRoom),
			conference: at(l.conferenceRoom),
			floor: [[room.center.x + 1.5, 0.7, room.center.z + 3.6], [room.center.x - 0.6, 0.1, room.center.z + 1]],
		} as any;
	});

export const setView = (page: any, [p, k]: View) =>
	page.evaluate(([a, b]: any) => (window as any).__PULSAR_OFFICE_DEBUG__.setCamera(a, b), [p, k]);

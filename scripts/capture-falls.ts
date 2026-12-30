/**
 * Pictures of people who were knocked down, from four sides, for a check of the ragdoll by eye.
 *   bun scripts/capture-falls.ts --web dist/web --out <dir> [--people 8] [--first 0]
 * Row 1: the fall from the chair. Row 2: the body at rest from four sides. Row 3: the way up.
 * Row 4: a second fall while the person walks or stands. Row 5: that body at rest from four sides.
 */
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { GPU_ARGS, chromium, gpuLock, openOffice, serveWeb } from "./lib-harness.ts";
import { ROOT, arg, attachEngine, focusGame, run, withInit } from "./lib-evidence.ts";

const OUT = resolve(arg("out", join(ROOT, "tmp-captures/falls")));
const people = Number(arg("people", "8")), first = Number(arg("first", "0"));
const HITS = [["bat", "chest"], ["gun", "head"], ["saw", "lShoulder"], ["bat", "head"], ["gun", "stomach"], ["bat", "rShoulder"], ["gun", "lLeg"], ["bat", "stomach"]] as const;
await mkdir(OUT, { recursive: true });
const server = serveWeb(resolve(arg("web", join(ROOT, "dist/web"))));
const release = await gpuLock();
const errors: string[] = [];
const browser = await chromium.launch({ headless: true, args: [...GPU_ARGS, "--mute-audio"] });
const sheets: string[][] = [];
try {
	const page: any = await openOffice(withInit(browser), `http://127.0.0.1:${server.port}`, 1280, 720, 1, errors);
	await attachEngine(page);
	await focusGame(page);
	const pump = (n: number) => page.evaluate((n: number) => (window as any).__H.pump(n, 1000 / 60), n);
	const hips = (id: string) => page.evaluate((id: string) => {
		const e = (window as any).__ENGINE, a = e.characters.getActor(id), m = (a.bones.get("bip01_pelvis") ?? [...a.bones.values()].find((b: any) => /pelvis/i.test(b.bone.name))).bone.matrixWorld.elements;
		return { x: m[12], y: m[13], z: m[14], yaw: a.slot.facingYaw, state: a.combatState, loco: a.locomotion, settled: a.ragdoll?.settled ?? null, hp: a.hp };
	}, id);
	const hit = (id: string, weapon: string, zone: string, angle: number, hp: number) => page.evaluate(([id, weapon, zone, angle, hp]: any) => {
		const e = (window as any).__ENGINE, a = e.characters.getActor(id), p = a.root.position;
		a.hp = hp;
		return e.characters.applyWeaponHit(id, weapon, { x: p.x - Math.sin(angle) * 1.5, y: 1.5, z: p.z - Math.cos(angle) * 1.5 }, zone === "head", (window as any).__PULSAR_OFFICE_DEBUG__.getLayout(), weapon === "bat", zone);
	}, [id, weapon, zone, angle, hp]);
	/** One picture: `side` in radians from the direction in which the person looks at the desk. */
	const shoot = async (id: string, side: number, far: number, high: number, frames: number, file: string) => {
		const h = await hips(id), a = h.yaw + side;
		await page.evaluate(([p, l]: any) => (window as any).__PULSAR_OFFICE_DEBUG__.setCamera(p, l), [[h.x + Math.sin(a) * far, high, h.z + Math.cos(a) * far], [h.x, Math.min(h.y + 0.1, 0.8), h.z]]);
		await pump(frames);
		await page.screenshot({ path: file, type: "jpeg", quality: 90 });
	};
	const ids: string[] = await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.getAgentPositions().filter((p: any) => p.locomotion === "seated").map((p: any) => p.agentId));
	for (const [n, id] of ids.slice(first, first + people).entries()) {
		const files: string[] = [], dir = join(OUT, id.replace(/\W/g, "_"));
		await rm(dir, { recursive: true, force: true });
		await mkdir(dir, { recursive: true });
		const add = async (side: number, far: number, high: number, frames: number) => { const f = join(dir, `${String(files.length).padStart(2, "0")}.jpg`); files.push(f); await shoot(id, side, far, high, frames, f); };
		const [weapon, zone] = HITS[(n + first) % HITS.length]!, yaw = (await hips(id)).yaw;
		await add(2.4, 2.3, 1.5, 20);
		await hit(id, weapon, zone, yaw + (n % 3) * 2.1, 60);
		for (const f of [16, 18, 30]) await add(2.4, 2.3, 1.5, f);
		await pump(40);
		const rest = await hips(id);
		for (const side of [3.14, 1.7, -1.7]) await add(side, 1.9, 1.35, 2);
		await add(3, 0.5, 2.5, 2);
		await page.evaluate((id: string) => { const a = (window as any).__ENGINE.characters.getActor(id); if (a.combatState === "ko") (window as any).__ENGINE.characters.reviveAgent(id, (window as any).__PULSAR_OFFICE_DEBUG__.getLayout()); else a.combatTimer = 0.01; }, id);
		for (const f of [14, 26, 26, 24]) await add(2.4, 2.3, 1.5, f);
		await pump(6);
		const up = await hips(id);
		await hit(id, weapon, zone, up.yaw + 2 + n * 1.3, 1);
		for (const f of [14, 18, 24, 50]) await add(2.4, 2.4, 1.5, f);
		await pump(110);
		const end = await hips(id);
		for (const side of [3.14, 1.7, -1.7]) await add(side, 1.9, 1.35, 2);
		await add(3, 0.5, 2.5, 2);
		console.log(id, weapon, zone, "| first", JSON.stringify(rest), "| before second", up.loco, up.state, "| second", JSON.stringify(end));
		sheets.push([id, dir]);
	}
} finally {
	await Promise.race([browser.close(), Bun.sleep(2500)]);
	server.stop(true);
	release();
}
for (const [id, dir] of sheets) await run(["ffmpeg", "-y", "-v", "error", "-i", join(dir!, "%02d.jpg"), "-vf", "scale=480:-1,tile=4x5:padding=4", "-frames:v", "1", "-q:v", "3", join(OUT, `${id!.replace(/\W/g, "_")}.jpg`)]);
console.log("page errors", errors.length, errors.slice(0, 3));
process.exit(0);

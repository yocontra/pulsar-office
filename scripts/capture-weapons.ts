/**
 * First-person stills: each weapon at rest, on the move, and through its action, as one contact sheet per shot list.
 *   bun scripts/capture-weapons.ts --out <dir> [--shots gun-rest,bat-swing] [--web dist/web] [--size 1280x720]
 */
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { GPU_ARGS, chromium, getViews, gpuLock, openOffice, serveWeb, setView, settleLight } from "./lib-harness.ts";

const arg = (n: string, d = "") => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? (process.argv[i + 1] ?? "") : d; };
const ROOT = join(import.meta.dir, "..");
const OUT = resolve(arg("out", join(ROOT, "tmp-captures")));
const zoom = process.argv.includes("--zoom");
const only = arg("shots").split(",").filter(Boolean);
const [w, h] = arg("size", "1280x720").split("x").map(Number) as [number, number];
await mkdir(OUT, { recursive: true });

type Kind = "bat" | "saw" | "gun" | null;
/** Steps: number = pump that many 60 Hz frames; string "+KeyW"/"-KeyW" = key down/up; "aim"/"fire"/"heavy"/"reload"; "@name" = still. */
interface Shot { weapon: Kind; view?: string; pose?: [number[], number[]]; steps: Array<number | string> }
const strip = (action: string, frames: number, every: number): Shot["steps"] =>
	[40, ...(action === "reload" ? ["fire", 14] : []), action, ...Array.from({ length: frames }, (_, i) => [every, `@${String(i).padStart(2, "0")}`]).flat()];
const SHOTS: Record<string, Shot> = {
	"unarmed-rest": { weapon: null, steps: [40, "@a"] },
	"gun-rest": { weapon: "gun", steps: [40, "@a"] },
	"gun-ads": { weapon: "gun", steps: [30, "aim", 30, "@a", "fire", 1, "@b", 3, "@c"] },
	"gun-fire": { weapon: "gun", steps: [40, "fire", 1, "@a", 1, "@b", 2, "@c", 4, "@d", 8, "@e", 16, "@f"] },
	"gun-reload": { weapon: "gun", steps: [40, "fire", 12, "reload", 12, "@a", 18, "@b", 18, "@c", 14, "@d"] },
	"gun-walk": { weapon: "gun", steps: [30, "+KeyW", 24, "@a", 8, "@b", 8, "@c", "-KeyW", 12, "@d"] },
	"gun-sprint": { weapon: "gun", steps: [100, "+ShiftLeft", "+KeyW", 20, "@a", 8, "@b", 8, "@c", "-KeyW", "-ShiftLeft"] },
	"bat-rest": { weapon: "bat", steps: [40, "@a"] },
	"bat-swing": { weapon: "bat", steps: [40, "heavy", 3, "@a", 3, "@b", 2, "@c", 2, "@d", 2, "@e", 3, "@f", 5, "@g", 10, "@h"] },
	"bat-sprint": { weapon: "bat", steps: [30, "+ShiftLeft", "+KeyW", 24, "@a", "-KeyW", "-ShiftLeft"] },
	"saw-rest": { weapon: "saw", steps: [40, "@a"] },
	"saw-swing": { weapon: "saw", steps: [40, "fire", 3, "@a", 3, "@b", 3, "@c", 4, "@d"] },
	// Two shots at each kind of surface from about a metre.
	marks: { weapon: "gun", steps: ["plaster", "steel", "wood", "glass", "carpet", "stone"].flatMap((s) => [`?${s}`, 30, "fire", 22, "fire", 60, `@${s}`]) },
	"strip-saw": { weapon: "saw", view: "room", steps: strip("fire", 18, 1) },
	"strip-bat": { weapon: "bat", view: "room", steps: strip("heavy", 30, 1) },
	// Twelve shots empty the magazine; the slide stays open and the reload starts by itself.
	"strip-empty": { weapon: "gun", view: "room", steps: [40, ...Array.from({ length: 11 }, () => ["fire", 14]).flat(), ...strip("fire", 28, 3).slice(1)] },
	"strip-reload": { weapon: "gun", view: "room", steps: strip("reload", 28, 3) },
	"wall-shot": { weapon: "gun", view: "wallfar", steps: [40, "fire", 1, "@a", 4, "@b", 10, "@c", 30, "@d", "fire", 90, "@e"] },
	"wall-swing": { weapon: "bat", view: "wall", steps: [40, "heavy", 13, "@a", 3, "@b", 6, "@c"] },
	"walk-far": { weapon: null, steps: [30, "+ShiftLeft", "+KeyW", 30, "@a", 6, "@b", 6, "@c", "-KeyW", "-ShiftLeft"] },
	"wall": { weapon: "gun", view: "wall", steps: [40, "@a"] },
	"wall-bat": { weapon: "bat", view: "wall", steps: [40, "@a"] },
};

const server = serveWeb(resolve(arg("web", join(ROOT, "dist/web"))));
await gpuLock();
const browser = await chromium.launch({ headless: true, args: GPU_ARGS });
const errors: string[] = [];
const t0 = performance.now();
try {
	const page = await openOffice(browser, `http://127.0.0.1:${server.port}`, w, h, 1, errors);
	console.log(`ready ${((performance.now() - t0) / 1000).toFixed(1)}s`);
	await page.keyboard.press("u");
	const views = await getViews(page);
	const wallX = await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.getLayout().corridor.minX);
	views.wall = [[wallX + 0.45, 1.68, views.corridor![0][2]! - 3], [wallX - 2, 1.6, views.corridor![0][2]! - 3]];
	const wz = views.corridor![0][2]! - 3;
	views.wallfar = [[wallX + 2.3, 1.68, wz], [wallX - 2, 1.45, wz - 0.8]];
	// The hand skins grow in a worker in real time; the virtual clock does not wait for them.
	await page.waitForFunction(() => performance.getEntriesByName("fp-hands-ready").length > 0, undefined, { timeout: 150_000, polling: 250 }).catch(() => console.log("hands: stand-in"));
	const pump = (n: number) => page.evaluate((k: number) => (window as any).__H.pump(k), n);
	const dbg = (fn: string, ...a: any[]) => page.evaluate(([f, x]: any) => (window as any).__PULSAR_OFFICE_DEBUG__[f]?.(...x), [fn, a]);
	for (const [name, shot] of Object.entries(SHOTS)) {
		if (only.length && !only.includes(name)) continue;
		await setView(page, shot.pose ?? (views[shot.view ?? "corridor"] as any));
		await dbg("equipWeapon", null);
		await settleLight(page);
		await pump(2);
		await dbg("equipWeapon", shot.weapon);
		for (const s of shot.steps) {
			if (typeof s === "number") await pump(s);
			else if (s === "aim") { await page.mouse.move(w / 2, h / 2); await page.mouse.down({ button: "right" }); }
			else if (s === "fire") await dbg("attack", false);
			else if (s === "heavy") await dbg("attack", true);
			else if (s === "reload") await page.keyboard.press("r");
			else if (s[0] === "?") {
				const [p, look] = await page.evaluate((s: string) => {
					const l = (window as any).__PULSAR_OFFICE_DEBUG__.getLayout(), r = l.weaponsRoom.pickups[1].pos, d = l.rooms.flatMap((q: any) => q.desks).at(-1), t = d.terminalPos, c = d.seatPos;
					return ({
						plaster: [[r.x + 3.0, 1.5, r.z - 2.4], [r.x + 2.6, 1.5, r.z - 9]],
						steel: [[r.x + 1.15, 1.62, r.z + 0.6], [r.x + 0.1, 1.0, r.z + 0.6]],
						wood: [[c.x, 1.4, c.z], [t.x + (c.z - t.z) * 0.55 + (c.x - t.x) * 0.5, 0.74, t.z - (c.x - t.x) * 0.55 + (c.z - t.z) * 0.5]],
						glass: [[c.x, 1.62, c.z], [t.x, 0.76, t.z]],
						carpet: [[c.x + 1.2, 1.62, c.z], [c.x + 1.9, 0, c.z + 0.5]],
						stone: [[r.x + 3, 1.62, r.z], [r.x + 3.8, 0, r.z]],
					} as any)[s];
				}, s.slice(1));
				await dbg("setCamera", p, look);
			}
			else if (s[0] === "+") await page.keyboard.down(s.slice(1));
			else if (s[0] === "-") await page.keyboard.up(s.slice(1));
			else if (s[0] === "@") await page.screenshot({ path: join(OUT, `${name}-${s.slice(1)}.jpg`), type: "jpeg", quality: 92, ...(zoom ? { clip: { x: w * 0.22, y: h * 0.28, width: w * 0.72, height: h * 0.72 } } : {}) });
		}
		if (shot.steps.includes("aim")) await page.mouse.up({ button: "right" });
	}
} finally {
	await Promise.race([browser.close(), Bun.sleep(2500)]);
	server.stop(true);
}
console.log(`done ${((performance.now() - t0) / 1000).toFixed(1)}s errors=${errors.length}`, errors.slice(0, 5));
process.exit(errors.length ? 1 : 0);

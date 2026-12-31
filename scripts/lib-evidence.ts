/** Helpers shared by capture-motion.ts and capture-audio.ts. */
import { join } from "node:path";

export const ROOT = join(import.meta.dir, "..");
export const arg = (n: string, d = "") => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? (process.argv[i + 1] ?? "") : d; };

/**
 * Runs before the app. Headless Chromium never grants pointer lock, so the lock state is emulated:
 * mouse movement then goes through the game's own pointer-lock handler, also while a weapon is in hand.
 * Speech is off (?notts=1): it needs a model download and is not repeatable.
 */
const INIT = `(() => {
	try { history.replaceState(null, "", location.pathname + location.search + (location.search ? "&" : "?") + "notts=1"); } catch {}
	let held = null;
	const set = (el) => { held = el; document.dispatchEvent(new Event("pointerlockchange")); };
	Object.defineProperty(Document.prototype, "pointerLockElement", { configurable: true, get: () => held });
	Element.prototype.requestPointerLock = function () { set(this); return Promise.resolve(); };
	Document.prototype.exitPointerLock = function () { if (held) set(null); };
})();`;

/** openOffice() makes its own context, so extra init scripts go in through this wrapper. */
export const withInit = (browser: any, scripts: string[] = []) => ({
	newContext: async (opts: any) => {
		const ctx = await browser.newContext(opts);
		for (const content of [INIT, ...scripts]) await ctx.addInitScript(content);
		return ctx;
	},
});

/**
 * Finds the engine through React's fiber tree, because the debug API has no camera read-out.
 * Sets window.__ENGINE and window.__EV; works on any build that keeps the engine in a React ref.
 */
export async function attachEngine(page: any): Promise<void> {
	const ok = await page.evaluate(() => {
		const w = window as any;
		let el: any = document.querySelector("canvas"), fiber: any = null;
		for (; el && !fiber; el = el.parentElement) { const k = Object.keys(el).find((n) => n.startsWith("__reactFiber$")); if (k) fiber = el[k]; }
		for (let n = fiber; n && !w.__ENGINE; n = n.return)
			for (let h = n.memoizedState; h && typeof h === "object" && "next" in h; h = h.next) {
				const c = h.memoizedState?.current;
				if (c?.camera?.isCamera && c.player) { w.__ENGINE = c; break; }
			}
		if (!w.__ENGINE) return false;
		const canvas = document.querySelector("canvas")!;
		w.__EV = {
			/** Camera pose from its quaternion (YXZ), so bob, recoil and roll are included. */
			pose() {
				const c = w.__ENGINE.camera, p = c.position, { x, y, z, w: s } = c.quaternion;
				return {
					x: p.x, y: p.y, z: p.z, fov: c.fov,
					yaw: Math.atan2(2 * (x * z + s * y), 1 - 2 * (x * x + y * y)),
					pitch: Math.asin(Math.max(-1, Math.min(1, -2 * (y * z - s * x)))),
					roll: Math.atan2(2 * (x * y + s * z), 1 - 2 * (x * x + z * z)),
				};
			},
			look(dx: number, dy: number) { if (dx || dy) canvas.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, movementX: dx, movementY: dy })); },
			agent(id: string) {
				const a = w.__PULSAR_OFFICE_DEBUG__.getAgentPositions().find((p: any) => p.agentId === id);
				if (!a) return null;
				const act = w.__ENGINE.characters?.getActor?.(id);
				return { x: a.x, z: a.z, loco: a.locomotion, combat: act?.combatState ?? null, ragdoll: Boolean(act?.ragdoll), hp: act?.hp ?? null };
			},
		};
		return true;
	});
	if (!ok) throw new Error("engine not found in the React tree; camera data is not available for this build");
}

/** A real click on the canvas, at a point that no HUD element covers: unlocks audio and takes the (emulated) pointer lock. */
export async function focusGame(page: any): Promise<void> {
	const at = await page.evaluate(() => {
		for (const fy of [0.5, 0.4, 0.3, 0.6, 0.7]) for (const fx of [0.5, 0.35, 0.65, 0.2, 0.8]) {
			const x = innerWidth * fx, y = innerHeight * fy;
			if (document.elementFromPoint(x, y)?.tagName === "CANVAS") return [x, y];
		}
		return null;
	});
	if (!at) throw new Error("the canvas is covered; a dialog is probably open");
	await page.mouse.move(at[0], at[1]);
	await page.mouse.down();
	await page.mouse.up();
	if (!(await page.evaluate(() => Boolean(document.pointerLockElement)))) throw new Error("the canvas click did not take the pointer lock");
}

export async function run(cmd: string[]): Promise<string> {
	const p = Bun.spawn(cmd, { stdout: "ignore", stderr: "pipe" });
	const err = await new Response(p.stderr).text();
	if ((await p.exited) !== 0) throw new Error(`${cmd[0]} failed: ${err.slice(-600)}`);
	return err;
}

/** Breaks a wide hole into every `every`-th wall, every `every`-th piece of furniture and patches of the ceilings, and lets the pieces settle. Needs attachEngine. Returns the number of openings between rooms. */
export async function breakOffice(page: { evaluate: (f: (every: number) => Promise<number>, every: number) => Promise<number> }, every = 2): Promise<number> {
	return page.evaluate(async (every: number) => {
		const e = (window as any).__ENGINE, walls = e.walls.damage.walls, dir = e.camera.position.clone();
		for (const w of [...walls].filter((q: any, i: number) => q.y0 === 0 && i % every === 0)) {
			dir.set(w.alongX ? 0 : 1, 0, w.alongX ? 1 : 0);
			for (const v of [0.4, 1.2]) for (const f of [0.35, 0.5, 0.65]) {
				const u = w.length * f, point = w.alongX ? { x: w.u0 + u, y: v, z: w.mid } : { x: w.mid, y: v, z: w.u0 + u };
				e.walls.strike({ wall: walls[w.index], u, v, point, normal: { x: -dir.x, y: 0, z: -dir.z }, dist: 1, concrete: false }, dir, "heavy");
			}
		}
		e.heavies.things.flatMap((a: any) => a.cells).forEach((c: any, i: number) => {
			dir.set(i % 4 < 2 ? 1 : -1, 0, 0.2);
			if (i % every === 0) e.heavies.show(c, dir.clone(), false, e.ledger.fell(c.key, e.heavies.home(c), [dir.x, 0, dir.z]), 0.5);
		});
		const l = e.layout, o = dir.clone(), up = dir.clone().set(0.02, 1, 0.03).normalize();
		for (const r of [l.lobby, l.corridor, l.bossOffice, l.weaponsRoom, l.coffeeRoom, ...l.rooms, ...l.conferenceRooms]) for (const f of [0.3, 0.45, 0.7]) {
			const h = e.wrecks.raycast(o.set(r.minX + (r.maxX - r.minX) * f, 2, r.minZ + (r.maxZ - r.minZ) * f), up, 3);
			if (h) e.wrecks.heavyHit(h, up, "heavy");
		}
		for (let i = 0; i < 12; i++) await (window as any).__H.pump(60);
		return e.walls.damage.openings().length;
	}, every);
}

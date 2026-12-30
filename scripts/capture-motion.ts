/**
 * Motion evidence from any build: JPEG frames, one mp4, contact sheets and a per-frame camera CSV per clip.
 *   bun scripts/capture-motion.ts --web dist/web --out <dir> [--only lobby-walk,hit-bat] [--hud] [--list]
 * Game time is virtual: 2 physics steps of 1/60 s per saved frame, so each clip plays at 30 fps.
 * Movement, look, pick-up and attacks use real key and mouse events. Agent walks and tube messages use
 * engine hooks for the start only. Frames come from the WebGL canvas; --hud takes page screenshots (slower).
 * CSV draw_ms = real time of the drawn step including GPU read-back: use it only to find hitches, not as a frame time.
 * <clip>-sheet.jpg = 16 consecutive frames around the key moment. <clip>-overview.jpg = 16 frames over the full clip.
 */
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { GPU_ARGS, chromium, gpuLock, openOffice, serveWeb } from "./lib-harness.ts";
import { ROOT, arg, attachEngine, focusGame, run, withInit } from "./lib-evidence.ts";

const W = 1280, H = 720;
const OUT = resolve(arg("out", join(ROOT, "tmp-motion")));
const hud = process.argv.includes("--hud");
type V3 = [number, number, number];
type Check = [string, boolean];
const smooth = (t: number) => t * t * (3 - 2 * t);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

let page: any;
let radPerPx = 0.0022;

class Clip {
	n = 0;
	mark = 0;
	luma: number[] = [];
	change: number[] = [];
	rows: any[] = [];
	private label = "";
	private writes: Promise<unknown>[] = [];
	constructor(readonly name: string, readonly dir: string) {}
	event(label: string) { this.label = this.label ? `${this.label}+${label}` : label; }
	/** The contact sheet starts here (plus an offset in frames). */
	markHere(offset = 0) { this.mark = Math.max(0, this.n + offset); }
	/** Save n frames. look(i) gives the mouse movement in px for frame i; cam() overrides the camera. */
	async frames(n: number, opt: { look?: (i: number) => [number, number]; cam?: () => Promise<void> } = {}) {
		for (let i = 0; i < n; i++) {
			await opt.cam?.();
			const [dx, dy] = opt.look?.(i) ?? [0, 0];
			const r = await page.evaluate(async ([dx, dy, grab]: any) => {
				const w = window as any, ev = w.__EV, clock = w.__H, gl = document.querySelector("canvas")!;
				// The first step is never seen, so it runs the full simulation but skips the draw.
				const R = w.__ENGINE.renderer, draw = R?.render;
				if (R) R.render = () => {};
				ev.look(dx / 2, dy / 2); clock.pump(1);
				if (R) R.render = draw;
				const r0 = clock.realNow();
				ev.look(dx / 2, dy / 2); const settled = clock.pump(1);
				// The WebGL buffer is only readable in the task that drew it.
				const c = (ev.shot ??= new OffscreenCanvas(1280, 720)), s = (ev.small ??= new OffscreenCanvas(32, 18));
				const sx = s.getContext("2d", { willReadFrequently: true })!;
				c.getContext("2d")!.drawImage(gl, 0, 0, c.width, c.height);
				sx.drawImage(c, 0, 0, 32, 18);
				const px = sx.getImageData(0, 0, 32, 18).data, l = new Float32Array(576);
				let luma = 0, change = 0;
				for (let i = 0; i < 576; i++) { l[i] = 0.2126 * px[i * 4]! + 0.7152 * px[i * 4 + 1]! + 0.0722 * px[i * 4 + 2]!; luma += l[i]! / 576; if (ev.last) change += Math.abs(l[i]! - ev.last[i]) / 576; }
				ev.last = l;
				const pose = ev.pose(), t = clock.now, real = clock.realNow() - r0;
				let jpg = "";
				if (grab) {
					const u = new Uint8Array(await (await c.convertToBlob({ type: "image/jpeg", quality: 0.9 })).arrayBuffer());
					for (let i = 0; i < u.length; i += 8192) jpg += String.fromCharCode(...u.subarray(i, i + 8192));
					jpg = btoa(jpg);
				}
				await settled;
				return { pose, t, real, luma, change, jpg };
			}, [dx, dy, !hud]);
			const file = join(this.dir, `f-${String(this.n).padStart(4, "0")}.jpg`);
			this.writes.push(hud ? await page.screenshot({ path: file, type: "jpeg", quality: 90 }) : Bun.write(file, Buffer.from(r.jpg, "base64")));
			this.luma.push(r.luma);
			this.change.push(r.change);
			this.rows.push({ t: r.t, real: r.real, event: this.label, ...r.pose });
			this.label = "";
			this.n++;
		}
	}
	/** Turn with mouse movement, eased like a hand. Angles in radians, + = left / up. */
	async turn(yaw: number, pitch: number, n: number) {
		const px = (a: number, i: number) => (-a / radPerPx) * (smooth((i + 1) / n) - smooth(i / n));
		await this.frames(n, { look: (i) => [px(yaw, i), px(pitch, i)] });
	}
	async aim(p: V3, n: number) { const [y, q] = await aimDelta(p); await this.turn(y, q, n); }
	async finish() {
		await Promise.all(this.writes);
		const t0 = this.rows[0]?.t ?? 0, f = (v: number) => v.toFixed(5);
		await Bun.write(join(OUT, `${this.name}.csv`), ["frame,time_s,x,y,z,yaw_rad,pitch_rad,roll_rad,fov_deg,draw_ms,event",
			...this.rows.map((r, i) => [i, f((r.t - t0) / 1000), f(r.x), f(r.y), f(r.z), f(r.yaw), f(r.pitch), f(r.roll), r.fov.toFixed(2), r.real.toFixed(1), r.event].join(","))].join("\n") + "\n");
	}
}

const debug = (fn: string, ...a: any[]) => page.evaluate(([fn, a]: any) => (window as any).__PULSAR_OFFICE_DEBUG__[fn](...a), [fn, a]);
const setCam = (p: V3, look: V3) => debug("setCamera", p, look);
const pump = (n: number, dt = 1000 / 60) => page.evaluate(([n, dt]: any) => (window as any).__H.pump(n, dt), [n, dt]);
const pose = () => page.evaluate(() => (window as any).__EV.pose());
const agent = (id: string) => page.evaluate((id: string) => (window as any).__EV.agent(id), id);
const equipped = () => page.evaluate(() => (window as any).__ENGINE.getWeaponState().equipped);
const key = page_key("down"), keyUp = page_key("up");
function page_key(k: "down" | "up") { return (c: string) => page.keyboard[k](c); }

async function aimDelta([x, y, z]: V3): Promise<[number, number]> {
	const c = await pose(), dx = x - c.x, dy = y - c.y, dz = z - c.z;
	return [wrap(Math.atan2(-dx, -dz) - c.yaw), Math.atan2(dy, Math.hypot(dx, dz)) - c.pitch];
}
/** Unarmed, no modal, keys up, pointer locked. Every clip starts and ends here. */
async function reset() {
	for (const k of ["KeyW", "KeyA", "KeyS", "KeyD", "ShiftLeft", "Space"]) await keyUp(k);
	await page.mouse.up(); await page.mouse.up({ button: "right" });
	await page.keyboard.press("Escape");
	await debug("equipWeapon", null);
	await pump(4);
	if (!(await page.evaluate(() => Boolean(document.pointerLockElement)))) await focusGame(page);
	await pump(4);
}
/** Stand still at a place; 45 steps let velocity, bob and shadows settle. */
async function stand(p: V3, look: V3) { await setCam(p, look); await pump(45); await setCam(p, look); await pump(3); }
async function measureMouse() {
	await stand([3.2, 1.68, 3.6], [3.2, 1.68, -4]);
	const a = (await pose()).yaw;
	await page.evaluate(() => (window as any).__EV.look(-100, 0));
	await pump(24);
	const got = Math.abs(wrap((await pose()).yaw - a)) / 100;
	if (got < 1e-5) throw new Error("mouse movement does not turn the camera");
	radPerPx = got;
}

/** Camera on a tripod in front of a walking agent. It only turns, so foot skate stays visible. Cuts when the agent has passed. */
function tripod(id: string) {
	let spot: V3 | null = null, prev: any = null, hx = 0, hz = 1;
	return async () => {
		const a = await agent(id);
		if (!a) return;
		const step = prev ? Math.hypot(a.x - prev.x, a.z - prev.z) : 0;
		if (step > 0.004) { hx = (a.x - prev.x) / step; hz = (a.z - prev.z) / step; }
		prev = a;
		const d = spot ? Math.hypot(a.x - spot[0], a.z - spot[2]) : 99;
		const ahead = spot ? (spot[0] - a.x) * hx + (spot[2] - a.z) * hz : -1;
		if (!spot || d > 6.5 || (step > 0.004 && ahead < -1.6)) spot = await clearSpot(a, hx, hz) ?? spot ?? [a.x, 1.45, a.z + 2];
		await setCam(spot, [a.x, 0.92, a.z]);
	};
}
/** A free place near the agent with an open line to it: in front if possible, else to the side or behind. */
const clearSpot = (a: any, hx: number, hz: number): Promise<V3 | null> => page.evaluate(([ax, az, hx, hz]: any) => {
	const boxes = (window as any).__PULSAR_OFFICE_DEBUG__.getLayout().colliders as any[];
	const free = (x: number, z: number, pad: number) => !boxes.some((b) => x > b.minX - pad && x < b.maxX + pad && z > b.minZ - pad && z < b.maxZ + pad);
	for (const [f, r] of [[3.4, 0.9], [3.4, -0.9], [2.6, 0.8], [2.6, -0.8], [1.6, 2], [1.6, -2], [0.4, 2.4], [0.4, -2.4], [-2.4, 0.8], [-2.4, -0.8], [2, 0]] as const) {
		const x = ax + hx * f - hz * r, z = az + hz * f + hx * r;
		let ok = free(x, z, 0.4);
		for (let t = 0.15; ok && t < 1; t += 0.05) ok = free(x + (ax - x) * t, z + (az - z) * t, 0.02);
		if (ok) return [x, 1.45, z] as any;
	}
	return null;
}, [a.x, a.z, hx, hz]);
const moved = (c: Clip, a = 0, b = c.n - 1) => Math.hypot(c.rows[b].x - c.rows[a].x, c.rows[b].z - c.rows[a].z);
const turned = (c: Clip) => c.rows.slice(1).reduce((s, r, i) => s + Math.abs(wrap(r.yaw - c.rows[i].yaw)), 0);

const RACK: Record<string, number> = { bat: 0, saw: 1, gun: 2 };
/** Walk up to the rack, take the weapon with E, turn into the room, then attack. */
async function rackClip(c: Clip, kind: "bat" | "saw" | "gun", attack: () => Promise<void>): Promise<Check[]> {
	const p = await page.evaluate((i: number) => (window as any).__PULSAR_OFFICE_DEBUG__.getLayout().weaponsRoom.pickups[i].pos, RACK[kind]!);
	await stand([p.x + 3.2, 1.68, p.z], [p.x, p.y + 0.1, p.z]);
	await key("KeyW"); c.event("walk"); await c.frames(13); await keyUp("KeyW");
	await c.frames(6);
	await page.keyboard.press("KeyE"); c.event("press-E");
	await c.frames(18);
	const got = await equipped();
	await c.turn(kind === "saw" ? -1.9 : 1.9, 0.1, 14);
	await attack();
	return [[`${kind} in hand after E`, got === kind], ["walked to rack", moved(c, 0, 18) > 0.8]];
}
/** Hit a seated agent with real clicks until the ragdoll starts, then watch it for 1.6 s. */
async function hitClip(c: Clip, kind: "bat" | "saw" | "gun", dist: number): Promise<Check[]> {
	const used = usedTargets;
	const t = await page.evaluate((used: string[]) => {
		const D = (window as any).__PULSAR_OFFICE_DEBUG__, l = D.getLayout();
		const seated = D.getAgentPositions().filter((p: any) => p.locomotion === "seated" && !used.includes(p.agentId));
		for (const p of seated) { const d = l.rooms.flatMap((r: any) => r.desks).find((d: any) => d.agentId === p.agentId); if (d) return { id: p.agentId, seat: d.seatPos, term: d.terminalPos }; }
		return null;
	}, used);
	if (!t) return [["a seated agent is available", false]];
	used.push(t.id);
	const fx = t.term.x - t.seat.x, fz = t.term.z - t.seat.z, l = Math.hypot(fx, fz);
	// Behind the chair and to one side, so the desk does not hide the fall.
	const at: V3 = [t.seat.x - (fx / l) * dist + (fz / l) * dist * 0.45, 1.68, t.seat.z - (fz / l) * dist - (fx / l) * dist * 0.45];
	const chest: V3 = [t.seat.x, 1.12, t.seat.z];
	const headPos = (): Promise<V3 | null> => page.evaluate((id: string) => { const h = (window as any).__ENGINE.getAgentHeadPos(id); return h ? [h.x, h.y, h.z] : null; }, t.id);
	await stand(at, chest);
	await debug("equipWeapon", kind);
	await pump(24);
	await setCam(at, chest);
	await c.frames(4);
	await c.aim((kind === "gun" ? await headPos() : null) ?? chest, 5);
	let hits = 0, a = await agent(t.id);
	for (; hits < 10 && !a?.ragdoll; hits++) {
		await page.mouse.down(); c.event("mouse-down");
		if (kind === "bat") await c.frames(10); // hold for a charged swing
		c.markHere(-2);
		await page.mouse.up(); c.event("mouse-up");
		await c.frames(kind === "bat" ? 3 : 1);
		a = await agent(t.id);
		if (!a?.ragdoll) { await c.frames(5); await c.aim(await headPos() ?? chest, 5); }
	}
	c.event(`ragdoll-${t.id}`);
	const peak = Boolean(a?.ragdoll);
	await c.frames(4);
	// The eyes follow the body with a short lag.
	for (let i = 0; i < 44; i++) {
		const h = await headPos(), [y, q] = h ? await aimDelta([h[0], Math.min(h[1], 1), h[2]]) : [0, 0];
		await c.frames(1, { look: () => [(-y * 0.16) / radPerPx, (-q * 0.16) / radPerPx] });
	}
	return [[`${t.id} is a ragdoll after ${hits} attack(s), state ${a?.combat}, hp ${a?.hp}`, peak]];
}
const usedTargets: string[] = [];

const CLIPS: Record<string, { shows: string; go: (c: Clip) => Promise<Check[]> }> = {
	"lobby-walk": { shows: "W walk, stop, mouse turn 90 degrees, strafe; sheet = the stop", go: async (c) => {
		await stand([3.2, 1.68, 3.6], [3.2, 1.55, -4]);
		await c.frames(5); await key("KeyW"); c.event("W"); await c.frames(40);
		await keyUp("KeyW"); c.event("stop"); c.markHere(-3); await c.frames(16);
		const walk = moved(c);
		c.event("turn"); await c.turn(Math.PI / 2, 0, 18); await c.frames(4);
		await key("KeyA"); c.event("strafe"); await c.frames(12); await keyUp("KeyA"); await c.frames(8);
		return [[`walked ${walk.toFixed(1)} m`, walk > 2.4], ["turned about 90 degrees", Math.abs(turned(c) - Math.PI / 2) < 0.25]];
	} },
	"lobby-jump": { shows: "run-up jump and landing; sheet = the landing", go: async (c) => {
		await stand([3.2, 1.68, 3.6], [3.2, 1.45, -4]);
		await key("KeyW"); await c.frames(12);
		const y0 = c.rows[c.n - 1].y, a = c.n;
		await key("Space"); c.event("space"); await c.frames(1); await keyUp("Space");
		await c.frames(24);
		await keyUp("KeyW"); await c.frames(20);
		const ys = c.rows.map((r) => r.y), top = ys.indexOf(Math.max(...ys));
		const land = c.rows.findIndex((r, i) => i > top && r.y <= y0 + 0.02);
		c.mark = Math.max(0, land - 6);
		return [[`rose ${(ys[top]! - y0).toFixed(2)} m, landed ${land - a} frames after take-off`, ys[top]! - y0 > 0.3 && land > 0]];
	} },
	"corridor-sprint": { shows: "Shift+W sprint, hard stop, mouse turn 180 degrees, walk back; sheet = the stop", go: async (c) => {
		await stand([0.3, 1.68, -6.5], [0, 1.5, -40]);
		await c.frames(4); await key("ShiftLeft"); await key("KeyW"); c.event("sprint"); await c.frames(42);
		await keyUp("KeyW"); await keyUp("ShiftLeft"); c.event("stop"); c.markHere(-3); await c.frames(16);
		const d = moved(c);
		c.event("turn"); await c.turn(Math.PI, 0, 18);
		await key("KeyW"); c.event("walk"); await c.frames(18); await keyUp("KeyW");
		return [[`sprinted ${d.toFixed(1)} m`, d > 7], ["turned about 180 degrees", Math.abs(turned(c) - Math.PI) < 0.35]];
	} },
	"agent-boss": { shows: "agent carries a folder through the lobby to the boss desk and puts it down (start by hook)", go: async (c) => {
		const id = "demo-casey"; // work is done, so the demo does not call this agent back
		await debug("triggerDeliverFolder", id, 0.74);
		await pump(6);
		const a = await agent(id), cam = tripod(id);
		await cam(); await pump(2); await cam();
		c.event(`${id}-walks`); c.markHere(18);
		let left = 0;
		for (let i = 0; i < 230 && left < 24; i++) { await c.frames(1, { cam }); if ((await agent(id)).loco !== "walking-to-boss" && !left++) c.event("at-desk"); }
		const b = await agent(id), d = Math.hypot(b.x - a.x, b.z - a.z);
		return [[`agent walked ${d.toFixed(1)} m, now ${b.loco}`, d > 2.5 && b.loco === "at-boss-desk"]];
	} },
	"agent-coffee": { shows: "agent walks into the coffee room (first part), then stops at a table (second part); start by hook", go: async (c) => {
		const id = "demo-casey";
		const go = await page.evaluate((id: string) => {
			const E = (window as any).__ENGINE, l = (window as any).__PULSAR_OFFICE_DEBUG__.getLayout();
			if (!/coffee/.test((window as any).__EV.agent(id).loco)) E.characters.startGoToCoffee(id, l, 0);
			const slot = E.characters.getActor(id).coffeeSlotIndex;
			return { door: l.coffeeRoom.door.pos, slot: l.coffeeRoom.socialSlots[Math.max(0, slot)] };
		}, id);
		const table = go.slot.pos ?? go.slot, cam = tripod(id);
		const until = async (p: any, r: number) => { for (let i = 0; i < 60; i++) { const a = await agent(id); if (a.loco === "coffee-social" || Math.hypot(a.x - p.x, a.z - p.z) < r) return; await pump(5, 50); } };
		await setCam([0, 1.68, -9], [0, 1, -5]);
		await until(go.door, 2);
		await cam(); await pump(2); await cam();
		c.event(`${id}-door`); c.markHere(14);
		await c.frames(55, { cam });
		await until(table, 1.5);
		c.event(`${id}-table`);
		await c.frames(65, { cam });
		const b = await agent(id);
		return [[`agent is ${b.loco}`, b.loco === "coffee-social"], ["agent entered the room", b.x > go.door.x + 1]];
	} },
	tube: { shows: "pneumatic message from desk to desk through the corridor (start by hook)", go: async (c) => {
		const start = await page.evaluate(() => {
			const w = window as any, E = w.__ENGINE, l = w.__PULSAR_OFFICE_DEBUG__.getLayout();
			const before = new Set<string>(); E.scene.traverse((o: any) => before.add(o.uuid));
			E.handleMessageEvent({ id: "ev-1", fromId: "demo-helly", fromName: "Helly", toIds: ["demo-dylan"], toLabel: "Dylan", body: "Refinement file is ready for review.", priority: "urgent", at: Date.now(), kind: "agent" });
			const added: any[] = []; E.scene.traverse((o: any) => { if (o.isGroup && !before.has(o.uuid)) added.push(o); });
			w.__EV.capsule = added[0] ?? null;
			const seatZ = (id: string) => l.rooms.flatMap((r: any) => r.desks).find((d: any) => d.agentId === id).seatPos.z;
			return w.__EV.capsule ? { dirZ: Math.sign(seatZ("demo-dylan") - seatZ("demo-helly")), rooms: l.rooms.map((r: any) => ({ minX: r.minX, maxX: r.maxX, minZ: r.minZ, maxZ: r.maxZ, v: r.vantagePos })) } : null;
		});
		if (!start) return [["a capsule started", false]];
		const { rooms, dirZ } = start;
		let spot: V3 | null = null, zone = -2, last: V3 = [0, 2, 0], first: V3 | null = null;
		const cam = async () => {
			const p = await page.evaluate(() => { const o = (window as any).__EV.capsule; return o.parent ? [o.position.x, o.position.y, o.position.z] : null; }) as V3 | null;
			if (p) { first ??= p; last = p; }
			const inRoom = rooms.findIndex((r: any) => last[0] >= r.minX && last[0] <= r.maxX && last[2] >= r.minZ && last[2] <= r.maxZ);
			if (p && inRoom !== zone) {
				zone = inRoom;
				spot = inRoom >= 0 ? [rooms[inRoom].v.x, 1.68, rooms[inRoom].v.z] : [last[0] > 0 ? -0.6 : 0.6, 1.68, last[2] + dirZ * 6];
				c.event(inRoom >= 0 ? "in-wing" : "in-corridor");
				if (inRoom < 0) c.markHere(4);
			}
			await setCam(spot!, last);
		};
		await cam();
		await c.frames(130, { cam });
		const d = first ? Math.hypot(last[0] - first[0], last[2] - first[2]) : 0;
		return [[`capsule travelled ${d.toFixed(1)} m`, d > 4]];
	} },
	"take-bat": { shows: "take the bat with E, light swing, charged swing", go: (c) => rackClip(c, "bat", async () => {
		await page.mouse.down(); c.event("swing"); await c.frames(1); c.markHere(-1); await page.mouse.up(); await c.frames(15);
		await page.mouse.down(); c.event("charge"); await c.frames(12); await page.mouse.up(); c.event("heavy-swing"); await c.frames(18);
	}) },
	"take-saw": { shows: "take the saw with E, two slashes", go: (c) => rackClip(c, "saw", async () => {
		for (let i = 0; i < 2; i++) { if (!i) c.markHere(-1); await page.mouse.down(); c.event("slash"); await c.frames(1); await page.mouse.up(); await c.frames(12); }
	}) },
	"take-gun": { shows: "take the gun with E, three shots, aim, one aimed shot, reload with R", go: (c) => rackClip(c, "gun", async () => {
		for (let i = 0; i < 3; i++) { if (!i) c.markHere(-1); await page.mouse.down(); c.event("shot"); await c.frames(1); await page.mouse.up(); await c.frames(6); }
		await page.mouse.down({ button: "right" }); c.event("aim"); await c.frames(12);
		await page.mouse.down(); c.event("shot"); await c.frames(1); await page.mouse.up(); await c.frames(7);
		await page.mouse.up({ button: "right" }); await page.keyboard.press("KeyR"); c.event("reload"); await c.frames(26);
	}) },
	"hit-saw": { shows: "slash a seated agent until the ragdoll; sheet = last hit", go: (c) => hitClip(c, "saw", 1.6) },
	"hit-bat": { shows: "charged bat hit on a seated agent; sheet = the hit", go: (c) => hitClip(c, "bat", 1.9) },
	"hit-gun": { shows: "shoot a seated agent until the ragdoll; sheet = last hit", go: (c) => hitClip(c, "gun", 2.6) },
};

if (process.argv.includes("--list")) { for (const [n, c] of Object.entries(CLIPS)) console.log(`${n.padEnd(16)} ${c.shows}`); process.exit(0); }
const only = arg("only").split(",").filter(Boolean);
const unknown = only.filter((n) => !CLIPS[n]);
if (unknown.length) throw new Error(`unknown clip: ${unknown.join(", ")} (use --list)`);

await mkdir(OUT, { recursive: true });
const server = serveWeb(resolve(arg("web", join(ROOT, "dist/web"))));
const release = await gpuLock();
const t0 = performance.now(), secs = () => ((performance.now() - t0) / 1000).toFixed(1);
const errors: string[] = [], encodes: Array<() => Promise<unknown>> = [], report: any[] = [];
const browser = await chromium.launch({ headless: true, args: GPU_ARGS });
try {
	page = await openOffice(withInit(browser), `http://127.0.0.1:${server.port}`, W, H, 1, errors);
	await attachEngine(page);
	await focusGame(page);
	await measureMouse();
	console.log(`ready ${secs()}s, mouse ${radPerPx.toFixed(5)} rad/px`);
	for (const [name, def] of Object.entries(CLIPS)) {
		if (only.length && !only.includes(name)) continue;
		const dir = join(OUT, "frames", name);
		await rm(dir, { recursive: true, force: true });
		await mkdir(dir, { recursive: true });
		const c = new Clip(name, dir);
		let checks: Check[] = [];
		try { await reset(); await page.evaluate(() => { (window as any).__EV.last = null; }); checks = await def.go(c); }
		catch (e) { checks.push([`script error: ${String(e).slice(0, 300)}`, false]); }
		finally { await reset().catch(() => {}); }
		if (!c.n) { report.push({ clip: name, ok: false, checks }); console.log(`FAILED ${name}`, checks); continue; }
		await c.finish();
		const still = c.change.slice(1).filter((v) => v < 0.02).length / Math.max(1, c.n - 1);
		checks.push([`no black frame (darkest mean luma ${Math.min(...c.luma).toFixed(0)}/255)`, Math.min(...c.luma) > 12]);
		checks.push([`picture moves (${(still * 100).toFixed(0)}% still frames)`, still < 0.6]);
		const ok = checks.every(([, v]) => v), mark = Math.max(0, Math.min(c.mark, c.n - 16));
		report.push({ clip: name, shows: def.shows, ok, frames: c.n, seconds: c.n / 30, sheetFrom: mark, sheetTo: mark + 15, checks: checks.map(([k, v]) => `${v ? "ok" : "FAILED"}: ${k}`) });
		console.log(`${ok ? "ok    " : "FAILED"} ${name} ${c.n} frames @${secs()}s | ${checks.map(([k, v]) => (v ? k : `FAILED ${k}`)).join(" | ")}`);
		const src = join(dir, "f-%04d.jpg"), ff = (...a: string[]) => run(["ffmpeg", "-y", "-v", "error", ...a]);
		const tile = ["-frames:v", "1", "-q:v", "3"];
		encodes.push(
			() => ff("-framerate", "30", "-i", src, "-c:v", "libx264", "-preset", "superfast", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", join(OUT, `${name}.mp4`)),
			() => ff("-start_number", String(mark), "-i", src, "-vf", "scale=480:-1,tile=4x4:padding=4", ...tile, join(OUT, `${name}-sheet.jpg`)),
			() => ff("-i", src, "-vf", `select=not(mod(n\\,${Math.max(1, Math.floor(c.n / 16))})),scale=480:-1,tile=4x4:padding=4`, ...tile, join(OUT, `${name}-overview.jpg`)),
		);
	}
} finally {
	await Promise.race([browser.close(), Bun.sleep(2500)]);
	server.stop(true);
	release();
}
console.log(`captured ${secs()}s`);
const failed = (await Promise.allSettled(encodes.map((f) => f()))).filter((r) => r.status === "rejected") as PromiseRejectedResult[];
for (const f of failed) console.log("encode:", String(f.reason));
// A run with --only updates its own clips and keeps the others.
const file = Bun.file(join(OUT, "manifest.json"));
const old = (await file.exists()) ? (await file.json()).clips ?? [] : [];
const order = Object.keys(CLIPS);
await Bun.write(file, JSON.stringify({
	input: "real key and mouse-button events; mouse movement as MouseEvents under an emulated pointer lock; speech off",
	clips: [...old.filter((o: any) => !report.some((r) => r.clip === o.clip)), ...report].sort((a: any, b: any) => order.indexOf(a.clip) - order.indexOf(b.clip)),
	pageErrors: errors,
}, null, 2));
console.log(`done ${secs()}s -> ${OUT} page errors=${errors.length}`, errors.slice(0, 4));
process.exit(errors.length || failed.length || report.some((r) => !r.ok) ? 1 : 0);

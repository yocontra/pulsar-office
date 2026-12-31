#!/usr/bin/env bun
/**
 * Does room culling hide anything that the player can see? Every room, two places, eight directions: the same frozen
 * frame is drawn with and without culling, and the two pictures must match.
 *   bun scripts/cull-check.ts [--web dist/web] [--out <dir for the failed pairs>] [--broken]
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { attachEngine, breakOffice, withInit } from "./lib-evidence.ts";
import { chromium, GPU_ARGS, gpuLock, openOffice, serveWeb, settleLight } from "./lib-harness.ts";

const arg = (n: string, d = "") => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? (process.argv[i + 1] ?? "") : d; };
const out = arg("out"), W = 960, H = 540;
if (out) mkdirSync(out, { recursive: true });
const side = serveWeb(resolve(arg("web", "dist/web")));
const errors: string[] = [];
await gpuLock();
const browser = await chromium.launch({ headless: true, args: GPU_ARGS });
let bad = 0, n = 0;
try {
	const page = await openOffice(withInit(browser), `http://127.0.0.1:${side.port}`, W, H, 1, errors);
	if (process.argv.includes("--broken")) { await attachEngine(page); console.log("openings", await breakOffice(page)); }
	await settleLight(page); // the light meter changes the exposure once when it is ready
	const spots: Array<{ id: string; x: number; z: number }> = await page.evaluate((broken: boolean) => {
		const l = (window as any).__PULSAR_OFFICE_DEBUG__.getLayout();
		const rooms: Array<[string, any]> = [["lobby", l.lobby], ["corridor", l.corridor], ["boss", l.bossOffice], ["weapons", l.weaponsRoom], ["coffee", l.coffeeRoom],
			...l.conferenceRooms.map((r: any, i: number) => [`conf-${i}`, r]), ...l.rooms.map((r: any) => [r.id, r]),
			// Inside the service gaps, once one can get in.
			...(broken ? (window as any).__ENGINE.culling.graph.zones.filter((g: any) => g.id.startsWith("gap-")).map((g: any) => [g.id, g]) : [])];
		return rooms.flatMap(([id, r]) => [0.3, 0.75].map((k) => ({ id, x: r.minX + (r.maxX - r.minX) * k, z: r.minZ + (r.maxZ - r.minZ) * (1 - k) })));
	}, process.argv.includes("--broken"));
	for (const s of spots) {
		const got: Array<{ yaw: number; share: number; a: string; b: string }> = await page.evaluate(async ({ s, keep }: any) => {
			const D = (window as any).__PULSAR_OFFICE_DEBUG__, clock = (window as any).__H, gl = document.querySelector("canvas")!;
			const c = new OffscreenCanvas(480, 270), x = c.getContext("2d", { willReadFrequently: true })!;
			// The buffer is only readable in the task that drew it, so the pump is not awaited before the copy.
			const shot = async (bits: number) => {
				D.setDisabled(bits); await clock.pump(1, 0);
				const p = clock.pump(1, 0); x.drawImage(gl, 0, 0, 480, 270); const d = x.getImageData(0, 0, 480, 270).data; await p;
				let url = "";
				if (keep) { const u = new Uint8Array(await (await c.convertToBlob({ type: "image/jpeg" })).arrayBuffer()); for (const v of u) url += String.fromCharCode(v); url = btoa(url); }
				return { d, url };
			};
			const res = [];
			for (let i = 0; i < 8; i++) {
				const yaw = (i / 8) * Math.PI * 2;
				D.setCamera([s.x, 1.65, s.z], [s.x + Math.sin(yaw), 1.6, s.z + Math.cos(yaw)]);
				const a = await shot(0), b = await shot(256);
				let off = 0;
				for (let k = 0; k < a.d.length; k += 4) if (Math.abs(a.d[k]! - b.d[k]!) + Math.abs(a.d[k + 1]! - b.d[k + 1]!) + Math.abs(a.d[k + 2]! - b.d[k + 2]!) > 40) off++;
				res.push({ yaw, share: off / (a.d.length / 4), a: a.url, b: b.url });
			}
			D.setDisabled(0);
			return res;
		}, { s, keep: Boolean(out) });
		for (const g of got) {
			n++;
			if (g.share < 0.002) continue;
			bad++;
			console.log(`DIFFERENT ${s.id} x ${s.x.toFixed(1)} z ${s.z.toFixed(1)} yaw ${((g.yaw * 180) / Math.PI).toFixed(0)}: ${(g.share * 100).toFixed(2)} % of the picture`);
			if (out) for (const k of ["a", "b"] as const) await Bun.write(`${out}/${s.id}-${s.x.toFixed(0)}-${((g.yaw * 180) / Math.PI).toFixed(0)}-${k === "a" ? "culled" : "full"}.jpg`, Buffer.from(g[k], "base64"));
		}
	}
} finally {
	await Promise.race([browser.close(), Bun.sleep(2500)]);
	side.stop(true);
}
console.log(`${n} views, ${bad} different, page errors ${errors.length}`, errors.slice(0, 2));
process.exit(bad || errors.length ? 1 : 0);

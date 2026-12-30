/**
 * Traces how much room light each vertex of each worker receives, and writes web/public/models/body-shade.bin.
 * Run it again when a refiner-*.glb changes.   bun scripts/bake-body-shade.ts [--web dist/web] [--out <file>]
 * The game itself loads the models, so the vertex order is the one that the game draws.
 */
import { resolve } from "node:path";
import { packShade, shadeKey, traceShade } from "../web/src/engine/gi/BodyShade.ts";
import { GPU_ARGS, chromium, gpuLock, openOffice, serveWeb } from "./lib-harness.ts";
import { arg, attachEngine, withInit } from "./lib-evidence.ts";
const server = serveWeb(resolve(arg("web", "dist/web")));
await gpuLock();
const browser = await chromium.launch({ headless: true, args: GPU_ARGS });
type Part = { name: string; mats: string[]; pos: number[]; index: number[] };
const models: Part[][] = [];
try {
	const page = await openOffice(withInit(browser), `http://127.0.0.1:${server.port}`, 640, 360, 1, []);
	await attachEngine(page);
	for (let i = 0; i < 8; i++) {
		models.push(await page.evaluate((m: number) => {
			const scene = (window as any).__ENGINE.assets.models.refiners[m].scene, out: any[] = [];
			scene.updateMatrixWorld(true);
			scene.traverse((o: any) => {
				if (!o.isMesh) return;
				const g = o.geometry, n = g.userData.baseVertices ?? g.attributes.position.count, v = o.position.clone(), pos: number[] = [];
				for (let k = 0; k < n; k++) { o.getVertexPosition(k, v).applyMatrix4(o.matrixWorld); pos.push(v.x, v.y, v.z); }
				out.push({ name: o.name, mats: [o.material].flat().map((x: any) => x.name), pos, index: g.userData.baseIndex ?? g.index ? g.userData.baseIndex ?? Array.from(g.index.array) : pos.slice(0, n).map((_, k) => k) });
			});
			return out;
		}, i));
	}
} finally {
	await Promise.race([browser.close(), Bun.sleep(2000)]);
	server.stop(true);
}
const table = new Map<string, Uint8Array>(), t0 = performance.now();
for (const [m, parts] of models.entries()) {
	const pos: number[] = [], index: number[] = [], solid: number[] = [];
	for (const p of parts) {
		const base = pos.length / 3, name = p.mats.join().toLowerCase();
		const k = name.includes("glass") ? 0 : name.includes("opacity") ? 0.45 : 1;
		for (const v of p.pos) pos.push(v);
		for (const v of p.index) index.push(v + base);
		for (let t = 0; t < p.index.length / 3; t++) solid.push(k);
	}
	const shade = traceShade(new Float32Array(pos), new Uint32Array(index), new Float32Array(solid));
	let at = 0;
	const ys = pos.filter((_, i) => i % 3 === 1), row: string[] = [];
	for (const p of parts) {
		const n = p.pos.length / 3, part = shade.subarray(at, at + n);
		at += n;
		table.set(shadeKey(m, p.name, n), Uint8Array.from(part, (v) => Math.max(1, Math.round(Math.min(1, v) * 255))));
		const s = [...part].sort((a, b) => a - b);
		row.push(`${p.mats[0]!.slice(5)} ${s[n * 0.05 | 0]!.toFixed(2)}/${s[n >> 1]!.toFixed(2)}/${s[n * 0.95 | 0]!.toFixed(2)}`);
	}
	console.log(`refiner-${m}: height ${(Math.max(...ys) - Math.min(...ys)).toFixed(2)} m; ${row.join("  ")}`);
}
const data = packShade(table);
await Bun.write(resolve(arg("out", "web/public/models/body-shade.bin")), data);
console.log(`${table.size} meshes, ${(data.length / 1024).toFixed(0)} KB, traced in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
process.exit(0);

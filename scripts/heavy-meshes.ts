#!/usr/bin/env bun
/** Which meshes cost the most triangles in a view?  bun scripts/heavy-meshes.ts --views boss,lobby [--top 14] */
import { resolve } from "node:path";
import { chromium, getViews, GPU_ARGS, gpuLock, openOffice, serveWeb, setView } from "./lib-harness.ts";

const arg = (n: string, d = "") => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? (process.argv[i + 1] ?? "") : d; };
const side = serveWeb(resolve(arg("web", "dist/web")));
await gpuLock();
const browser = await chromium.launch({ headless: true, args: GPU_ARGS });
const page = await openOffice(browser, `http://127.0.0.1:${side.port}`, 960, 402, 1, []);
const views = await getViews(page);
for (const v of arg("views", "boss,lobby").split(",")) {
	await setView(page, views[v]!);
	const rows = await page.evaluate(async (top: number) => {
		await (window as any).__H.pump(3);
		let root = (window as any).__PULSAR_OFFICE_CHARACTERS__.group;
		while (root.parent) root = root.parent;
		const sum = new Map<string, { tris: number; draws: number }>();
		// Count what is really drawn in one frame, with repeats.
		const drawn: any[] = [], old = new Map<any, any>();
		root.traverse((o: any) => { if (o.isMesh) { old.set(o, o.onBeforeRender); o.onBeforeRender = function (...a: any[]) { drawn.push(o); old.get(o)?.apply(o, a); }; } });
		await (window as any).__H.pump(1);
		for (const [o, f] of old) o.onBeforeRender = f;
		drawn.forEach((o: any) => {
			const g = o.geometry, n = ((g.index?.count ?? g.attributes.position?.count ?? 0) / 3) * (o.isInstancedMesh ? o.count : 1);
			const path: string[] = []; for (let p = o; p && p !== root; p = p.parent) if (p.name) path.unshift(p.name);
			const mat = Array.isArray(o.material) ? "multi" : o.material.name || o.material.type;
			const k = `${path.slice(-3).join("/")} [${mat}]${o.isInstancedMesh ? ` x${o.count}` : ""}`;
			const s = sum.get(k) ?? { tris: 0, draws: 0 }; s.tris += n; s.draws++; sum.set(k, s);
		});
		const all = [...sum].sort((a, b) => b[1].tris - a[1].tris);
		return [`total ${Math.round(all.reduce((t, [, s]) => t + s.tris, 0))}`, ...all.slice(0, top).map(([k, s]) => `${String(Math.round(s.tris)).padStart(8)} ${String(s.draws).padStart(4)}  ${k}`)];
	}, Number(arg("top", "14")));
	console.log(`${v}\n${rows.join("\n")}`);
}
await Promise.race([browser.close(), Bun.sleep(2000)]);
side.stop(true);
process.exit(0);

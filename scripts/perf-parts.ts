/**
 * What does each part of the picture cost? One page, parts switched off in turn, rounds interleaved. Run it alone.
 *   bun scripts/perf-parts.ts --web <web> [--views lobby,boss] [--size 3440x1440]
 */
import { resolve } from "node:path";
import { GPU_ARGS, chromium, getViews, gpuLock, openOffice, serveWeb, setView, settleLight } from "./lib-harness.ts";

const arg = (n: string, d = "") => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? (process.argv[i + 1] ?? "") : d; };
const [w, h] = arg("size", "3440x1440").split("x").map(Number) as [number, number];
const PARTS: Array<[string, number]> = [["everything", 0], ["material order", 2048], ["4x multisampling", 8192], ["1 AO blur", 16384], ["glass-aware AO", 32768], ["- contact occlusion", 1], ["- reflections", 2], ["- AO pass", 8], ["- set dressing", 16], ["- people", 32], ["- room culling", 256], ["- multisampling", 512], ["+ full-res AO", 1024]];
const side = serveWeb(resolve(arg("web", "dist/web")));
const parts = arg("parts").split(",").filter(Boolean).map(Number);
if (parts.length) PARTS.splice(0, PARTS.length, ...PARTS.filter(([, b]) => b === 0 || parts.includes(b)));
const rounds = Number(arg("rounds", "3"));
const errors: string[] = [];
await gpuLock();
const browser = await chromium.launch({ headless: true, args: GPU_ARGS });
const q = (d: number[], p: number) => +[...d].sort((x, y) => x - y)[Math.floor(d.length * p)]!.toFixed(1);
try {
	const page = await openOffice(browser, `http://127.0.0.1:${side.port}`, w, h, 1, errors);
	await settleLight(page);
	const views = await getViews(page);
	for (const name of arg("views", "lobby,boss").split(",")) {
		await setView(page, views[name]!);
		const got = PARTS.map(() => [] as number[]);
		for (let r = 0; r < rounds; r++) for (let i = 0; i < PARTS.length; i++) {
			await page.evaluate((b: number) => { (window as any).__PULSAR_OFFICE_DEBUG__.setDisabled(b); (window as any).__H.pump(3); }, PARTS[i]![1]);
			got[i]!.push(...(await page.evaluate(() => (window as any).__H.sample(24))));
		}
		console.log(name);
		const draws = await page.evaluate(() => { const d = (window as any).__PULSAR_OFFICE_DEBUG__; const out: number[] = []; for (const b of [0, 256]) { d.setDisabled(b); (window as any).__H.pump(3); out.push(d.getStats().drawCalls, d.getStats().triangles); } d.setDisabled(0); return out; });
		console.log(`draw calls ${draws[0]} (without culling ${draws[2]}), triangles ${draws[1]} (${draws[3]})`);
		console.table(PARTS.map(([part], i) => ({ part, p10: q(got[i]!, 0.1), p50: q(got[i]!, 0.5) })));
	}
} finally {
	await Promise.race([browser.close(), Bun.sleep(2500)]);
	side.stop(true);
}
console.log("errors", errors.length, errors.slice(0, 3));
process.exit(errors.length ? 1 : 0);

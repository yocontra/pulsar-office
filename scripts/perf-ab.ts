/**
 * Interleaved A/B frame times at native resolution. Run it alone: parallel GPU work spoils the numbers.
 *   bun scripts/perf-ab.ts --a <web> --b <web> [--views lobby,face] [--size 3440x1440] [--frames 40] [--rounds 3]
 */
import { resolve } from "node:path";
import { GPU_ARGS, chromium, getViews, gpuLock, openOffice, serveWeb, settleLight, setView } from "./lib-harness.ts";

const arg = (n: string, d = "") => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? (process.argv[i + 1] ?? "") : d; };
const [w, h] = arg("size", "3440x1440").split("x").map(Number) as [number, number];
const only = arg("views", "lobby,corridor,room,face,boss,conference").split(",");
const frames = Number(arg("frames", "40")), rounds = Number(arg("rounds", "3"));
const sides = [arg("a"), arg("b")].filter(Boolean).map((p) => serveWeb(resolve(p)));
const errors: string[] = [];
const t0 = performance.now();
await gpuLock();
const browser = await chromium.launch({ headless: true, args: GPU_ARGS });
const q = (d: number[], p: number) => +[...d].sort((x, y) => x - y)[Math.floor(d.length * p)]!.toFixed(2);
try {
	const pages = await Promise.all(sides.map((s) => openOffice(browser, `http://127.0.0.1:${s.port}`, w, h, 1, errors)));
	const views = await Promise.all(pages.map((p) => getViews(p)));
	for (const p of pages) await settleLight(p);
	const rows: any[] = [];
	for (const name of only) {
		const got: number[][] = pages.map(() => []);
		for (let r = 0; r < rounds; r++) {
			for (let i = 0; i < pages.length; i++) {
				await pages[i].bringToFront();
				await setView(pages[i], views[i]![name]!);
				await pages[i].evaluate(() => (window as any).__H.pump(6));
				got[i]!.push(...(await pages[i].evaluate((n: number) => (window as any).__H.sample(n), frames)));
			}
		}
		const row: any = { view: name };
		got.forEach((d, i) => { const k = "AB"[i]; row[`${k} p10`] = q(d, 0.1); row[`${k} p50`] = q(d, 0.5); row[`${k} p95`] = q(d, 0.95); });
		rows.push(row);
	}
	console.table(rows);
	if (arg("json")) await Bun.write(arg("json"), JSON.stringify(rows, null, "\t"));
} finally {
	await Promise.race([browser.close(), Bun.sleep(2500)]);
	for (const s of sides) s.stop(true);
}
console.log(`done ${((performance.now() - t0) / 1000).toFixed(1)}s errors=${errors.length}`, errors.slice(0, 5));
process.exit(errors.length ? 1 : 0);

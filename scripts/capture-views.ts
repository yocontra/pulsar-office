/**
 * Repeatable stills from fixed views.
 *   bun scripts/capture-views.ts --web dist/web --out <dir> [--views lobby,room] [--shard 1/2] [--hud] [--size 1920x1080] [--off 0,1,8]
 *   --off: the same view once for each set of test bits (see setDisabled in OfficeEngine)
 */
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { GPU_ARGS, chromium, getViews, gpuLock, openOffice, serveWeb, settleLight, setView } from "./lib-harness.ts";

const arg = (n: string, d = "") => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? (process.argv[i + 1] ?? "") : d; };
const ROOT = join(import.meta.dir, "..");
const OUT = resolve(arg("out", join(ROOT, "tmp-captures")));
const only = arg("views").split(",").filter(Boolean);
const [shard, shards] = arg("shard", "1/1").split("/").map(Number) as [number, number];
const [w, h] = arg("size", "1920x1080").split("x").map(Number) as [number, number];
await mkdir(OUT, { recursive: true });
const server = serveWeb(resolve(arg("web", join(ROOT, "dist/web"))));
await gpuLock();
const browser = await chromium.launch({ headless: true, args: GPU_ARGS });
const errors: string[] = [];
const t0 = performance.now();
try {
	const page = await openOffice(browser, `http://127.0.0.1:${server.port}`, w, h, Number(arg("dpr", "1")), errors);
	console.log(`ready ${((performance.now() - t0) / 1000).toFixed(1)}s`);
	if (process.argv.includes("--bench")) console.log("gi bench", JSON.stringify(await page.evaluate(() => { const t = (window as any).__H.realNow(); const b = (window as any).__PULSAR_OFFICE_DEBUG__.benchmarkGi?.(); return { ...b, ms: (window as any).__H.realNow() - t }; })));
	if (!process.argv.includes("--hud")) await page.keyboard.press("u");
	if (process.argv.includes("--blackout")) {
		await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.togglePower());
		await page.evaluate(() => (window as any).__H.pump(480));
	}
	const picked = Object.entries(await getViews(page)).filter(([n]) => !only.length || only.includes(n)).filter((_, i) => i % shards === shard - 1);
	// Wait until the traced light is final, so that captures compare finished light only.
	console.log(`light settled after ${await settleLight(page)} frames`);
	const looksArg = process.argv.indexOf("--looks");
	const looks = looksArg > 0 ? process.argv[looksArg + 1]!.split(",").map((l) => l.split(":").map(Number)) : [null];
	const offs = arg("off", "0").split(",").map(Number);
	for (const look of looks) for (const [base, view] of picked) {
		const name = look ? `${base}@${look.join("-")}` : base;
		if (look) await page.evaluate((l: number[]) => (window as any).__PULSAR_OFFICE_DEBUG__.setLook(l[0], l[1]), look as number[]);
		await setView(page, view);
		// Multiples of 3 keep the captured frame on the shadow-refresh frame.
		await page.evaluate(() => (window as any).__H.pump(30));
		await setView(page, view);
		await page.evaluate(() => (window as any).__H.pump(3));
		const st = await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.getStats());
		for (const bits of offs) {
			if (offs.length > 1) await page.evaluate((b: number) => { (window as any).__PULSAR_OFFICE_DEBUG__.setDisabled(b); (window as any).__H.pump(3); }, bits);
			await page.screenshot({ path: join(OUT, bits ? `${name}-off${bits}.jpg` : `${name}.jpg`), type: "jpeg", quality: 93 });
		}
		console.log(`${name} calls=${st.drawCalls} tris=${st.triangles} ${st.bufferWidth}x${st.bufferHeight}`);
	}
} finally {
	await Promise.race([browser.close(), Bun.sleep(2500)]);
	server.stop(true);
}
console.log(`done ${((performance.now() - t0) / 1000).toFixed(1)}s errors=${errors.length}`, errors.slice(0, 5));
process.exit(errors.length ? 1 : 0);

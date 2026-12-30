/**
 * Close views of the large furniture, from fixed cameras.
 *   bun scripts/capture-props.ts --web dist/web --out <dir> [--views coat,fridge] [--size 1920x1080]
 */
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { GPU_ARGS, type View, chromium, getViews, gpuLock, openOffice, serveWeb, settleLight, setView } from "./lib-harness.ts";

const arg = (n: string, d = "") => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? (process.argv[i + 1] ?? "") : d; };
const OUT = resolve(arg("out", "tmp-captures")), only = arg("views").split(",").filter(Boolean);
const [w, h] = arg("size", "1920x1080").split("x").map(Number) as [number, number];
await mkdir(OUT, { recursive: true });
const server = serveWeb(resolve(arg("web", "dist/web")));
await gpuLock();
const browser = await chromium.launch({ headless: true, args: GPU_ARGS });
const errors: string[] = [];
try {
	const page = await openOffice(browser, `http://127.0.0.1:${server.port}`, w, h, 1, errors);
	page.on("console", (m: any) => { if (/\[office\]|shader|WebGL/i.test(m.text())) console.log(m.text().slice(0, 1500)); });
	await page.keyboard.press("u");
	const l = await page.evaluate(() => { const l = (window as any).__PULSAR_OFFICE_DEBUG__.getLayout(); const r = (q: any) => ({ minX: q.minX, maxX: q.maxX, minZ: q.minZ, maxZ: q.maxZ }); return { b: { ...r(l.bossOffice), dx: l.bossOffice.deskPos.x }, w: r(l.weaponsRoom), c: r(l.coffeeRoom) }; });
	const { b, w: a, c } = l;
	const views: Record<string, View> = {
		coat: [[b.maxX - 2.1, 1.5, -1.2], [b.maxX - 0.55, 1.15, -2.15]],
		sofa: [[b.minX + 3.5, 1.35, b.minZ + 2.5], [b.minX + 2.0, 0.42, b.minZ + 0.45]],
		cartons: [[b.dx - 1.5, 1.15, 2.7], [b.dx - 0.1, 0.25, 1.72]],
		clocks: [[b.maxX - 1.7, 1.75, 2.1], [b.maxX, 1.95, 2.5]],
		fridge: [[c.minX + 5.5, 1.5, c.minZ + 2.1], [c.minX + 6.55, 0.9, c.minZ + 0.4]],
		vending: [[c.minX + 5.2, 1.5, c.maxZ - 2.3], [c.minX + 7.05, 0.95, c.maxZ - 0.5]],
		"vending-side": [[c.minX + 5.0, 1.55, c.maxZ - 0.75], [c.minX + 7.05, 0.95, c.maxZ - 0.5]],
		bench: [[2.9, 1.3, -1.0], [4.8, 0.35, -2.4]],
		drawers: [[a.minX + 2.6, 1.3, 2.3], [a.minX + 0.9, 0.6, 1.3]],
		board: [[a.minX + 2.6, 1.6, 0.4], [a.minX + 0.2, 1.4, -0.9]],
	};
	const all = { ...(await getViews(page)), ...views };
	console.log(`light settled after ${await settleLight(page)} frames`);
	for (const [name, view] of Object.entries(all)) {
		if (only.length && !only.includes(name)) continue;
		await setView(page, view);
		await page.evaluate(() => (window as any).__H.pump(30));
		await setView(page, view);
		await page.evaluate(() => (window as any).__H.pump(3));
		const st = await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.getStats());
		await page.screenshot({ path: join(OUT, `${name}.jpg`), type: "jpeg", quality: 93 });
		console.log(`${name} calls=${st.drawCalls} tris=${st.triangles}`);
	}
} finally {
	await Promise.race([browser.close(), Bun.sleep(2500)]);
	server.stop(true);
}
console.log(`errors=${errors.length}`, errors.slice(0, 5));
process.exit(errors.length ? 1 : 0);

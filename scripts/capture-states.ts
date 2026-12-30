/**
 * Stills of states that a fixed camera alone does not show: a meeting, the overview, lamps shot out with the real gun.
 *   bun scripts/capture-states.ts --out <dir> [--web dist/web]
 */
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { GPU_ARGS, chromium, getViews, gpuLock, openOffice, serveWeb, setView, settleLight } from "./lib-harness.ts";
import { arg, attachEngine, focusGame, withInit } from "./lib-evidence.ts";
const OUT = resolve(arg("out", "tmp-captures"));
await mkdir(OUT, { recursive: true });
const server = serveWeb(resolve(arg("web", "dist/web")));
await gpuLock();
const browser = await chromium.launch({ headless: true, args: GPU_ARGS });
const errors: string[] = [];
try {
	const page = await openOffice(withInit(browser), `http://127.0.0.1:${server.port}`, 1920, 1080, 1, errors);
	await attachEngine(page);
	await settleLight(page);
	await page.keyboard.press("u");
	const pump = (n: number) => page.evaluate((k: number) => (window as any).__H.pump(k), n);
	const cam = (p: number[], l: number[]) => page.evaluate(([a, b]: number[][]) => (window as any).__PULSAR_OFFICE_DEBUG__.setCamera(a, b), [p, l]);
	const shot = (n: string) => page.screenshot({ path: join(OUT, `${n}.jpg`), type: "jpeg", quality: 92 });
	const views: any = await getViews(page);

	// Four lamps of one wing, shot from below with the pistol.
	const lamps: number[][] = await page.evaluate(() => {
		const E = (window as any).__ENGINE, r = E.layout.rooms[0];
		return E.arch.group.userData.lightPanels.filter((p: any) => p.x > r.minX && p.x < r.maxX && p.z > r.minZ && p.z < r.maxZ).slice(0, 4).map((p: any) => [p.x, p.y, p.z]);
	});
	await focusGame(page);
	await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.equipWeapon("gun"));
	await pump(60);
	for (const [i, [x, y, z]] of lamps.entries()) {
		await cam([x! + 1.4, 1.68, z! + 0.4], [x!, y!, z!]);
		await pump(6);
		await page.mouse.down(); await pump(3);
		if (i === 0) await shot("lamp-shot");
		await page.mouse.up(); await pump(40);
	}
	await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.equipWeapon(null));
	await pump(120); await settleLight(page);
	await setView(page, views.room); await pump(90); await setView(page, views.room); await pump(3);
	await shot("lamps-out");

	const room = await page.evaluate(() => (window as any).__ENGINE.layout.rooms[0].id);
	await page.evaluate((id: string) => (window as any).__PULSAR_OFFICE_DEBUG__.startMeeting(id), room);
	for (let i = 0; i < 12; i++) await pump(60);
	const c = await page.evaluate(() => { const r = (window as any).__ENGINE.layout.conferenceRooms[0]; return { x: r.tablePos.x, z: r.tablePos.z, minX: r.minX, maxX: r.maxX, maxZ: r.maxZ }; });
	await cam([c.x + 2.6, 1.68, c.z + 3], [c.x - 0.4, 0.95, c.z - 0.6]); await pump(6);
	await shot("meeting");

	await page.evaluate(() => (window as any).__PULSAR_OFFICE_DEBUG__.toggleOverview(true));
	await pump(150);
	await shot("overview");
} finally {
	await Promise.race([browser.close(), Bun.sleep(2000)]);
	server.stop(true);
}
console.log(`errors=${errors.length}`, errors.slice(0, 4));
process.exit(errors.length ? 1 : 0);

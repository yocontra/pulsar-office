/**
 * Rebuilds the floor many times and counts what stays on the GPU. Every count must stop growing.
 *   bun scripts/leak-check.ts [--web dist/web] [--rounds 6] [--broken]
 */
import { resolve } from "node:path";
import { GPU_ARGS, chromium, gpuLock, openOffice, serveWeb } from "./lib-harness.ts";
import { arg, attachEngine, breakOffice, withInit } from "./lib-evidence.ts";
const server = serveWeb(resolve(arg("web", "dist/web")));
await gpuLock();
const browser = await chromium.launch({ headless: true, args: GPU_ARGS });
const errors: string[] = [], rows: number[][] = [];
try {
	const page = await openOffice(withInit(browser), `http://127.0.0.1:${server.port}`, 640, 360, 1, errors);
	await attachEngine(page);
	if (process.argv.includes("--broken")) console.log("openings", await breakOffice(page));
	const rounds = Number(arg("rounds", "6"));
	for (let i = 0; i < rounds; i++) {
		rows.push(await page.evaluate(() => {
			const w = window as any, E = w.__ENGINE;
			// Look at every room, so that all lazy uploads are done before the count.
			const l = w.__PULSAR_OFFICE_DEBUG__.getLayout();
			E.rebuildWorld([...E.agentsById.values()], true);
			for (const r of [l.lobby, ...l.rooms, l.bossOffice, l.weaponsRoom, l.coffeeRoom, ...l.conferenceRooms, l.corridor]) {
				const x = (r.minX + r.maxX) / 2, z = (r.minZ + r.maxZ) / 2;
				for (const [dx, dz] of [[1, 0.1], [-1, 0.1], [0.1, 1], [0.1, -1]]) { w.__PULSAR_OFFICE_DEBUG__.setCamera([x, 1.7, z], [x + dx!, 1.5, z + dz!]); w.__H.pump(1); }
			}
			const m = E.renderer.info;
			return [m.memory.geometries, m.memory.textures, m.programs.length, -E.walls.damage.openings().length];
		}));
		console.log(`rebuild ${i + 1}: geometries ${rows[i]![0]}, textures ${rows[i]![1]}, programs ${rows[i]![2]}`);
	}
} finally {
	await Promise.race([browser.close(), Bun.sleep(2000)]);
	server.stop(true);
}
// The first rounds may still upload things for the first time.
const a = rows[Math.floor(rows.length / 2)]!, b = rows.at(-1)!;
const grew = b.map((v, i) => v - a[i]!);
console.log(`growth over the last ${Math.ceil(rows.length / 2) - 1} rebuilds: ${grew.join("/")}, page errors ${errors.length}`, errors.slice(0, 2));
process.exit(grew.some((g) => g > 0) || errors.length ? 1 : 0);

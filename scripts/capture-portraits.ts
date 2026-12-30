/**
 * Conversation-distance portraits of the workers where they are, in the light of their room.
 *   bun scripts/capture-portraits.ts --out <dir> [--web dist/web] [--max 6] [--side 0.5]
 */
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { GPU_ARGS, chromium, gpuLock, openOffice, serveWeb, settleLight } from "./lib-harness.ts";
import { arg, attachEngine, withInit } from "./lib-evidence.ts";
const OUT = resolve(arg("out", "tmp-captures"));
await mkdir(OUT, { recursive: true });
const server = serveWeb(resolve(arg("web", "dist/web")));
await gpuLock();
const browser = await chromium.launch({ headless: true, args: GPU_ARGS });
const errors: string[] = [];
let shots = 0;
try {
	const page = await openOffice(withInit(browser), `http://127.0.0.1:${server.port}`, 2560, 1440, 1, errors);
	await attachEngine(page);
	await settleLight(page);
	await page.keyboard.press("u");
	// The player always stands, so the camera is moved after the game has placed it.
	await page.evaluate(() => {
		// Right after the player update: the lighting, the culling and the picture must all use the same camera.
		const E = (window as any).__ENGINE, update = E.player.update.bind(E.player);
		E.player.update = (...a: any[]) => {
			const out = update(...a), v = (window as any).__POSE;
			if (v) { E.camera.position.set(...v[0]); E.camera.lookAt(...v[1]); E.camera.updateMatrixWorld(); }
			return out;
		};
	});
	const heads = () => page.evaluate(() => {
		const out: Array<{ id: string; p: number[]; f: number[] }> = [];
		(window as any).__ENGINE.characters.group.traverse((o: any) => {
			if (!o.isBone || !/^Bip01[_ ]?Head$/.test(o.name)) return;
			o.updateWorldMatrix(true, false);
			let root = o; while (root.parent?.isBone) root = root.parent;
			// The nose direction: from the head to the point between the eyes.
			const eyes: number[][] = [];
			o.traverse((c: any) => { if (c.isBone && /Eye$/.test(c.name) && !/Brow|Lid/.test(c.name)) { c.updateWorldMatrix(true, false); eyes.push(c.matrixWorld.elements.slice(12, 15)); } });
			const e = o.matrixWorld.elements, h = [e[12], e[13], e[14]];
			if (eyes.length < 2) return;
			const m = [0, 1, 2].map((i) => (eyes[0]![i]! + eyes[1]![i]!) / 2);
			const dx = m[0]! - h[0], dz = m[2]! - h[2], n = Math.hypot(dx, dz) || 1;
			out.push({ id: root.parent?.parent?.name ?? "", p: m, f: [dx / n, dz / n] });
		});
		return out;
	});
	const n = Math.min(Number(arg("max", "6")), (await heads()).length), side = Number(arg("side", "0.5"));
	for (let i = 0; i < n; i++) {
		for (let k = 0; k < 2; k++) {
			const { p, f } = (await heads())[i]!;
			const c = Math.cos(side), s = Math.sin(side), dx = f[0]! * c - f[1]! * s, dz = f[0]! * s + f[1]! * c;
			const pose = [[p[0]! + dx * 0.62, p[1]! + 0.05, p[2]! + dz * 0.62], [p[0]!, p[1]! - 0.03, p[2]!]];
			await page.evaluate(([a, b]: number[][]) => {
				(window as any).__PULSAR_OFFICE_DEBUG__.setCamera([a![0], 1.68, a![2]], [b![0], 1.68 + b![1]! - a![1]!, b![2]]);
				(window as any).__POSE = [a, b];
			}, pose);
			await page.evaluate((j: number) => (window as any).__H.pump(j), k ? 2 : 12);
		}
		await page.screenshot({ path: join(OUT, `portrait-${i}.jpg`), type: "jpeg", quality: 94, clip: { x: 640, y: 80, width: 1280, height: 1280 } });
		shots++;
	}
} finally {
	await Promise.race([browser.close(), Bun.sleep(2000)]);
	server.stop(true);
}
console.log(`portraits=${shots} errors=${errors.length}`, errors.slice(0, 3));
process.exit(errors.length || !shots ? 1 : 0);

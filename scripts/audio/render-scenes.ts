/**
 * Renders the real SpatialAudio graph offline and writes WAV files, so that a mix can be measured and heard without the game.
 * Usage: bun scripts/audio/render-scenes.ts --out <dir> [--only walk,rooms]
 * Then: ffmpeg -i <dir>/walk.wav -af ebur128=peak=true -f null -
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, gpuLock } from "../lib-harness.ts";

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? undefined : process.argv[i + 1]; };
const out = arg("out") ?? "audio-scenes", only = arg("only")?.split(",");
await mkdir(out, { recursive: true });
const root = join(import.meta.dir, "../.."), entry = join(import.meta.dir, "scenes.ts");
const built = await Bun.build({ entrypoints: [entry], target: "browser", format: "esm" });
if (!built.success) throw new AggregateError(built.logs, "bundle failed");
const js = await built.outputs[0]!.text();
const server = Bun.serve({
	port: 0, hostname: "127.0.0.1",
	async fetch(req) {
		const path = new URL(req.url).pathname;
		if (path === "/") return new Response("<!doctype html><script type=module src=/app.js></script>", { headers: { "content-type": "text/html" } });
		if (path === "/app.js") return new Response(js, { headers: { "content-type": "text/javascript" } });
		const f = Bun.file(join(root, "web/public", path));
		return (await f.exists()) ? new Response(f) : new Response("no", { status: 404 });
	},
});
const release = await gpuLock();
const browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
try {
	const page = await browser.newPage();
	page.on("console", (m: { text(): string }) => console.log("[page]", m.text()));
	page.on("pageerror", (e: Error) => console.error("[page error]", e.message));
	await page.goto(`http://127.0.0.1:${server.port}/`);
	await page.waitForFunction("window.scenes");
	for (const name of (await page.evaluate("Object.keys(window.scenes)")) as string[]) {
		if (only && !only.includes(name)) continue;
		const r = (await page.evaluate(`window.renderScene(${JSON.stringify(name)})`)) as { b64: string; ms: number; seconds: number };
		await Bun.write(join(out, `${name}.wav`), Buffer.from(r.b64, "base64"));
		console.log(`${name}: ${r.seconds} s of audio in ${r.ms.toFixed(0)} ms (${((r.ms / r.seconds) / 10).toFixed(1)} % of one core)`);
	}
} finally {
	await browser.close(); server.stop(true); release();
}

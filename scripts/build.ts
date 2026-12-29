import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const dist = join(root, "dist");

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

console.log("[1/2] Building daemon plugin (dist/plugin.js)...");
const pluginBuild = await Bun.build({
	entrypoints: [join(root, "src/plugin/index.ts")],
	outdir: dist,
	naming: "plugin.js",
	target: "node",
	format: "esm",
	external: ["pulsar/plugin", "pulsar/browser", "node:*"],
	minify: false,
	sourcemap: "external",
});

if (!pluginBuild.success) {
	console.error("Plugin build failed:", pluginBuild.logs);
	process.exit(1);
}

console.log("[2/2] Building 3D web app (dist/web/)...");
const viteProc = Bun.spawn(
	["bunx", "vite", "build", "--config", "web/vite.config.ts"],
	{
		cwd: root,
		stdout: "inherit",
		stderr: "inherit",
	},
);
const code = await viteProc.exited;
if (code !== 0) process.exit(code);

// Copy local ONNX Runtime Web WASM/MJS runtime into dist/web/ort/ so Kokoro-82M satisfies strict CSP `'self'`.
const ortSrc = join(root, "node_modules/onnxruntime-web/dist");
const ortDest = join(dist, "web/ort");
const ortFiles = [
	"ort-wasm-simd-threaded.mjs",
	"ort-wasm-simd-threaded.wasm",
	"ort-wasm-simd-threaded.jsep.mjs",
	"ort-wasm-simd-threaded.jsep.wasm",
];
if (existsSync(ortSrc)) {
	await mkdir(ortDest, { recursive: true });
	for (const f of ortFiles) {
		const from = join(ortSrc, f);
		if (existsSync(from)) await copyFile(from, join(ortDest, f));
	}
	console.log("Copied ONNX Runtime Web WASM assets -> dist/web/ort/");
}

// Vite also emits a hashed copy of ort-wasm-*.wasm into dist/web/assets/ from onnxruntime-web's fallback new URL().
// Our worker always sets env.backends.onnx.wasm.wasmPaths to dist/web/ort/, so drop the duplicate assets.
const assetsDir = join(dist, "web/assets");
if (existsSync(assetsDir)) {
	for (const f of await readdir(assetsDir)) {
		if (/^ort-wasm-.*\.wasm$/.test(f)) {
			await rm(join(assetsDir, f), { force: true });
			console.log(`Removed duplicate Vite-emitted WASM -> dist/web/assets/${f}`);
		}
	}
}

await copyFile(
	join(root, "THIRD_PARTY_LICENSES.md"),
	join(dist, "THIRD_PARTY_LICENSES.md"),
).catch(() => {});

console.log("Build complete -> dist/plugin.js + dist/web/");

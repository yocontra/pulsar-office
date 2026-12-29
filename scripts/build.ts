import { copyFile, mkdir, rm } from "node:fs/promises";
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

await copyFile(
	join(root, "THIRD_PARTY_LICENSES.md"),
	join(dist, "THIRD_PARTY_LICENSES.md"),
).catch(() => {});

console.log("Build complete -> dist/plugin.js + dist/web/");

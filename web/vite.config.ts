import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const webRoot = import.meta.dirname;

export default defineConfig({
	root: webRoot,
	base: "./",
	plugins: [react()],
	publicDir: join(webRoot, "public"),
	worker: {
		format: "es",
	},
	build: {
		outDir: join(webRoot, "../dist/web"),
		emptyOutDir: true,
		target: "es2022",
		assetsInlineLimit: 4096,
		chunkSizeWarningLimit: 2400,
		rollupOptions: {
			output: {
				manualChunks(id) {
					if (id.includes("node_modules/three/")) return "vendor-three";
					if (id.includes("node_modules/postprocessing/") || id.includes("node_modules/n8ao/")) return "vendor-postfx";
					if (
						id.includes("node_modules/react") ||
						id.includes("node_modules/scheduler") ||
						id.includes("node_modules/lucide-react")
					)
						return "vendor-react";
				},
			},
		},
	},
	server: {
		port: 5178,
		strictPort: false,
	},
	preview: {
		port: 4178,
		strictPort: false,
	},
});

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

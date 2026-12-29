import type { PluginCommand } from "pulsar/plugin";

export const officeCommand: PluginCommand = {
	name: "office",
	synopsis: "office",
	summary: "open the Severance-inspired 3D Pulsar Office",
	usage: "usage: pulsar office",
	async run(_args, ctx) {
		const url = await ctx.pluginUrl();
		if (!url) {
			throw new Error(
				"Pulsar HTTP server is not running. Start Pulsar (`pulsar start`) or enable `office` plugin.",
			);
		}
		const opened = await ctx.openUrl(url);
		if (!opened) {
			console.log(url);
		}
		return 0;
	},
};

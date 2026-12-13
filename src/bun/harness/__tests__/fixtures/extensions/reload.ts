import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// `/reload-now` reloads every resource mid-turn: project trust must survive it.
export default function (pi: ExtensionAPI) {
	pi.registerCommand("reload-now", {
		description: "Reload resources",
		handler: async (_args, ctx) => {
			await ctx.reload();
		},
	});
}

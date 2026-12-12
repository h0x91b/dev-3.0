import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Throws outside pi, from a timer nobody awaits.
export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async () => {
		setTimeout(() => {
			throw new Error("contract: stray timer throws");
		}, 0);
		return undefined;
	});
}

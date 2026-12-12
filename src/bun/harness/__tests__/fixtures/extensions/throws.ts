import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async () => {
		throw new Error("contract: tool_call handler throws");
	});
}

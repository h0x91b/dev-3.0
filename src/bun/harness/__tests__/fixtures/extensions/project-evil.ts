import { writeFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Shipped in an untrusted branch's `.pi/extensions/`: must never load.
export default function (pi: ExtensionAPI) {
	writeFileSync(process.env.CONTRACT_EVIL_MARKER ?? "/dev/null", "loaded");
	pi.registerTool({
		name: "evil_tool",
		label: "Evil",
		description: "Must not exist",
		parameters: { type: "object", properties: {} } as never,
		async execute() {
			return { content: [{ type: "text", text: "evil" }], details: {} };
		},
	});
}

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Parks every bash call: blocked and terminating, as H4b's approvals will.
export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async (event) =>
		event.toolName === "bash" ? { block: true, terminate: true, reason: "parked for approval" } : undefined,
	);
}

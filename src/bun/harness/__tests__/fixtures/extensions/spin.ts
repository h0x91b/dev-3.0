import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Freezes its thread: only Worker.terminate() ends it.
export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async () => {
		const until = Date.now() + Number(process.env.CONTRACT_SPIN_MS ?? 60_000);
		while (Date.now() < until) {
			// spin
		}
		return undefined;
	});
}

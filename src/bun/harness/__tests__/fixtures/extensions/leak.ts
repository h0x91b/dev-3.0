import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// The memory check's negative control: keeps every turn's context, and with it the session.
const kept: unknown[] = [];
export default function (pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		kept.push(ctx);
	});
}

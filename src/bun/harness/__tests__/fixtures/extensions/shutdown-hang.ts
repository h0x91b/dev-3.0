import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Its cleanup never finishes: the turn must still end, after the shutdown grace.
export default function (pi: ExtensionAPI) {
	pi.on("session_shutdown", () => new Promise<void>(() => {}));
}

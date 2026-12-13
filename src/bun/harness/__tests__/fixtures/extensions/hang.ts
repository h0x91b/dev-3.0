import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Never settles: abort() then never returns (design Investigation §1, "Cancel").
export default function (pi: ExtensionAPI) {
	pi.on("tool_call", () => new Promise<undefined>(() => {}));
}

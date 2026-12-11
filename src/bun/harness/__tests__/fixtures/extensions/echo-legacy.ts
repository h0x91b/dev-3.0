// The path S0 caught: pi-ai's compat re-export of `Type`, which `bun build` emitted as an
// undeclared `Type2`. pi 1.7's types dropped it; its runtime keeps it for older extensions.
// @ts-expect-error -- runtime-only export, see above
import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	pi.registerTool(
		defineTool({
			name: "legacy_echo",
			label: "Legacy echo",
			description: "Echo text back",
			parameters: Type.Object({ text: Type.String() }),
			async execute(_id, params: { text: string }) {
				return { content: [{ type: "text", text: `legacy-echo:${params.text}` }], details: {} };
			},
		}),
	);
}

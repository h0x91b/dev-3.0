import { Type } from "typebox";
import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

// The compact tool as builds before its removal registered it, so a session holds that loadout and that call.
export default function (pi: ExtensionAPI) {
	pi.registerTool(
		defineTool({
			name: "compact",
			label: "Compact",
			description: "Summarise the conversation so far to free most of your context. It runs when you finish your reply.",
			promptSnippet: "Summarise the conversation to free context, once you finish this turn",
			parameters: Type.Object({ instructions: Type.Optional(Type.String()) }),
			async execute() {
				return { content: [{ type: "text", text: "Compaction requested: finish this reply now." }], details: { requested: true } };
			},
		}),
	);
}

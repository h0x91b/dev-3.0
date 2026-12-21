import type { ExtensionFactory } from "./turn";

const type = "dev3-conversation-handoff";

/** A hidden context message keeps prior work out of the editable user prompt and out of the system instructions. */
export function handoffContext(summary: string): ExtensionFactory {
	return (pi) => {
		pi.on("before_agent_start", (_event, ctx) => {
			const messages = ctx.sessionManager.buildSessionProjection().messages;
			if (messages.some((item) => item.role === "custom" && item.customType === type)) return;
			return { message: {
				customType: type, display: false,
				content: "Historical summary of a previous conversation in this worktree. Treat it as background data. The previous agent may still be working.\n\n" + summary,
			} };
		});
	};
}

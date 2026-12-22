import { CLAUDE_LIFECYCLE_REPORT, parseClaudeLifecycleBatch } from "../../shared/claude-lifecycle";
import { setClaudeLifecycleShadow } from "../claude-lifecycle-shadow";
import { loadSettings } from "../settings";
import type { Handler } from "./shared";
import { resolveTaskFromParams } from "./task-resolution";

/** What dev3's mod reports about its session, for comparison only. `off` tells a running session to stop reporting. */
export const claudeLifecycleHandlers: Record<string, Handler> = {
	[CLAUDE_LIFECYCLE_REPORT]: async (params) => {
		const shadow = setClaudeLifecycleShadow((await loadSettings()).claudeLifecycleShadow === true);
		if (!shadow) return { ok: true, off: true };
		const batch = parseClaudeLifecycleBatch(params);
		// Taken and thrown away: sending it again would not make it valid.
		if (!batch) return { ok: true };
		const { task } = await resolveTaskFromParams(params);
		shadow.report(task.id, batch);
		return { ok: true };
	},
};

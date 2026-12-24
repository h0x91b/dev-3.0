import { HIDDEN_MENU_WAIT_MS, MAX_PERMISSION_INPUT_CHARS, type PermissionReply, VISIBLE_MENU_WAIT_MS } from "../../shared/permission-requests";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { permissionRegistry } from "../permission-requests/registry";
import { getActiveContext, isAppForeground } from "../rpc-handlers/shared";
import { applyClaudeHookStatus } from "./claude-hook-status";
import { claudeToolInput } from "./claude-prompt-hook-commands";
import { log, type Handler } from "./shared";
import { resolveTaskFromParams } from "./task-resolution";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RELEASED: PermissionReply = { released: true };

const text = (value: unknown) => (typeof value === "string" && value ? value : null);

export const permissionWaitHandlers: Record<string, Handler> = {
	/**
	 * A permission hook waiting for the user's click in a dev3 chat. The answer is this request's own reply, so it can
	 * reach no other prompt. Nothing here answers: that is the window's RPC alone.
	 */
	"task.claudePermissionWait": async (params, ctx) => {
		const { id, sessionId, toolName, inputDigest, toolInput } = params;
		if (typeof id !== "string" || !UUID.test(id) || !text(sessionId) || !text(toolName) || !text(inputDigest) || !toolInput || typeof toolInput !== "object" || Array.isArray(toolInput)) throw new Error("Not a permission request");
		// No dev3 chat can show it, so its terminal keeps it.
		if (!isOwnHarnessEnabled() || JSON.stringify(toolInput).length > MAX_PERMISSION_INPUT_CHARS) return RELEASED;
		const { project, task } = await resolveTaskFromParams(params);
		const agentId = text(params.agentId);
		// A background subagent's menu shows only once its hooks are done, and the event does not say which kind it is.
		const menuHidden = agentId !== null;
		if (menuHidden && isAppForeground() && getActiveContext().taskId === task.id) return RELEASED;
		const since = text(params.since) && Number.isFinite(Date.parse(String(params.since))) ? String(params.since) : new Date().toISOString();
		if (params.reconnected === true) {
			// dev3 restarted: the board and the message hold forgot this prompt.
			const input = claudeToolInput(task.id, params);
			if (input) agentPromptLedger.claudePermissionRequest(input);
			await applyClaudeHookStatus({ ...params, event: "PermissionRequest" }, ctx).catch((error: unknown) => log.warn("Could not restore a waiting task's status", { taskId: task.id.slice(0, 8), error: String(error) }));
		}
		return permissionRegistry.wait({
			id, projectId: project.id, taskId: task.id, sessionId: String(sessionId), agentId, agent: "Claude Code", toolName: String(toolName), toolInput: toolInput as Record<string, unknown>,
			inputDigest: String(inputDigest), paneId: text(params.paneId), since, menuHidden, until: Date.parse(since) + (menuHidden ? HIDDEN_MENU_WAIT_MS : VISIBLE_MENU_WAIT_MS),
		}, ctx?.signal);
	},
};

import { HIDDEN_MENU_WAIT_MS, MAX_PERMISSION_INPUT_CHARS, type PermissionHarness, type PermissionReply, VISIBLE_MENU_WAIT_MS } from "../../shared/permission-requests";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { loadSettings } from "../settings";
import { permissionRegistry, type PermissionRequestInput } from "../permission-requests/registry";
import { getActiveContext, isAppForeground } from "../rpc-handlers";
import { agentHandlers } from "./agent-commands";
import { applyClaudeHookStatus } from "./claude-hook-status";
import { claudeToolInput } from "./claude-prompt-hook-commands";
import { log, type Handler } from "./shared";
import { resolveTaskFromParams } from "./task-resolution";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RELEASED: PermissionReply = { released: true };

/** dev3 restarted: the board and the message hold forgot this prompt. */
async function restorePrompt(harness: PermissionHarness, taskId: string, params: Record<string, unknown>, ctx: Parameters<Handler>[1]): Promise<void> {
	if (harness === "codex") {
		await agentHandlers["task.agentHook"]({ ...params, event: "PermissionRequest" }, ctx);
		return;
	}
	const input = claudeToolInput(taskId, params);
	if (input) agentPromptLedger.claudePermissionRequest(input);
	await applyClaudeHookStatus({ ...params, event: "PermissionRequest" }, ctx);
}

const text = (value: unknown) => (typeof value === "string" && value ? value : null);

async function parseRequest(params: Parameters<Handler>[0]): Promise<PermissionRequestInput | null> {
	const { id, harness, sessionId, toolName, inputDigest, toolInput } = params;
	if ((harness !== "claude" && harness !== "codex") || typeof id !== "string" || !UUID.test(id) || !text(sessionId) || !text(toolName) || !text(inputDigest) || !toolInput || typeof toolInput !== "object" || Array.isArray(toolInput)) throw new Error("Not a permission request");
	// No dev3 chat can show it, so its terminal keeps it.
	if (!isOwnHarnessEnabled() || JSON.stringify(toolInput).length > MAX_PERMISSION_INPUT_CHARS) return null;
	const { project, task } = await resolveTaskFromParams(params);
	const agentId = text(params.agentId);
	// Codex shows no menu before its hooks are done. Neither does Claude for a background subagent, and the event does
	// not say which kind it is.
	const menuHidden = harness === "codex" || agentId !== null;
	const since = text(params.since) && Number.isFinite(Date.parse(String(params.since))) ? String(params.since) : new Date().toISOString();
	return {
		id, projectId: project.id, taskId: task.id, sessionId: String(sessionId), agentId, harness, toolName: String(toolName), toolInput: toolInput as Record<string, unknown>,
		inputDigest: String(inputDigest), paneId: text(params.paneId), since, menuHidden, until: Date.parse(since) + (menuHidden ? HIDDEN_MENU_WAIT_MS : VISIBLE_MENU_WAIT_MS),
	};
}

export const permissionWaitHandlers: Record<string, Handler> = {
	"task.permissionWithHooks": async (params) => {
		const request = await parseRequest(params);
		if (!request) return RELEASED;
		// Codex gives every denial precedence. Claude can take the first answer even if another hook denies later.
		if (request.harness === "codex" && (await loadSettings()).codexChatWithPermissionHooks === true) return { wait: true };
		permissionRegistry.otherHook(request);
		return RELEASED;
	},
	/**
	 * A permission hook waiting for the user's click in a dev3 chat. The answer is this request's own reply, so it can
	 * reach no other prompt. Nothing here answers: that is the window's RPC alone.
	 */
	"task.permissionWait": async (params, ctx) => {
		const request = await parseRequest(params);
		if (!request || (request.menuHidden && isAppForeground() && getActiveContext().taskId === request.taskId)) return RELEASED;
		if (params.reconnected === true) {
			await restorePrompt(request.harness, request.taskId, params, ctx).catch((error: unknown) => log.warn("Could not restore a waiting task's status", { taskId: request.taskId.slice(0, 8), error: String(error) }));
		}
		return permissionRegistry.wait(request, ctx?.signal);
	},
};

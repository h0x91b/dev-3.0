import { statSync } from "node:fs";
import { argsHash, type ValidateArgs } from "./approvals";
import type { ContinuationPoint } from "./ledger";
import type { PiModule, ExtensionFactory } from "./turn";

export const CONTINUATION_MESSAGE = "dev3: The connection was interrupted. Check what is already done and continue from where you stopped. Do not repeat completed actions. If an operation's outcome is unknown, verify it first. If you cannot verify it, ask me.";

/** A new directory at the same path isn't the worktree that received the request. */
export function worktreeIdentity(path: string): string | undefined {
	try {
		const stat = statSync(path, { bigint: true });
		if (stat.isDirectory()) return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
	} catch { /* Missing worktree: no automatic continuation. */ }
}

/** pi appends the assistant message before executing its tools. Any later append invalidates the point. */
export function sessionStamp(file: string | undefined): string | undefined {
	if (!file) return;
	try {
		const stat = statSync(file, { bigint: true });
		if (stat.isFile()) return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
	} catch { /* Missing history: no automatic continuation. */ }
}

type Manager = ReturnType<PiModule["SessionManager"]["open"]>;

/** Reconcile the raw branch, never the truncated display transcript. No tool is dispatched by recovery. */
export function completedCalls(manager: Manager, point: ContinuationPoint, cwd: string) {
	if (!point.file || sessionStamp(manager.getSessionFile()) !== point.file || !point.worktree || worktreeIdentity(cwd) !== point.worktree || manager.getLeafId() !== point.leaf) return null;
	const branch = manager.getBranch();
	const index = branch.findIndex(e => e.id === point.entryId && e.type === "message" && e.message.role === "user");
	if (index < 0) return null;
	const calls = new Map<string, { name: string; args: unknown }>();
	const pending = new Set<string>();
	for (const entry of branch.slice(index + 1)) {
		if (entry.type === "compaction" || entry.type === "branch_summary") return null;
		if (entry.type !== "message") continue;
		const m = entry.message;
		if (m.role === "system") continue;
		if (m.role === "assistant") {
			if (pending.size || m.stopReason === "error" || m.stopReason === "aborted" || m.stopReason === "length") return null;
			for (const call of m.content) {
				if (call.type !== "toolCall") continue;
				if (!call.id || calls.has(call.id) || call.name === "ask_user") return null;
				calls.set(call.id, { name: call.name, args: call.arguments });
				pending.add(call.id);
			}
			if (!pending.size) return null;
		} else if (m.role !== "toolResult" || m.isError !== false || !pending.delete(m.toolCallId) || calls.get(m.toolCallId)?.name !== m.toolName) return null;
	}
	return pending.size ? null : calls;
}

/** Only known implementations. A shell pipeline or redirect is not a status check. */
export function isRecheck(name: string, source: string | undefined, args: unknown): boolean {
	if (source === `builtin:${name}` && ["read", "ls", "grep", "find"].includes(name)) return true;
	if (name !== "bash" || source !== "<sdk:bash>") return false;
	const command = (args as { command?: unknown })?.command;
	return typeof command === "string" && /^git[ \t]+status(?:[ \t]+(?:-s|-sb|-bs|--short|--branch|--porcelain(?:=v[12])?|--untracked-files(?:=(?:all|no|normal))?))*$/.test(command.trim());
}

/** Compare the validated inputs too: pi can supply defaults and coerce tool arguments. */
export function replayGuard(calls: NonNullable<ReturnType<typeof completedCalls>>, validate: ValidateArgs): ExtensionFactory {
	return pi => {
		pi.on("tool_call", event => {
			const source = pi.getAllTools().find(tool => tool.name === event.toolName)?.sourceInfo?.path;
			if (isRecheck(event.toolName, source, event.input)) return;
			// A different timeout does not make a shell command a different operation.
			const key = (args: unknown) => source === "<sdk:bash>" && event.toolName === "bash"
				? (args as { command?: string }).command?.trim() : argsHash(args);
			const hash = key(event.input);
			for (const call of calls.values()) {
				if (call.name !== event.toolName) continue;
				if (hash === key(call.args) || hash === key(validate(call.name, call.args))) {
					return { block: true, reason: "Already completed before the interruption. Use the recorded result instead." };
				}
			}
		});
	};
}

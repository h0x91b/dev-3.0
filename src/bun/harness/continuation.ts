import { statSync } from "node:fs";
import type { ContinuationPoint } from "./ledger";
import { imageRefusal } from "./image-refusal";
import type { PiModule } from "./turn";

export const CONTINUATION_MESSAGE = "dev3: You were interrupted mid-task. I don't know which actions finished. Check where you left off and what actually happened, then continue from there without repeating completed work.";

/** A new directory at the same path isn't the worktree that received the request. */
export function worktreeIdentity(path: string): string | undefined {
	try {
		const stat = statSync(path, { bigint: true });
		if (stat.isDirectory()) return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
	} catch { /* Missing worktree: no automatic continuation. */ }
}

export function sessionStamp(file: string | undefined): string | undefined {
	if (!file) return;
	try {
		const stat = statSync(file, { bigint: true });
		if (stat.isFile()) return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
	} catch { /* Missing history: no automatic continuation. */ }
}

type Manager = ReturnType<PiModule["SessionManager"]["open"]>;

/** Verify the conversation, not the outcome of its tools. Only the agent can check what actually happened. */
export function canContinue(manager: Manager, point: ContinuationPoint, cwd: string): boolean {
	if (!point.file || sessionStamp(manager.getSessionFile()) !== point.file || manager.getLeafId() !== point.leaf) return false;
	if (!point.worktree || worktreeIdentity(cwd) !== point.worktree) return false;
	const branch = manager.getBranch();
	const index = branch.findIndex(e => e.id === point.entryId && e.type === "message" && e.message.role === "user");
	if (index < 0) return false;
	const tail = branch.slice(index + 1);
	if (tail.filter(e => e.type === "message" && e.message.role === "user").length !== (point.steers?.length ?? 0)) return false;
	// A refused image dev3 left out: a later call in the same run shows the turn went on past it.
	const wentOn = (index: number) => tail.slice(index + 1).some(e => e.type === "message" && e.message.role === "assistant" && e.message.stopReason === "toolUse");
	return tail.every((entry, index) => {
		if (entry.type === "branch_summary") return false;
		if (entry.type !== "message") return true;
		const m = entry.message;
		if (m.role === "user" || m.role === "system" || m.role === "toolResult") return true;
		if (m.role === "assistant" && m.stopReason === "error" && m.content.length === 0 && imageRefusal(m.errorMessage) && wentOn(index)) return true;
		if (m.role !== "assistant" || m.stopReason === "error" || m.stopReason === "aborted") return false;
		return m.content.some(block => block.type === "toolCall");
	});
}

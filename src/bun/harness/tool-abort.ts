/**
 * The user's Abort of one running tool call, inside its turn's worker: the call gets its own AbortController, linked
 * to the turn's, so aborting it cancels only its own work (pi's bash kills its process group) while its siblings and the turn go on. Only tools whose `execute` honours its signal are offered.
 * Design: `decisions/2026/12/21/abort-one-tool-call.md`. The pi module is never imported here.
 */
import { ABORTABLE_TOOLS, type HarnessToolAbortOutcome } from "../../shared/harness-conversation";

/** The abort reason a call's signal carries when the user, not the turn, stopped it. */
export const USER_ABORT_REASON = "dev3-user-aborted-tool-call";

/** What the model reads after a user-aborted call's partial output: never a cue to run it again. */
export const USER_ABORTED_NOTE =
	"[dev3] The user aborted this tool call while it was running. Its work was cancelled; any output above is partial. Do not run it again unless the user asks.";

/** The result of a call a cancelled turn never ran. */
export const CANCELLED_TOOL_REASON = "The turn was cancelled.";

/** The `details` key a user-aborted result carries, in the live event and the stored session alike. */
export const USER_ABORTED_DETAIL = "dev3UserAborted";

export function isUserAbort(signal: AbortSignal | undefined): boolean {
	return signal?.aborted === true && signal.reason === USER_ABORT_REASON;
}

type ToolContent = { type: string; text?: string }[];
interface ToolResultLike {
	content?: ToolContent;
	details?: unknown;
	isError?: boolean;
}
type Execute = (toolCallId: string, params: never, signal: AbortSignal | undefined, ...rest: never[]) => Promise<ToolResultLike>;

/** A user-aborted call's result: the partial output first, then the note, flagged in `details` for the view. */
export function userAbortedResult(partial: ToolResultLike | string): ToolResultLike & { isError: true } {
	const content: ToolContent = typeof partial === "string" ? (partial ? [{ type: "text", text: partial }] : []) : [...(partial.content ?? [])];
	const base = typeof partial === "string" ? {} : partial.details;
	const details = base && typeof base === "object" ? { ...(base as Record<string, unknown>), [USER_ABORTED_DETAIL]: true } : { [USER_ABORTED_DETAIL]: true };
	return { content: [...content, { type: "text", text: USER_ABORTED_NOTE }], details, isError: true };
}

interface LiveCall {
	controller: AbortController;
}

/** One turn's running calls of {@link ABORTABLE_TOOLS}, by tool call id. */
export class ToolCallAborts {
	/** Providers may repeat an id within a turn: a list per id, and an abort only when exactly one runs. */
	private readonly live = new Map<string, LiveCall[]>();
	/** Calls pi announced (`tool_execution_start`) whose `execute` has not run yet, and those of them already aborted. */
	private readonly announced = new Map<string, number>();
	private readonly abortedEarly = new Set<string>();
	/** Calls whose `execute` ran and whose `tool_execution_end` is still to come. */
	private readonly executed = new Map<string, number>();

	/** pi announced a call: an Abort from here on reaches it, even before its `execute` runs. */
	started(toolCallId: string, toolName: string): void {
		if (ABORTABLE_TOOLS.has(toolName)) bump(this.announced, toolCallId, 1);
	}

	/** pi ended a call, run or not (an approval refusal, a turn stopped before it ran): forget what waited for it. */
	ended(toolCallId: string): void {
		if (this.executed.has(toolCallId)) return bump(this.executed, toolCallId, -1);
		bump(this.announced, toolCallId, -1);
		if (!this.announced.has(toolCallId)) this.abortedEarly.delete(toolCallId);
	}

	/** `tool` with an `execute` whose signal the user can abort on its own; any other tool is returned as it is. */
	wrap<T extends { name: string; execute: Execute }>(tool: T): T {
		if (!ABORTABLE_TOOLS.has(tool.name)) return tool;
		const execute = tool.execute.bind(tool) as Execute;
		const run: Execute = (toolCallId, params, signal, ...rest) => this.run(toolCallId, signal, (own) => execute(toolCallId, params, own, ...rest));
		return { ...tool, execute: run };
	}

	/** Runs one call under its own signal; a user abort settles it once, as {@link userAbortedResult}. */
	async run(toolCallId: string, turn: AbortSignal | undefined, execute: (signal: AbortSignal) => Promise<ToolResultLike>): Promise<ToolResultLike> {
		if (this.announced.has(toolCallId)) {
			bump(this.announced, toolCallId, -1);
			bump(this.executed, toolCallId, 1);
		}
		// Aborted between pi's announcement and this call: the work never starts.
		if (this.abortedEarly.delete(toolCallId)) return userAbortedResult("");
		const controller = new AbortController();
		const signal = turn ? AbortSignal.any([turn, controller.signal]) : controller.signal;
		const call: LiveCall = { controller };
		const calls = this.live.get(toolCallId) ?? [];
		calls.push(call);
		this.live.set(toolCallId, calls);
		// Whichever stopped the call first names it: the user's Abort, or the turn's Stop.
		const aborted = () => isUserAbort(signal);
		try {
			const result = await execute(signal);
			// The work finished before the abort reached it: the user sees what really happened.
			return aborted() && result.isError === true ? userAbortedResult(result) : result;
		} catch (error) {
			if (aborted()) return userAbortedResult((error as Error)?.message ?? String(error));
			throw error;
		} finally {
			const left = (this.live.get(toolCallId) ?? []).filter((each) => each !== call);
			if (left.length) this.live.set(toolCallId, left);
			else this.live.delete(toolCallId);
		}
	}

	/** Aborts the one running call with this id. A second click on the same call answers `aborting` again and does nothing more. */
	abort(toolCallId: string): HarnessToolAbortOutcome {
		if (!toolCallId) return "unknown";
		const calls = this.live.get(toolCallId) ?? [];
		const waiting = this.announced.get(toolCallId) ?? 0;
		if (calls.length + waiting > 1) return "ambiguous";
		if (waiting) {
			this.abortedEarly.add(toolCallId);
			return "aborting";
		}
		if (!calls.length) return "not-running";
		const { controller } = calls[0];
		if (!controller.signal.aborted) controller.abort(USER_ABORT_REASON);
		return "aborting";
	}

	has(toolCallId: string): boolean {
		return (this.live.get(toolCallId)?.length ?? 0) > 0;
	}
}

function bump(counts: Map<string, number>, key: string, by: number): void {
	const next = (counts.get(key) ?? 0) + by;
	if (next > 0) counts.set(key, next);
	else counts.delete(key);
}

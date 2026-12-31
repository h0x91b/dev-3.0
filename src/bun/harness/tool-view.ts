/**
 * What of a pi tool call reaches the renderer (H3a): clipped text, never pi's raw payloads. A tool's output and
 * a write's content can run to megabytes, and every push goes to every connected renderer.
 */
import { type HarnessSubagentRole, isSubagentRole, type OwnSubagentRef } from "../../shared/harness-subagent-roles";
import { CHANGED_AFTER_APPROVAL_REASON, DENIED_BATCH_REASON, DENIED_REASON, NEVER_ASKED_REASON, PARKED_BATCH_REASON, PARKED_REASON, RULES_FIRST_REASON, TOOL_REPLACED_REASON, visibleSummary } from "./approvals";
import { OFFER_TOOL } from "../../shared/message-offers";
import { IMAGE_GEN_TOOL, parseImageGenResult } from "../../shared/image-gen";
import { PERMISSION_TOOL } from "../../shared/permission-requests";
import { commandTitle } from "../../shared/background-command";
import { visibleApprovalText } from "../../shared/visible-text";
import { SUBAGENT_TOOL } from "./protocol";
import type { HarnessBlock, HarnessSubagentStart, HarnessSubagentSummary, HarnessSubagentUsage, HarnessToolResult, HarnessTranscriptMessage, HarnessTurnOutcome } from "../../shared/harness-conversation";
import { ASK_USER_TOOL, LEGACY_ASK_USER_BATCH_REASON } from "./ask-user";
import { CANCELLED_TOOL_REASON, USER_ABORTED_DETAIL } from "./tool-abort";
import { isRulesHold } from "./rules-on-time";

/** Results dev3's own extensions give a call they held back. */
const NOT_RUN_REASONS: ReadonlySet<string> = new Set([
	LEGACY_ASK_USER_BATCH_REASON,
	CANCELLED_TOOL_REASON,
	PARKED_REASON,
	PARKED_BATCH_REASON,
	DENIED_REASON,
	DENIED_BATCH_REASON,
	CHANGED_AFTER_APPROVAL_REASON,
	NEVER_ASKED_REASON,
	RULES_FIRST_REASON,
	TOOL_REPLACED_REASON,
]);

/** A result's text and each string argument keep this many characters: half from the start, half from the end. */
export const TOOL_TEXT_LIMIT = 8_000;
/** An edit's patch is the card's whole body, so it gets more room. */
export const TOOL_PATCH_LIMIT = 32_000;
/** A running tool's output tail, sent with each progress push. */
export const TOOL_TAIL_LIMIT = 4_000;
/** Thinking can run long; the card shows it collapsed, so it gets a text limit of its own. */
export const THINKING_LIMIT = 16_000;
/** Characters of tool and thinking bodies one transcript response carries, newest first; older ones are shortened. */
export const TRANSCRIPT_BODY_BUDGET = 1_000_000;
/** What a shortened body keeps: enough to recognise it. */
export const SHORTENED_LIMIT = 600;

/** The args each known tool's card renders; the rest (an edit's `edits`, say) never reaches the renderer. */
const SHOWN_ARGS: Record<string, readonly string[]> = {
	bash: ["command", "timeout", "background", "service", "title"],
	read: ["path", "offset", "limit"],
	edit: ["path"],
	write: ["path", "content"],
	[IMAGE_GEN_TOOL]: ["prompt", "images", "transparentBackground"],
};

export function clipMiddle(text: string, limit: number): string {
	if (text.length <= limit) return text;
	const half = Math.floor(limit / 2);
	return `${text.slice(0, half)}\n… ${text.length - 2 * half} characters not shown …\n${text.slice(text.length - half)}`;
}

function clipTail(text: string, limit: number): string {
	return text.length <= limit ? text : `…${text.slice(text.length - limit)}`;
}

/** The args a card shows (all of them for a tool it does not know), each string clipped; a large value becomes clipped JSON text. */
export function clipToolArgs(name: string, args: unknown, limit = TOOL_TEXT_LIMIT): Record<string, unknown> {
	if (!args || typeof args !== "object" || Array.isArray(args)) return {};
	const shown = SHOWN_ARGS[name];
	const clipped: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
		if (shown && !shown.includes(key)) continue;
		if (name === "bash" && key === "title") {
			const title = commandTitle(value);
			if (title) clipped.title = title;
			continue;
		}
		// A subagent's task and label are model-written prose its card shows as text: nothing in them may hide or reorder it (review 2679 W2).
		if (typeof value === "string" && name === SUBAGENT_TOOL) clipped[key] = visibleClip(value, limit);
		else if (typeof value === "string") clipped[key] = clipMiddle(value, limit);
		else {
			const json = JSON.stringify(value) ?? "";
			clipped[key] = json.length > limit ? clipMiddle(json, limit) : value;
		}
	}
	return clipped;
}

function bodySize(block: HarnessBlock): number {
	if (block.kind === "thinking") return block.text.length;
	if (block.kind !== "tool") return 0;
	return JSON.stringify(block.args).length + (block.result?.text.length ?? 0) + (block.result?.patch?.length ?? 0) + (block.result?.contextReplacement?.length ?? 0);
}

function shorten(block: HarnessBlock): HarnessBlock {
	if (block.kind === "thinking") return block.text.length > SHORTENED_LIMIT ? { ...block, text: clipMiddle(block.text, SHORTENED_LIMIT), shortened: true } : block;
	if (block.kind !== "tool" || bodySize(block) <= SHORTENED_LIMIT) return block;
	const result = block.result && {
		...block.result,
		text: clipMiddle(block.result.text, SHORTENED_LIMIT),
		...(block.result.text.length > SHORTENED_LIMIT ? { lines: block.result.lines ?? lineCount(block.result.text) } : {}),
		...(block.result.patch ? { patch: clipMiddle(block.result.patch, SHORTENED_LIMIT * 2) } : {}),
		...(block.result.contextReplacement ? { contextReplacement: clipMiddle(block.result.contextReplacement, SHORTENED_LIMIT) } : {}),
	};
	return { ...block, args: clipToolArgs(block.name, block.args, SHORTENED_LIMIT), ...(result ? { result } : {}), shortened: true };
}

/**
 * Bounds one transcript response (review 2571 W4): tool and thinking bodies are kept whole newest first, up to
 * `TRANSCRIPT_BODY_BUDGET`; older ones are shortened. The messages' own text is never cut.
 */
export function fitTranscriptBudget(messages: HarnessTranscriptMessage[], budget = TRANSCRIPT_BODY_BUDGET): HarnessTranscriptMessage[] {
	let used = 0;
	const fitted = [...messages];
	for (let m = fitted.length - 1; m >= 0; m--) {
		const message = fitted[m];
		if (message.role !== "assistant") continue;
		const blocks = [...message.blocks];
		for (let b = blocks.length - 1; b >= 0; b--) {
			used += bodySize(blocks[b]);
			if (used > budget) blocks[b] = shorten(blocks[b]);
		}
		fitted[m] = { ...message, blocks };
	}
	return fitted;
}

/** pi's tool result content: text blocks joined, an image named rather than shipped. */
function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((block: { type?: string; text?: unknown; mimeType?: unknown }) => {
			if (block?.type === "text" && typeof block.text === "string") return block.text;
			if (block?.type === "image") return `[image${typeof block.mimeType === "string" ? `: ${block.mimeType}` : ""}]`;
			return "";
		})
		.filter(Boolean)
		.join("\n");
}

/** Clipped, made visible, and clipped again: each invisible character grows about tenfold once shown. */
export function visibleClip(text: string, limit: number): string {
	return clipMiddle(visibleApprovalText(clipMiddle(text, limit)), limit);
}

export interface ToolResultSource {
	toolName?: string;
	/** The stored result's pi entry id, which names it even where an old subagent id repeats. */
	entryId?: string;
	/** pi's time for the call: on a stored result, or on the `tool_execution_end` event beside a live one. */
	durationMs?: unknown;
}

/** pi's bash fails every non-zero exit and says so on the result's last line (`core/tools/bash.js`). */
const BASH_EXIT = /(?:^|\n)Command exited with code (\d+)$/;

function bashExitCode(text: string, isError: boolean): number | undefined {
	if (!isError) return 0;
	const code = BASH_EXIT.exec(text)?.[1];
	return code === undefined ? undefined : Number(code);
}

/** Lines of a tool's text as the card counts them: a trailing newline ends the last line, it does not start one. */
function lineCount(text: string): number {
	return text.replace(/\n$/, "").split("\n").length;
}

function timing(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** A tool's result as a card shows it, from `tool_execution_end` or a stored `toolResult` message. */
export function toolResultView(result: unknown, isError: boolean, source: ToolResultSource = {}): HarnessToolResult {
	const { toolName, entryId } = source;
	const { content, details } = (result ?? {}) as { content?: unknown; details?: { patch?: unknown; questionId?: unknown; status?: unknown; offerId?: unknown; imageGen?: unknown; background?: unknown; [USER_ABORTED_DETAIL]?: unknown } };
	const background = toolName === "bash" && details?.background === true;
	const userAborted = isError && details?.[USER_ABORTED_DETAIL] === true;
	const patch = typeof details?.patch === "string" && details.patch ? clipMiddle(details.patch, TOOL_PATCH_LIMIT) : undefined;
	const text = contentText(content);
	const notRun = isError && (NOT_RUN_REASONS.has(text) || isRulesHold(text));
	const isSubagent = toolName === SUBAGENT_TOOL;
	const subagent = isSubagent ? subagentSummary(details, entryId) : undefined;
	const subagentStarted = isSubagent && !isError ? subagentStart(details) : undefined;
	const imageGen = toolName === IMAGE_GEN_TOOL ? parseImageGenResult(details?.imageGen) : undefined;
	const durationMs = notRun ? undefined : timing(source.durationMs);
	const exitCode = toolName === "bash" && !notRun && !background ? bashExitCode(text, isError) : undefined;
	return {
		text: isSubagent ? visibleClip(text, TOOL_TEXT_LIMIT) : clipMiddle(text, TOOL_TEXT_LIMIT),
		isError,
		...(patch ? { patch } : {}),
		...(notRun ? { notRun: true as const } : {}),
		...(subagent ? { subagent } : {}),
		...(subagentStarted ? { subagentStarted } : {}),
		...(toolName === ASK_USER_TOOL && typeof details?.questionId === "string" ? { questionId: details.questionId, ...(details.status === "answered" ? { answered: true as const } : {}) } : {}),
		...(durationMs !== undefined ? { durationMs } : {}),
		...(exitCode !== undefined ? { exitCode } : {}),
		...(background ? { background: true as const } : {}),
		...(userAborted ? { userAborted: true as const } : {}),
		...(imageGen ? { imageGen } : {}),
		...((toolName === OFFER_TOOL || toolName === PERMISSION_TOOL) && !isError && typeof details?.offerId === "string" && details.offerId.length <= 64 ? { offerId: details.offerId } : {}),
		...(!isSubagent && text.length > TOOL_TEXT_LIMIT ? { lines: lineCount(text) } : {}),
	};
}

/** A record, not a list: an outcome added to the union and left out here fails to compile (review 2676 R2). */
const TURN_OUTCOMES: Record<HarnessTurnOutcome, true> = { settled: true, aborted: true, interrupted: true, error: true, refused: true };

/** A finite count that is not negative, else 0: a number from the worker or a stored session, unchecked until here. */
export function wireCount(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function subagentRole(value: unknown): HarnessSubagentRole {
	return isSubagentRole(value) ? value : "worker";
}

/** An outcome outside the closed set reads as an error (review 2676 N3). */
export function turnOutcome(value: unknown): HarnessTurnOutcome {
	return typeof value === "string" && Object.prototype.hasOwnProperty.call(TURN_OUTCOMES, value) ? (value as HarnessTurnOutcome) : "error";
}

/** A subagent's usage from the worker or its stored result, every field checked: it goes to the renderer as is. */
export function subagentUsage(value: unknown): HarnessSubagentUsage {
	const usage = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
	return {
		input: wireCount(usage.input),
		output: wireCount(usage.output),
		cacheRead: wireCount(usage.cacheRead),
		cacheWrite: wireCount(usage.cacheWrite),
		cost: wireCount(usage.cost),
		priced: usage.priced === true,
		billing: usage.billing === "subscription" ? "subscription" : "api",
	};
}

/** One of the user's own subagents, as a stored result names it. */
function ownSubagent(value: unknown): { own?: OwnSubagentRef } {
	const { id, name } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
	return typeof id === "string" && id && id.length <= 100 && typeof name === "string" && name ? { own: { id, name: clipMiddle(visibleSummary(clipMiddle(name, 80)), 80) } } : {};
}

const laterRun = (value: unknown): { run?: number } => (Number.isInteger(value) && (value as number) > 1 ? { run: value as number } : {});

/** What a `subagent` call returned at once, or nothing when the result names no child it started. */
function subagentStart(value: unknown): HarnessSubagentStart | undefined {
	const started = (value as { started?: Partial<Record<keyof HarnessSubagentStart, unknown>> } | undefined)?.started;
	const { subagentId, handle, label } = started ?? {};
	if (typeof subagentId !== "string" || !subagentId || subagentId.length > 200 || typeof handle !== "string" || !/^sub-[0-9a-f]{8}$/.test(handle)) return undefined;
	return { subagentId, handle, label: clipMiddle(visibleSummary(clipMiddle(typeof label === "string" && label ? label : "subagent", 80)), 200), role: subagentRole(started?.role), ...ownSubagent(started?.own), ...(started?.fork === true ? { fork: true } : {}), ...laterRun(started?.run), ...(started?.act === "message" || started?.act === "stop" ? { act: started.act } : {}), ...(started?.choosing === true ? { choosing: true as const } : {}) };
}

/** A finished subagent's details as its card shows them, or nothing when they name no subagent. */
export function subagentSummary(value: unknown, entryId: string | undefined): HarnessSubagentSummary | undefined {
	const details = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
	const { subagentId, label, model, modelLabel } = details;
	if (typeof subagentId !== "string" || subagentId === "" || subagentId.length > 200) return undefined;
	const entry = typeof entryId === "string" && entryId !== "" && entryId.length <= 200 ? entryId : undefined;
	// Only results stored before v1.67 lack `toolCallId`: their ids may repeat, so their card is named by its entry (review 2679 W1).
	const unique = typeof details.toolCallId === "string" || !entry;
	return {
		subagentId,
		...(entry ? { entryId: entry } : {}),
		cardId: unique ? subagentId : `entry:${entry}`,
		label: clipMiddle(visibleSummary(clipMiddle(typeof label === "string" && label ? label : "subagent", 80)), 200),
		role: subagentRole(details.role),
		...ownSubagent(details.own),
		...(details.fork === true ? { fork: true } : {}),
		model: typeof model === "string" && model ? clipMiddle(visibleSummary(clipMiddle(model, 200)), 200) : null,
		modelLabel: typeof modelLabel === "string" && modelLabel ? clipMiddle(visibleSummary(clipMiddle(modelLabel, 80)), 80) : null,
		...laterRun(details.run),
		outcome: turnOutcome(details.outcome),
		usage: subagentUsage(details.usage),
		durationMs: wireCount(details.durationMs),
		notRun: Array.isArray(details.notRun) ? details.notRun.length : 0,
		...(typeof details.toolCalls === "number" ? { toolCalls: wireCount(details.toolCalls) } : {}),
	};
}

/** The end of a running tool's output, from a `tool_execution_update`'s partial result. */
export function toolProgressTail(partialResult: unknown): string {
	return clipTail(contentText((partialResult as { content?: unknown } | undefined)?.content), TOOL_TAIL_LIMIT);
}

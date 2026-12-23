/**
 * The chat's subagents, read from the ledger like its questions (`questions.ts`): one record starts a child, the first
 * record that ends it wins, and what the agent must hear of it is a notice with an id of its own, told once.
 * decisions/2026/12/23/async-subagents.md
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HarnessSubagentPart } from "../../shared/harness-conversation";
import { inboxLedgerState } from "./inbox";
import { currentConversation, type LedgerRecord, returnedSteers } from "./ledger";
import { DEV3_INSTANCE, pidAlive } from "./lock";
import { SUBAGENT_DIR } from "./protocol";
import { sessionHolds } from "./questions";
import { type SubagentDetails, subagentOpening } from "./subagents";
import { subagentSummary, TOOL_TEXT_LIMIT, visibleClip } from "./tool-view";

type StartedRecord = Extract<LedgerRecord, { type: "subagent-started" }>;

export interface SubagentRecord extends Omit<StartedRecord, "type" | "at"> {
	startedAt: string;
	end?: { at: string; notice: string; details: SubagentDetails; quiet: boolean };
}

/** A finished child the agent has not heard of. */
export interface SubagentNotice {
	notice: string;
	/** The user stopped everything: it goes with whatever is sent next and wakes nobody. */
	quiet: boolean;
	child: SubagentRecord & { end: NonNullable<SubagentRecord["end"]> };
}

export interface SubagentState {
	/** Every child of the current conversation, in launch order. */
	children: SubagentRecord[];
	/** In the order the children ended. */
	notices: SubagentNotice[];
}

export function subagentState(records: LedgerRecord[]): SubagentState {
	const current = currentConversation(records);
	const unreached = new Set(current.flatMap((record) => (record.type === "run-end" && (record.promptSent === false || record.outcome === "refused") ? [record.runId] : [])));
	const told = new Set(inboxLedgerState(current).taken);
	const dropped = new Set<string>();
	const heard = new Set<string>();
	const children = new Map<string, SubagentRecord>();
	const ended: string[] = [];
	for (const record of current) {
		if (record.type === "run-start" && !unreached.has(record.runId)) {
			for (const notice of record.told ?? []) told.add(notice);
			for (const id of record.droppedSubagents ?? []) dropped.add(id);
		} else if (record.type === "subagent-started") {
			if (children.has(record.id)) continue;
			const { type: _type, at, ...child } = record;
			children.set(record.id, { ...child, startedAt: at });
		} else if (record.type === "subagent-ended") {
			const child = children.get(record.id);
			if (!child || child.end) continue;
			child.end = { at: record.at, notice: record.notice, details: record.details, quiet: record.quiet === true };
			ended.push(record.id);
		} else if (record.type === "subagent-notice") {
			const child = children.get(record.id);
			if (child?.end) child.end.notice = record.notice;
		} else if (record.type === "subagent-told") heard.add(record.id);
	}
	return {
		children: [...children.values()].filter((child) => !dropped.has(child.id)),
		notices: ended.flatMap((id) => {
			const child = children.get(id);
			if (!child?.end || dropped.has(id) || heard.has(id) || told.has(child.end.notice)) return [];
			return [{ notice: child.end.notice, quiet: child.end.quiet, child: child as SubagentNotice["child"] }];
		}),
	};
}

/** A pid is reused in time: another dev3's child is not believed for longer than any child may run. */
const FOREIGN_CHILD_MS = 12 * 60 * 60_000;

/** Whether the dev3 that started the child still runs it, as far as its record says. */
export function subagentAlive(child: SubagentRecord, now = Date.now(), alive: (pid: number) => boolean = pidAlive): boolean {
	if (child.end) return false;
	if (child.pid === process.pid) return child.instance === DEV3_INSTANCE;
	return now - Date.parse(child.startedAt) < FOREIGN_CHILD_MS && alive(child.pid);
}

/** The children at work now, in any dev3. */
export function liveSubagents(records: LedgerRecord[]): SubagentRecord[] {
	return subagentState(records).children.filter((child) => subagentAlive(child));
}

/** The children started after `at`: an edit of the message sent then leaves them on the old branch. */
export function subagentsStartedAfter(records: readonly LedgerRecord[], at: string): string[] {
	const since = Date.parse(at);
	return records.flatMap((record) => (record.type === "subagent-started" && Date.parse(record.at) > since ? [record.id] : []));
}

/** The notices run `runId` carried in its own prompt: a retry sends that prompt again, with the results in it. */
export function subagentNoticesOf(records: LedgerRecord[], runId: string): string[] {
	const start = records.find((record): record is Extract<LedgerRecord, { type: "run-start" }> => record.type === "run-start" && record.runId === runId);
	const carried = new Set([...(start?.inbox ?? []), ...(start?.told ?? [])]);
	return subagentState(records).children.flatMap((child) => (child.end && carried.has(child.end.notice) ? [child.end.notice] : []));
}

/**
 * Results that only failed runs took. pi stores a message before it asks the model, so one the session lacks was never
 * read and goes `again`; one it holds was, and is `told` for good. Only with no turn running anywhere.
 */
export function lostSubagentResults(records: LedgerRecord[], sessionFile: string | null): { again: string[]; told: string[] } {
	const current = currentConversation(records);
	const { children, notices } = subagentState(records);
	const untold = new Set(notices.map((notice) => notice.child.id));
	const settled = new Set(current.flatMap((record) => (record.type === "subagent-told" ? [record.id] : [])));
	const ends = new Map<string, Extract<LedgerRecord, { type: "run-end" }>>();
	for (const record of current) if (record.type === "run-end") ends.set(record.runId, record);
	const takers = new Map<string, string[]>();
	const take = (notice: string, runId: string) => takers.set(notice, [...(takers.get(notice) ?? []), runId]);
	for (const record of current) {
		if (record.type === "run-start" && ends.get(record.runId)?.promptSent !== false) {
			for (const notice of [...(record.inbox ?? []), ...(record.told ?? [])]) take(notice, record.runId);
		} else if (record.type === "steer" && !ends.get(record.runId)?.steersUndelivered?.includes(record.inbox) && !returnedSteers(current, record.runId).includes(record.inbox)) take(record.inbox, record.runId);
	}
	const again: string[] = [];
	const told: string[] = [];
	for (const child of children) {
		if (!child.end || untold.has(child.id) || settled.has(child.id)) continue;
		const runs = takers.get(child.end.notice) ?? [];
		const failed = (runId: string) => {
			const end = ends.get(runId);
			return !end || end.outcome === "interrupted" || end.outcome === "error";
		};
		if (!runs.every(failed)) continue;
		(sessionHolds(sessionFile, subagentOpening(child.handle)) ? told : again).push(child.id);
	}
	return { again, told };
}

/** A finished child's whole answer, kept beside its session: the ledger is read too often to carry it. */
export function subagentAnswerFile(dir: string, sessionId: string): string {
	return join(dir, SUBAGENT_DIR, `${sessionId}.answer.md`);
}

export function readSubagentAnswer(dir: string, sessionId: string): string {
	try {
		return readFileSync(subagentAnswerFile(dir, sessionId), "utf8");
	} catch {
		return "";
	}
}

/** The result as the conversation shows it. */
export function subagentPart(dir: string, child: SubagentNotice["child"]): HarnessSubagentPart | null {
	const { details } = child.end;
	const subagent = subagentSummary(details, undefined);
	if (!subagent) return null;
	return {
		kind: "subagent",
		handle: child.handle,
		toolCallId: child.toolCallId,
		subagent,
		answer: visibleClip(readSubagentAnswer(dir, child.sessionId), TOOL_TEXT_LIMIT),
		...(details.stopCause ? { stopCause: details.stopCause } : {}),
		...(details.error ? { error: visibleClip(details.error, 500) } : {}),
	};
}

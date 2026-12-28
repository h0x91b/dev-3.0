/**
 * The chat's subagents, read from the ledger like its questions (`questions.ts`): one record starts a child, the first
 * record that ends it wins, and what the agent must hear of it is a notice with an id of its own, told once.
 * decisions/2026/12/23/async-subagents.md
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HarnessSubagentPart } from "../../shared/harness-conversation";
import { readProviderFailure } from "../../shared/harness-provider-failure";
import { inboxLedgerState } from "./inbox";
import { currentConversation, type LedgerRecord, steerReturned } from "./ledger";
import { DEV3_INSTANCE, pidAlive } from "./lock";
import { SUBAGENT_DIR, SUBAGENT_EVENT_TASK_CHARS } from "./protocol";
import { sessionHolds } from "./questions";
import type { SubagentRoute } from "../../shared/harness-subagent-roles";
import { restartOpening, type SubagentDetails, subagentOpening } from "./subagents";
import { subagentSummary, TOOL_TEXT_LIMIT, visibleClip } from "./tool-view";

type StartedRecord = Extract<LedgerRecord, { type: "subagent-started" }>;

export interface SubagentRecord extends Omit<StartedRecord, "type" | "at"> {
	startedAt: string;
	route?: SubagentRoute;
	/** What its parent wrote to it while it ran or waited, clipped. */
	messages?: string[];
	/** The user asked its parent to go on with it, by the id of what tells the parent. */
	restart?: string;
	end?: { at: string; notice: string; details: SubagentDetails; quiet: boolean };
	/** It waits for the user to choose who runs it, by the id of what tells its parent; gone once it is routed. */
	waits?: { notice: string; again?: true };
}

/** A finished child the agent has not heard of, or a Restart of one. */
export interface SubagentNotice {
	notice: string;
	/** The user stopped everything: it goes with whatever is sent next and wakes nobody. */
	quiet: boolean;
	restart?: true;
	child: SubagentRecord & { end: NonNullable<SubagentRecord["end"]> };
}

export interface SubagentState {
	/** Every child of the current conversation, in launch order. */
	children: SubagentRecord[];
	/** In the order the children ended. */
	notices: SubagentNotice[];
	/** Children that wait for the user's choice, and whose parent was not told yet. */
	waits: { notice: string; again?: true; child: SubagentRecord }[];
}

/** Runs whose prompt never reached the model. */
export const unreachedRuns = (current: readonly LedgerRecord[]) => new Set(current.flatMap((record) => (record.type === "run-end" && (record.promptSent === false || record.outcome === "refused") ? [record.runId] : [])));

/** The notices some run of the conversation took to the agent. */
export function toldNotices(current: readonly LedgerRecord[]): Set<string> {
	const unreached = unreachedRuns(current);
	const told = new Set(inboxLedgerState(current).taken);
	for (const record of current) if (record.type === "run-start" && !unreached.has(record.runId)) for (const notice of record.told ?? []) told.add(notice);
	return told;
}

export function subagentState(records: readonly LedgerRecord[]): SubagentState {
	const current = currentConversation(records);
	const unreached = unreachedRuns(current);
	const told = toldNotices(current);
	const dropped = new Set<string>();
	const heard = new Set<string>();
	const children = new Map<string, SubagentRecord>();
	const ended: string[] = [];
	const restarted: string[] = [];
	for (const record of current) {
		if (record.type === "run-start" && !unreached.has(record.runId)) {
			for (const id of record.droppedSubagents ?? []) dropped.add(id);
		} else if (record.type === "subagent-started") {
			if (children.has(record.id)) continue;
			const { type: _type, at, ...child } = record;
			children.set(record.id, { ...child, startedAt: at });
		} else if (record.type === "subagent-routed") {
			const child = children.get(record.id);
			if (!child || child.end) continue;
			const { model } = record.route;
			Object.assign(child, { route: record.route, waits: undefined, modelLabel: undefined, model: `${model.provider}/${model.id}`, ...(record.route.modelLabel ? { modelLabel: record.route.modelLabel } : {}) });
		} else if (record.type === "subagent-waits") {
			const child = children.get(record.id);
			if (child && !child.end) child.waits = { notice: record.notice, ...(record.again ? { again: true as const } : {}) };
		} else if (record.type === "subagent-restart") {
			const child = children.get(record.id);
			if (!child?.end) continue;
			child.restart = record.notice;
			if (!restarted.includes(record.id)) restarted.push(record.id);
		} else if (record.type === "subagent-message") {
			const child = children.get(record.id);
			if (child && !child.end) child.messages = [...(child.messages ?? []), record.text];
		} else if (record.type === "subagent-taken") {
			const child = children.get(record.id);
			if (child && !child.end) Object.assign(child, { pid: record.pid, instance: record.instance, startedAt: record.at });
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
		notices: [
			...ended.flatMap((id) => {
				const child = children.get(id);
				if (!child?.end || dropped.has(id) || heard.has(id) || told.has(child.end.notice)) return [];
				return [{ notice: child.end.notice, quiet: child.end.quiet, child: child as SubagentNotice["child"] }];
			}),
			...restarted.flatMap((id) => {
				const child = children.get(id);
				if (!child?.restart || dropped.has(id) || told.has(child.restart)) return [];
				return [{ notice: child.restart, quiet: false, restart: true as const, child: child as SubagentNotice["child"] }];
			}),
		],
		waits: [...children.values()].flatMap((child) => (child.waits && !child.end && !dropped.has(child.id) && !told.has(child.waits.notice) ? [{ ...child.waits, child }] : [])),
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
export function liveSubagents(records: readonly LedgerRecord[]): SubagentRecord[] {
	return subagentState(records).children.filter((child) => subagentAlive(child));
}

/** The children started after `at`: an edit of the message sent then leaves them on the old branch. */
export function subagentsStartedAfter(records: readonly LedgerRecord[], at: string): string[] {
	const since = Date.parse(at);
	return records.flatMap((record) => (record.type === "subagent-started" && Date.parse(record.at) > since ? [record.id] : []));
}

/** What run `runId` took to the agent as it started. */
export function carriedNotices(records: readonly LedgerRecord[], runId: string): Set<string> {
	const start = records.find((record): record is Extract<LedgerRecord, { type: "run-start" }> => record.type === "run-start" && record.runId === runId);
	return new Set([...(start?.inbox ?? []), ...(start?.told ?? [])]);
}

/** The notices run `runId` carried in its own prompt: a retry sends that prompt again, with the results in it. */
export function subagentNoticesOf(records: readonly LedgerRecord[], runId: string): string[] {
	const carried = carriedNotices(records, runId);
	return subagentState(records).children.flatMap((child) => [child.end?.notice, child.restart].filter((notice): notice is string => !!notice && carried.has(notice)));
}

/** Whether only failed runs took a notice, so the session may lack it. */
export function lostNotice(current: readonly LedgerRecord[]): (notice: string) => boolean {
	const ends = new Map<string, Extract<LedgerRecord, { type: "run-end" }>>();
	for (const record of current) if (record.type === "run-end") ends.set(record.runId, record);
	const returned = steerReturned(current);
	const takers = new Map<string, string[]>();
	const take = (notice: string, runId: string) => takers.set(notice, [...(takers.get(notice) ?? []), runId]);
	for (const record of current) {
		if (record.type === "run-start" && ends.get(record.runId)?.promptSent !== false) {
			for (const notice of [...(record.inbox ?? []), ...(record.told ?? [])]) take(notice, record.runId);
		} else if (record.type === "steer" && !ends.get(record.runId)?.steersUndelivered?.includes(record.inbox) && !returned(record.runId, record.inbox)) take(record.inbox, record.runId);
	}
	const failed = (runId: string) => {
		const end = ends.get(runId);
		return !end || end.outcome === "interrupted" || end.outcome === "error";
	};
	return (notice) => (takers.get(notice) ?? []).every(failed);
}

/**
 * Results that only failed runs took. pi stores a message before it asks the model, so one the session lacks was never
 * read and goes `again`; one it holds was, and is `told` for good. Only with no turn running anywhere.
 */
export function lostSubagentResults(records: readonly LedgerRecord[], sessionFile: string | null): { again: string[]; told: string[]; restarts: string[] } {
	const current = currentConversation(records);
	const { children, notices } = subagentState(records);
	const untold = new Set(notices.flatMap((notice) => (notice.restart ? [] : [notice.child.id])));
	const untoldRestarts = new Set(notices.flatMap((notice) => (notice.restart ? [notice.child.id] : [])));
	const settled = new Set(current.flatMap((record) => (record.type === "subagent-told" ? [record.id] : [])));
	const lost = lostNotice(current);
	const again: string[] = [];
	const told: string[] = [];
	const restarts = children.flatMap((child) => (child.restart && !untoldRestarts.has(child.id) && lost(child.restart) && !sessionHolds(sessionFile, restartOpening(child.handle, child.run)) ? [child.id] : []));
	for (const child of children) {
		if (!child.end || untold.has(child.id) || settled.has(child.id)) continue;
		if (!lost(child.end.notice)) continue;
		(sessionHolds(sessionFile, subagentOpening(child.handle, child.run)) ? told : again).push(child.id);
	}
	return { again, told, restarts };
}

/** A finished child's whole answer, kept beside its session: the ledger is read too often to carry it. */
export function subagentAnswerFile(dir: string, { sessionId, run }: Pick<SubagentRecord, "sessionId" | "run">): string {
	return join(dir, SUBAGENT_DIR, `${sessionId}${run ? `.run${run}` : ""}.answer.md`);
}

export function readSubagentAnswer(dir: string, child: Pick<SubagentRecord, "sessionId" | "run">): string {
	try {
		return readFileSync(subagentAnswerFile(dir, child), "utf8");
	} catch {
		return "";
	}
}

/** The result as the conversation shows it. */
export function subagentPart(dir: string, child: SubagentNotice["child"]): HarnessSubagentPart | null {
	const { details } = child.end;
	const subagent = subagentSummary(details, undefined);
	if (!subagent) return null;
	const failure = readProviderFailure(details.failure);
	return {
		kind: "subagent",
		handle: child.handle,
		toolCallId: child.toolCallId,
		// From the ledger alone: a stored session cannot name an account.
		subagent: { ...subagent, ...(details.route ? { route: details.route } : {}), ...(details.problem ? { problem: details.problem } : {}), ...(failure ? { failure } : {}) },
		answer: visibleClip(readSubagentAnswer(dir, child), TOOL_TEXT_LIMIT),
		...(details.stopCause ? { stopCause: details.stopCause } : {}),
		...(details.error ? { error: visibleClip(details.error, 500) } : {}),
		...(child.messages ? { messages: child.messages.map((text) => visibleClip(text, SUBAGENT_EVENT_TASK_CHARS)) } : {}),
		...(details.goesOn ? { goesOn: true as const } : {}),
	};
}

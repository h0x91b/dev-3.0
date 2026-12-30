/**
 * dev3's notices to a terminal agent that no running turn needs: they wait on disk until its turn ends and then go as ONE
 * message. A dev3 conversation needs none of this: its inbox is on disk and keeps them for after the turn itself.
 *
 *  - One file per notice, written before the sender hears "held" and removed once the text was typed and submitted, or
 *    taken by Claude. A dev3 that dies in between leaves the file, and the next one sends it.
 *  - The file name carries the process that owns it. Another dev3 takes it over only when that one is dead, by a rename
 *    only one of them can win, so two running dev3 never send the same notice.
 *  - A turn's end is the usual trigger. A pass every half minute covers the ends no hook reported, and "cannot tell"
 *    counts as idle (`agent-turn-running.ts`), so nothing waits for ever.
 *  - A turn that starts while the text waits for a quiet pane takes it back: it waits for that turn's end too.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { waitedNoticesText } from "../shared/agent-message-envelope";
import { AGENT_PROMPT_AFTER_TURN, AGENT_PROMPT_HELD_BY_PEER, type AgentPromptDelivery, heldOutsideDev3 } from "../shared/agent-prompt-delivery";
import type { Project, ScheduledMessage, ScheduledMessageAuthor, ScheduledMessageTarget, Task } from "../shared/types";
import { appendAgentMessageLogReceipt } from "./agent-message-log";
import { HELD_MESSAGE_WITHDRAWN } from "./agent-message-hold";
import { resolveMainAgentTarget } from "./agent-message-target";
import { paneTurnRunning, recipientTurnRunning } from "./agent-turn-running";
import { NO_LONGER_WANTED } from "./claude-peer-delivery";
import * as data from "./data";
import { DEV3_INSTANCE, pidAlive } from "./harness/lock";
import type { MergeCompletionFingerprint } from "./lifecycle/merge-prompt";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";
import { settleResolvedReminders } from "./reply-reminders";
import { restartGate } from "./restart-gate";
import { liveAgentPaneIds, resolveScheduledMessageAuthorPane } from "./scheduled-message-author";
import { onAgentTurnEnded } from "./turn-end-feed";
import { currentPrStatuses } from "./waited-pr-statuses";

const log = createLogger("turn-end-notices");

/** After a turn's end or a new notice: long enough for the Stop to settle and for what else waited to join. */
export const NOTICE_GATHER_MS = 2_000;
const PASS_MS = 30_000;
const RETRY_MS = 5 * 60_000;
/** A hand-over that never said what became of it. The older copy can no longer be typed once this passed. */
const HAND_OVER_EXPIRES_MS = 30 * 60_000;

/** What a sender may say about a message that waits for the end of a running turn. */
export interface AfterTurn {
	/** What it reports on, such as one PR: a newer one about the same thing replaces it while it waits. */
	about?: string;
	/** Never typed while the task waits for the user's answer. */
	notDuringQuestion?: true;
	/** The agent it is for. Without a live one it goes to the task's only live agent, never to a sibling. */
	subscriber?: ScheduledMessageAuthor | null;
	/** It reports the merge of the task's own branch. `handover`: the head it leaves completion to the agent for. */
	merge?: { handover: MergeCompletionFingerprint | null };
}

export interface WaitingNotice extends AfterTurn {
	version: 1;
	id: string;
	at: string;
	projectId: string;
	taskId: string;
	text: string;
	target: ScheduledMessageTarget;
	author?: ScheduledMessageAuthor;
	/** The final reply to a request: the reminder of that request ends once this is delivered. */
	resolves?: true;
}

interface Filed {
	path: string;
	notice: WaitingNotice;
}

const noticesDir = () => join(DEV3_HOME, "turn-end-notices");
const OWNER = `${process.pid}-${DEV3_INSTANCE.slice(0, 8)}`;
const FILE_NAME = /^(\d{15})\.([^.]+)\.((\d+)-[^.]+)\.json$/;

let lastStamp = 0;
let started = false;
let passTimer: ReturnType<typeof setTimeout> | null = null;
let clock: ReturnType<typeof setInterval> | null = null;
let stopListening: (() => void) | null = null;
let running: Promise<void> | null = null;
/** Notices handed over and not settled yet, by id. */
const handedOver = new Map<string, { token: object; at: number }>();
const retryAt = new Map<string, number>();

/** Off, a notice is delivered as any message: nobody here would ever release a file. */
export const keepsTurnEndNotices = (): boolean => started;

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Files a notice; it goes with the next pass that finds its agent idle. Throws when it could not be kept. */
export function fileTurnEndNotice(task: Task, message: Pick<ScheduledMessage, "id" | "text" | "target" | "author" | "resolves">, after: AfterTurn): AgentPromptDelivery {
	const notice: WaitingNotice = {
		version: 1, id: message.id, at: new Date().toISOString(), projectId: task.projectId, taskId: task.id, text: message.text, target: message.target,
		...(message.author ? { author: message.author } : {}), ...(message.resolves ? { resolves: true as const } : {}), ...after,
	};
	lastStamp = Math.max(Date.now(), lastStamp + 1);
	const path = join(noticesDir(), `${String(lastStamp).padStart(15, "0")}.${notice.id}.${OWNER}.json`);
	mkdirSync(noticesDir(), { recursive: true });
	writeFileSync(`${path}.tmp`, JSON.stringify(notice), { mode: 0o600 });
	renameSync(`${path}.tmp`, path);
	if (after.about) {
		for (const older of filed()) {
			const { notice: other } = older;
			if (older.path === path || other.taskId !== task.id || other.about !== after.about || !same(other.target, notice.target) || !same(other.subscriber, notice.subscriber)) continue;
			rmSync(older.path, { force: true });
			receipt(other, "not-delivered", "replaced by a newer state of the same PR");
		}
	}
	schedulePass();
	return { status: "held", reason: AGENT_PROMPT_AFTER_TURN, detail: "waits for the end of the agent's turn", ...(message.target.kind === "pane" ? { paneId: message.target.paneId } : {}) };
}

/** This process's notices, oldest first; those of a dead dev3 become its own. */
function filed(): Filed[] {
	let names: string[];
	try {
		names = readdirSync(noticesDir()).sort();
	} catch {
		return [];
	}
	const mine: Filed[] = [];
	for (const name of names) {
		const [, stamp, id, owner, pid] = FILE_NAME.exec(name) ?? [];
		if (!stamp) continue;
		let path = join(noticesDir(), name);
		if (owner !== OWNER) {
			if (Number(pid) !== process.pid && pidAlive(Number(pid))) continue;
			const adopted = join(noticesDir(), `${stamp}.${id}.${OWNER}.json`);
			try {
				renameSync(path, adopted);
			} catch {
				continue;
			}
			path = adopted;
		}
		try {
			const notice = JSON.parse(readFileSync(path, "utf8")) as WaitingNotice;
			if (typeof notice?.text === "string" && notice.taskId && notice.projectId && notice.target) mine.push({ path, notice });
		} catch (err) {
			log.warn("A waiting notice could not be read", { path, error: String(err) });
		}
	}
	return mine;
}

function receipt(notice: WaitingNotice, status: "delivered" | "unconfirmed" | "not-delivered", detail?: string): void {
	void data.getProject(notice.projectId)
		.then((project) => appendAgentMessageLogReceipt(project, { at: new Date().toISOString(), receiptFor: notice.id, status, deliveredVia: "turn-end", ...(detail ? { detail } : {}) }))
		.catch((err) => log.warn("Could not record what became of a notice", { taskId: notice.taskId.slice(0, 8), error: String(err) }));
}

function schedulePass(): void {
	if (!started) return;
	if (passTimer) clearTimeout(passTimer);
	passTimer = setTimeout(() => {
		// A pass already under way may have read the folder before this one was filed.
		if (running) void running.then(schedulePass);
		else void releaseTurnEndNotices();
	}, NOTICE_GATHER_MS);
}

async function pass(): Promise<void> {
	// A restart under way cuts nothing short: the next start sends them.
	if (restartGate.isSealed()) return;
	// First what is due in the tasks' own queues, so that it goes in the same message.
	await (await import("./scheduled-message-scheduler")).releaseDueAfterTurn();
	const byTask = new Map<string, Filed[]>();
	for (const each of filed()) byTask.set(each.notice.taskId, [...(byTask.get(each.notice.taskId) ?? []), each]);
	for (const [taskId, waiting] of byTask) {
		await releaseForTask(waiting).catch((err) => log.warn("Waiting notices could not be sent; they stay", { taskId: taskId.slice(0, 8), error: String(err) }));
	}
}

/** One pass over what waits: every agent that is idle now gets all of its notices as one message. */
export function releaseTurnEndNotices(): Promise<void> {
	running ??= pass().finally(() => {
		running = null;
	});
	return running;
}

async function findTask(taskId: string, projectId: string): Promise<{ project: Project; task: Task } | null> {
	const project = [...await data.loadProjects(), ...await data.loadVirtualProjects()].find((each) => each.id === projectId);
	const task = project && (await data.loadTasks(project)).find((each) => each.id === taskId);
	return project && task ? { project, task } : null;
}

const isOver = (task: Task) => task.status === "completed" || task.status === "cancelled";

/** The pane a notice goes to now, or null while its agent cannot be found. */
async function paneFor(task: Task, { author, subscriber, target }: WaitingNotice): Promise<string | null> {
	if (author) {
		const resolved = await resolveScheduledMessageAuthorPane(task, author);
		return resolved.ok ? resolved.paneId : null;
	}
	if (target.kind === "agent") {
		const main = await resolveMainAgentTarget(task);
		return main.ok ? main.paneId : null;
	}
	if (subscriber) {
		const resolved = await resolveScheduledMessageAuthorPane(task, subscriber);
		if (resolved.ok) return resolved.paneId;
	}
	const live = await liveAgentPaneIds(task);
	if (!live) return null;
	if (!subscriber && live.includes(target.paneId)) return target.paneId;
	return live.length === 1 ? live[0]! : null;
}

async function releaseForTask(waiting: Filed[]): Promise<void> {
	const { taskId, projectId } = waiting[0]!.notice;
	const found = await findTask(taskId, projectId);
	if (!found || isOver(found.task)) {
		for (const { path } of waiting) rmSync(path, { force: true });
		return;
	}
	const { task } = found;
	if (task.hibernated) return;
	const now = Date.now();
	const byPane = new Map<string, Filed[]>();
	for (const each of waiting) {
		const { notice } = each;
		const handed = handedOver.get(notice.id);
		if ((handed && now - handed.at < HAND_OVER_EXPIRES_MS) || (retryAt.get(notice.id) ?? 0) > now) continue;
		// The pane it goes to now: the subscriber's own may be gone since a resume.
		const paneId = await paneFor(task, notice);
		if (paneId ? await paneTurnRunning(task, paneId) : await recipientTurnRunning(task, notice.target, notice.author ?? notice.subscriber)) {
			if (notice.merge) await holdMergeOffer(taskId, [notice.text], notice.merge.handover);
			continue;
		}
		if (notice.notDuringQuestion && task.status === "user-questions") continue;
		if (!paneId) {
			retryAt.set(notice.id, now + RETRY_MS);
			log.info("A notice waits: its agent is not running", { taskId: taskId.slice(0, 8) });
		} else byPane.set(paneId, [...(byPane.get(paneId) ?? []), each]);
	}
	for (const [paneId, group] of byPane) if (!(await paneTurnRunning(task, paneId))) await handOver(task, paneId, group);
}

/** Loaded on demand: the PR watch and the scheduler both pull in most of the host. */
async function holdMergeOffer(taskId: string, texts: string[], handover: MergeCompletionFingerprint | null): Promise<void> {
	(await import("./pr-watch-runner")).holdMergeOffer(taskId, texts, handover);
}

/** The same notices always go under one id: Claude takes an id once, also when dev3 died before it heard so. */
function idOf(group: readonly Filed[]): string {
	if (group.length === 1) return group[0]!.notice.id;
	const hash = createHash("sha256").update(group.map(({ notice }) => notice.id).join()).digest("hex");
	return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

async function handOver(task: Task, paneId: string, group: Filed[]): Promise<void> {
	const { deliverReleasedNotices } = await import("./scheduled-message-scheduler");
	const token = {};
	for (const { notice } of group) handedOver.set(notice.id, { token, at: Date.now() });
	const mine = () => group.every(({ notice }) => handedOver.get(notice.id)?.token === token);
	const letGo = (retry: boolean) => {
		for (const { notice } of group) {
			if (handedOver.get(notice.id)?.token !== token) continue;
			handedOver.delete(notice.id);
			if (retry) retryAt.set(notice.id, Date.now() + RETRY_MS);
		}
	};
	const settle = (status: "delivered" | "unconfirmed") => {
		if (!mine()) return;
		for (const { path, notice } of group) {
			rmSync(path, { force: true });
			handedOver.delete(notice.id);
			retryAt.delete(notice.id);
			receipt(notice, status);
			if (notice.resolves) void settleResolvedReminders(notice.projectId, notice.taskId, notice.id).catch((err) => log.warn("Could not end the reminder a message resolves", { taskId: task.id.slice(0, 8), error: String(err) }));
		}
		log.info("Waiting notices went out as one message", { taskId: task.id.slice(0, 8), notices: group.length, status });
	};
	const verify = async (): Promise<string | null> => {
		if (!mine() || group.some(({ path }) => !existsSync(path))) return HELD_MESSAGE_WITHDRAWN;
		const now = (await findTask(task.id, task.projectId))?.task;
		if (!now || isOver(now) || now.hibernated) return HELD_MESSAGE_WITHDRAWN;
		if (now.status === "user-questions" && group.some(({ notice }) => notice.notDuringQuestion)) return HELD_MESSAGE_WITHDRAWN;
		return (await paneTurnRunning(now, paneId)) ? HELD_MESSAGE_WITHDRAWN : null;
	};
	const onRefused = (why: string) => {
		letGo(why !== HELD_MESSAGE_WITHDRAWN);
		// One of them was replaced: the rest goes with its successor.
		if (group.some(({ path }) => !existsSync(path))) schedulePass();
	};
	const author = group.find(({ notice }) => notice.author)?.notice.author;
	const message: ScheduledMessage = { id: idOf(group), at: "", text: waitedNoticesText(currentPrStatuses(task, { subscriber: group.find(({ notice }) => notice.subscriber)?.notice.subscriber }, group.map(({ notice }) => notice))), target: { kind: "pane", paneId }, origin: "dev3", ...(author ? { author } : {}) };
	const fate = { landed: () => settle("delivered"), lost: () => letGo(true) };
	try {
		let { delivery, sent } = await deliverReleasedNotices(task, message, { verify, onRefused }, fate);
		// Another dev3 process owns this native pane and cannot run the check at release.
		if (delivery.reason === "read-only") ({ delivery, sent } = await deliverReleasedNotices(task, message));
		const merge = group.find(({ notice }) => notice.merge)?.notice.merge;
		if (merge && delivery.status !== "not-delivered") await holdMergeOffer(task.id, [sent.text], merge.handover);
		if (delivery.status === "not-delivered") letGo(delivery.detail !== NO_LONGER_WANTED);
		else if (delivery.status !== "held") settle(delivery.status);
		else if (heldOutsideDev3(delivery) || delivery.reason === AGENT_PROMPT_HELD_BY_PEER) settle("unconfirmed");
	} catch (err) {
		letGo(true);
		throw err;
	}
}

/** Runs in every dev3 process: each releases what it filed itself, and what a dead one left. */
export function startTurnEndNotices(): void {
	if (started) return;
	started = true;
	stopListening = onAgentTurnEnded(schedulePass);
	clock = setInterval(() => void releaseTurnEndNotices(), PASS_MS);
	schedulePass();
}

export function stopTurnEndNotices(): void {
	started = false;
	stopListening?.();
	stopListening = null;
	if (clock) clearInterval(clock);
	if (passTimer) clearTimeout(passTimer);
	clock = passTimer = null;
}

/** A dev3 that died: everything it only remembered is gone. */
export function resetTurnEndNoticesForTests(): void {
	stopTurnEndNotices();
	handedOver.clear();
	retryAt.clear();
}

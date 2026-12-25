/**
 * Permission cards in a dev3 chat: the agent names tasks, dev3 finds what their terminal agents wait for and shows it,
 * and only the user's click answers. The card is kept on disk beside its conversation with the text as it was asked;
 * whether a request still waits is always asked of the registry.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { MAX_PERMISSIONS_PER_CARD, PERMISSION_HARNESSES, PERMISSION_RECONNECT_MS, type PermissionCardView, type PermissionDecision, type PermissionItemView, type PermissionOutcome, type PermissionState } from "../../shared/permission-requests";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { formatTaskRefFor } from "../../shared/task-refs";
import { getTaskTitle, type Project, type Task } from "../../shared/types";
import { visibleApprovalText } from "../../shared/visible-text";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { atomicWriteFile } from "../atomic-write";
import { applyClaudeHookStatus } from "../cli-socket/claude-hook-status";
import { parseSeqRef, resolveTaskAcrossProjects, resolveTaskFromParams, withQualifiedTaskRef } from "../cli-socket/task-resolution";
import * as data from "../data";
import type { HarnessOfferReply, HarnessPermissionCall } from "../harness/offer-tool";
import { createLogger } from "../logger";
import { DEV3_HOME } from "../paths";
import { liveStorage } from "../project-storage-live";
import { getPushMessage } from "../rpc-handlers/shared-pure";
import { taskTerminalBackendIdentity } from "../task-terminal-backend";
import { DEFAULT_TMUX_SOCKET, tmux } from "../tmux";
import { describePermission, permissionSubject, type PermissionDescription } from "./describe";
import { type PermissionRequest, permissionRegistry } from "./registry";
import { type PromptScreen, readPromptScreen } from "./screen";

const log = createLogger("permission-requests");

/** The conversation whose transcript shows the card. */
export interface PermissionCardSource {
	projectId: string;
	taskId: string;
}

interface StoredItem extends PermissionDescription {
	requestId: string;
	projectId: string;
	taskId: string;
	agent: string;
	subagent: boolean;
	/** Missing on cards from before Codex, which are all Claude's. */
	denyStops?: boolean;
	since: string;
	outcome?: PermissionOutcome;
}

interface StoredCard {
	version: 1;
	id: string;
	at: string;
	source: PermissionCardSource;
	items: StoredItem[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STARTED_AT = Date.now();

async function cardPath(source: PermissionCardSource, cardId: string): Promise<string> {
	const dir = join(harnessTaskDataDir(DEV3_HOME, liveStorage(await data.getProject(source.projectId)), source.taskId), "permission-cards");
	mkdirSync(dir, { recursive: true });
	return join(dir, `${cardId}.json`);
}

async function readCard(source: PermissionCardSource, cardId: string): Promise<StoredCard> {
	if (UUID.test(cardId)) {
		try {
			const card = JSON.parse(readFileSync(await cardPath(source, cardId), "utf8")) as StoredCard;
			if (card.version === 1 && card.id === cardId && card.source.projectId === source.projectId && card.source.taskId === source.taskId) return card;
		} catch {
			// Reported below: a card that cannot be read is no card.
		}
	}
	throw new Error("This card does not belong to this conversation");
}

/** Changes of one card, one after another. */
const writes = new Map<string, Promise<unknown>>();

function changeCard(source: PermissionCardSource, cardId: string, change: (card: StoredCard) => void): Promise<void> {
	const next = (writes.get(cardId) ?? Promise.resolve()).catch(() => {}).then(async () => {
		const card = await readCard(source, cardId);
		change(card);
		await atomicWriteFile(await cardPath(source, cardId), JSON.stringify(card));
	});
	writes.set(cardId, next);
	return next.finally(() => {
		if (writes.get(cardId) === next) writes.delete(cardId);
	});
}

/** Which cards show a request: they keep its outcome and hear about its changes. */
const cardsOf = new Map<string, Map<string, PermissionCardSource>>();

function link(requestId: string, source: PermissionCardSource, cardId: string): void {
	const cards = cardsOf.get(requestId) ?? new Map<string, PermissionCardSource>();
	cards.set(cardId, source);
	cardsOf.set(requestId, cards);
}

permissionRegistry.onChange((request) => {
	for (const [cardId, source] of cardsOf.get(request.id) ?? []) {
		const { outcome } = request;
		const stored = outcome
			? changeCard(source, cardId, (card) => {
					for (const item of card.items) if (item.requestId === request.id) item.outcome = outcome;
				}).catch((error) => log.warn("Could not keep a permission request's outcome", { cardId, error: String(error) }))
			: Promise.resolve();
		void stored.then(() => announce(source, cardId));
	}
});

function announce(source: PermissionCardSource, cardId: string): void {
	getPushMessage()?.("permissionCardChanged", { projectId: source.projectId, taskId: source.taskId, cardId });
}

const storedItem = (request: PermissionRequest): StoredItem => ({
	requestId: request.id, projectId: request.projectId, taskId: request.taskId, agent: PERMISSION_HARNESSES[request.harness], subagent: request.agentId !== null, denyStops: request.harness === "claude", since: request.since,
	...describePermission(request.toolName, request.toolInput),
});

async function findTask(source: PermissionCardSource, ref: unknown): Promise<{ project: Project; task: Task }> {
	if (typeof ref !== "string" || !ref.trim()) throw new Error("`tasks` has an empty entry");
	const taskId = ref.trim();
	if (parseSeqRef(taskId)) return resolveTaskFromParams(await withQualifiedTaskRef({ taskId, projectId: source.projectId }));
	const found = await resolveTaskAcrossProjects(taskId);
	if (!found) throw new Error(`No task ${taskId}`);
	return found;
}

/** The tool's call. The model learns which tasks wait and nothing it could answer with. */
export async function createPermissionCard(source: PermissionCardSource, call: HarnessPermissionCall): Promise<HarnessOfferReply> {
	const own = harnessOwnerTaskId(source.taskId);
	const refs = Array.isArray(call.tasks) ? call.tasks : [];
	if (refs.length === 0) throw new Error("`tasks` names no task");
	const requests = new Map<string, PermissionRequest>();
	const names = new Map<string, string>();
	const without: string[] = [];
	for (const ref of refs) {
		const { project, task } = await findTask(source, ref);
		const name = formatTaskRefFor(task.seq, project.id, source.projectId);
		if (task.id === own) throw new Error("That is this very task: ask the user here instead");
		names.set(task.id, name);
		const open = permissionRegistry.open(task.id);
		for (const request of open) requests.set(request.id, request);
		if (open.length === 0) without.push(`${name} ${agentPromptLedger.openPromptSummaries(task.id).length > 0 ? "waits on something that only its terminal can answer: ask the user to open that task" : "has no permission request dev3 can show now"}`);
	}
	if (requests.size === 0) throw new Error(without.join("; "));
	const shown = [...requests.values()].sort((a, b) => a.since.localeCompare(b.since)).slice(0, MAX_PERMISSIONS_PER_CARD);
	const card: StoredCard = { version: 1, id: randomUUID(), at: new Date().toISOString(), source: { projectId: source.projectId, taskId: source.taskId }, items: shown.map(storedItem) };
	await atomicWriteFile(await cardPath(source, card.id), JSON.stringify(card));
	for (const request of shown) link(request.id, card.source, card.id);
	const list = shown.map((request) => `${names.get(request.taskId)} (${request.toolName})`).join(", ");
	const left = requests.size - shown.length;
	return {
		ok: true,
		offerId: card.id,
		text: [
			`The user now sees ${shown.length === 1 ? "the permission request" : `${shown.length} permission requests`} of ${list}, with buttons to allow it once or to deny it.`,
			"Only their click answers; you cannot, and you will not hear what they chose. Do not tell them which to pick unless they ask.",
			...(left > 0 ? [`${left} more wait and are not on the card.`] : []),
			...(without.length ? [`${without.join("; ")}.`] : []),
		].join(" "),
	};
}

async function readScreen(request: PermissionRequest, task: Task): Promise<PromptScreen> {
	// Whatever menu a Codex terminal shows now is not this request's: that one comes once the hook is gone.
	if (request.harness === "codex" || !request.paneId || taskTerminalBackendIdentity(task) !== "tmux") return { kind: "unreadable" };
	try {
		const captured = await tmux.capturePane({ target: request.paneId, socket: task.tmuxSocket ?? DEFAULT_TMUX_SOCKET });
		return readPromptScreen(captured, permissionSubject(request.toolInput));
	} catch {
		return { kind: "unreadable" };
	}
}

async function itemState(item: StoredItem, task: Task | null): Promise<PermissionState> {
	const request = permissionRegistry.get(item.requestId);
	if (request?.outcome) return request.outcome;
	if (!request) return item.outcome ?? (Date.now() - STARTED_AT < PERMISSION_RECONNECT_MS ? { kind: "reconnecting" } : { kind: "lost" });
	const screen = task ? await readScreen(request, task) : null;
	// The hook left while the screen was read: what was on it may already be another prompt.
	if (request.outcome) return request.outcome;
	if (screen?.kind === "menu") permissionRegistry.noteMenuSeen(request.id);
	return { kind: "open", screen: screen?.kind === "menu" ? screen.text : null, ...(request.menuHidden ? { until: new Date(request.until).toISOString() } : {}) };
}

const SETTLED = new Set<PermissionState["kind"]>(["allowed", "denied", "answered-elsewhere", "gone", "lost"]);

async function itemView(card: StoredCard, item: StoredItem): Promise<PermissionItemView> {
	const project = await data.getProject(item.projectId).catch(() => null);
	const task = project ? await data.getTask(project, item.taskId).catch(() => null) : null;
	const state = await itemState(item, task);
	const shown = new Set(card.items.map(({ requestId }) => requestId));
	return {
		id: item.requestId,
		task: {
			projectId: item.projectId, projectName: visibleApprovalText(project?.name ?? ""), taskId: item.taskId, seq: task?.seq ?? 0, variantIndex: task?.variantIndex ?? null,
			title: visibleApprovalText(task ? getTaskTitle(task) : "").replace(/\s+/g, " "),
		},
		agent: item.agent, subagent: item.subagent, denyStops: item.denyStops !== false, since: item.since, ask: item.ask, body: item.body, reason: item.reason, state,
		...(SETTLED.has(state.kind) && permissionRegistry.open(item.taskId).some(({ id }) => !shown.has(id)) ? { hasNext: true as const } : {}),
	};
}

export async function viewPermissionCard(source: PermissionCardSource, cardId: string): Promise<PermissionCardView> {
	const card = await readCard(source, cardId);
	for (const item of card.items) if (!item.outcome || item.outcome.kind === "moved") link(item.requestId, card.source, cardId);
	return { id: card.id, items: await Promise.all(card.items.map((item) => itemView(card, item))) };
}

function requireItem(card: StoredCard, itemId: string): StoredItem {
	const item = card.items.find(({ requestId }) => requestId === itemId);
	if (!item) throw new Error("This request is not on this card");
	return item;
}

/**
 * What the answer means for the board and for held messages. An allowed agent works from now on, not once its call
 * ends: a long or failing one would leave the task in Has Questions. A denied Claude subagent stops, and Claude reports
 * neither its call's end nor its own. A denied Codex agent works on.
 */
async function noteAnswered({ taskId, projectId, sessionId, agentId, paneId, harness }: PermissionRequest, decision: PermissionDecision): Promise<void> {
	if (decision === "deny") agentPromptLedger.agentCallsOver(harness, taskId, sessionId, agentId);
	// The denied main agent of Claude waits for the user's next words: Has Questions is right.
	if (harness === "claude" && decision === "deny" && !agentId) return;
	const moved = harness === "codex"
		? import("../cli-socket/agent-commands").then(({ agentHandlers }) => agentHandlers["task.agentHook"]({ taskId, projectId, sessionId, agentId, paneId, harness, event: "PreToolUse" }))
		: applyClaudeHookStatus({ taskId, projectId, sessionId, agentId, event: decision === "allow" ? "PreToolUse" : "SubagentStop" });
	await Promise.resolve(moved)
		.catch((error: unknown) => log.warn("Could not move an answered task's card", { taskId: taskId.slice(0, 8), error: String(error) }));
}

/** The user's click. It answers the hook of this very request, or nothing. */
export async function answerPermission(source: PermissionCardSource, cardId: string, itemId: string, decision: PermissionDecision): Promise<PermissionCardView> {
	if (decision !== "allow" && decision !== "deny") throw new Error("Not an answer");
	const item = requireItem(await readCard(source, cardId), itemId);
	const request = permissionRegistry.get(item.requestId);
	if (request && !request.outcome) {
		// "Yes" in the terminal does not end the hook: a menu that was there and is gone was answered there.
		if (request.menuSeen && !request.menuHidden) {
			const task = await data.getProject(item.projectId).then((project) => data.getTask(project, item.taskId)).catch(() => null);
			if (task && (await readScreen(request, task)).kind === "none") permissionRegistry.release(request.id, { kind: "answered-elsewhere" });
		}
		if (permissionRegistry.answer(request.id, decision)) await noteAnswered(request, decision);
	}
	return viewPermissionCard(source, cardId);
}

/** The user goes to the terminal: a menu hidden there meanwhile comes back, and this card can no longer answer it. */
export async function releasePermission(source: PermissionCardSource, cardId: string, itemId: string): Promise<PermissionCardView> {
	const item = requireItem(await readCard(source, cardId), itemId);
	if (permissionRegistry.get(item.requestId)?.menuHidden) permissionRegistry.release(item.requestId, { kind: "moved", reason: "opened" });
	return viewPermissionCard(source, cardId);
}

/** Puts the task's next request in the place of a settled one, on the user's word only. */
export async function showNextPermission(source: PermissionCardSource, cardId: string, itemId: string): Promise<PermissionCardView> {
	await changeCard(source, cardId, (card) => {
		const item = requireItem(card, itemId);
		const next = permissionRegistry.open(item.taskId).find(({ id }) => !card.items.some(({ requestId }) => requestId === id));
		const settled = permissionRegistry.get(itemId)?.outcome ?? item.outcome ?? !permissionRegistry.get(itemId);
		if (!next || !settled) return;
		card.items[card.items.indexOf(item)] = storedItem(next);
		link(next.id, card.source, cardId);
	});
	return viewPermissionCard(source, cardId);
}

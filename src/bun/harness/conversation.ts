/**
 * A harness task's conversation on the host (H2b): its transcript, the composer's account and
 * model (design option B: host-owned, kept per task in its D2 folder), and sending a message as
 * one turn whose events are pushed to the renderer. Never imports pi.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
	HarnessComposerAccount,
	HarnessComposerChoice,
	HarnessComposerState,
	HarnessConversation,
	HarnessConversationEvent,
	HarnessModelOption,
	HarnessModelRef,
} from "../../shared/harness-conversation";
import { harnessTaskDataDir, type StorageProject } from "../../shared/project-storage";
import { isOwnHarnessEnabled } from "../harness-visibility";
import type { HarnessAccountWorker } from "./account-worker";
import type { HarnessEvent } from "./protocol";
import { HarnessTaskBusyError, harnessSessionId, runHarnessTaskTurn } from "./run-turn";
import { type HarnessAccount, HarnessUnavailableError } from "./runner";
import { readHarnessTranscript } from "./transcript";

export const COMPOSER_FILE = "composer.json";

export interface ConversationTask {
	id: string;
	worktreePath: string | null;
	foreignCode?: boolean;
}

export interface ConversationDeps {
	dev3Home: string;
	/** dev3's managed pi accounts and the registry's default one. */
	piAccounts: () => Promise<{ accounts: HarnessComposerAccount[]; activeId: string | null }>;
	/** pi's own startup model for an account (its settings.json), when set. */
	defaultModel: (accountId: string) => HarnessModelRef | null;
	/** The account's agent dir and env, as a terminal pi launch on it would get. */
	account: (accountId: string) => Promise<HarnessAccount>;
	worker: (account: HarnessAccount) => HarnessAccountWorker;
	push: (event: HarnessConversationEvent) => void;
}

export class HarnessNoAccountError extends Error {
	constructor() {
		super("No signed-in pi account: add one in Settings → Accounts");
		this.name = "HarnessNoAccountError";
	}
}

function readJson<T>(path: string): T | null {
	try {
		return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : null;
	} catch {
		return null;
	}
}

function writeJson(path: string, value: unknown): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function isChoice(value: unknown): value is HarnessComposerChoice {
	const choice = value as HarnessComposerChoice | null;
	return typeof choice?.accountId === "string" && (choice.model === null || (typeof choice.model?.provider === "string" && typeof choice.model.id === "string"));
}

/** The account and model the last message in any harness task went out with. */
export function lastChoicePath(dev3Home: string): string {
	return join(dev3Home, "data", "harness-composer.json");
}

export class HarnessConversations {
	/** Turns running in this dev3, by task id. */
	private running = new Map<string, { runId: string; worker: HarnessAccountWorker }>();

	constructor(private deps: ConversationDeps) {}

	private dir(project: StorageProject, taskId: string): string {
		return harnessTaskDataDir(this.deps.dev3Home, project, taskId);
	}

	private assertEnabled(): void {
		if (!isOwnHarnessEnabled()) {
			throw new HarnessUnavailableError("disabled", "The own harness is off (Settings → Advanced Experience)");
		}
	}

	/** The task's own choice, else the last one used anywhere, else the registry default, else any usable account. */
	async composer(project: StorageProject, taskId: string): Promise<HarnessComposerState> {
		const { accounts, activeId } = await this.deps.piAccounts();
		const usable = accounts.filter((account) => account.signedIn !== false);
		const known = (choice: HarnessComposerChoice | null) => (choice && usable.some((a) => a.id === choice.accountId) ? choice : null);
		const stored = readJson<unknown>(join(this.dir(project, taskId), COMPOSER_FILE));
		const last = readJson<unknown>(lastChoicePath(this.deps.dev3Home));
		const picked =
			known(isChoice(stored) ? stored : null) ??
			known(isChoice(last) ? last : null) ??
			known(activeId ? { accountId: activeId, model: null } : null) ??
			(usable[0] ? { accountId: usable[0].id, model: null } : null);
		const choice = picked && { accountId: picked.accountId, model: picked.model ?? this.deps.defaultModel(picked.accountId) };
		return { accounts, choice };
	}

	async conversation(project: StorageProject, task: ConversationTask): Promise<HarnessConversation> {
		this.assertEnabled();
		return {
			messages: readHarnessTranscript(this.dir(project, task.id), harnessSessionId(task.id)),
			runningRunId: this.running.get(task.id)?.runId ?? null,
			composer: await this.composer(project, task.id),
		};
	}

	async models(accountId: string): Promise<HarnessModelOption[]> {
		this.assertEnabled();
		return this.deps.worker(await this.deps.account(accountId)).models();
	}

	async setChoice(project: StorageProject, taskId: string, choice: HarnessComposerChoice): Promise<HarnessComposerState> {
		this.assertEnabled();
		if (!isChoice(choice)) throw new Error("A composer choice needs an account id and a model or null");
		const { accounts } = await this.deps.piAccounts();
		if (!accounts.some((account) => account.id === choice.accountId)) throw new Error(`Unknown pi account ${choice.accountId}`);
		writeJson(join(this.dir(project, taskId), COMPOSER_FILE), choice);
		return this.composer(project, taskId);
	}

	/** Starts one turn and resolves once it holds the task's lock; the turn's events arrive as pushes. */
	async send(project: StorageProject & { id: string }, task: ConversationTask, text: string): Promise<{ runId: string }> {
		this.assertEnabled();
		const prompt = text.trim();
		if (!prompt) throw new Error("An empty message is not sent");
		if (!task.worktreePath) throw new Error("This harness task has no worktree yet: start it first");
		const live = this.running.get(task.id);
		if (live) throw new HarnessTaskBusyError(task.id, { pid: process.pid, runId: live.runId });
		const { choice } = await this.composer(project, task.id);
		if (!choice) throw new HarnessNoAccountError();
		const worker = this.deps.worker(await this.deps.account(choice.accountId));
		writeJson(join(this.dir(project, task.id), COMPOSER_FILE), choice);
		writeJson(lastChoicePath(this.deps.dev3Home), choice);

		const ids = { projectId: project.id, taskId: task.id };
		let started: (runId: string) => void = () => {};
		const startedRun = new Promise<string>((resolve) => {
			started = resolve;
		});
		const turn = runHarnessTaskTurn({
			dev3Home: this.deps.dev3Home,
			project,
			task: { id: task.id, worktreePath: task.worktreePath, foreignCode: task.foreignCode },
			worker,
			prompt,
			model: choice.model ?? undefined,
			onStarted: (runId) => {
				this.running.set(task.id, { runId, worker });
				this.deps.push({ ...ids, runId, kind: "turn-started", prompt, at: new Date().toISOString() });
				started(runId);
			},
			onEvent: (event) => {
				const runId = this.running.get(task.id)?.runId;
				if (runId) this.forward(ids, runId, event);
			},
		});
		void turn.then(
			(result) => this.ended(ids, result.runId, result.outcome, result.error),
			(error) => {
				const runId = this.running.get(task.id)?.runId;
				if (runId) this.ended(ids, runId, "error", String((error as Error)?.message ?? error));
			},
		);
		// Busy, off or a failed ledger write rejects before the turn starts: the caller hears it.
		return { runId: await Promise.race([startedRun, turn.then(() => startedRun)]) };
	}

	abort(taskId: string): boolean {
		const live = this.running.get(taskId);
		if (!live) return false;
		live.worker.abort(live.runId);
		return true;
	}

	private ended(ids: { projectId: string; taskId: string }, runId: string, outcome: string, error?: string): void {
		if (this.running.get(ids.taskId)?.runId === runId) this.running.delete(ids.taskId);
		this.deps.push({ ...ids, runId, kind: "turn-ended", outcome, ...(error ? { error } : {}) });
	}

	private forward(ids: { projectId: string; taskId: string }, runId: string, event: HarnessEvent): void {
		if (event.type === "message_update") {
			const update = event.assistantMessageEvent as { type?: string; delta?: unknown } | undefined;
			if (update?.type === "text_delta" && typeof update.delta === "string") {
				this.deps.push({ ...ids, runId, kind: "assistant-delta", delta: update.delta });
			}
		} else if (event.type === "message_end" && (event.message as { role?: string } | undefined)?.role === "assistant") {
			this.deps.push({ ...ids, runId, kind: "assistant-done" });
		}
	}
}

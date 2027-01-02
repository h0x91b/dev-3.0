/**
 * Which account one chat and all its subagents use at each provider. Auto chooses at the first use and stays until that
 * subscription is spent or may not be used; an account picked by hand never changes here. Nothing takes an API key
 * the user did not pick. decisions/2027/01/02/bobr-subscriptions-per-provider-and-task.md
 */
import { isSubscriptionSignIn, providerFamily } from "../../shared/harness-accounts";
import type { HarnessComposerAccount, HarnessModelRef } from "../../shared/harness-conversation";
import type { HarnessAutoPreview, HarnessAutoRequest } from "../../shared/harness-usage";
import { subscribes, type TaskSubscription, type TaskSubscriptions } from "../../shared/provider-subscriptions";

export type ChatIds = { projectId: string; taskId: string };

export interface ChatSubscriptionsDeps<T extends { harnessSubscriptions?: TaskSubscriptions | null }> {
	task: (ids: ChatIds) => Promise<T>;
	/** What the chat starts from when it has nothing kept yet; null while that cannot be read. */
	start: (task: T) => TaskSubscriptions | null;
	/** Stores one provider's entry, over `start` when the chat has none, and moves the chat's own account when it runs on that provider. */
	save: (ids: ChatIds, family: string, entry: TaskSubscription, start: TaskSubscriptions | null) => Promise<T>;
	accounts: () => Promise<readonly HarnessComposerAccount[]>;
	out: (accountId: string, provider: string) => { until: number | null } | null;
	/** Kept out of Auto by the user, here or in this project. */
	excluded: (accountId: string, provider: string, projectId: string) => Promise<boolean>;
	auto: (request: HarnessAutoRequest, reserveAs: string | null) => Promise<HarnessAutoPreview>;
}

export interface SubscriptionRequest {
	model: HarnessModelRef;
	thinkingLevel?: string | null;
	/** The model stands with another effort too. */
	effortMayYield?: boolean;
}

export type TakenSubscription<T> = { task: T; entry: TaskSubscription } & (
	| { ok: true; accountId: string }
	/** `waits`: it opens by itself, at `until` when that is known. */
	| { ok: false; refusal: Extract<HarnessAutoPreview, { ok: false }>; waits: boolean; until: number | null }
);

export class ChatSubscriptions<T extends { harnessSubscriptions?: TaskSubscriptions | null }> {
	/** One choice at a time per chat: helpers that start together share the first one's. */
	private readonly lanes = new Map<string, Promise<unknown>>();

	constructor(private readonly deps: ChatSubscriptionsDeps<T>) {}

	private inLane<R>(key: string, run: () => Promise<R>): Promise<R> {
		const next = (this.lanes.get(key) ?? Promise.resolve()).catch(() => {}).then(run);
		this.lanes.set(key, next);
		void next.catch(() => {}).finally(() => {
			if (this.lanes.get(key) === next) this.lanes.delete(key);
		});
		return next;
	}

	private async read(ids: ChatIds, family: string): Promise<{ task: T; entry: TaskSubscription; start: TaskSubscriptions | null }> {
		const task = await this.deps.task(ids);
		const start = task.harnessSubscriptions ? null : this.deps.start(task);
		const kept = task.harnessSubscriptions ?? start;
		if (!kept) throw new Error("dev3 could not read its accounts. Try again.");
		return { task, entry: kept[family] ?? { mode: "auto" }, start };
	}

	entry(ids: ChatIds, provider: string): Promise<TaskSubscription> {
		return this.inLane(ids.taskId, async () => (await this.read(ids, providerFamily(provider))).entry);
	}

	/** The user's own word on a provider in this chat: nobody else's chat or setting moves with it. */
	bind(ids: ChatIds, provider: string, entry: TaskSubscription): Promise<T> {
		const family = providerFamily(provider);
		return this.inLane(ids.taskId, async () => {
			const { entry: before, start } = await this.read(ids, family);
			// The same key picked again stays what it was.
			const helpers = entry.mode === "key" && before.mode === "key" && before.accountId === entry.accountId && before.helpers;
			return this.deps.save(ids, family, { ...entry, settled: true, ...(helpers ? { helpers } : {}) }, start);
		});
	}

	/** The chat itself on what it keeps for the provider of its model, after that model changed. */
	settle(ids: ChatIds, provider: string): Promise<T> {
		const family = providerFamily(provider);
		return this.inLane(ids.taskId, async () => {
			const { entry, start } = await this.read(ids, family);
			return this.deps.save(ids, family, entry, start);
		});
	}

	/** Takes back that the key pays for this chat's subagents unasked. The chat itself stays on it. */
	askForHelpers(ids: ChatIds, provider: string): Promise<T> {
		const family = providerFamily(provider);
		return this.inLane(ids.taskId, async () => {
			const { entry: { helpers: _taken, ...entry }, start } = await this.read(ids, family);
			return this.deps.save(ids, family, entry, start);
		});
	}

	/** The account the next request on this model's provider goes to. `reserveAs` counts a new choice there until it shows in a reading. */
	take(ids: ChatIds, request: SubscriptionRequest, reserveAs: string | null = null): Promise<TakenSubscription<T>> {
		return this.inLane(ids.taskId, () => this.choose(ids, request, reserveAs));
	}

	private async choose(ids: ChatIds, { model, thinkingLevel = null, effortMayYield }: SubscriptionRequest, reserveAs: string | null): Promise<TakenSubscription<T>> {
		const family = providerFamily(model.provider);
		const { task, entry, start } = await this.read(ids, family);
		if (entry.mode !== "auto") return { ok: true, task, entry, accountId: entry.accountId as string };
		const accounts = await this.deps.accounts();
		const nameOn = (account: HarnessComposerAccount | undefined) => account?.signIns?.find(({ provider, type }) => providerFamily(provider) === family && isSubscriptionSignIn(provider, type))?.provider;
		const bound = accounts.find(({ id }) => id === entry.accountId);
		const boundName = bound?.signedIn && subscribes(bound, family) ? nameOn(bound) : undefined;
		const out = bound && boundName ? this.deps.out(bound.id, boundName) : null;
		if (bound && boundName && !out && !(await this.deps.excluded(bound.id, boundName, ids.projectId))) {
			return { ok: true, accountId: bound.id, entry, task: start ? await this.deps.save(ids, family, entry, start) : task };
		}
		// ChatGPT signs in under two names: the model's own first.
		const names = [...new Set([model.provider, ...accounts.flatMap((account) => (account.signedIn ? (nameOn(account) ?? []) : []))])];
		let refusal: Extract<HarnessAutoPreview, { ok: false }> | undefined;
		for (const effort of effortMayYield && thinkingLevel ? [thinkingLevel, null] : [thinkingLevel]) {
			for (const provider of names) {
				const pick = await this.deps.auto({ model: { provider, id: model.id }, thinkingLevel: effort, takeUnconfirmed: true, projectId: ids.projectId }, reserveAs);
				if (pick.ok) {
					const next: TaskSubscription = { ...entry, mode: "auto", accountId: pick.accountId, label: pick.label };
					return { ok: true, accountId: pick.accountId, entry: next, task: await this.deps.save(ids, family, next, start) };
				}
				if (!refusal || refusal.why === "no-account") refusal = pick;
			}
			if (refusal?.why !== "no-account") break;
		}
		const refused = refusal as NonNullable<typeof refusal>;
		const times = [refused.earliestResetAt, out?.until].filter((at): at is number => !!at);
		return { ok: false, task, entry, refusal: refused, waits: refused.why === "limits" || !!out, until: times.length ? Math.min(...times) : null };
	}
}

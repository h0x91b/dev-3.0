import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { HarnessContextBudgets } from "../../shared/harness-context-budget";
import type { HarnessComposerAccount, HarnessComposerChoice, HarnessModelOption } from "../../shared/harness-conversation";
import { RPC_STATUS_EVENT } from "../diagnostics";
import { api } from "../rpc";
import { withBudget } from "./context-limits";
import { nextModelOf } from "./effort-step";

/**
 * Each account's model list as last read, shared by the composer and the Session panel so their context window
 * (and so their "% left") can never disagree. Shown at once from here; the composer reads it again on each open.
 */
const lists = new Map<string, HarnessModelOption[]>();
const reading = new Map<string, Promise<HarnessModelOption[]>>();
/** When each list was read since the accounts last changed: an older list still names a model, but routes nothing. */
const readAt = new Map<string, number>();
const failed = new Set<string>();
const listeners = new Set<() => void>();
/** Bumped when the accounts change: an answer asked for before that is read again, never kept. */
let epoch = 0;
/** Bumped on every change, for React to compare. */
let version = 0;

/** A list this young is not read again on open; each read may start a worker of its account. */
const FRESH_MS = 5 * 60_000;
/** How many accounts other than the chat's own are read at once. */
const BACKGROUND_READS = 2;

function changed(): void {
	version++;
	for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

if (typeof window !== "undefined") {
	window.addEventListener("rpc:harnessAccountsChanged", () => {
		epoch++;
		reading.clear();
		readAt.clear();
		failed.clear();
		changed();
	});
	// A read lost with the connection says nothing about its account.
	window.addEventListener(RPC_STATUS_EVENT, (event) => {
		if ((event as CustomEvent<{ state: string }>).detail?.state !== "connected" || failed.size === 0) return;
		failed.clear();
		changed();
	});
}

/** `loading`: nobody knows yet what the account serves; `failed`: it could not be read. Neither means "lacks the model". */
export type HarnessListStatus = "loading" | "failed" | "ready";

export interface AccountModelList {
	account: HarnessComposerAccount;
	status: HarnessListStatus;
	models: HarnessModelOption[] | null;
}

const statusOf = (accountId: string): HarnessListStatus => (failed.has(accountId) ? "failed" : readAt.has(accountId) ? "ready" : "loading");

export function cachedHarnessModels(accountId: string): HarnessModelOption[] | null {
	return lists.get(accountId) ?? null;
}

/** Reads the list again; a read already under way is joined. Everyone subscribed hears the new list. */
export function loadHarnessModels(accountId: string): Promise<HarnessModelOption[]> {
	const pending = reading.get(accountId);
	if (pending) return pending;
	const asked = epoch;
	const read = api.request.listHarnessModels({ accountId }).then(
		(list) => {
			if (asked !== epoch) return loadHarnessModels(accountId);
			reading.delete(accountId);
			lists.set(accountId, list);
			readAt.set(accountId, Date.now());
			failed.delete(accountId);
			changed();
			return list;
		},
		(err: unknown) => {
			if (asked !== epoch) return loadHarnessModels(accountId);
			reading.delete(accountId);
			failed.add(accountId);
			changed();
			throw err;
		},
	);
	reading.set(accountId, read);
	return read;
}

/** The background reads under way or waiting their turn. */
let background = { free: BACKGROUND_READS, turns: [] as (() => void)[], reads: new Map<string, Promise<void>>() };

function readInBackground(accountId: string): Promise<void> {
	const pool = background;
	const known = pool.reads.get(accountId);
	if (known) return known;
	const read = (async () => {
		if (pool.free > 0) pool.free--;
		else await new Promise<void>((resolve) => pool.turns.push(resolve));
		try {
			await loadHarnessModels(accountId);
		} catch {
			// The list is marked failed; its account says so.
		} finally {
			pool.reads.delete(accountId);
			const next = pool.turns.shift();
			if (next) next();
			else pool.free++;
		}
	})();
	pool.reads.set(accountId, read);
	return read;
}

/** Reads the lists that are missing, failed or old, a few at a time; settles once all have an answer, and never rejects. */
export async function loadHarnessModelLists(accountIds: readonly string[]): Promise<void> {
	const due = accountIds.filter((id) => failed.has(id) || Date.now() - (readAt.get(id) ?? Number.NEGATIVE_INFINITY) >= FRESH_MS);
	await Promise.all(due.map(readInBackground));
}

/** Tries a failed account again; its row says "checking" meanwhile. */
export function retryHarnessModels(accountId: string): void {
	failed.delete(accountId);
	readAt.delete(accountId);
	changed();
	loadHarnessModels(accountId).catch(() => {});
}

/** The lists as they stand, for a caller outside React. */
export function harnessModelLists(accounts: readonly HarnessComposerAccount[]): AccountModelList[] {
	return accounts.map((account) => ({ account, status: statusOf(account.id), models: cachedHarnessModels(account.id) }));
}

/** Every account's list as it stands. `wanted`: also read the ones not read yet, now and when the accounts change. */
export function useHarnessModelLists(accounts: readonly HarnessComposerAccount[], wanted: boolean): AccountModelList[] {
	const seen = useSyncExternalStore(subscribe, () => version);
	const ids = accounts.filter((account) => account.signedIn).map((account) => account.id).join("\n");
	useEffect(() => {
		if (!wanted || !ids) return;
		void loadHarnessModelLists(ids.split("\n").filter((id) => statusOf(id) === "loading"));
	}, [wanted, ids, seen]);
	return useMemo(() => harnessModelLists(accounts), [accounts, seen]);
}

/** The account's list, read the first time anyone asks for it and kept current by every later read. */
export function useHarnessModels(accountId: string | null): HarnessModelOption[] | null {
	const models = useSyncExternalStore(subscribe, useCallback(() => (accountId ? cachedHarnessModels(accountId) : null), [accountId]));
	const unread = useSyncExternalStore(subscribe, useCallback(() => !!accountId && statusOf(accountId) === "loading", [accountId]));
	useEffect(() => {
		if (accountId && (unread || !lists.has(accountId))) loadHarnessModels(accountId).catch(() => {});
	}, [accountId, unread]);
	return models;
}

/** Whether the account's last read failed. */
export function useHarnessModelsFailed(accountId: string | null): boolean {
	return useSyncExternalStore(subscribe, () => !!accountId && failed.has(accountId));
}

/** The model the choice's next turn runs, under the token limits that act in the chat, as the composer resolves it. */
export function useNextHarnessModel(choice: HarnessComposerChoice | null, budgets: HarnessContextBudgets | null | undefined, accounts: readonly HarnessComposerAccount[] | null | undefined): HarnessModelOption | undefined {
	return withBudget(nextModelOf(choice, useHarnessModels(choice?.accountId ?? null), accounts), budgets);
}

/** Tests only: the lists live for the app, so each test starts without them. */
export function _resetHarnessModels(): void {
	epoch++;
	background = { free: BACKGROUND_READS, turns: [], reads: new Map() };
	lists.clear();
	reading.clear();
	readAt.clear();
	failed.clear();
	listeners.clear();
	version++;
}

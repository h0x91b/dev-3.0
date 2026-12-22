import { useEffect, useState } from "react";
import type { HarnessContextBudgets } from "../../shared/harness-context-budget";
import type { HarnessComposerChoice, HarnessModelOption } from "../../shared/harness-conversation";
import { api } from "../rpc";
import { withBudget } from "./context-limits";
import { nextModelOf } from "./effort-step";

/**
 * Each account's model list as last read, shared by the composer and the Session panel so their context window
 * (and so their "% left") can never disagree. Shown at once from here; the composer reads it again on each open.
 */
const lists = new Map<string, HarnessModelOption[]>();
const reading = new Map<string, Promise<HarnessModelOption[]>>();
const listeners = new Set<() => void>();

export function cachedHarnessModels(accountId: string): HarnessModelOption[] | null {
	return lists.get(accountId) ?? null;
}

/** Reads the list again; a read already under way is joined. Everyone subscribed hears the new list. */
export function loadHarnessModels(accountId: string): Promise<HarnessModelOption[]> {
	const pending = reading.get(accountId);
	if (pending) return pending;
	const read = api.request.listHarnessModels({ accountId }).then(
		(list) => {
			if (reading.get(accountId) === read) reading.delete(accountId);
			lists.set(accountId, list);
			for (const listener of listeners) listener();
			return list;
		},
		(err: unknown) => {
			if (reading.get(accountId) === read) reading.delete(accountId);
			throw err;
		},
	);
	reading.set(accountId, read);
	return read;
}

/** The account's list, read the first time anyone asks for it and kept current by every later read. */
export function useHarnessModels(accountId: string | null): HarnessModelOption[] | null {
	const [models, setModels] = useState(() => (accountId ? cachedHarnessModels(accountId) : null));
	useEffect(() => {
		if (!accountId) {
			setModels(null);
			return;
		}
		const sync = () => setModels(cachedHarnessModels(accountId));
		sync();
		listeners.add(sync);
		if (!lists.has(accountId)) loadHarnessModels(accountId).catch(() => {});
		return () => {
			listeners.delete(sync);
		};
	}, [accountId]);
	return models;
}

/** The model the choice's next turn runs, under the token limits that act in the chat, as the composer resolves it. */
export function useNextHarnessModel(choice: HarnessComposerChoice | null, budgets: HarnessContextBudgets | null | undefined): HarnessModelOption | undefined {
	return withBudget(nextModelOf(choice, useHarnessModels(choice?.accountId ?? null)), budgets);
}

/** Tests only: the lists live for the app, so each test starts without them. */
export function _resetHarnessModels(): void {
	lists.clear();
	reading.clear();
	listeners.clear();
}

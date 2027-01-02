import { useSyncExternalStore } from "react";
import type { TaskSubscription } from "../../shared/provider-subscriptions";

/** Whose plan the next message of a chat spends, as its composer shows it. */
export interface ChatAccount {
	accountId: string;
	provider: string;
	team: string | null;
	/** Its email, else the label dev3 keeps. */
	name: string | null;
	/** An API key or an AWS profile pays per use: there is no plan whose limits could run out. */
	payPerUse: boolean;
	/** Chosen by Auto, by hand, or an API key by hand; null when the chat cannot say. */
	mode: TaskSubscription["mode"] | null;
}

/** By conversation. It outlives the view: a dev3 task's Terminal tab is still that chat's task. */
const accounts = new Map<string, ChatAccount>();
const listeners = new Set<() => void>();

export function noteChatAccount(conversation: string, account: ChatAccount | null): void {
	const known = accounts.get(conversation);
	if (known?.accountId === account?.accountId && known?.provider === account?.provider && known?.team === account?.team && known?.name === account?.name && known?.payPerUse === account?.payPerUse && known?.mode === account?.mode) return;
	if (account) accounts.set(conversation, account);
	else accounts.delete(conversation);
	for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function useChatAccount(conversation: string | null): ChatAccount | null {
	return useSyncExternalStore(subscribe, () => (conversation ? (accounts.get(conversation) ?? null) : null));
}

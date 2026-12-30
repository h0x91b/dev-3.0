import { useCallback, useSyncExternalStore } from "react";

/** Whether the user opened a chat's list of background commands, and the failed ones they saw there: per chat, across a restart. */
interface CommandListMemory {
	open: boolean;
	seen: readonly string[];
}

const KEY = "dev3-chat-command-list";
const MAX_CHATS = 60;
const MAX_SEEN = 50;
const FOLDED: CommandListMemory = { open: false, seen: [] };

const listeners = new Set<() => void>();
let byChat: Map<string, CommandListMemory> | null = null;

function load(): Map<string, CommandListMemory> {
	if (byChat) return byChat;
	byChat = new Map();
	try {
		for (const [chat, open, seen] of JSON.parse(localStorage.getItem(KEY) ?? "[]") as [string, boolean, string[]][]) byChat.set(chat, { open, seen });
	} catch {
		// Unreadable or no storage: every list starts folded.
	}
	return byChat;
}

function change(chat: string, next: CommandListMemory): void {
	const all = load();
	all.delete(chat);
	if (next.open || next.seen.length) all.set(chat, next);
	if (all.size > MAX_CHATS) all.delete(all.keys().next().value as string);
	try {
		localStorage.setItem(KEY, JSON.stringify([...all].map(([id, { open, seen }]) => [id, open, seen])));
	} catch {
		// Full or blocked: it still holds until the app closes.
	}
	for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => void listeners.delete(listener);
};

/** Forgets what was read, as a new page does. */
export function _reloadCommandListMemory(): void {
	byChat = null;
}

export function useCommandListMemory(chat: string) {
	const { open, seen } = useSyncExternalStore(subscribe, () => load().get(chat) ?? FOLDED);
	const setOpen = useCallback((next: boolean) => change(chat, { ...(load().get(chat) ?? FOLDED), open: next }), [chat]);
	const see = useCallback((ids: readonly string[]) => {
		const now = load().get(chat) ?? FOLDED;
		const fresh = ids.filter((id) => !now.seen.includes(id));
		if (fresh.length) change(chat, { ...now, seen: [...now.seen, ...fresh].slice(-MAX_SEEN) });
	}, [chat]);
	return { open, seen, setOpen, see };
}

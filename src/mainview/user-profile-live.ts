import { useSyncExternalStore } from "react";
import type { UserProfile } from "../shared/user-profile";
import { api } from "./rpc";

/** The user's profile as this window last heard it, shared by every label under a dev3 Agent answer: read once, then pushed. */
let current: UserProfile | null = null;
let reading = false;
let listening = false;
const watchers = new Set<() => void>();

export function showUserProfile(profile: UserProfile): void {
	current = profile;
	for (const changed of watchers) changed();
}

function subscribe(changed: () => void): () => void {
	watchers.add(changed);
	if (!listening) {
		listening = true;
		window.addEventListener("rpc:userProfileUpdated", (e) => {
			const next = (e as CustomEvent<{ profile?: UserProfile }>).detail?.profile;
			if (next) showUserProfile(next);
		});
	}
	if (!current && !reading) {
		reading = true;
		// Unreadable: no label, and the next answer that has one asks again.
		void Promise.resolve()
			.then(() => api.request.getUserProfile({}))
			.then((profile) => { if (profile && !current) showUserProfile(profile); }, () => {})
			.finally(() => { reading = false; });
	}
	return () => void watchers.delete(changed);
}

export const useLiveUserProfile = (): UserProfile | null => useSyncExternalStore(subscribe, () => current);

/** Test-only. */
export function _forgetUserProfile(): void {
	current = null;
	reading = false;
}

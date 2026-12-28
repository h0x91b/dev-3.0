import { useEffect, useSyncExternalStore } from "react";
import { IDLE_RESTART_WAIT, type RestartWaitState } from "../../shared/restart-wait";
import { api } from "../rpc";

/** The host's restart gate as every window sees it: pushed on change, read once when the first view mounts. */
let snapshot: RestartWaitState = IDLE_RESTART_WAIT;
let attached = false;
let fetched = false;
const subscribers = new Set<() => void>();

function set(next: RestartWaitState) {
	if (JSON.stringify(next) === JSON.stringify(snapshot)) return;
	snapshot = next;
	subscribers.forEach((notify) => notify());
}

function subscribe(notify: () => void) {
	if (!attached) {
		attached = true;
		window.addEventListener("rpc:restartWaitChanged", (e) => set((e as CustomEvent<RestartWaitState>).detail));
	}
	subscribers.add(notify);
	return () => {
		subscribers.delete(notify);
	};
}

export function resetRestartWaitForTests(): void {
	snapshot = IDLE_RESTART_WAIT;
	fetched = false;
}

export function useRestartWait(): RestartWaitState {
	const state = useSyncExternalStore(subscribe, () => snapshot);
	useEffect(() => {
		if (fetched) return;
		fetched = true;
		// A window opened while a restart already waits must say so before the next push.
		Promise.resolve()
			.then(() => api.request.getRestartWait())
			.then((state) => set(state ?? IDLE_RESTART_WAIT))
			.catch(() => { fetched = false; });
	}, []);
	return state;
}

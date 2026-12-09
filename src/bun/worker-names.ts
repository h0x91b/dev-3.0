/**
 * Names for dev3's own Worker threads. Bun names the OS thread from the `name` option, so they show
 * in macOS crash reports. An unnamed "Worker" there is the thread Electrobun runs the dev3 app in.
 */
export const WORKER_NAMES = {
	freezeObserver: "dev3-freeze-observer",
	conversationHandoff: "dev3-handoff",
	cowClone: "dev3-clonefile",
	clipboardImage: "dev3-clipboard",
	worktreeCleanup: "dev3-worktree-cleanup",
} as const;

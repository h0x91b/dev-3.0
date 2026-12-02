import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./rpc";
import type { TaskPrRefPreview } from "../shared/task-refs";
import { parseGitHubRef, type GitHubRefPreview } from "../shared/github-refs";

/** What a hovered reference shows: a dev3 task or PR, or a GitHub `owner/repo#N`. */
export type RefPreview = TaskPrRefPreview | { kind: "github"; ref: string; result: GitHubRefPreview };

// Hover previews re-fire on every pass over a link; a short-lived cache keeps
// a paragraph full of the same `<seq:N>` from becoming one RPC per mouse move.
const TTL_MS = 15_000;
const cache = new Map<string, { at: number; promise: Promise<RefPreview | null> }>();

function request(ref: string, contextProjectId: string | undefined, fresh: boolean): Promise<RefPreview | null> {
	if (parseGitHubRef(ref)) {
		// A failed call is still a GitHub card: it says why and keeps "Open on GitHub".
		return api.request.previewGitHubRef({ ref, contextProjectId })
			.then((result): RefPreview | null => (result ? { kind: "github", ref, result } : null))
			.catch((error): RefPreview => ({ kind: "github", ref, result: { status: "error", message: String(error instanceof Error ? error.message : error) } }));
	}
	return api.request.previewTaskPrRef({ ref, contextProjectId, ...(fresh ? { fresh } : {}) });
}

export function loadTaskPrRefPreview(ref: string, contextProjectId?: string, fresh = false): Promise<RefPreview | null> {
	const key = `${contextProjectId ?? ""}\0${ref}`;
	const hit = cache.get(key);
	if (!fresh && hit && Date.now() - hit.at < TTL_MS) return hit.promise;
	const promise = request(ref, contextProjectId, fresh).catch(() => null);
	cache.set(key, { at: Date.now(), promise });
	return promise;
}

export function clearTaskPrRefPreviewCache(): void {
	cache.clear();
}

export type PreviewState = { status: "idle" | "loading" } | { status: "ready"; preview: RefPreview | null };

/** Lazy preview for one reference: nothing is fetched until `load()`. */
export function useTaskPrRefPreview(ref: string, contextProjectId?: string) {
	const [state, setState] = useState<PreviewState>({ status: "idle" });
	const alive = useRef(true);
	useEffect(() => {
		alive.current = true;
		return () => { alive.current = false; };
	}, []);
	useEffect(() => setState({ status: "idle" }), [ref, contextProjectId]);

	const run = useCallback(async (fresh: boolean) => {
		setState((prev) => (prev.status === "ready" ? prev : { status: "loading" }));
		const preview = await loadTaskPrRefPreview(ref, contextProjectId, fresh);
		if (alive.current) setState({ status: "ready", preview });
		return preview;
	}, [contextProjectId, ref]);

	const load = useCallback(() => { void run(false); }, [run]);
	const refresh = useCallback(() => run(true), [run]);
	return { state, load, refresh };
}

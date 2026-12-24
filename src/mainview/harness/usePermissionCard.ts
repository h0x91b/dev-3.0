import { useCallback, useEffect, useRef, useState } from "react";
import type { PermissionCardView, PermissionDecision, PermissionItemView } from "../../shared/permission-requests";
import { api } from "../rpc";

/** A waiting card is read again this often: its terminal menu can appear late, and nothing announces that. */
const REFRESH_MS = 5_000;

const waits = ({ state }: PermissionItemView) => state.kind === "open" || state.kind === "reconnecting";

export interface PermissionCardHandle {
	card: PermissionCardView | null;
	error: string | null;
	/** The request an answer or a step is on its way for. */
	busy: string | null;
	answer: (itemId: string, decision: PermissionDecision) => Promise<void>;
	release: (itemId: string) => Promise<void>;
	next: (itemId: string) => Promise<void>;
	reload: () => void;
}

/** One permission card as the host sees it, re-read when it changes and while something on it waits. */
export function usePermissionCard(projectId: string, taskId: string, cardId: string): PermissionCardHandle {
	const [card, setCard] = useState<PermissionCardView | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	// A ref: two clicks in one render both read the same state.
	const inFlight = useRef(false);
	// Reads may answer out of order; only the newest one is shown.
	const newest = useRef(0);
	const apply = useCallback(async (read: () => Promise<PermissionCardView>) => {
		const turn = ++newest.current;
		try {
			const view = await read();
			if (turn !== newest.current) return;
			setCard(view);
			setError(null);
		} catch (err) {
			if (turn === newest.current) setError(String((err as Error)?.message ?? err));
		}
	}, []);
	const load = useCallback(() => {
		if (inFlight.current) return Promise.resolve();
		return apply(() => api.request.getPermissionCard({ projectId, taskId, cardId }));
	}, [apply, projectId, taskId, cardId]);

	useEffect(() => {
		setCard(null);
		void load();
		const onChange = (event: Event) => {
			if ((event as CustomEvent<{ cardId: string }>).detail?.cardId === cardId) void load();
		};
		window.addEventListener("rpc:permissionCardChanged", onChange);
		return () => {
			newest.current++;
			window.removeEventListener("rpc:permissionCardChanged", onChange);
		};
	}, [load, cardId]);

	const waiting = card?.items.some(waits) ?? false;
	useEffect(() => {
		if (!waiting) return;
		const timer = setInterval(() => {
			if (!document.hidden) void load();
		}, REFRESH_MS);
		return () => clearInterval(timer);
	}, [waiting, load]);

	const act = useCallback(async (itemId: string, request: () => Promise<PermissionCardView>) => {
		if (inFlight.current) return;
		inFlight.current = true;
		setBusy(itemId);
		try {
			await apply(request);
		} finally {
			inFlight.current = false;
			setBusy(null);
		}
	}, [apply]);
	const ids = { projectId, taskId, cardId };
	return {
		card, error, busy,
		answer: (itemId, decision) => act(itemId, () => api.request.answerPermission({ ...ids, itemId, decision })),
		release: (itemId) => act(itemId, () => api.request.releasePermission({ ...ids, itemId })),
		next: (itemId) => act(itemId, () => api.request.showNextPermission({ ...ids, itemId })),
		reload: () => void load(),
	};
}

import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { HarnessAutoPreview, HarnessAutoRequest } from "../../shared/harness-usage";
import { api } from "../rpc";

/** What Auto would choose per model, shared by the account field and the dialog's Launch button so both say the same. */
const previews = new Map<string, HarnessAutoPreview>();
const wanted = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;
/** Windows reset and other launches reserve room while a dialog stays open. */
const REFRESH_MS = 60_000;

function changed(): void {
	version++;
	for (const listener of [...listeners]) listener();
}

function read(key: string): void {
	// Inside the chain, so an RPC missing from a partial test mock is a caught rejection.
	Promise.resolve()
		.then(() => api.request.previewHarnessAutoAccount(JSON.parse(key) as HarnessAutoRequest))
		.then((preview) => {
			if (!preview || !wanted.has(key)) return;
			previews.set(key, preview);
			changed();
		})
		.catch(() => {});
}

const readAll = () => [...wanted.keys()].forEach(read);

if (typeof window !== "undefined") {
	window.addEventListener("rpc:harnessUsageChanged", readAll);
	window.addEventListener("rpc:harnessAccountsChanged", readAll);
}

function want(key: string): () => void {
	const count = wanted.get(key) ?? 0;
	wanted.set(key, count + 1);
	if (count === 0) read(key);
	return () => {
		const left = (wanted.get(key) ?? 1) - 1;
		if (left > 0) wanted.set(key, left);
		else {
			wanted.delete(key);
			previews.delete(key);
		}
	};
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

const keyOf = ({ model, thinkingLevel, needsImages }: HarnessAutoRequest) =>
	JSON.stringify({ model: { provider: model.provider, id: model.id }, ...(thinkingLevel ? { thinkingLevel } : {}), ...(needsImages ? { needsImages } : {}) });

/** One preview per request, null while it is read or asked for nothing. */
export function useAutoPreviews(requests: readonly (HarnessAutoRequest | null)[]): (HarnessAutoPreview | null)[] {
	const seen = useSyncExternalStore(subscribe, () => version);
	const keys = JSON.stringify(requests.map((request) => (request ? keyOf(request) : null)));
	useEffect(() => {
		const drops = (JSON.parse(keys) as (string | null)[]).flatMap((key) => (key ? [want(key)] : []));
		const timer = drops.length ? setInterval(readAll, REFRESH_MS) : null;
		return () => {
			drops.forEach((drop) => drop());
			if (timer) clearInterval(timer);
		};
	}, [keys]);
	return useMemo(() => (JSON.parse(keys) as (string | null)[]).map((key) => (key ? (previews.get(key) ?? null) : null)), [keys, seen]);
}

/** Tests only. */
export function _resetAutoPreviews(): void {
	previews.clear();
	wanted.clear();
}

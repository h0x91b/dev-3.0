import { useEffect, useState } from "react";
import type { LiveModel } from "../../shared/agent-live-models";
import type { CodingAgent } from "../../shared/types";
import { api } from "../rpc";
import { DEV3_AGENT_ID } from "../../shared/dev3-agent";

/**
 * The models the agent CLI reports for the picker's account (omp, pi), newest
 * first. Null while loading and whenever the answer is unknown — the picker then
 * shows only the agent's presets, exactly as before. Re-asks when the agent or
 * the account changes, because the account decides which providers are signed in.
 */
export function useLiveModels(agent: CodingAgent | undefined | null, accountId?: string | null): LiveModel[] | null {
	const agentId = agent?.id ?? null;
	// Keyed by agent and account: right after a switch the previous list would otherwise be offered for one render,
	// long enough for the picker to auto-pick (or apply a favorite against) a model the new pick does not have.
	const [answer, setAnswer] = useState<{ agentId: string; accountId: string | null; models: LiveModel[] | null } | null>(null);
	// A dev3 harness sign-in changes which models its account serves, with the dialog still open.
	const [signIns, setSignIns] = useState(0);
	useEffect(() => {
		if (agentId !== DEV3_AGENT_ID) return;
		const bump = () => setSignIns((n) => n + 1);
		window.addEventListener("rpc:harnessAccountsChanged", bump);
		return () => window.removeEventListener("rpc:harnessAccountsChanged", bump);
	}, [agentId]);
	useEffect(() => {
		setAnswer(null);
		if (!agentId) return;
		let cancelled = false;
		// Inside the chain, so an RPC missing from a partial test mock is a caught
		// rejection rather than a crashed picker.
		Promise.resolve()
			.then(() => api.request.getAgentLiveModels({ agentId, accountId }))
			.then((result) => {
				if (!cancelled) setAnswer({ agentId, accountId: accountId ?? null, models: result?.status === "resolved" ? result.models : null });
			})
			.catch(() => {
				if (!cancelled) setAnswer(null);
			});
		return () => {
			cancelled = true;
		};
	}, [agentId, accountId, signIns]);
	return answer && answer.agentId === agentId && answer.accountId === (accountId ?? null) ? answer.models : null;
}

/** The default account's lists for several agents at once, keyed by agent id. An agent is absent while loading or unknown. */
export function useLiveModelsByAgent(agentIds: readonly string[]): ReadonlyMap<string, LiveModel[]> {
	const [lists, setLists] = useState<ReadonlyMap<string, LiveModel[]>>(new Map());
	const key = JSON.stringify(agentIds);
	useEffect(() => {
		setLists((prev) => (prev.size > 0 ? new Map() : prev));
		let cancelled = false;
		for (const agentId of JSON.parse(key) as string[]) {
			Promise.resolve()
				.then(() => api.request.getAgentLiveModels({ agentId }))
				.then((result) => {
					if (!cancelled && result?.status === "resolved") setLists((prev) => new Map(prev).set(agentId, result.models));
				})
				.catch(() => {});
		}
		return () => {
			cancelled = true;
		};
	}, [key]);
	return lists;
}

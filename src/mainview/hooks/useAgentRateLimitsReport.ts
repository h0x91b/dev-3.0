import { useEffect, useState } from "react";
import type { AgentRateLimitsReport } from "../../shared/rate-limits";
import { api } from "../rpc";

/** The latest rate-limit report: fetched once, then kept current by the monitor's push. Null while not `enabled`. */
export function useAgentRateLimitsReport(enabled = true): AgentRateLimitsReport | null {
	const [report, setReport] = useState<AgentRateLimitsReport | null>(null);
	useEffect(() => {
		if (!enabled) return;
		// Inside the chain, so an RPC missing from a partial test mock is a caught rejection.
		const read = () => void Promise.resolve()
			.then(() => api.request.getAgentRateLimits())
			.then((next) => next && setReport(next))
			.catch(() => {
				// backend not ready - the first push fills it in
			});
		read();
		function onUpdate(e: Event) {
			setReport((e as CustomEvent).detail as AgentRateLimitsReport);
		}
		window.addEventListener("rpc:agentRateLimitsUpdated", onUpdate);
		// Another sign-in can change whose limits an account shows: not left to the next poll.
		window.addEventListener("dev3:agentAccountsChanged", read);
		return () => {
			window.removeEventListener("rpc:agentRateLimitsUpdated", onUpdate);
			window.removeEventListener("dev3:agentAccountsChanged", read);
		};
	}, [enabled]);
	return enabled ? report : null;
}

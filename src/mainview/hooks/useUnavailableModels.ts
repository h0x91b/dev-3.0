import { useEffect, useState } from "react";
import type { CliVersionGap, CodingAgent } from "../../shared/types";
import { api } from "../rpc";

/** Why a preset model is flagged. `not-listed` is the CLI catalog leaving it
 *  out, which says nothing about the plan (an older CLI omits newer models);
 *  `cli-too-old` is a known minimum CLI version the installed binary misses. */
export type UnavailableModelReason = { kind: "not-listed" } | ({ kind: "cli-too-old" } & CliVersionGap);

/**
 * The preset model slugs the signed-in account cannot select for `agent`, probed
 * from the agent CLI's own model-list command (Codex/Cursor today), each with the
 * reason the picker shows for it.
 *
 * Returns null while loading, and whenever availability is `unknown` — no
 * model-list command, a logged-out CLI, or a failed probe. Null MUST mean "filter
 * nothing": hiding a model the user can actually use is worse than the dead entry
 * this removes. Re-probes when the selected agent OR account changes — the account
 * decides which catalog applies, so the two must stay in lockstep.
 */
export function useUnavailableModels(
	agent: CodingAgent | undefined | null,
	accountId?: string | null,
): ReadonlyMap<string, UnavailableModelReason> | null {
	const [unavailable, setUnavailable] = useState<ReadonlyMap<string, UnavailableModelReason> | null>(null);
	const agentId = agent?.id ?? null;
	useEffect(() => {
		setUnavailable(null);
		if (!agentId) return;
		let cancelled = false;
		// Invoke inside the chain so a synchronous throw (e.g. the RPC absent in a
		// test's partial api mock) becomes a caught rejection → unknown, never a
		// crash of the picker. Filtering nothing is always the safe fallback.
		Promise.resolve()
			.then(() => api.request.getAgentAvailableModels({ agentId, accountId }))
			.then((result) => {
				if (cancelled) return;
				if (result?.status !== "resolved") return setUnavailable(null);
				const reasons = new Map<string, UnavailableModelReason>();
				for (const model of result.unavailable) {
					const gap = result.cliTooOld?.[model];
					reasons.set(model, gap ? { kind: "cli-too-old", ...gap } : { kind: "not-listed" });
				}
				setUnavailable(reasons);
			})
			.catch(() => {
				if (!cancelled) setUnavailable(null);
			});
		return () => {
			cancelled = true;
		};
	}, [agentId, accountId]);
	return unavailable;
}

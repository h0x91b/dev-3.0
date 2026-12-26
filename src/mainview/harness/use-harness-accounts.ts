import { useEffect, useState } from "react";
import type { HarnessAccountsState } from "../../shared/harness-accounts";
import { api } from "../rpc";

/** The dev3 harness accounts, kept current while `enabled`; null until read or when the read fails. */
export function useHarnessAccounts(enabled: boolean): HarnessAccountsState | null {
	const [state, setState] = useState<HarnessAccountsState | null>(null);
	useEffect(() => {
		if (!enabled) return;
		// Only the newest read counts: an older answer would bring back a removed account.
		let newest = 0;
		const load = () => {
			const mine = ++newest;
			Promise.resolve()
				.then(() => api.request.listHarnessAccounts({}))
				.then((next) => mine === newest && setState(next), (error) => console.warn("[harness-accounts] Could not list the accounts", error));
		};
		load();
		window.addEventListener("rpc:harnessAccountsChanged", load);
		return () => {
			newest = -1;
			window.removeEventListener("rpc:harnessAccountsChanged", load);
		};
	}, [enabled]);
	return enabled ? state : null;
}

import { useEffect, useState } from "react";
import type { HarnessAccountsState } from "../../shared/harness-accounts";
import { api } from "../rpc";

/** The dev3 harness accounts, kept current while `enabled`; null until read or when the read fails. */
export function useHarnessAccounts(enabled: boolean): HarnessAccountsState | null {
	const [state, setState] = useState<HarnessAccountsState | null>(null);
	useEffect(() => {
		if (!enabled) return;
		let alive = true;
		const load = () => {
			Promise.resolve()
				.then(() => api.request.listHarnessAccounts({}))
				.then((next) => alive && setState(next), () => {});
		};
		load();
		window.addEventListener("rpc:harnessAccountsChanged", load);
		return () => {
			alive = false;
			window.removeEventListener("rpc:harnessAccountsChanged", load);
		};
	}, [enabled]);
	return enabled ? state : null;
}

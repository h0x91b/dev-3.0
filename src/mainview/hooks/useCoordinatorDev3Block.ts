import { useEffect, useState } from "react";
import type { CoordinatorDev3Block } from "../../shared/coordinator-launch";
import type { TranslationKey } from "../i18n";
import { api } from "../rpc";

/** Why a coordinator would fall back from dev3 Agent on `configId`, kept current with the accounts; null while unknown or not asked. */
export function useCoordinatorDev3Block(configId: string | null, accountId?: string): CoordinatorDev3Block | null {
	const [answer, setAnswer] = useState<{ asked: string; block: CoordinatorDev3Block | null } | null>(null);
	const question = JSON.stringify([configId, accountId]);
	useEffect(() => {
		if (!configId) return;
		let latest = 0;
		const load = () => {
			const asked = ++latest;
			Promise.resolve()
				.then(() => api.request.getCoordinatorDev3Block({ configId, ...(accountId ? { accountId } : {}) }))
				.then((block) => { if (asked === latest) setAnswer({ asked: question, block: block ?? null }); }, () => {});
		};
		load();
		window.addEventListener("rpc:harnessAccountsChanged", load);
		return () => {
			latest = -1;
			window.removeEventListener("rpc:harnessAccountsChanged", load);
		};
	}, [configId, accountId, question]);
	return configId && answer?.asked === question ? answer.block : null;
}

export const COORDINATOR_BLOCK_KEYS: Record<CoordinatorDev3Block, TranslationKey> = {
	"no-account": "settings.coordinatorDev3NoAccount",
	"signed-out": "settings.coordinatorDev3SignedOut",
	"no-model": "settings.coordinatorDev3NoModel",
};

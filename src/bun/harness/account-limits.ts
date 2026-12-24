/** The Claude subscription limits of each dev3 Agent account, off the readings its own replies left (`usage-readings.ts`). */
import type { AgentRateLimitSnapshot } from "../../shared/rate-limits";
import { createLogger } from "../logger";
import { defaultHarnessAccountsRoot, listHarnessAccounts } from "./accounts";
import { readUsageReadings } from "./usage-readings";

const log = createLogger("harness-limits");

/** Every account's last reading; an account that never reported one is absent. */
export function readAllAccountLimits(root: string = defaultHarnessAccountsRoot()): AgentRateLimitSnapshot[] {
	try {
		return listHarnessAccounts(root).accounts.flatMap(({ id }) => {
			const { anthropic } = readUsageReadings(id, root);
			return anthropic ? [{ source: "claude" as const, accountId: id, ...anthropic, creditsBalance: null, monthlyCredits: null, planType: null }] : [];
		});
	} catch (err) {
		log.warn("Could not list dev3 Agent accounts for their limits", { error: String(err) });
		return [];
	}
}

/** The subscription limits of each dev3 Agent account, by provider, off the readings its own replies left (`usage-readings.ts`). */
import type { AgentRateLimitSnapshot } from "../../shared/rate-limits";
import { createLogger } from "../logger";
import { defaultHarnessAccountsRoot, listHarnessAccounts } from "./accounts";
import { readUsageReadings } from "./usage-readings";

const log = createLogger("harness-limits");

/** Every account's last reading of each provider; an account that never reported one is absent. */
export function readAllAccountLimits(root: string = defaultHarnessAccountsRoot()): AgentRateLimitSnapshot[] {
	try {
		return listHarnessAccounts(root).accounts.flatMap(({ id }) => {
			return Object.entries(readUsageReadings(id, root)).map(([providerId, reading]) => ({
				source: providerId === "anthropic" ? "claude" as const : "codex" as const,
				accountId: id, providerId, ...reading, creditsBalance: null, monthlyCredits: null, planType: null,
			}));
		});
	} catch (err) {
		log.warn("Could not list dev3 Agent accounts for their limits", { error: String(err) });
		return [];
	}
}

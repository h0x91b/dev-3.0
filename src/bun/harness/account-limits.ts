/** The subscription limits of each dev3 Agent account, by provider, off the readings its own replies left (`usage-readings.ts`). */
import type { HarnessUsageReading } from "../../shared/harness-usage";
import type { AgentRateLimitSnapshot } from "../../shared/rate-limits";
import { createLogger } from "../logger";
import { defaultHarnessAccountsRoot, listHarnessAccounts } from "./accounts";
import { readSilentProviders, readUsageReadings } from "./usage-readings";

const log = createLogger("harness-limits");

/** Every account's last reading of each provider, without windows where it answered and named no limits; an account that never answered is absent. */
export function readAllAccountLimits(root: string = defaultHarnessAccountsRoot()): AgentRateLimitSnapshot[] {
	try {
		return listHarnessAccounts(root).accounts.flatMap(({ id }) => {
			const readings: Record<string, HarnessUsageReading> = {};
			for (const [provider, capturedAt] of Object.entries(readSilentProviders(id, root))) readings[provider] = { capturedAt, windows: [] };
			return Object.entries({ ...readings, ...readUsageReadings(id, root) }).map(([providerId, reading]) => ({
				source: providerId === "anthropic" ? "claude" as const : "codex" as const,
				accountId: id, providerId, ...reading, creditsBalance: null, monthlyCredits: null, planType: null,
			}));
		});
	} catch (err) {
		log.warn("Could not list dev3 Agent accounts for their limits", { error: String(err) });
		return [];
	}
}

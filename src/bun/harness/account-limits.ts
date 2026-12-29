/** The subscription limits of each dev3 Agent account, by provider, off the readings its own replies left (`usage-readings.ts`). */
import type { HarnessUsageReading } from "../../shared/harness-usage";
import type { AgentRateLimitSnapshot } from "../../shared/rate-limits";
import { createLogger } from "../logger";
import { defaultHarnessAccountsRoot, listHarnessAccounts, readHarnessAccountIds } from "./accounts";
import { loadUsageReadings, readSilentProviders, readUsageReadings } from "./usage-readings";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";

const log = createLogger("harness-limits");

/** Every account's last reading of each provider, without windows where it answered and named no limits; an account that never answered is absent. */
export function readAllAccountLimits(root: string = defaultHarnessAccountsRoot()): AgentRateLimitSnapshot[] {
	try {
		return listHarnessAccounts(root).accounts.flatMap(({ id }) => limitsOf(id, readUsageReadings(id, root), readSilentProviders(id, root)));
	} catch (err) {
		return none(err);
	}
}

/** {@link readAllAccountLimits} for a poll: read off this thread. */
export async function loadAllAccountLimits(root: string = defaultHarnessAccountsRoot()): Promise<AgentRateLimitSnapshot[]> {
	try {
		const ids = await readHarnessAccountIds(root);
		return (await Promise.all(ids.map(async (id) => {
			const { readings, silent } = await loadUsageReadings(id, root);
			return limitsOf(id, readings, silent);
		}))).flat();
	} catch (err) {
		return none(err);
	}
}

function limitsOf(id: string, known: Record<string, HarnessUsageReading>, silent: Record<string, number>): AgentRateLimitSnapshot[] {
	const readings: Record<string, HarnessUsageReading> = {};
	for (const [provider, capturedAt] of Object.entries(silent)) readings[provider] = { capturedAt, windows: [] };
	return Object.entries({ ...readings, ...known }).map(([providerId, reading]) => ({
		source: providerId === "anthropic" ? "claude" as const : "codex" as const,
		accountId: id, providerId, ...reading, creditsBalance: null, monthlyCredits: null, planType: null,
	}));
}

function none(err: unknown): AgentRateLimitSnapshot[] {
	log.warn(`Could not list ${OWN_AGENT_NAME} accounts for their limits`, { error: String(err) });
	return [];
}

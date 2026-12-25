/** Children all run by one account: for tests of what happens once a subagent's route is settled. */
import type { SubagentRoute } from "../../../../shared/harness-subagent-roles";
import type { HarnessAccountWorker } from "../../account-worker";
import type { SubagentRoutes } from "../../subagent-desk";

export const FIXED_ROUTE: SubagentRoute = { accountId: "contract", accountLabel: "Contract", model: { provider: "fake", id: "fake-bash" }, modelLabel: null, thinkingLevel: null, payment: "api", from: "shared" };

export function fixedRoutes(worker: () => Promise<HarnessAccountWorker>, over: Partial<SubagentRoutes> = {}, route: Partial<SubagentRoute> = {}): SubagentRoutes {
	return {
		prepare: async () => ({ ok: true, route: { ...FIXED_ROUTE, ...route }, images: [] }),
		open: async () => ({ ok: true, worker: await worker() }),
		check: async () => ({ ok: true }),
		named: async ({ model, effort }) => ({ ok: true, ...(model || effort ? { asked: {} } : {}) }), failed: () => {}, contextLimits: () => undefined,
		...over,
	};
}

/**
 * The one "Auto (balanced)": terminal launches, dev3 Agent chats, subagents and automations all choose here. A caller only
 * lists the logins that could do the work. What Auto remembers (launches that just started, logins cooling down) is kept
 * per subscription, so a chat and a terminal on the same one count together. In memory: a restart forgets it.
 */
import { type AgentAccountIdentity, codexLoginKey, type RoutableAccountKind } from "../shared/agent-accounts";
import { type AccountReservation, coolKey, exclusionKey, ROUTING_PARAMS, type RoutableAccount, routeAccount, type RoutingResult } from "../shared/account-routing";
import { claudeSubscriptionKey } from "../shared/claude-config-dir";
import { listAgentAccounts } from "./agent-accounts";
import { getProject } from "./data";
import { loadSettings } from "./settings";

let reservations: (AccountReservation & { key: string; scope: string })[] = [];
const cooling = new Map<string, Set<string>>();

/** What a login spends, under the same name for a terminal and for dev3 Agent; null when the provider's ids are not known. */
export function subscriptionKeyOf(kind: RoutableAccountKind, identity: AgentAccountIdentity | null): string | null {
	return kind === "claude" ? claudeSubscriptionKey(identity) : kind === "codex" ? codexLoginKey(identity) : null;
}

export interface AutoSelection {
	/** The quota pool: one harness's, or one of agy's two families. */
	scope: string;
	/** `dedupeKey`: the subscription. A login without one stands for itself. */
	accounts: RoutableAccount[];
	now: number;
	/** Terminals only: start on a login nobody measured while there is no reading at all. */
	takeUnmeasured?: boolean;
	/** The start this choice is for; null only looks, and remembers nothing. */
	reserveAs: string | null;
}

const spends = (account: RoutableAccount) => account.dedupeKey ?? account.id ?? "system";

export function selectAutoAccount({ scope, accounts, now, takeUnmeasured, reserveAs }: AutoSelection): RoutingResult {
	reservations = reservations.filter((entry) => now - entry.at < ROUTING_PARAMS.reservationMs);
	const ids = accounts.map(spends);
	const before = cooling.get(scope) ?? new Set<string>();
	const routed = routeAccount({ accounts: accounts.map((account, i) => ({ ...account, id: ids[i] })), reservations: reservations.filter((entry) => entry.scope === scope), now, cooling: before, takeUnmeasured });
	const at = routed.picked ? routed.assessed.findIndex((each, i) => each.status === "eligible" && ids[i] === routed.accountId) : -1;
	if (reserveAs !== null) {
		// A look at some of the logins says nothing of the others.
		const seen = new Set(ids.flatMap((id) => [coolKey(id, "short"), coolKey(id, "weekly")]));
		cooling.set(scope, new Set([...[...before].filter((key) => !seen.has(key)), ...routed.cooling]));
		if (at !== -1) reserveAutoAccount(scope, accounts[at], reserveAs, now);
	}
	return { ...routed, accountId: at === -1 ? null : accounts[at].id, assessed: routed.assessed.map((each, i) => ({ ...each, id: accounts[i].id })) };
}

/** Counts a start on a login until it shows in a reading. */
export function reserveAutoAccount(scope: string, account: RoutableAccount, reserveAs: string, now: number): void {
	reservations.push({ key: reserveAs, scope, accountId: spends(account), at: now, short: ROUTING_PARAMS.reserveShort, weekly: ROUTING_PARAMS.reserveWeekly });
}

/** The start it was reserved for never happened. */
export function releaseAutoReservation(reservedAs: string): void {
	reservations = reservations.filter((entry) => entry.key !== reservedAs);
}

/** The subscriptions the user keeps out of Auto, in Settings or for one project, wherever they are signed in. */
export async function excludedSubscriptions(kind: RoutableAccountKind, projectId?: string | null): Promise<ReadonlySet<string>> {
	const [settings, project] = await Promise.all([loadSettings(), projectId ? getProject(projectId) : null]);
	const excluded = new Set([...(settings.autoAccountExclusions ?? []), ...(project?.autoAccountExclusions ?? [])]);
	if (excluded.size === 0) return excluded;
	const state = await listAgentAccounts();
	const system = kind === "claude" ? state.claude.systemIdentity : kind === "codex" ? state.codex.currentIdentity : null;
	const logins = [...state[kind].accounts.map(({ id, identity }) => ({ id, identity })), { id: null, identity: system }];
	return new Set(logins.flatMap(({ id, identity }) => (excluded.has(exclusionKey(kind, id)) ? [subscriptionKeyOf(kind, identity)] : [])).filter((key) => key !== null));
}

export function _resetAutoSelector(): void {
	reservations = [];
	cooling.clear();
}

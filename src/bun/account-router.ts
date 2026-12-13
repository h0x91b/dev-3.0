/**
 * Bun-side state for the "Auto" account choice: the in-flight reservations
 * and hysteresis the pure router (src/shared/account-routing.ts) needs to see
 * across launches. In memory on purpose — a restart forgets them, and the next
 * limit reading covers what they predicted.
 */
import {
	ROUTING_PARAMS,
	agyQuotaFamily,
	autoDefaultApplies,
	buildRoutableAccounts,
	coolKey,
	routeAccount,
	type AccountPickReason,
	type AccountReservation,
	type AutoAccountPreview,
} from "../shared/account-routing";
import { homedir } from "node:os";
import { isAutoAccountId, type RoutableAccountKind } from "../shared/agent-accounts";
import { pinnedClaudeConfigDir } from "../shared/claude-config-dir";
import type { Project } from "../shared/types";
import { listAgentAccounts } from "./agent-accounts";
import type { AutoLaunchRoute } from "./agent-launch-availability";
import { resolveProjectEnv } from "./repo-config";
import { getAgentRateLimitsReport, getCachedRateLimitsReport } from "./rate-limit-monitor";
import { loadSettings } from "./settings";
import { createLogger } from "./logger";

const log = createLogger("account-router");

export class NoEligibleAccountError extends Error {
	override name = "NoEligibleAccountError";

	/** `conversation`: no routable account can see the conversation being resumed, so waiting for quota will not help. */
	constructor(
		readonly kind: RoutableAccountKind,
		readonly earliestResetAt: number | null,
		readonly reason: "limits" | "conversation" = "limits",
	) {
		super(
			reason === "conversation"
				? `Auto has no ${kind} account that can see this conversation`
				: earliestResetAt
					? `No ${kind} subscription account has room for Auto until ${new Date(earliestResetAt).toISOString()}`
					: `No ${kind} subscription account is available for Auto`,
		);
	}
}

export interface AutoAccountPick {
	accountId: string | null;
	label: string;
	reason: AccountPickReason;
}

interface TaggedReservation extends AccountReservation {
	key: string;
	/** Both harnesses' system logins are `accountId: null`, so the scope keeps them apart; agy's two quota families stay apart too. */
	scope: string;
}

/** Whether a login can serve this launch at all; null is the system login. */
export type AccountFilter = (accountId: string | null) => boolean | Promise<boolean>;

/** What a launch hands the command resolver so Auto can route it; a resume of a conversation gets Claude only. */
export interface AutoRoutingContext {
	exclusions: readonly string[];
	/** The project's env pins CLAUDE_CONFIG_DIR: Auto and the default account then keep that folder. */
	claudeConfigPinned: boolean;
	reservationKey: string;
}

/** The project's env pins its own Claude folder through CLAUDE_CONFIG_DIR. */
export function projectPinsClaudeConfig(projectPath: string, projectEnv: Record<string, string>): boolean {
	return pinnedClaudeConfigDir(projectEnv.CLAUDE_CONFIG_DIR, homedir(), projectPath) != null;
}

export async function autoRoutingContext(
	project: Project,
	reservationKey: string,
	projectEnv?: Record<string, string>,
): Promise<AutoRoutingContext> {
	const env = projectEnv ?? (await resolveProjectEnv(project));
	return {
		exclusions: project.autoAccountExclusions ?? [],
		claudeConfigPinned: projectPinsClaudeConfig(project.path, env),
		reservationKey,
	};
}

let reservations: TaggedReservation[] = [];
const cooling = new Map<string, Set<string>>();

/** Hysteresis is kept per harness; agy's two quota families are separate quotas. */
function routingScope(kind: RoutableAccountKind, model?: string | null): string {
	return kind === "agy" ? `agy:${agyQuotaFamily(model)}` : kind;
}

function liveReservations(scope: string, now: number): TaggedReservation[] {
	reservations = reservations.filter((r) => now - r.at < ROUTING_PARAMS.reservationMs);
	return reservations.filter((r) => r.scope === scope);
}

/** A project's exclusions only add to the app-wide ones; they never re-admit a login. */
async function routingInputs(kind: RoutableAccountKind, exclusions: readonly string[], model?: string | null) {
	const [state, report, settings] = await Promise.all([
		listAgentAccounts(),
		Promise.resolve(getCachedRateLimitsReport() ?? getAgentRateLimitsReport()),
		loadSettings(),
	]);
	return buildRoutableAccounts(kind, state, report, [...(settings.autoAccountExclusions ?? []), ...exclusions], undefined, model);
}

/** Whether a launch left on the default should be routed for this harness. */
export async function isAutoAccountDefault(kind: RoutableAccountKind): Promise<boolean> {
	const flag = (await loadSettings()).autoAccountDefault?.[kind];
	return flag === true && autoDefaultApplies(kind, flag, await listAgentAccounts());
}

/**
 * Pick an account for one fresh launch and reserve its predicted cost. The
 * route + reserve step is synchronous, so a burst of launches sees each
 * other's reservations. Throws NoEligibleAccountError — never falls back to a
 * metered login.
 */
export async function pickAutoAccount(opts: {
	kind: RoutableAccountKind;
	exclusions?: readonly string[];
	/** Tags the reservation so a failed launch can release it. */
	reservationKey: string;
	/** The launch's model: agy limits are read per model family. */
	model?: string | null;
	/** Logins it rejects are never ranked or reserved: a resume needs one that can see its conversation. */
	canUse?: AccountFilter;
}): Promise<AutoAccountPick> {
	const all = await routingInputs(opts.kind, opts.exclusions ?? [], opts.model);
	const { canUse } = opts;
	// Metered and excluded logins are dropped by the router anyway, so the filter never reads their folders.
	const usable = canUse ? await Promise.all(all.map((account) => account.metered || account.excluded || canUse(account.id))) : null;
	// Dropped before ranking, so a login another account duplicates is judged on its own folder.
	const accounts = usable ? all.filter((_, i) => usable[i]) : all;
	const now = Date.now();
	const scope = routingScope(opts.kind, opts.model);
	const result = routeAccount({ accounts, reservations: liveReservations(scope, now), now, cooling: cooling.get(scope) });
	// A filtered pass says nothing about the logins it left out: their hysteresis stays as it was.
	const outKeys = new Set(all.filter((_, i) => usable && !usable[i]).flatMap((account) => [coolKey(account.id, "short"), coolKey(account.id, "weekly")]));
	const kept = [...(cooling.get(scope) ?? [])].filter((key) => outKeys.has(key));
	cooling.set(scope, new Set([...kept, ...result.cooling]));
	if (!result.picked) {
		const earliest = result.reason.code === "none" ? result.reason.earliestResetAt : null;
		// The filter is to blame only when it left no routable login of a pool that had some: waiting cannot fix that.
		const routable = (list: typeof all) => list.some((account) => !account.metered && !account.excluded);
		const blamesFilter = !!canUse && routable(all) && !routable(accounts);
		log.info("Auto account: nothing eligible", { kind: opts.kind, earliest, blamesFilter });
		throw new NoEligibleAccountError(opts.kind, earliest, blamesFilter ? "conversation" : "limits");
	}
	reservations.push({
		key: opts.reservationKey,
		scope,
		accountId: result.accountId,
		at: now,
		short: ROUTING_PARAMS.reserveShort,
		weekly: ROUTING_PARAMS.reserveWeekly,
	});
	log.info("Auto account picked", { kind: opts.kind, reason: result.reason.code, system: result.accountId === null });
	return { accountId: result.accountId, label: result.label ?? "", reason: result.reason };
}

/** What Auto would pick right now, without reserving anything. */
export async function previewAutoAccount(opts: {
	kind: RoutableAccountKind;
	exclusions?: readonly string[];
	model?: string | null;
}): Promise<AutoAccountPreview> {
	const accounts = await routingInputs(opts.kind, opts.exclusions ?? [], opts.model);
	const now = Date.now();
	const scope = routingScope(opts.kind, opts.model);
	const result = routeAccount({ accounts, reservations: liveReservations(scope, now), now, cooling: cooling.get(scope) });
	return { picked: result.picked, accountId: result.accountId, label: result.label, reason: result.reason, assessed: result.assessed };
}

/** Drop the reservation of a launch that never started. */
export function releaseAccountReservation(reservationKey: string): void {
	reservations = reservations.filter((r) => r.key !== reservationKey);
}

export function resetAccountRouterForTests(): void {
	reservations = [];
	cooling.clear();
}

/**
 * When every variant of a launch routes through Auto and none has an eligible
 * account, the moment the launch could start: the latest of their earliest
 * resets. Null when the launch can go now (or cannot be routed at all, so it
 * stays on today's path). Throws NoEligibleAccountError when no reset is known.
 */
export async function autoLaunchDeferral(
	project: Project,
	variants: ReadonlyArray<{ accountId?: string | null }>,
	/** Per variant: its harness and preset model (the agy limit family), null when Auto cannot route it. */
	routes: ReadonlyArray<AutoLaunchRoute | null>,
): Promise<number | null> {
	if (!variants.length) return null;
	let routing: AutoRoutingContext | null = null;
	let at = 0;
	for (let i = 0; i < variants.length; i++) {
		const route = routes[i];
		const accountId = variants[i].accountId;
		if (!route) return null;
		const { kind, model } = route;
		const wantsAuto = isAutoAccountId(accountId) || (accountId === undefined && (await isAutoAccountDefault(kind)));
		if (!wantsAuto) return null;
		routing ??= await autoRoutingContext(project, "deferral-probe");
		if (kind === "claude" && routing.claudeConfigPinned) return null;
		const preview = await previewAutoAccount({ kind, exclusions: routing.exclusions, model });
		if (preview.picked) return null;
		const earliest = preview.reason.code === "none" ? preview.reason.earliestResetAt : null;
		if (earliest == null) throw new NoEligibleAccountError(kind, null);
		at = Math.max(at, earliest);
	}
	return at;
}

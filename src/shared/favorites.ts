import { liveSelectorRef, parseLiveModelConfigId } from "./agent-live-models";
import { isHarnessThinkingLevel, type HarnessThinkingLevel } from "./harness-conversation";
import type { FavoriteAgentConfig } from "./types";

/**
 * Pure operations on the user's favorite agent configurations (thin
 * `(agentId, configId[, effort])` pointers stored in `GlobalSettings.favorites`).
 *
 * These helpers are shared between the bun main process (toggle RPC + usage
 * increment) and the renderer (chip ordering). They never read the clock — the
 * caller passes `now` (epoch ms) so the logic stays deterministic and testable.
 * See docs/ux/feature-plans/agent-favorites.md + decisions/2026/07/11/agent-favorites.md.
 */

/** Hard cap on stored favorites. Adding past this evicts (see toggleFavorite). */
export const MAX_FAVORITES = 10;

/** A dev3 effort as a favorite keys it: `null`/`undefined` (Default, or not dev3) both mean none. */
export type FavoriteEffort = HarnessThinkingLevel | null | undefined;

/** The account a favorite launches on (`FavoriteAgentConfig.account`); `null`/`undefined` leave it to the launch. */
export type FavoriteAccount = string | null | undefined;

/** A Bedrock favorite saved on "None": no AWS profile, which is a pick of its own. No profile entry can have this name: theirs are trimmed. */
export const NO_AWS_PROFILE_ACCOUNT = " none";

function samePair(f: FavoriteAgentConfig, agentId: string, configId: string, effort: FavoriteEffort, account: FavoriteAccount): boolean {
	return f.agentId === agentId && f.configId === configId && (f.harnessThinkingLevel ?? null) === (effort ?? null) && (f.account ?? null) === (account ?? null);
}

/** True when `(agentId, configId, effort)` is already a favorite. */
export function isFavorite(
	favorites: FavoriteAgentConfig[],
	agentId: string,
	configId: string,
	effort?: FavoriteEffort,
	account?: FavoriteAccount,
): boolean {
	return favorites.some((f) => samePair(f, agentId, configId, effort, account));
}

/**
 * Add or remove `(agentId, configId)`. Removing drops the entry. Adding appends
 * a fresh entry (`uses: 0`, `lastUsedAt: now`); once the list is at
 * MAX_FAVORITES the lowest-`uses` **existing** entry is evicted first (ties
 * broken by oldest `lastUsedAt` — LFU then LRU). The just-added entry is never
 * the eviction victim, so an explicit "add" always takes effect. Pure — never
 * mutates the input.
 */
export function toggleFavorite(
	favorites: FavoriteAgentConfig[],
	agentId: string,
	configId: string,
	now: number,
	effort?: FavoriteEffort,
	account?: FavoriteAccount,
): FavoriteAgentConfig[] {
	if (isFavorite(favorites, agentId, configId, effort, account)) {
		return favorites.filter((f) => !samePair(f, agentId, configId, effort, account));
	}
	const entry: FavoriteAgentConfig = { agentId, configId, uses: 0, lastUsedAt: now, ...(effort ? { harnessThinkingLevel: effort } : {}), ...(account ? { account } : {}) };
	if (favorites.length < MAX_FAVORITES) return [...favorites, entry];

	// Full: evict the weakest existing entry (min uses, tie min lastUsedAt).
	let victim = 0;
	for (let i = 1; i < favorites.length; i++) {
		const f = favorites[i];
		const v = favorites[victim];
		if (f.uses < v.uses || (f.uses === v.uses && f.lastUsedAt < v.lastUsedAt)) victim = i;
	}
	return [...favorites.slice(0, victim), ...favorites.slice(victim + 1), entry];
}

/** True for the same preset and model id under another provider key: what a favorite launches as on such an account. */
function sameModelOtherProvider(favoriteConfigId: string, launchedConfigId: string): boolean {
	const favorite = parseLiveModelConfigId(favoriteConfigId);
	const launched = parseLiveModelConfigId(launchedConfigId);
	const id = liveSelectorRef(favorite?.selector)?.id;
	return !!id && favorite?.presetId === launched?.presetId && id === liveSelectorRef(launched?.selector)?.id;
}

/** The favorite a launch came from: the exact combo, else the top-ranked one (the row the menu shows) under another key. */
function launchedFavorite(
	favorites: FavoriteAgentConfig[],
	agentId: string,
	configId: string,
	effort: FavoriteEffort,
	account: FavoriteAccount,
): FavoriteAgentConfig | undefined {
	const on = (wanted: FavoriteAccount) =>
		favorites.find((f) => samePair(f, agentId, configId, effort, wanted)) ??
		orderFavorites(favorites).find((f) => samePair(f, agentId, f.configId, effort, wanted) && sameModelOtherProvider(f.configId, configId));
	// One that names no account counts a launch on any; one that names another account does not.
	return on(account) ?? (account ? on(null) : undefined);
}

/**
 * Bump `uses` and refresh `lastUsedAt` for the matching favorite (called once
 * per spawned agent on any launch of that combo). Returns the original array
 * unchanged when no favorite matches, so callers can skip a save.
 */
export function recordFavoriteUsage(
	favorites: FavoriteAgentConfig[],
	agentId: string,
	configId: string,
	now: number,
	effort?: FavoriteEffort,
	account?: FavoriteAccount,
): FavoriteAgentConfig[] {
	const launched = launchedFavorite(favorites, agentId, configId, effort, account);
	if (!launched) return favorites;
	return favorites.map((f) => (f === launched ? { ...f, uses: f.uses + 1, lastUsedAt: now } : f));
}

/** Display order: most-used first, ties broken by most-recently-used. Pure. */
export function orderFavorites(favorites: FavoriteAgentConfig[]): FavoriteAgentConfig[] {
	return [...favorites].sort((a, b) => b.uses - a.uses || b.lastUsedAt - a.lastUsedAt);
}

/**
 * Validate `favorites` loaded from disk: keep only well-formed entries (non-empty
 * string ids; numeric counters defaulted to 0), cap at MAX_FAVORITES, and return
 * `undefined` for a missing/empty/invalid value so it stays out of settings.json.
 */
export function sanitizeFavorites(raw: unknown): FavoriteAgentConfig[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const out: FavoriteAgentConfig[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const r = item as Record<string, unknown>;
		if (typeof r.agentId !== "string" || !r.agentId) continue;
		if (typeof r.configId !== "string" || !r.configId) continue;
		out.push({
			agentId: r.agentId,
			configId: r.configId,
			uses: typeof r.uses === "number" && r.uses >= 0 ? r.uses : 0,
			lastUsedAt: typeof r.lastUsedAt === "number" && r.lastUsedAt >= 0 ? r.lastUsedAt : 0,
			...(isHarnessThinkingLevel(r.harnessThinkingLevel) ? { harnessThinkingLevel: r.harnessThinkingLevel } : {}),
			...(typeof r.account === "string" && r.account ? { account: r.account } : {}),
		});
		if (out.length >= MAX_FAVORITES) break;
	}
	return out.length > 0 ? out : undefined;
}

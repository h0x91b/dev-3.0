import { expect, it } from "vitest";
import { isFavorite, recordFavoriteUsage, sanitizeFavorites, toggleFavorite } from "../../shared/favorites";

it("keeps one favorite per account, and still counts, matches and removes one saved before accounts", () => {
	const old = sanitizeFavorites([{ agentId: "a", configId: "c", uses: 2, lastUsedAt: 1 }]) ?? [];
	const both = toggleFavorite(toggleFavorite(old, "a", "c", 5, null, "prod"), "a", "c", 6, null, "sandbox");
	expect(sanitizeFavorites(JSON.parse(JSON.stringify(both)))).toEqual(both);
	const uses = (account?: string) => recordFavoriteUsage(both, "a", "c", 9, null, account).map((favorite) => favorite.uses);
	expect(uses("prod")).toEqual([2, 1, 0]);
	// An account no favorite names counts for the one that leaves it open, never for another account's.
	expect(uses("other")).toEqual([3, 0, 0]);
	const without = toggleFavorite(both, "a", "c", 9);
	expect(isFavorite(without, "a", "c")).toBe(false);
	expect(without.map(({ account }) => account)).toEqual(["prod", "sandbox"]);
});

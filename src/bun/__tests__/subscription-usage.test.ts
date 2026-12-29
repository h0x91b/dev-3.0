/** The usage of one subscription, joined across a terminal agent and dev3 Agent. Invented accounts only. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claudeSubscriptionKey } from "../../shared/claude-config-dir";
import { type AgentRateLimitSnapshot, withElapsedResets } from "../../shared/rate-limits";
import { fillProfiles } from "../harness/account-profile";
import { createHarnessAccountDir, harnessAccountDir, harnessSubscriptionKeys, registerHarnessAccount } from "../harness/accounts";
import { accountUsage, joinSubscriptionUsage, type LoginUsage, noteTerminalUsage, subscriptionReading } from "../subscription-usage";

const NOW = Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
let tmp = "";

afterEach(() => {
	noteTerminalUsage([]);
	if (tmp) rmSync(tmp, { recursive: true, force: true });
	tmp = "";
});

/** `[percent, minutes since measured, minutes to the reset]` of each window. */
type Figure = [used: number, agoMin: number, resetMin: number];

function usage(accountId: string, subscription: string | null, short: Figure, weekly: Figure, dev3 = false): LoginUsage {
	const login = { source: "claude" as const, accountId, ...(dev3 ? { providerId: "anthropic" } : {}) };
	const window = (id: string, windowMinutes: number, [usedPercent, ago, reset]: Figure) => ({ id, windowMinutes, usedPercent, resetsAt: NOW + reset * MIN, measuredAt: NOW - ago * MIN });
	const own: AgentRateLimitSnapshot = { ...login, capturedAt: NOW - Math.min(short[1], weekly[1]) * MIN, windows: [window("five_hour", 300, short), window("seven_day", 10_080, weekly)], creditsBalance: null, monthlyCredits: null, planType: null };
	return { login, subscription, own };
}

const shown = (snapshots: AgentRateLimitSnapshot[]) => snapshots.map(({ accountId, windows }) => [accountId, ...windows.map((w) => (w.expired ? "?" : w.usedPercent))]);

/** A dev3 Agent account signed in to Claude, whose profile names this person and organization. */
async function signedIn(organization: Record<string, unknown>): Promise<{ id: string; root: string }> {
	tmp ||= mkdtempSync(join(tmpdir(), "dev3-subscription-"));
	const root = join(tmp, "harness-accounts");
	const id = createHarnessAccountDir(root);
	const dir = harnessAccountDir(root, id);
	writeFileSync(join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: `fake-${id}`, refresh: "r", expires: NOW + HOUR } }));
	registerHarnessAccount(id, "Claude", root);
	const answer = async () => new Response(JSON.stringify({ account: { uuid: "person-1", email: "sam@example.com" }, organization }));
	await fillProfiles(id, dir, new Set(), answer as unknown as typeof fetch);
	return { id, root };
}

describe("one usage figure per subscription", () => {
	it("never joins two subscriptions under one email, nor a sign-in whose organization is unknown", async () => {
		const one = await signedIn({ uuid: "org-1", name: "Acme" });
		const two = await signedIn({ uuid: "org-2", name: "Acme" });
		const unknown = await signedIn({ name: "Acme" });
		const keyOf = ({ id, root }: typeof one) => harnessSubscriptionKeys(root, id).anthropic ?? null;
		const terminal = (id: string, organizationId: string | null, used: number) => usage(id, claudeSubscriptionKey({ accountId: "person-1", organizationId }), [used, 1, 60], [used, 1, 6000]);
		const logins = [terminal("t-1", "org-1", 11), terminal("t-2", "org-2", 22), terminal("t-x", null, 33)];
		noteTerminalUsage(logins);
		const joined = joinSubscriptionUsage([...logins, ...[one, two, unknown].map((account) => ({ login: { source: "claude" as const, accountId: account.id, providerId: "anthropic" }, subscription: keyOf(account), own: null }))], NOW);
		expect(shown(joined)).toEqual([["t-1", 11, 11], ["t-2", 22, 22], ["t-x", 33, 33], [one.id, 11, 11], [two.id, 22, 22]]);
		// What dev3 Agent's own Auto decides by.
		expect(subscriptionReading(one.id, "anthropic", NOW, one.root)?.windows[0].usedPercent).toBe(11);
		expect(subscriptionReading(unknown.id, "anthropic", NOW, unknown.root)).toBeNull();
	});

	it("gives both sides the freshest figure of each window", () => {
		const terminal = usage("terminal", "sub", [40, 90, 60], [70, 5, 6000]);
		const dev3 = usage("dev3", "sub", [95, 2, 60], [50, 300, 6000], true);
		const joined = joinSubscriptionUsage([terminal, dev3], NOW);
		expect(shown(joined)).toEqual([["terminal", 95, 70], ["dev3", 95, 70]]);
		// The age shown is never fresher than the older of the two.
		expect(joined[0].capturedAt).toBe(NOW - 5 * MIN);
	});

	it("joins a sign-in whose profile an older dev3 stored without the ids, so an old terminal figure gives way", async () => {
		const mine = await signedIn({ uuid: "org-1", name: "Acme" });
		const other = await signedIn({ uuid: "org-2", name: "Acme" });
		const dir = harnessAccountDir(mine.root, mine.id);
		const file = join(dir, "dev3-profile.json");
		const { subscriptions: _dropped, ...older } = JSON.parse(readFileSync(file, "utf8"));
		writeFileSync(file, JSON.stringify(older));
		const ask = vi.fn(async () => new Response(JSON.stringify({ account: { uuid: "person-1", email: "sam@example.com" }, organization: { uuid: "org-1", name: "Acme" } })));
		for (const _start of [1, 2]) await fillProfiles(mine.id, dir, new Set(), ask as unknown as typeof fetch);
		expect(ask).toHaveBeenCalledOnce();

		const terminal = (id: string, organizationId: string) => usage(id, claudeSubscriptionKey({ accountId: "person-1", organizationId }), [27, 51, 120], [72, 51, 6000]);
		noteTerminalUsage([terminal("t-1", "org-1"), terminal("t-2", "org-2")]);
		const { own } = usage(mine.id, null, [99, 2, 120], [80, 2, 6000], true);
		const all = accountUsage([own!], [mine.id, other.id], NOW, mine.root);
		expect(shown(all.terminal)).toEqual([["t-1", 99, 80], ["t-2", 27, 72]]);
		expect(shown(all.dev3Agent)).toEqual([[mine.id, 99, 80], [other.id, 27, 72]]);
	});

	it("reads a window that has reset since as unknown, never as 0%", () => {
		const [snapshot] = joinSubscriptionUsage([usage("terminal", "sub", [64, 480, -180], [30, 480, 6000]), usage("dev3", "sub", [80, 600, -300], [20, 600, 6000], true)], NOW);
		expect(shown([withElapsedResets(snapshot, NOW)])).toEqual([["terminal", "?", 30]]);
	});
});

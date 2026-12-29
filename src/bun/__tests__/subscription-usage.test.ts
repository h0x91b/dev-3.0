/** The usage of one subscription, joined across a terminal agent and dev3 Agent. Invented accounts only. */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { codexLoginKey } from "../../shared/agent-accounts";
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

	it.each([
		["a weekly window alone", { windows: [{ id: "primary", windowMinutes: 10_080, usedPercent: 26, resetsAt: NOW + 6000 * MIN }] }, 26],
		["no limit at all", { creditsBalance: "unlimited" }, "unlimited"],
		["monthly credits", { windows: [{ id: "monthly_credits", windowMinutes: null, usedPercent: 40, resetsAt: null }], monthlyCredits: { limit: 10, used: 4, remainingPercent: 60, resetsAt: null } }, null],
	] as const)("gives a ChatGPT sign-in what the Codex login of its workspace reports, never another workspace's: %s", (_name, reported, forAuto) => {
		tmp ||= mkdtempSync(join(tmpdir(), "dev3-subscription-"));
		const root = join(tmp, "harness-accounts");
		const claims = { email: "sam@example.com", "https://api.openai.com/auth": { chatgpt_account_id: "workspace-1", chatgpt_user_id: "person-1" } };
		const id = createHarnessAccountDir(root);
		writeFileSync(join(harnessAccountDir(root, id), "auth.json"), JSON.stringify({ "openai-codex": { type: "oauth", access: `h.${btoa(JSON.stringify(claims))}.s`, refresh: "r", expires: NOW + HOUR } }));
		registerHarnessAccount(id, "ChatGPT", root);
		const terminal = (accountId: string, figures: object): LoginUsage => {
			const login = { source: "codex" as const, accountId };
			return { login, subscription: codexLoginKey({ ...claims, accountId, userId: "person-1" } as never), own: { ...login, capturedAt: NOW - MIN, windows: [], creditsBalance: null, monthlyCredits: null, planType: null, ...figures } as AgentRateLimitSnapshot };
		};
		noteTerminalUsage([terminal("workspace-2", { windows: [{ id: "primary", windowMinutes: 300, usedPercent: 99, resetsAt: NOW + HOUR }] }), terminal("workspace-1", reported)]);
		const silent: AgentRateLimitSnapshot = { source: "codex", accountId: id, providerId: "openai-codex", capturedAt: NOW, windows: [], creditsBalance: null, monthlyCredits: null, planType: null };
		const { terminal: rows, dev3Agent } = accountUsage([silent], [id], NOW, root);
		const figures = ({ windows, creditsBalance, monthlyCredits }: AgentRateLimitSnapshot) => ({ windows: windows.map((w) => [w.id, w.usedPercent]), creditsBalance, monthlyCredits });
		expect(figures(dev3Agent[0])).toEqual(figures(rows[1]));
		expect(dev3Agent[0]).toMatchObject({ inTerminal: true, ...(reported as object), windows: "windows" in reported ? reported.windows : [] });
		const auto = subscriptionReading(id, "openai-codex", NOW, root);
		expect(auto && (auto.unlimited ? "unlimited" : auto.windows[0].usedPercent)).toBe(forAuto);
	});

	it("reads a sign-in that names no workspace by its email only while one is known for it, and never over its own word", () => {
		tmp ||= mkdtempSync(join(tmpdir(), "dev3-subscription-"));
		const root = join(tmp, "harness-accounts");
		const id = createHarnessAccountDir(root);
		const access = `h.${btoa(JSON.stringify({ sub: "opaque" }))}.s`;
		const subject = createHash("sha256").update("opaque").digest("hex").slice(0, 16);
		writeFileSync(join(harnessAccountDir(root, id), "auth.json"), JSON.stringify({ openai: { type: "oauth", access, refresh: "r", expires: NOW + HOUR } }));
		writeFileSync(join(harnessAccountDir(root, id), "dev3-profile.json"), JSON.stringify({ emails: { openai: "Sam@example.com" }, subjects: { openai: subject } }));
		registerHarnessAccount(id, "ChatGPT", root);
		const codex = (accountId: string, workspace: string | null, email: string, used: number): LoginUsage => {
			const login = { source: "codex" as const, accountId };
			return { login, email, subscription: workspace, own: { ...login, capturedAt: NOW - MIN, windows: [{ id: "primary", windowMinutes: 10_080, usedPercent: used, resetsAt: NOW + 6000 * MIN }], creditsBalance: null, monthlyCredits: null, planType: null } };
		};
		const home = codex("home", "ws-1", "sam@example.com", 26);
		const reads = (logins: LoginUsage[], own: AgentRateLimitSnapshot[] = []) => {
			noteTerminalUsage(logins);
			const { terminal, dev3Agent } = accountUsage(own, [id], NOW, root);
			return [shown(terminal), dev3Agent.map((s) => [s.windows[0]?.usedPercent, s.assumed]), subscriptionReading(id, "openai", NOW, root)?.windows[0].usedPercent];
		};
		// Two sign-ins of one workspace, and another person's.
		expect(reads([home, codex("again", "ws-1", "sam@example.com", 26), codex("lee", "ws-9", "lee@example.com", 99)]).slice(1)).toEqual([[[26, true]], 26]);
		expect(reads([home, codex("acme", "ws-2", "sam@example.com", 71)]).slice(1)).toEqual([[], undefined]);
		expect(reads([home, codex("unknown", null, "sam@example.com", 71)]).slice(1)).toEqual([[], undefined]);
		const its: AgentRateLimitSnapshot = { ...home.own!, accountId: id, providerId: "openai", capturedAt: NOW, windows: [{ ...home.own!.windows[0], usedPercent: 90 }] };
		expect(reads([home], [its]).slice(0, 2)).toEqual([[["home", 26]], [[90, undefined]]]);
	});

	it("reads a window that has reset since as unknown, never as 0%", () => {
		const [snapshot] = joinSubscriptionUsage([usage("terminal", "sub", [64, 480, -180], [30, 480, 6000]), usage("dev3", "sub", [80, 600, -300], [20, 600, 6000], true)], NOW);
		expect(shown([withElapsedResets(snapshot, NOW)])).toEqual([["terminal", "?", 30]]);
	});
});

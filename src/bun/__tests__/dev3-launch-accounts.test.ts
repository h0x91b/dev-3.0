import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
	accounts: [] as { id: string; label: string; signedIn: boolean; signIns?: { provider: string; type: string }[] }[],
	picks: [] as object[],
	asked: [] as Record<string, unknown>[],
	released: [] as string[],
	unreadable: false,
	saved: {} as Record<string, { accountId: string; key?: true }>,
}));
vi.mock("../settings", () => ({ loadSettingsSync: () => ({ defaultAgentId: "builtin-claude", defaultConfigId: "c", dev3ProviderAccounts: host.saved }) }));
vi.mock("../harness/accounts", () => ({
	harnessComposerAccounts: () => {
		if (host.unreadable) throw new Error("unreadable");
		return { accounts: host.accounts, activeId: "a" };
	},
}));
vi.mock("../harness/auto-account", () => ({
	pickHarnessAutoAccount: async (request: Record<string, unknown>) => {
		host.asked.push(request);
		return host.picks.shift();
	},
	releaseHarnessAutoReservation: (key: string) => host.released.push(key),
}));

import { pickedEarlier } from "../../shared/launch-payment";
import { rememberPayments, routeDev3Launch } from "../dev3-launch-accounts";
import { adoptDev3Launch } from "../lifecycle/default-dev3-launch";
import type { Task } from "../../shared/types";

const dev3 = (accountId?: string | null, configId = "dev3-ask-changes|model=anthropic/opus") => ({ agentId: "builtin-dev3", configId, ...(accountId !== undefined ? { accountId } : {}) });
const picked = (accountId: string) => ({ ok: true, accountId, label: accountId, basis: "usage", reason: { code: "tie-short", short: 10 } });

beforeEach(() => {
	Object.assign(host, { accounts: [{ id: "a", label: "A", signedIn: true }, { id: "out", label: "Out", signedIn: false }], picks: [], asked: [], released: [], unreadable: false, saved: {} });
});

describe("a dev3 launch's accounts", () => {
	it.each([["gone", /was removed/], ["out", /signed out/]])("refuses a picked account that is %s", async (accountId, message) => {
		await expect(routeDev3Launch([dev3(accountId)], {})).rejects.toThrow(message);
	});

	it("keeps with a picked account what pays for it now, also for a launch that waits", async () => {
		const signedIn = (type: string) => [{ id: "a", label: "A", signedIn: true, signIns: [{ provider: "anthropic", type }] }];
		host.accounts = signedIn("oauth");
		const { variants } = await routeDev3Launch([dev3("a")], {});
		expect(variants).toEqual([{ ...dev3("a"), harnessPayment: { accountId: "a", provider: "anthropic", kind: "subscription", at: expect.any(String) } }]);
		const [waiting] = rememberPayments([dev3("a")]);
		host.accounts = signedIn("api_key");
		expect((await routeDev3Launch([waiting], {})).variants[0].harnessPayment).toMatchObject({ kind: "subscription" });
		// Scheduled by an older dev3: what paid when it was picked is not known, and today's key is not it.
		expect((await routeDev3Launch([pickedEarlier(dev3("a"))], {})).variants[0].harnessPayment).toBeNull();
		expect((await routeDev3Launch([dev3("a")], {})).variants[0].harnessPayment).toMatchObject({ kind: "api" });
	});

	it("takes each provider's own setting where a launch names no account, and a key only where the key itself was picked", async () => {
		const both = { signedIn: true, signIns: [{ provider: "anthropic", type: "oauth" }, { provider: "openai", type: "api_key" }] };
		host.accounts = [{ id: "a", label: "A", ...both }, { id: "b", label: "B", ...both }];
		host.saved = { anthropic: { accountId: "b" }, openai: { accountId: "a", key: true } };
		const gpt = "dev3-ask-changes|model=openai/sol";
		const { variants } = await routeDev3Launch([dev3(), dev3(undefined, gpt)], {});
		expect(variants.map(({ accountId, harnessPayment }) => [accountId, harnessPayment?.kind])).toEqual([["b", "subscription"], ["a", "api"]]);
		host.saved = { openai: { accountId: "a" } };
		await expect(routeDev3Launch([dev3(undefined, gpt)], {})).rejects.toThrow("no subscription");
		host.saved = {};
		host.picks = [{ ok: false, why: "no-account", message: "no subscription runs it" }];
		await expect(routeDev3Launch([dev3(undefined, gpt)], {})).rejects.toThrow("no subscription");
	});

	it("gives back every reservation when one variant has no account", async () => {
		host.picks = [picked("a"), { ok: false, message: "at its limit" }];
		await expect(routeDev3Launch([dev3("auto"), dev3("auto")], {})).rejects.toThrow("at its limit");
		expect(host.released).toEqual([host.asked[0].reservationKey]);
	});
});

describe("a start that skipped the launch dialogs", () => {
	const start = { type: "moveRequested" as const, target: { status: "in-progress" as const, customColumnId: null }, taskPatch: dev3("auto") };

	it("is refused rather than started on an unsettled Auto", async () => {
		host.picks = [{ ok: false, message: "no recent usage" }];
		await expect(adoptDev3Launch({ id: "t1", status: "todo", worktreePath: null } as Task, start)).rejects.toThrow("no recent usage");
	});
});

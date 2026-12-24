import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
	accounts: [] as { id: string; label: string; signedIn: boolean; signIns?: { provider: string; type: string }[] }[],
	picks: [] as object[],
	asked: [] as Record<string, unknown>[],
	released: [] as string[],
	unreadable: false,
}));
vi.mock("../harness/accounts", () => ({
	harnessComposerAccounts: () => {
		if (host.unreadable) throw new Error("unreadable");
		return { accounts: host.accounts, activeId: null };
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
import { Dev3LaunchAccountError, rememberPayments, routeDev3Launch, withRoutedDev3Launch } from "../dev3-launch-accounts";
import { adoptDev3Launch } from "../lifecycle/default-dev3-launch";
import type { Task } from "../../shared/types";

const dev3 = (accountId?: string | null, configId = "dev3-ask-changes|model=anthropic/opus") => ({ agentId: "builtin-dev3", configId, ...(accountId !== undefined ? { accountId } : {}) });
const picked = (accountId: string) => ({ ok: true, accountId, label: accountId, basis: "usage", reason: { code: "tie-short", short: 10 } });

beforeEach(() => {
	Object.assign(host, { accounts: [{ id: "a", label: "A", signedIn: true }, { id: "out", label: "Out", signedIn: false }], picks: [], asked: [], released: [], unreadable: false });
});

describe("a dev3 launch's accounts", () => {
	it("turns Auto into the chosen account and keeps the mode, model and effort", async () => {
		host.picks = [picked("a")];
		const { variants } = await routeDev3Launch([{ ...dev3("auto"), harnessThinkingLevel: "high" }], { harnessThinkingLevel: "low" });
		expect(variants).toEqual([{ ...dev3("a"), harnessThinkingLevel: "high", accountPick: { reason: { code: "tie-short", short: 10 }, at: expect.any(String), subscriptionAccountId: "a" } }]);
		expect(host.asked).toMatchObject([{ model: { provider: "anthropic", id: "opus" }, thinkingLevel: "high" }]);
	});

	it("asks for the task's own effort when the variant names none", async () => {
		host.picks = [picked("a")];
		await routeDev3Launch([dev3("auto")], { harnessThinkingLevel: "low" });
		expect(host.asked[0].thinkingLevel).toBe("low");
	});

	it("leaves every other harness and the default account alone", async () => {
		const variants = [{ agentId: "builtin-claude", configId: null, accountId: "auto" }, dev3()];
		expect((await routeDev3Launch(variants, {})).variants).toEqual(variants);
		expect(host.asked).toEqual([]);
	});

	it.each([["gone", /was removed/], ["out", /signed out/]])("refuses a picked account that is %s", async (accountId, message) => {
		await expect(routeDev3Launch([dev3(accountId)], {})).rejects.toThrow(message);
	});

	it("refuses a row whose account nobody picked yet, also when it launches on its own", async () => {
		await expect(routeDev3Launch([dev3("unpicked")], {})).rejects.toThrow("Pick a dev3 account");
	});

	it("does not take an unreadable registry for a removed account", async () => {
		host.unreadable = true;
		expect((await routeDev3Launch([dev3("a")], {})).variants).toEqual([dev3("a")]);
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

	it("refuses Auto without a model", async () => {
		await expect(routeDev3Launch([dev3("auto", "dev3-ask-changes")], {})).rejects.toBeInstanceOf(Dev3LaunchAccountError);
	});

	it("gives back every reservation when one variant has no account", async () => {
		host.picks = [picked("a"), { ok: false, message: "at its limit" }];
		await expect(routeDev3Launch([dev3("auto"), dev3("auto")], {})).rejects.toThrow("at its limit");
		expect(host.released).toEqual([host.asked[0].reservationKey]);
	});

	it("gives back the reservation of a launch that failed, and keeps the one that started", async () => {
		host.picks = [picked("a"), picked("a")];
		await expect(withRoutedDev3Launch([dev3("auto")], {}, async () => Promise.reject(new Error("no worktree")))).rejects.toThrow("no worktree");
		await withRoutedDev3Launch([dev3("auto")], {}, async () => "started");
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

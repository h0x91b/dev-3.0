import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => ({ listHarnessModels: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

import { _resetHarnessModels, cachedHarnessModels, loadHarnessModels } from "../model-lists";
import { planAccountSwitch } from "../account-switch";
import { accountDividers } from "../model-dividers";
import type { HarnessThinkingLevel } from "../../../shared/harness-conversation";

const OPUS = { provider: "anthropic", id: "opus", contextWindow: 200_000 };

describe("harness model lists", () => {
	beforeEach(() => {
		_resetHarnessModels();
		request.listHarnessModels.mockReset();
	});

	it("joins a read already under way and keeps its list for the next caller", async () => {
		request.listHarnessModels.mockResolvedValue([OPUS]);
		const [a, b] = await Promise.all([loadHarnessModels("acc"), loadHarnessModels("acc")]);
		expect(a).toBe(b);
		expect(request.listHarnessModels).toHaveBeenCalledTimes(1);
		expect(cachedHarnessModels("acc")).toEqual([OPUS]);
	});

	it("keeps nothing from a failed read, so the next one asks again", async () => {
		request.listHarnessModels.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([OPUS]);
		await expect(loadHarnessModels("acc")).rejects.toThrow("offline");
		expect(cachedHarnessModels("acc")).toBeNull();
		await expect(loadHarnessModels("acc")).resolves.toEqual([OPUS]);
		expect(request.listHarnessModels).toHaveBeenCalledTimes(2);
	});
});

describe("planAccountSwitch", () => {
	const gpt = { provider: "openai", id: "gpt-a", name: "GPT A", isDefault: true as const, thinkingLevels: ["off", "low", "high"] as HarnessThinkingLevel[] };
	const claude = { provider: "anthropic", id: "claude-b", name: "Claude B", isDefault: true as const, thinkingLevels: ["low", "medium", "max"] as HarnessThinkingLevel[] };
	const plain = { provider: "other", id: "plain", name: "Plain", isDefault: true as const };

	it("keeps a model and effort the new account offers, changing nothing", () => {
		expect(planAccountSwitch({ model: { provider: "openai", id: "gpt-a" }, thinkingLevel: "high" }, [claude, gpt])).toEqual({
			model: { provider: "openai", id: "gpt-a" }, level: "high", droppedModel: null, runs: gpt, effort: null,
		});
	});

	it("takes the new account's default for a model it lacks, and clamps the effort to that model the way pi does", () => {
		expect(planAccountSwitch({ model: { provider: "openai", id: "gpt-a" }, thinkingLevel: "high" }, [claude])).toEqual({
			model: null, level: "max", droppedModel: { provider: "openai", id: "gpt-a" }, runs: claude, effort: { from: "high", to: "max" },
		});
	});

	it("names no model on an account without a default", () => {
		const fable = { provider: "anthropic", id: "claude-fable-5-2", name: "Claude Fable 5.2" };
		expect(planAccountSwitch({ model: { provider: "openai", id: "gpt-a" }, thinkingLevel: null }, [fable])).toMatchObject({ model: null, runs: null, droppedModel: { provider: "openai", id: "gpt-a" } });
	});

	describe("the same model id under another provider key", () => {
		const levels = ["minimal", "low", "medium", "high", "xhigh", "max"] as HarnessThinkingLevel[];
		const astra = (provider: string) => ({ provider, id: "gpt-6.3-astra", name: "GPT-6.3 Astra", thinkingLevels: levels });
		const other = { provider: "openai-codex", id: "gpt-6.2", name: "GPT-6.2", isDefault: true as const, thinkingLevels: levels };

		for (const [from, to] of [["openai", "openai-codex"], ["openai-codex", "openai"]]) {
			it(`keeps ${from}'s model on an account that keys it as ${to}, with its effort`, () => {
				// The account's default heads the list: it must not win over the same model under another key.
				expect(planAccountSwitch({ model: { provider: from, id: "gpt-6.3-astra" }, thinkingLevel: "medium" }, [other, astra(to)])).toEqual({
					model: { provider: to, id: "gpt-6.3-astra" }, level: "medium", droppedModel: null, runs: astra(to), effort: null,
				});
			});
		}

		it("prefers the exact provider when the account lists both keys", () => {
			expect(planAccountSwitch({ model: { provider: "openai", id: "gpt-6.3-astra" }, thinkingLevel: "high" }, [astra("openai-codex"), astra("openai")])).toMatchObject({
				model: { provider: "openai", id: "gpt-6.3-astra" }, droppedModel: null,
			});
		});

		it("guesses no key when two other providers list the id, and says the model is dropped", () => {
			expect(planAccountSwitch({ model: { provider: "openai", id: "gpt-6.3-astra" }, thinkingLevel: "high" }, [other, astra("openai-codex"), astra("azure")])).toMatchObject({
				model: null, droppedModel: { provider: "openai", id: "gpt-6.3-astra" }, runs: other,
			});
		});
	});

	it("clears an effort the model cannot take at all, and keeps Default as Default", () => {
		expect(planAccountSwitch({ model: null, thinkingLevel: "low" }, [plain])).toMatchObject({ level: null, effort: { from: "low", to: null } });
		expect(planAccountSwitch({ model: null, thinkingLevel: null }, [gpt])).toMatchObject({ model: null, level: null, effort: null, droppedModel: null });
		expect(planAccountSwitch(null, [gpt])).toMatchObject({ model: null, level: null, runs: gpt });
	});
});

describe("accountDividers", () => {
	const at = (minute: number) => `2026-12-21T10:0${minute}:00.000Z`;
	const reply = (minute: number) => ({ id: `a${minute}`, at: at(minute), role: "assistant" as const, blocks: [] });
	const starts = new Map([["r1", at(0)], ["r2", at(2)], ["r3", at(4)], ["r4", at(6)]]);

	it("marks the first reply of each stretch on another account, never across a run with no account named", () => {
		const messages = [reply(1), reply(3), reply(5), reply(7)];
		expect(accountDividers(messages, starts, { r1: "Work", r2: "Personal", r4: "Work" })).toEqual(new Map([[1, "Personal"], [3, "Work"]]));
		expect(accountDividers(messages, starts, { r1: "Work", r2: "Work" })).toEqual(new Map());
		expect(accountDividers(messages, starts, undefined)).toEqual(new Map());
	});
});

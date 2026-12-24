import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => ({ listHarnessModels: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

import { _resetHarnessModels, cachedHarnessModels, harnessModelLists, loadHarnessModelLists, loadHarnessModels, retryHarnessModels } from "../model-lists";
import { carriedEffort } from "../account-switch";
import { accountDividers } from "../model-dividers";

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

	const account = (id: string) => ({ id, label: id, signedIn: true });
	const statusOf = (id: string) => harnessModelLists([account(id)])[0].status;

	it("reads two accounts at a time, and tells one still read from one that failed", async () => {
		const answers = new Map<string, { resolve: (list: unknown[]) => void; reject: (error: Error) => void }>();
		request.listHarnessModels.mockImplementation(({ accountId }: { accountId: string }) => new Promise((resolve, reject) => answers.set(accountId, { resolve, reject })));
		const done = loadHarnessModelLists(["a", "b", "c"]);
		void loadHarnessModelLists(["c"]);
		expect([...answers.keys()]).toEqual(["a", "b"]);
		answers.get("b")!.reject(new Error("offline"));
		await vi.waitFor(() => expect([...answers.keys()]).toEqual(["a", "b", "c"]));
		expect([statusOf("a"), statusOf("b"), statusOf("c")]).toEqual(["loading", "failed", "loading"]);
		answers.get("c")!.resolve([OPUS]);
		answers.get("a")!.resolve([]);
		await done;
		expect([statusOf("a"), statusOf("c")]).toEqual(["ready", "ready"]);
		await loadHarnessModelLists(["a", "c"]);
		expect(request.listHarnessModels).toHaveBeenCalledTimes(3);
		retryHarnessModels("b");
		expect(statusOf("b")).toBe("loading");
		answers.get("b")!.resolve([OPUS]);
		await vi.waitFor(() => expect(statusOf("b")).toBe("ready"));
	});

	it("drops an answer asked for before the accounts changed and reads the account again", async () => {
		let late!: (list: unknown[]) => void;
		request.listHarnessModels.mockImplementationOnce(() => new Promise((resolve) => (late = resolve))).mockResolvedValue([OPUS]);
		const read = loadHarnessModels("acc");
		window.dispatchEvent(new CustomEvent("rpc:harnessAccountsChanged"));
		late([{ provider: "openai", id: "someone-elses" }]);
		await expect(read).resolves.toEqual([OPUS]);
		expect(cachedHarnessModels("acc")).toEqual([OPUS]);
	});

	it("keeps naming a model from the old list after the accounts changed, but routes nothing on it", async () => {
		request.listHarnessModels.mockResolvedValue([OPUS]);
		await loadHarnessModels("acc");
		window.dispatchEvent(new CustomEvent("rpc:harnessAccountsChanged"));
		expect(cachedHarnessModels("acc")).toEqual([OPUS]);
		expect(statusOf("acc")).toBe("loading");
	});
});

describe("carriedEffort", () => {
	it("keeps an effort the model offers, clamps one it lacks the way pi does, and leaves Default alone", () => {
		expect(carriedEffort("high", { thinkingLevels: ["low", "high"] })).toEqual({ level: "high", change: null });
		expect(carriedEffort("high", { thinkingLevels: ["low", "medium", "max"] })).toEqual({ level: "max", change: { from: "high", to: "max" } });
		expect(carriedEffort("low", {})).toEqual({ level: null, change: { from: "low", to: null } });
		expect(carriedEffort(null, { thinkingLevels: ["low", "high"] })).toEqual({ level: null, change: null });
	});
});

describe("accountDividers", () => {
	const at = (minute: number) => `2026-12-21T10:0${minute}:00.000Z`;
	const reply = (minute: number) => ({ id: `a${minute}`, at: at(minute), role: "assistant" as const, blocks: [] });
	const starts = new Map([["r1", at(0)], ["r2", at(2)], ["r3", at(4)], ["r4", at(6)]]);

	it("marks the first reply of each stretch on another account, never across a run with no account named", () => {
		const messages = [reply(1), reply(3), reply(5), reply(7)];
		const [work, home] = ["Work", "Home"].map((label) => ({ accountId: label, provider: "anthropic", label }));
		expect(accountDividers(messages, starts, { r1: work, r2: home, r4: work })).toEqual(new Map([[1, home], [3, work]]));
		expect(accountDividers(messages, starts, { r1: work, r2: { ...work, provider: "openai", label: "Renamed" } })).toEqual(new Map());
		expect(accountDividers(messages, starts, undefined)).toEqual(new Map());
	});
});

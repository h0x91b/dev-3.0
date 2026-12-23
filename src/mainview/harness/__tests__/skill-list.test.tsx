import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { harnessConversationKey } from "../../../shared/harness-chats";
import type { HarnessSkillList } from "../../../shared/types";
import { RPC_STATUS_EVENT } from "../../diagnostics";
import { _resetSkillList, reloadHarnessSkills, useHarnessSkills } from "../skill-list";

const request = vi.hoisted(() => ({ listHarnessSkills: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request } }));

const MINUTE = 60_000;
const skill = (name: string, description = name) => ({ name, description, source: "global" as const });
const list = (...names: string[]): HarnessSkillList => ({ scope: "trusted", skills: names.map((name) => skill(name)) });
const reads = () => request.listHarnessSkills.mock.calls.length;
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const open = (taskId = "t1") => renderHook(({ id }) => useHarnessSkills("p1", id).map((entry) => entry.name), { initialProps: { id: taskId } });
let visibility: DocumentVisibilityState = "visible";
const setVisibility = (state: DocumentVisibilityState) => {
	visibility = state;
	document.dispatchEvent(new Event("visibilitychange"));
};
/** An answer the test releases itself, for reads that cross. */
function held() {
	let release!: (value: HarnessSkillList) => void;
	request.listHarnessSkills.mockImplementationOnce(() => new Promise<HarnessSkillList>((done) => (release = done)));
	return (value: HarnessSkillList) => release(value);
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.clearAllMocks();
	_resetSkillList();
	visibility = "visible";
	vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
	request.listHarnessSkills.mockResolvedValue(list("tdd"));
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("the hourly refresh", () => {
	it("reads on open, not at 59 minutes, and again at 60", async () => {
		const { result } = open();
		await advance(0);
		expect(result.current).toEqual(["tdd"]);
		request.listHarnessSkills.mockResolvedValue(list("ideation", "tdd"));
		await advance(59 * MINUTE);
		expect(reads()).toBe(1);
		await advance(MINUTE);
		expect(reads()).toBe(2);
		expect(result.current).toEqual(["ideation", "tdd"]);
		await advance(60 * MINUTE);
		expect(reads()).toBe(3);
	});

	it("picks up an edited description and a deleted skill", async () => {
		const { result } = renderHook(() => useHarnessSkills("p1", "t1"));
		await advance(0);
		request.listHarnessSkills.mockResolvedValue({ scope: "trusted", skills: [skill("tdd", "edited")] });
		await advance(60 * MINUTE);
		expect(result.current).toEqual([skill("tdd", "edited")]);
		request.listHarnessSkills.mockResolvedValue(list());
		await advance(60 * MINUTE);
		expect(result.current).toEqual([]);
	});

	it("keeps the same array while nothing changed, so an hourly read re-renders nobody", async () => {
		const { result } = renderHook(() => useHarnessSkills("p1", "t1"));
		await advance(0);
		const before = result.current;
		request.listHarnessSkills.mockResolvedValue(list("tdd"));
		await advance(60 * MINUTE);
		expect(reads()).toBe(2);
		expect(result.current).toBe(before);
	});

	it("never polls a closed chat, and reads an overdue list when the chat opens again", async () => {
		const { unmount } = open();
		await advance(0);
		unmount();
		await advance(5 * 60 * MINUTE);
		expect(reads()).toBe(1);
		const { result } = open();
		// The old list shows while the new one is on its way.
		expect(result.current).toEqual(["tdd"]);
		await advance(0);
		expect(reads()).toBe(2);
	});

	it("reuses a fresh list when the chat opens again within the hour", async () => {
		const { unmount } = open();
		await advance(0);
		unmount();
		await advance(59 * MINUTE);
		open();
		await advance(0);
		expect(reads()).toBe(1);
	});

	it("waits while the window is hidden and catches up once when it shows", async () => {
		open();
		await advance(0);
		setVisibility("hidden");
		await advance(3 * 60 * MINUTE);
		expect(reads()).toBe(1);
		setVisibility("visible");
		window.dispatchEvent(new Event("focus"));
		await advance(0);
		expect(reads()).toBe(2);
	});

	it("catches up after a sleep that stopped timers but not the clock", async () => {
		open();
		await advance(0);
		vi.setSystemTime(Date.now() + 8 * 60 * MINUTE);
		await advance(MINUTE);
		expect(reads()).toBe(2);
	});

	it("catches up when the connection comes back", async () => {
		open();
		await advance(0);
		vi.setSystemTime(Date.now() + 2 * 60 * MINUTE);
		window.dispatchEvent(new CustomEvent(RPC_STATUS_EVENT, { detail: { state: "connected" } }));
		await advance(0);
		expect(reads()).toBe(2);
	});
});

describe("failures, trust and crossing reads", () => {
	it.each([
		["the folder could not be read", () => request.listHarnessSkills.mockResolvedValue({ scope: "trusted", skills: null, error: "EMFILE" })],
		["the call failed", () => request.listHarnessSkills.mockRejectedValue(new Error("offline"))],
	])("keeps the last good list when %s, and tries again a minute later", async (_name, fail) => {
		const { result } = open();
		await advance(0);
		fail();
		await advance(60 * MINUTE);
		expect(reads()).toBe(2);
		expect(result.current).toEqual(["tdd"]);
		request.listHarnessSkills.mockResolvedValue(list("ideation"));
		await advance(MINUTE);
		expect(reads()).toBe(3);
		expect(result.current).toEqual(["ideation"]);
	});

	it("drops the old list when trust changed, even though the new read failed", async () => {
		const { result } = open();
		await advance(0);
		request.listHarnessSkills.mockResolvedValue({ scope: "foreign", skills: null, error: "EIO" });
		await act(() => reloadHarnessSkills("p1", "t1"));
		expect(result.current).toEqual([]);
	});

	it("takes the newer of two crossing reloads, whichever answers last", async () => {
		const { result } = open();
		await advance(0);
		const older = held();
		const first = reloadHarnessSkills("p1", "t1");
		await advance(0);
		const newer = held();
		const second = reloadHarnessSkills("p1", "t1");
		await advance(0);
		newer(list("new"));
		await expect(second).resolves.toMatchObject({ outcome: "done", added: ["new"], removed: ["tdd"] });
		older(list("stale"));
		await expect(first).resolves.toEqual({ outcome: "superseded" });
		await advance(0);
		expect(result.current).toEqual(["new"]);
	});

	it("reports a project skill that replaces a global one, or goes away again, as one changed name", async () => {
		const project = { ...skill("tdd", "ours"), source: "project" as const };
		const both = { scope: "trusted", skills: [project, { ...skill("tdd"), shadowed: true as const }] };
		const { result } = renderHook(() => useHarnessSkills("p1", "t1"));
		await advance(0);
		request.listHarnessSkills.mockResolvedValue(both);
		await expect(act(() => reloadHarnessSkills("p1", "t1"))).resolves.toEqual({ outcome: "done", count: 1, added: [], removed: [], changed: ["tdd"] });
		expect(result.current).toEqual(both.skills);
		request.listHarnessSkills.mockResolvedValue(list("tdd"));
		await expect(act(() => reloadHarnessSkills("p1", "t1"))).resolves.toEqual({ outcome: "done", count: 1, added: [], removed: [], changed: ["tdd"] });
		expect(result.current).toEqual([skill("tdd")]);
	});

	it("shares one read between a due list and every wake-up that lands meanwhile", async () => {
		const release = held();
		open();
		window.dispatchEvent(new Event("focus"));
		setVisibility("visible");
		await advance(0);
		expect(reads()).toBe(1);
		release(list("tdd"));
		await advance(0);
		expect(reads()).toBe(1);
	});

	it("puts a late answer in the task that asked for it, not in the one on screen", async () => {
		const release = held();
		const { result, rerender } = open("t1");
		await advance(0);
		request.listHarnessSkills.mockResolvedValue(list("beta"));
		rerender({ id: "t2" });
		await advance(0);
		release(list("alpha"));
		await advance(0);
		expect(result.current).toEqual(["beta"]);
		rerender({ id: "t1" });
		expect(result.current).toEqual(["alpha"]);
	});

	it("shares the owning task's list with its chat tabs", async () => {
		open("t1");
		await advance(0);
		const { result } = open(harnessConversationKey("t1", "chat-1"));
		await advance(0);
		expect(result.current).toEqual(["tdd"]);
		expect(request.listHarnessSkills.mock.calls).toEqual([[{ projectId: "p1", taskId: "t1" }]]);
	});
});

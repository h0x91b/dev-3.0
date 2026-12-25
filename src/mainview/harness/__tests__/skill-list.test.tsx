import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessSkillList } from "../../../shared/types";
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
});

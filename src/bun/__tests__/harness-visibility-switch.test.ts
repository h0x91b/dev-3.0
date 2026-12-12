import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";

const tasks = vi.hoisted(() => ({ list: [] as Task[] }));

vi.mock("../data", () => ({
	loadProjects: vi.fn(async () => [{ id: "p1" } as Project]),
	loadVirtualProjects: vi.fn(async () => []),
	loadTasksUnfiltered: vi.fn(async () => tasks.list),
}));

const stopAllHarnessWorkers = vi.hoisted(() => vi.fn(async (_reason: string) => {}));
vi.mock("../harness/runner", () => ({ stopAllHarnessWorkers }));
const drainAllHarnessInboxes = vi.hoisted(() => vi.fn((_tasks: readonly Task[]) => {}));
vi.mock("../rpc-handlers/harness-conversation", () => ({ drainAllHarnessInboxes }));
const closeAllHarnessSignIns = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../rpc-handlers/harness-accounts", () => ({ closeAllHarnessSignIns }));

import { applyOwnHarnessSetting, countHarnessTasks } from "../harness-visibility-switch";
import { _resetHarnessVisibility, isOwnHarnessEnabled, pushNamesHiddenHarnessTask } from "../harness-visibility";

const board = { id: "b1", projectId: "p1" } as Task;
const harness = { id: "h1", projectId: "p1", agentId: "builtin-dev3" } as Task;

beforeEach(() => {
	_resetHarnessVisibility();
	tasks.list = [board, harness];
	stopAllHarnessWorkers.mockClear();
	drainAllHarnessInboxes.mockClear();
	closeAllHarnessSignIns.mockClear();
});

describe("the Own harness switch", () => {
	it("counts harness tasks on disk whether the switch shows them or not", async () => {
		expect(await countHarnessTasks()).toBe(1);
		await applyOwnHarnessSetting(true, null);
		expect(await countHarnessTasks()).toBe(1);
	});

	it("adds every harness card to open boards when turned on, once the push seam lets them through", async () => {
		const pushed: Array<[string, unknown]> = [];
		await applyOwnHarnessSetting(true, (name, payload) => {
			expect(pushNamesHiddenHarnessTask(payload)).toBe(false);
			pushed.push([name, payload]);
		});
		expect(isOwnHarnessEnabled()).toBe(true);
		expect(pushed).toEqual([["taskUpdated", { projectId: "p1", task: harness }]]);
	});

	it("removes every harness card when turned off, before the seam starts dropping their ids", async () => {
		await applyOwnHarnessSetting(true, null);
		const pushed: Array<[string, unknown]> = [];
		await applyOwnHarnessSetting(false, (name, payload) => {
			expect(isOwnHarnessEnabled()).toBe(true);
			pushed.push([name, payload]);
		});
		expect(isOwnHarnessEnabled()).toBe(false);
		expect(pushed).toEqual([["taskRemoved", { projectId: "p1", taskId: "h1" }]]);
	});

	it("stops every harness worker and open sign-in when turned off, and none when turned on", async () => {
		await applyOwnHarnessSetting(true, null);
		expect(stopAllHarnessWorkers).not.toHaveBeenCalled();
		expect(closeAllHarnessSignIns).not.toHaveBeenCalled();
		await applyOwnHarnessSetting(false, null);
		expect(stopAllHarnessWorkers).toHaveBeenCalledTimes(1);
		expect(closeAllHarnessSignIns).toHaveBeenCalledTimes(1);
	});

	it("sends what waited in the harness inboxes when turned on, and nothing when turned off (review 2574 W1)", async () => {
		await applyOwnHarnessSetting(true, null);
		expect(drainAllHarnessInboxes).toHaveBeenCalledWith([harness]);
		drainAllHarnessInboxes.mockClear();
		await applyOwnHarnessSetting(false, null);
		expect(drainAllHarnessInboxes).not.toHaveBeenCalled();
	});

	it("announces nothing when the value did not change", async () => {
		const push = vi.fn();
		await applyOwnHarnessSetting(false, push);
		expect(push).not.toHaveBeenCalled();
	});
});

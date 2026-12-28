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
vi.mock("../rpc-handlers/harness-conversation", () => ({ drainAllHarnessInboxes, stopHarnessCommands, closeAwsSignIns: vi.fn() }));
const stopHarnessCommands = vi.hoisted(() => vi.fn());
const closeAllHarnessSignIns = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../rpc-handlers/harness-accounts", () => ({ closeAllHarnessSignIns }));

vi.mock("../agents", async () => {
	const { isOwnHarnessEnabled } = await import("../harness-visibility");
	const { withDev3Agent } = await import("../../shared/dev3-agent");
	const stored = [{ id: "builtin-claude" }, { id: "builtin-codex" }];
	return { getRendererAgents: vi.fn(async () => (isOwnHarnessEnabled() ? withDev3Agent(stored as never) : stored)) };
});

import { applyOwnHarnessSetting } from "../harness-visibility-switch";
import { _resetHarnessVisibility } from "../harness-visibility";

const board = { id: "b1", projectId: "p1" } as Task;
const harness = { id: "h1", projectId: "p1", agentId: "builtin-dev3" } as Task;

beforeEach(() => {
	_resetHarnessVisibility();
	tasks.list = [board, harness];
	stopAllHarnessWorkers.mockClear();
	drainAllHarnessInboxes.mockClear();
	closeAllHarnessSignIns.mockClear();
	stopHarnessCommands.mockClear();
});

describe("the Own harness switch", () => {
	it("stops every harness worker and open sign-in when turned off, and none when turned on", async () => {
		await applyOwnHarnessSetting(true, null);
		expect(stopAllHarnessWorkers).not.toHaveBeenCalled();
		expect(closeAllHarnessSignIns).not.toHaveBeenCalled();
		await applyOwnHarnessSetting(false, null);
		expect(stopAllHarnessWorkers).toHaveBeenCalledTimes(1);
		expect(closeAllHarnessSignIns).toHaveBeenCalledTimes(1);
		expect(stopHarnessCommands).toHaveBeenCalledTimes(1);
	});

	it("sends what waited in the harness inboxes when turned on, and nothing when turned off (review 2574 W1)", async () => {
		await applyOwnHarnessSetting(true, null);
		expect(drainAllHarnessInboxes).toHaveBeenCalledWith([harness]);
		drainAllHarnessInboxes.mockClear();
		await applyOwnHarnessSetting(false, null);
		expect(drainAllHarnessInboxes).not.toHaveBeenCalled();
	});
});

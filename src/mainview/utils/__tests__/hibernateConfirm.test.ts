import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../shared/types";

vi.mock("../../rpc", () => ({ api: { request: { getUnsavedWork: vi.fn() } } }));

import { api } from "../../rpc";
import { hibernateConfirmBody } from "../hibernateConfirm";

const t = Object.assign((key: string, vars?: Record<string, string>) => (vars ? `${key}(${Object.values(vars).join()})` : key), { plural: (key: string) => key }) as never;
const dev3 = { id: "t1", projectId: "p1", agentId: "builtin-dev3" } as Task;
const withShell = { ...dev3, userTerminal: { backend: "tmux", openedAt: "x" } } as Task;
const answer = (work: object) => vi.mocked(api.request.getUnsavedWork).mockResolvedValue(work as never);

beforeEach(() => vi.clearAllMocks());

describe("what the hibernate dialog says", () => {
	it("names what the user's terminal still runs, an idle one, and one it could not check", async () => {
		answer({ terminalCommands: ["bun test"] });
		expect(await hibernateConfirmBody(withShell, t)).toBe("task.hibernateConfirmBodyDev3\n\nuserTerminal.hibernateBusy(bun test)");
		answer({ terminalCommands: [] });
		expect(await hibernateConfirmBody(withShell, t)).toContain("userTerminal.hibernateIdle");
		vi.mocked(api.request.getUnsavedWork).mockRejectedValue(new Error("offline"));
		expect(await hibernateConfirmBody(withShell, t)).toContain("userTerminal.hibernateUnknown");
	});

	it("says nothing about a terminal that is not the user's, and asks nothing when there is none", async () => {
		answer({});
		expect(await hibernateConfirmBody({ ...dev3, sessionState: { panes: [{ paneId: "%5" }] } } as Task, t)).toBe("task.hibernateConfirmBodyDev3");
		vi.mocked(api.request.getUnsavedWork).mockClear();
		expect(await hibernateConfirmBody(dev3, t)).toBe("task.hibernateConfirmBodyDev3");
		expect(api.request.getUnsavedWork).not.toHaveBeenCalled();
	});

	it("counts a terminal task's extra agents as before", async () => {
		const panes = [{ paneId: "%1" }, { paneId: "%2" }];
		expect(await hibernateConfirmBody({ id: "t2", projectId: "p1", agentId: "builtin-claude", sessionState: { panes } } as Task, t)).toBe("task.hibernateConfirmBody\n\ntask.hibernateConfirmMulti(2)");
	});
});

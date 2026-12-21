import { describe, expect, it, vi } from "vitest";

vi.mock("../harness-visibility", () => ({ isOwnHarnessEnabled: () => true }));

import { primarySender, routesToHarness, speaksForTask, terminalIsSecondary } from "../harness-sender";
import { hasExternalAgents } from "../../shared/dev3-agent";
import type { Task } from "../../shared/types";

const joinedPane = { paneId: "%5", main: false, agentCmd: "claude", sessionId: null, agentId: "builtin-claude", configId: "claude-default" };
const dev3Task = (panes: Array<Record<string, unknown>> = []) => ({ id: "t1", agentId: "builtin-dev3", sessionState: { panes } }) as unknown as Task;
const terminalTask = { id: "t2", agentId: "builtin-claude", sessionState: { panes: [{ ...joinedPane, main: true }] } } as unknown as Task;

describe("terminal agents that joined a dev3 task", () => {
	it("count only while a live pane is registered", () => {
		expect(hasExternalAgents(dev3Task())).toBe(false);
		expect(hasExternalAgents(dev3Task([{ ...joinedPane, parked: true }]))).toBe(false);
		expect(hasExternalAgents(dev3Task([joinedPane]))).toBe(true);
		expect(hasExternalAgents(terminalTask)).toBe(false);
	});

	it("never decide the card: a dev3 task's terminal is always secondary, an ordinary task's is not", () => {
		expect(terminalIsSecondary(dev3Task([joinedPane]))).toBe(true);
		expect(terminalIsSecondary(dev3Task())).toBe(true);
		expect(terminalIsSecondary(terminalTask)).toBe(false);
	});

	it("are reached by their pane handle, while the task's own address stays dev3's inbox", () => {
		const task = dev3Task([joinedPane]);
		expect(routesToHarness(task, { kind: "agent" })).toBe(true);
		expect(routesToHarness(task, { kind: "pane", paneId: "%5" })).toBe(false);
		expect(routesToHarness(terminalTask, { kind: "agent" })).toBe(false);
		expect(routesToHarness(dev3Task(), { kind: "pane", paneId: "%5" }), "no agent joined: the inbox refuses the pane").toBe(true);
	});

	it("never speak for the task; dev3's own agent, which runs in no pane, does", () => {
		const task = dev3Task([joinedPane]);
		expect(speaksForTask(task, { agent: { paneId: "%5" } as never })).toBe(false);
		expect(speaksForTask(task, { chatId: "chat-1" })).toBe(false);
		expect(speaksForTask(task, {})).toBe(true);
	});

	it("never inherit a coordinator's authority: only dev3's own agent, which runs in no pane, keeps it", async () => {
		const coordinator = { ...dev3Task([joinedPane]), taskType: "coordinator" } as Task;
		expect(await primarySender(coordinator, { sourcePaneId: "%5", sourcePid: 42 }), "a proven terminal agent").toBe(false);
		expect(await primarySender(coordinator, { sourcePaneId: "%7" }), "an unprovable caller in a pane").toBe(false);
		expect(await primarySender(coordinator, {}), "dev3's own agent").toBe(true);
		expect(await primarySender({ ...coordinator, sessionState: { panes: [] } } as Task, {})).toBe(true);
	});
});

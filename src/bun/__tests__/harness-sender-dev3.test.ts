import { describe, expect, it, vi } from "vitest";

vi.mock("../harness-visibility", () => ({ isOwnHarnessEnabled: () => true }));

import { dev3AgentProofEnv, primarySender, routesToHarness, senderIdentity, speaksForTask, terminalIsSecondary } from "../harness-sender";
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

	it("never speak for the task: only positive proof does, never a missing pane or chat", () => {
		const task = dev3Task([joinedPane]);
		expect(speaksForTask(task, { agent: { paneId: "%5" } as never })).toBe(false);
		expect(speaksForTask(task, { chatId: "chat-1" })).toBe(false);
		expect(speaksForTask(task, {}), "no signs at all").toBe(false);
		expect(speaksForTask(task, { dev3Agent: true })).toBe(true);
		expect(speaksForTask(dev3Task(), {}), "even with no agent joined").toBe(false);
	});

	it("grant a coordinator's authority only to the proof dev3 hands its own conversation", async () => {
		const coordinator = { ...dev3Task([joinedPane]), taskType: "coordinator" } as Task;
		const proof = dev3AgentProofEnv(coordinator.id).DEV3_AGENT_PROOF;
		expect(await primarySender(coordinator, { sourceDev3Proof: proof }), "dev3's own agent").toBe(true);
		expect(await senderIdentity(coordinator, { sourceDev3Proof: proof })).toEqual({ dev3Agent: true });
		expect(await primarySender(coordinator, {}), "no pane, no proof").toBe(false);
		expect(await primarySender(coordinator, { sourcePaneId: "%5", sourcePid: 42 }), "a terminal agent").toBe(false);
		expect(await primarySender(coordinator, { sourceDev3Proof: "0".repeat(64) }), "a forged proof").toBe(false);
		expect(await primarySender({ ...coordinator, id: "other" } as Task, { sourceDev3Proof: proof }), "another task's proof").toBe(false);
		expect(await primarySender({ ...coordinator, sessionState: { panes: [] } } as Task, {}), "no agent joined yet: still proof only").toBe(false);
		expect(await primarySender({ ...terminalTask, taskType: "coordinator" } as Task, { sourceDev3Proof: proof }), "terminal tasks keep their own rule").toBe(true);
	});
});

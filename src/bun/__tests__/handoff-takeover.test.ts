import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaneSessionEntry, Project, Task } from "../../shared/types";

vi.mock("../data", () => ({ getTask: vi.fn() }));
vi.mock("../agent-graceful-exit", () => ({ resolveAgentExitTargets: vi.fn() }));
vi.mock("../extra-agent-exit", async (importOriginal) => ({
	captureExitBinding: vi.fn(async () => ({ author: null, sessionId: "s-%1", rootPid: 11 })),
	// The real one: it alone decides whether the source is still the main agent.
	exitBindingRefusal: vi.fn((await importOriginal<typeof import("../extra-agent-exit")>()).exitBindingRefusal),
	extraAgentLabel: vi.fn(async () => "Claude / Default"),
	scheduleExtraAgentExit: vi.fn(() => ({ scheduled: true, already: false })),
}));
vi.mock("../main-agent", () => ({ canBeMainAgent: (entry: PaneSessionEntry) => !!entry.paneId && !entry.hunter && !entry.columnAgent && !entry.parked }));

import { getTask } from "../data";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { resolveAgentExitTargets } from "../agent-graceful-exit";
import { exitBindingRefusal, scheduleExtraAgentExit } from "../extra-agent-exit";
import { closeHandoffSource, handoffSourceEntry, sourceExitTarget } from "../handoff-takeover";

const project = { id: "p1" } as Project;
const pane = (paneId: string, extra: Partial<PaneSessionEntry> = {}): PaneSessionEntry => ({ paneId, agentCmd: "claude", sessionId: `s-${paneId}`, agentId: null, configId: null, ...extra });
const withPanes = (panes: PaneSessionEntry[]) => ({ id: "task-1", projectId: "p1", sessionState: { panes } }) as unknown as Task;

afterEach(() => setOwnHarnessEnabled(false));

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(resolveAgentExitTargets).mockResolvedValue([]);
});

describe("handoffSourceEntry", () => {
	it("is the named live agent pane", () => {
		const source = pane("%4");
		expect(handoffSourceEntry([pane("%1", { main: true }), source], "%4")).toBe(source);
	});

	it("refuses a pane with no conversation of its own, a hunter, and an unknown pane", () => {
		expect(() => handoffSourceEntry([pane("%4", { sessionId: null })], "%4")).toThrow(/no recorded conversation/);
		expect(() => handoffSourceEntry([pane("%4", { hunter: true })], "%4")).toThrow(/not a running agent pane/);
		expect(() => handoffSourceEntry([pane("%1")], "%9")).toThrow(/not a running agent pane/);
	});
});

describe("closing the agent a handoff came from", () => {
	const source = pane("%1");
	const binding = { author: null, sessionId: "s-%1", rootPid: 11 };

	it("refuses before anything starts when the source is not running", async () => {
		vi.mocked(resolveAgentExitTargets).mockResolvedValue([]);
		await expect(sourceExitTarget(withPanes([source]), source)).rejects.toThrow(/no longer running/);
	});

	it("schedules the exit once the new agent holds the main role", async () => {
		vi.mocked(getTask).mockResolvedValue(withPanes([pane("%7", { main: true }), { ...source, main: false }]));
		await expect(closeHandoffSource(project, "task-1", { paneId: "%1", entry: source, binding })).resolves.toEqual({ paneId: "%1", agent: "Claude / Default" });
		expect(scheduleExtraAgentExit).toHaveBeenCalledWith(expect.objectContaining({ id: "task-1" }), "%1", { self: false, binding });
	});

	it("never closes the source while it is still the main agent", async () => {
		vi.mocked(getTask).mockResolvedValue(withPanes([{ ...source, main: true }, pane("%7", { main: false })]));
		await expect(closeHandoffSource(project, "task-1", { paneId: "%1", entry: source, binding })).resolves.toBeNull();
		expect(scheduleExtraAgentExit).not.toHaveBeenCalled();
	});

	it("closes a former main agent once a chat holds the main role", async () => {
		setOwnHarnessEnabled(true);
		vi.mocked(getTask).mockResolvedValue({ ...withPanes([{ ...source, main: true }]), primaryChatId: "chat-1" } as Task);
		await expect(closeHandoffSource(project, "task-1", { paneId: "%1", entry: source, binding })).resolves.toEqual({ paneId: "%1", agent: "Claude / Default" });
		expect(scheduleExtraAgentExit).toHaveBeenCalledWith(expect.anything(), "%1", { self: false, binding });
	});

	it("leaves a source that changed agents running", async () => {
		vi.mocked(getTask).mockResolvedValue(withPanes([pane("%7", { main: true }), { ...source, main: false }]));
		vi.mocked(exitBindingRefusal).mockResolvedValueOnce("another agent runs there");
		await expect(closeHandoffSource(project, "task-1", { paneId: "%1", entry: source, binding })).resolves.toBeNull();
		expect(scheduleExtraAgentExit).not.toHaveBeenCalled();
	});
});

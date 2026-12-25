import { beforeEach, describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => [] as { level: string; message: string; facts: Record<string, unknown> }[]);
vi.mock("../../logger", () => ({
	createLogger: () => Object.fromEntries(["debug", "info", "warn", "error"].map((level) => [level, (message: string, facts: Record<string, unknown>) => logged.push({ level, message, facts })])),
}));

import type { HarnessWorkerNote } from "../account-worker";
import { logSessionOpened, machineLoad, workerHealthLog } from "../worker-health-log";

const note = (kind: HarnessWorkerNote["kind"]): HarnessWorkerNote => ({
	kind, accountId: "someone@example.com", silentMs: 60_012, loadingCode: false,
	chats: [
		{ taskId: "11111111-aaaa", runId: "22222222-bbbb", runningForMs: 90_000, lastStep: "tool_execution_start bash", lastStepAgoMs: 61_000 },
		{ taskId: "33333333-cccc", runId: "44444444-dddd", runningForMs: 9_000, lastStep: "message_update", lastStepAgoMs: 60_500 },
	],
} as HarnessWorkerNote);

beforeEach(() => { logged.length = 0; });

describe("workerHealthLog", () => {
	it("logs a kill with the chats, their last steps and the machine's load, never the account's own id", () => {
		const log = workerHealthLog();
		log(note("silent"));
		log(note("killed"));
		const { level, facts } = logged[1];
		expect(level).toBe("error");
		expect(facts).toMatchObject({ silentMs: 60_012, liveChats: 2, cores: expect.any(Number), memoryFreePercent: expect.any(Number) });
		expect(facts.account).toMatch(/^[0-9a-f]{8}$/);
		expect(facts.chats).toEqual([
			expect.objectContaining({ taskId: "11111111", lastStep: "tool_execution_start bash", lastStepAgoMs: 61_000 }),
			expect.objectContaining({ taskId: "33333333", lastStep: "message_update" }),
		]);
		expect(JSON.stringify(logged)).not.toContain("example.com");
	});

	it("warns of a silence and only informs of its end", () => {
		const log = workerHealthLog();
		for (const kind of ["silent", "answers", "crashed", "chat-stopped", "commands-ended"] as const) log(note(kind));
		expect(logged.map((entry) => entry.level)).toEqual(["warn", "info", "error", "warn", "info"]);
	});

	it("measures how busy the processors were since the silence began, for a system with no load average", () => {
		expect(machineLoad({ busy: 100, all: 1_000 }, { busy: 850, all: 2_000 }).cpuBusyPercent).toBe(75);
		expect(machineLoad(undefined)).not.toHaveProperty("cpuBusyPercent");
	});

	it("tells the size of an opened session and what it cost, with shortened ids and nothing else", () => {
		logSessionOpened({ taskId: "11111111-aaaa", runId: "22222222-bbbb" }, { bytes: 77_140_000, entries: 37_725, openMs: 812, heapMb: 430 });
		expect(logged).toEqual([{ level: "info", message: "Opened a dev3 Agent session", facts: { taskId: "11111111", runId: "22222222", sessionMb: 77.1, entries: 37_725, openMs: 812, heapMb: 430 } }]);
	});
});

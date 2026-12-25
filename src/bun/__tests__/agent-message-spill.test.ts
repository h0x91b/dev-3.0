import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const getProject = vi.fn();
vi.mock("../data", () => ({
	getProject: (...args: unknown[]) => getProject(...args),
}));

const taskDirRoot = `/tmp/dev3-message-spill-test-${process.pid}`;
vi.mock("../git", () => ({
	taskDir: () => taskDirRoot,
}));

import { readFile, rm } from "node:fs/promises";
import { AGENT_MESSAGE_SPILL_THRESHOLD_BYTES, type Task } from "../../shared/types";
import { PANE_INPUT_LIMITS, utf8Length } from "../../shared/pane-input";
import { wrapAgentMessage } from "../../shared/agent-message-envelope";
import { spillHeldMessageBatch, spillOversizedAgentMessage } from "../agent-message-spill";

const task = { id: "t1", projectId: "p1" } as Task;

beforeEach(async () => {
	vi.clearAllMocks();
	getProject.mockResolvedValue({ id: "p1", path: "/tmp/proj" });
	await rm(taskDirRoot, { recursive: true, force: true });
});

// beforeEach alone leaves the LAST run's directory on disk, one per pid, forever.
afterAll(async () => {
	await rm(taskDirRoot, { recursive: true, force: true });
});

describe("a body too large to type", () => {
	it("is written whole to a file and replaced by a pointer that fits a single tmux send", async () => {
		const text = "y".repeat(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES + 1);
		const result = await spillOversizedAgentMessage(task, text);
		expect(result.spilledPath).toMatch(new RegExp(`^${taskDirRoot}/messages/message-.*\\.md$`));
		expect(await readFile(result.spilledPath!, "utf8")).toBe(text);
		expect(result.text).toContain(result.spilledPath);
		expect(result.text).not.toContain(text);
		const huge = await spillOversizedAgentMessage(task, "z".repeat(80_000));
		expect(utf8Length(huge.text)).toBeLessThan(PANE_INPUT_LIMITS.maxStageBytes);
	});
});

describe("two spills never share a file", () => {
	it("gives two spills of the same millisecond two files, each intact", async () => {
		const at = new Date("2026-09-27T10:00:00.000Z");
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(at);
		try {
			const [a, b] = await Promise.all([
				spillOversizedAgentMessage(task, "a".repeat(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES + 1)),
				spillOversizedAgentMessage(task, "b".repeat(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES + 1)),
			]);
			expect(a.spilledPath).not.toBe(b.spilledPath);
			expect(await readFile(a.spilledPath!, "utf8")).toMatch(/^a+$/);
			expect(await readFile(b.spilledPath!, "utf8")).toMatch(/^b+$/);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("spillHeldMessageBatch — a held backlog as one file", () => {
	const envelopes = [901, 902, 903].map((seq) =>
		wrapAgentMessage(`status ${seq}`, { taskId: `${seq}-id`, seq, title: `Worker ${seq}`, projectId: "p1" }, "p1", "status"),
	);

	it("answers null instead of throwing when the file cannot be written", async () => {
		getProject.mockRejectedValue(new Error("no such project"));
		await expect(spillHeldMessageBatch(task, envelopes)).resolves.toBeNull();
	});
});

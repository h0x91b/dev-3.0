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
import { AGENT_MESSAGE_BURST_SEPARATOR, wrapAgentMessage } from "../../shared/agent-message-envelope";
import { isDev3EnvelopeText } from "../../shared/agent-terminal-prompt";
import { pointerSource, spillHeldMessageBatch, spillOversizedAgentMessage } from "../agent-message-spill";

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

describe("a body a pane can carry", () => {
	it("travels as text, untouched, up to exactly the threshold, and writes nothing", async () => {
		const result = await spillOversizedAgentMessage(task, "fix the retry loop");
		expect(result).toEqual({ text: "fix the retry loop", spilledPath: null });
		expect(getProject).not.toHaveBeenCalled();
		const atThreshold = await spillOversizedAgentMessage(task, "x".repeat(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES));
		expect(atThreshold.spilledPath, "exactly the threshold").toBeNull();
	});

	// The threshold is UTF-8 bytes, not characters: a Cyrillic body is two bytes per
	// character, and counting characters used to let it through at twice its real size.
	it("measures bytes, so a two-byte-per-char body spills at half the character count", async () => {
		const text = "я".repeat(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES / 2 + 1);
		expect(text.length).toBeLessThan(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES);
		const result = await spillOversizedAgentMessage(task, text);
		expect(result.spilledPath).not.toBeNull();
	});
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

	it("gives the file the sender's project on every bare ref when the sender sits on another board", async () => {
		const source = { taskId: "t-9", seq: 9, projectId: "bbbbbbbb-1111-2222-3333-444455556666" };
		const text = `<seq:12> ${"y".repeat(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES)}`;
		const result = await spillOversizedAgentMessage(task, text, { source });
		expect(await readFile(result.spilledPath!, "utf8")).toBe(text.replace("<seq:12>", "<seq:bbbbbbbb/12>"));
	});
});

// The pty chunks what is TYPED, and the envelope's header (sender, title, subject,
// reply command) is 200–400 bytes of it — so a body under the threshold is split all
// the same once its header is added. Measured on the envelope for exactly that reason.
describe("the threshold is measured on the typed envelope, not the body", () => {
	const SOURCE = {
		taskId: "02e47a28-0000-0000-0000-000000000000",
		seq: 1786,
		title: "Review of #1636 about pasting prompts through per-send tmux buffers",
		projectId: "p1",
	};
	const SUBJECT = "a subject long enough to matter to the first read";

	it("spills a body that fits alone but whose envelope does not", async () => {
		const body = "b".repeat(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES - 200);
		expect(utf8Length(body)).toBeLessThan(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES);
		expect(utf8Length(wrapAgentMessage(body, SOURCE, "p1", SUBJECT)))
			.toBeGreaterThan(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES);

		const result = await spillOversizedAgentMessage(task, body, { source: SOURCE, subject: SUBJECT });

		expect(result.spilledPath).not.toBeNull();
		expect(await readFile(result.spilledPath!, "utf8")).toBe(body);
	});

	it("counts the second reply command, and its pointer still fits one read at its longest", async () => {
		const agent = { paneId: "%1234", sessionId: "11111111-2222-4333-8444-555555555555", paneToken: "%1234 1790000000 123456", agentProcess: "123456@Wed Dec 23 18:00:00 2026" };
		const source = { ...SOURCE, projectId: "aaaaaaaa-1111-2222-3333-444455556666", agent, seqShared: true, variantIndex: 12, role: "coordinator" as const };
		const reminderId = "33333333-3333-4333-8333-333333333333";
		const envelope = { source, subject: "s".repeat(80), reminderId };
		const plain = utf8Length(wrapAgentMessage("", source, task.projectId, envelope.subject));
		const body = "b".repeat(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES - plain);
		expect((await spillOversizedAgentMessage(task, body, { source, subject: envelope.subject })).spilledPath).toBeNull();
		const spilled = await spillOversizedAgentMessage(task, body, envelope);
		expect(spilled.spilledPath).not.toBeNull();
		// Real task folders sit deeper than this suite's; 60 more bytes is a long home directory.
		expect(utf8Length(wrapAgentMessage(`${spilled.text}${"p".repeat(60)}`, pointerSource(source), task.projectId, envelope.subject, false, true, reminderId))).toBeLessThanOrEqual(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES);
	});

	it("leaves a body whose whole envelope fits as text, and measures the raw text when there is no envelope", async () => {
		const body = "b".repeat(300);
		const result = await spillOversizedAgentMessage(task, body, { source: SOURCE, subject: SUBJECT });
		expect(result, "envelope fits").toEqual({ text: body, spilledPath: null });

		// A human's own message is typed bare, so there is no header to account for.
		const bare = await spillOversizedAgentMessage(task, "h".repeat(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES - 10), null);
		expect(bare.spilledPath, "no envelope").toBeNull();
	});

	// One pty read is 1 022 bytes on macOS; anything above it is two chunks, and the
	// fold-and-drop needs a second chunk to exist.
	it("sits at or under the measured pty read size", () => {
		expect(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES).toBeLessThanOrEqual(1022);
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

	it("writes every exact typed text, oldest first, and points at the file with an envelope", async () => {
		const batch = await spillHeldMessageBatch(task, envelopes);

		expect(batch?.path).toMatch(new RegExp(`^${taskDirRoot}/messages/burst-.*\\.md$`));
		expect(await readFile(batch!.path, "utf8")).toBe(envelopes.join(AGENT_MESSAGE_BURST_SEPARATOR));
		expect(isDev3EnvelopeText(batch!.pointer)).toBe(true);
		expect(batch!.pointer).toContain(batch!.path);
		expect(batch!.pointer).toContain("3 messages from <seq:901>, <seq:902>, <seq:903>");
		expect(utf8Length(batch!.pointer)).toBeLessThanOrEqual(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES);
	});

	it("answers null instead of throwing when the file cannot be written", async () => {
		getProject.mockRejectedValue(new Error("no such project"));
		await expect(spillHeldMessageBatch(task, envelopes)).resolves.toBeNull();
	});
});

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleMessage } from "../commands/message";
import type { CliContext } from "../context";
import type { ParsedArgs } from "../args";
import type { CliResponse } from "../../shared/types";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

const SOCKET = "/tmp/test.sock";
const CTX: CliContext = { projectId: "proj-001", taskId: "aaaaaaaa-1111-2222-3333-444444444444", socketPath: SOCKET };
const MSG_ID = "bbbbbbbb-9999-8888-7777-666666666666";
const ok = (data: unknown): CliResponse => ({ id: "x", ok: true, data });
const args = (positional: string[], flags: Record<string, string>): ParsedArgs => ({ positional, flags });

let stdout: string;
let stderr: string;
beforeEach(() => {
	stdout = "";
	stderr = "";
	vi.spyOn(process.stdout, "write").mockImplementation((c: string | Uint8Array) => { stdout += String(c); return true; });
	vi.spyOn(process.stderr, "write").mockImplementation((c: string | Uint8Array) => { stderr += String(c); return true; });
	vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
		throw new Error(`EXIT_${code ?? 0}`);
	}) as ReturnType<typeof vi.spyOn>;
	mockSend.mockReset();
});
afterEach(() => vi.restoreAllMocks());

describe("message --at with a zone", () => {
	it("sends the UTC instant and confirms in local AND UTC, with the cancel command when the app returns an id", async () => {
		mockSend.mockResolvedValue(ok({ taskId: CTX.taskId, pending: 1, messageId: MSG_ID }));
		await handleMessage(args(["wake up"], { subject: "wake", at: "2099-01-02T06:00Z" }), SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "message.schedule", expect.objectContaining({ at: "2099-01-02T06:00:00.000Z" }));
		expect(stdout).toContain("06:00 UTC");
		expect(stdout).toContain(" local (");
		expect(stdout).toContain("dev3 message --cancel bbbbbbbb --task aaaaaaaa");

		// An older app returns no id: still confirm, just without the cancel hint.
		stdout = "";
		mockSend.mockResolvedValue(ok({ taskId: CTX.taskId, pending: 1 }));
		await handleMessage(args(["x"], { subject: "s", at: "06:00Z" }), SOCKET, CTX);
		expect(stdout).toContain("UTC");
		expect(stdout).not.toContain("--cancel");
	});

	it("refuses a past time, and names every accepted spelling for an invalid one, before contacting the app", async () => {
		await expect(handleMessage(args(["x"], { subject: "s", at: "2020-01-01T00:00Z" }), SOCKET, CTX)).rejects.toThrow("EXIT_3");
		expect(stderr).toContain("in the past");
		await expect(handleMessage(args(["x"], { subject: "s", at: "6pm" }), SOCKET, CTX)).rejects.toThrow("EXIT_3");
		expect(stderr).toMatch(/HH:MMZ.*HH:MM\+03:00/);
		expect(mockSend).not.toHaveBeenCalled();
	});
});

describe("message --list / --cancel", () => {
	const listing = {
		taskId: CTX.taskId,
		seq: 7,
		messages: [{ id: MSG_ID, at: "2099-01-02T06:00:00.000Z", subject: "wake", target: "agent", fromSeq: 12, fromTaskId: "t", preview: "wake up" }],
	};

	it("lists the worktree task's queue without text or a subject, as JSON with --json, and says so when empty", async () => {
		mockSend.mockResolvedValue(ok(listing));
		// Which agent asks decides whose private notes it is shown.
		for (const name of ["DEV3_PANE_ID", "DEV3_CHAT_ID", "DEV3_AGENT_PROOF"]) vi.stubEnv(name, "");
		vi.stubEnv("TMUX_PANE", "%4");
		await handleMessage(args([], { list: "true" }), SOCKET, CTX);
		vi.unstubAllEnvs();
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "message.scheduled.list", expect.objectContaining({ taskId: CTX.taskId, projectId: "proj-001", sourceTaskId: CTX.taskId, sourcePaneId: "%4", sourcePid: process.pid }));
		expect(stdout).toContain("bbbbbbbb");
		expect(stdout).toContain("seq:12");
		expect(stdout).toContain("06:00 UTC");

		stdout = "";
		await handleMessage(args([], { list: "true", json: "true" }), SOCKET, CTX);
		expect(JSON.parse(stdout)).toEqual(listing);

		stdout = "";
		mockSend.mockResolvedValue(ok({ ...listing, messages: [] }));
		await handleMessage(args([], { list: "true" }), SOCKET, CTX);
		expect(stdout).toContain("No scheduled messages pending");
	});

	it("cancels by id prefix on the named task", async () => {
		mockSend.mockResolvedValue(ok({ taskId: "cccccccc", cancelled: listing.messages[0] }));
		await handleMessage(args([], { cancel: "bbbbbbbb", task: "seq:7" }), SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "message.scheduled.cancel", expect.objectContaining({ taskId: "seq:7", projectId: "proj-001", sourceTaskId: CTX.taskId, messageId: "bbbbbbbb" }));
		expect(stdout).toContain("Cancelled scheduled message bbbbbbbb");
	});

	it("refuses --cancel with no id, and --list with --cancel", async () => {
		await expect(handleMessage(args([], { cancel: "true" }), SOCKET, CTX)).rejects.toThrow("EXIT_3");
		await expect(handleMessage(args([], { list: "true", cancel: "x" }), SOCKET, CTX)).rejects.toThrow("EXIT_3");
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("reports the app's not-found error instead of claiming success", async () => {
		mockSend.mockResolvedValue({ id: "x", ok: false, error: "No pending scheduled message zzz on this task (it may have fired already)." });
		await expect(handleMessage(args([], { cancel: "zzz" }), SOCKET, CTX)).rejects.toThrow("EXIT_1");
		expect(stderr).toContain("may have fired already");
		expect(stdout).not.toContain("Cancelled");
	});
});

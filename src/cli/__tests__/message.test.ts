import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleMessage } from "../commands/message";
import type { CliContext } from "../context";
import type { ParsedArgs } from "../args";
import type { CliResponse } from "../../shared/types";
import { encodeAgentHandle } from "../../shared/agent-handle";

vi.mock("../socket-client", () => ({
	sendRequest: vi.fn(),
}));

vi.mock("../stdin", () => ({
	readStdin: vi.fn(),
}));

import { sendRequest } from "../socket-client";
import { readStdin } from "../stdin";
const mockSend = vi.mocked(sendRequest);
const mockReadStdin = vi.mocked(readStdin);

let stdoutOutput: string;
let stderrOutput: string;
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

const SOCKET = "/tmp/test.sock";
const CTX: CliContext = {
	projectId: "proj-001",
	taskId: "aaaaaaaa-1111-2222-3333-444444444444",
	socketPath: SOCKET,
};

function okResp(data: unknown): CliResponse {
	return { id: "test-id", ok: true, data };
}
function errResp(error: string): CliResponse {
	return { id: "test-id", ok: false, error };
}
/** Every call needs a subject now, so the helper supplies one unless a test overrides it. */
const SUBJECT = "test subject";
function args(positional: string[] = [], flags: Record<string, string> = {}): ParsedArgs {
	return { positional, flags: { subject: SUBJECT, ...flags } };
}

beforeEach(() => {
	stdoutOutput = "";
	stderrOutput = "";
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
		stdoutOutput += String(chunk);
		return true;
	});
	stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
		stderrOutput += String(chunk);
		return true;
	});
	exitSpy = vi.spyOn(process, "exit").mockImplementation((_code?: string | number | null) => {
		throw new Error(`EXIT_${_code ?? 0}`);
	}) as ReturnType<typeof vi.spyOn>;
	mockSend.mockReset();
	mockReadStdin.mockReset();
	// The suite may itself run inside a tmux pane; only the tests about panes set one.
	vi.stubEnv("TMUX_PANE", "");
	vi.stubEnv("DEV3_PANE_ID", "");
});

afterEach(() => {
	vi.unstubAllEnvs();
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
});

describe("message — immediate (bare form)", () => {
	it("sends immediately with the in-context task attached, and says the whole message is held", async () => {
		mockSend.mockResolvedValue(okResp({ delivered: true, taskId: CTX.taskId, projectId: CTX.projectId }));
		await handleMessage(args(["continue please"]), SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "message.send", {
			taskId: CTX.taskId,
			text: "continue please",
			subject: SUBJECT,
			projectId: CTX.projectId,
			sourceTaskId: CTX.taskId,
		});
		expect(stdoutOutput).toContain("Message queued");
		expect(stdoutOutput).toContain("15s of quiet");
		// The human window is its own, longer number — a sender that expects 15s while
		// the user is typing would chase a peer that is not late at all.
		expect(stdoutOutput).toContain("60s if the user has been typing");
		expect(stdoutOutput).not.toContain("Message sent");
	});

	it("attaches the worktree task, its pane and pid as the sender when messaging another task; none without a worktree", async () => {
		vi.stubEnv("TMUX_PANE", "%3");
		mockSend.mockResolvedValue(okResp({ delivered: true, status: "held", taskId: "other", projectId: CTX.projectId }));

		await handleMessage(args(["ping"], { task: "seq:42" }), SOCKET, CTX);
		expect(mockSend.mock.calls[0]![2]).toMatchObject({ taskId: "seq:42", sourceTaskId: CTX.taskId, sourcePaneId: "%3", sourcePid: process.pid });

		await handleMessage(args(["ping"], { task: "seq:42" }), SOCKET, null);
		expect(mockSend.mock.calls[1]![2]).not.toHaveProperty("sourceTaskId");
	});

	it("says a message waits behind the receiver's open prompt, warns against resending, and carries the hold into --json", async () => {
		mockSend.mockResolvedValue(okResp({ delivered: true, status: "held", heldBehindPrompt: true, messageId: "m1", taskId: CTX.taskId, paneId: "%3" }));
		await handleMessage(args(["ping"]), SOCKET, CTX);
		expect(stdoutOutput).toContain("Message held for task aaaaaaaa (pane %3): the agent is showing a prompt");
		expect(stdoutOutput).toContain("Do not send it again.");
		expect(stdoutOutput).not.toContain("Message queued");

		stdoutOutput = "";
		await handleMessage(args(["ping"], { json: "true" }), SOCKET, CTX);
		expect(JSON.parse(stdoutOutput)).toEqual({ status: "held", messageId: "m1", heldBehindPrompt: true });
	});
});

describe("message — --agent addresses one agent of the task", () => {
	const HANDLE = encodeAgentHandle({ paneId: "%3", sessionId: null, paneToken: "gen-1", agentProcess: "303@Mon Oct 26 09:00:00 2026" });

	it("sends the handle along on both forms", async () => {
		mockSend.mockResolvedValue(okResp({ delivered: true, status: "held", taskId: "other", pending: 1 }));
		await handleMessage(args(["review it"], { task: "seq:42", agent: HANDLE }), SOCKET, CTX);
		expect(mockSend.mock.calls[0]![2]).toMatchObject({ taskId: "seq:42", agentHandle: HANDLE });
		await handleMessage(args(["review it"], { task: "seq:42", agent: HANDLE, in: "30m" }), SOCKET, CTX);
		expect(mockSend.mock.calls[1]![1]).toBe("message.schedule");
		expect(mockSend.mock.calls[1]![2]).toMatchObject({ agentHandle: HANDLE });
	});

	it("refuses a raw pane id, a bare flag or an old a1. handle, sending nothing", async () => {
		for (const agent of ["%3", "true", "a1.WyIlMyJd"]) {
			stderrOutput = "";
			await expect(handleMessage(args(["review it"], { task: "seq:42", agent }), SOCKET, CTX), agent).rejects.toThrow("EXIT_3");
			expect(stderrOutput, agent).toContain("dev3 pane list --task <id>");
		}
		expect(stderrOutput).toContain("written by an older dev3");
		expect(mockSend).not.toHaveBeenCalled();
	});
});

describe("message — scheduled", () => {
	it("schedules with --in (a future ISO time) or --at, carrying the text and the subject", async () => {
		mockSend.mockResolvedValue(okResp({ taskId: CTX.taskId, pending: 1 }));
		await handleMessage(args(["later thing"], { in: "30m" }), SOCKET, CTX);
		const [, method, params] = mockSend.mock.calls[0]!;
		expect(method).toBe("message.schedule");
		expect(params!.text).toBe("later thing");
		expect(params!.subject).toBe(SUBJECT);
		expect(new Date(params!.at as string).getTime()).toBeGreaterThan(Date.now());
		expect(stdoutOutput).toContain("Message scheduled");

		await handleMessage(args(["at thing"], { at: "23:59" }), SOCKET, CTX);
		const [, atMethod, atParams] = mockSend.mock.calls[1]!;
		expect(atMethod).toBe("message.schedule");
		expect(typeof atParams!.at).toBe("string");
	});

	it("hands the app its own tmux pane so a self-reminder can come back to this agent", async () => {
		vi.stubEnv("TMUX_PANE", "%3");
		try {
			mockSend.mockResolvedValue(okResp({ taskId: CTX.taskId, pending: 1 }));
			await handleMessage(args(["later"], { in: "30m" }), SOCKET, CTX);
			expect(mockSend.mock.calls[0]![2]).toMatchObject({ sourceTaskId: CTX.taskId, sourcePaneId: "%3", sourcePid: process.pid });
			mockSend.mockClear();
			// Outside a worktree there is no author to bind, whatever pane the shell is in.
			await handleMessage(args(["later"], { in: "30m", task: "seq:9" }), SOCKET, null);
			expect(mockSend.mock.calls[0]![2]).not.toHaveProperty("sourcePaneId");
			// A native pane names itself through DEV3_PANE_ID instead.
			vi.stubEnv("TMUX_PANE", "");
			vi.stubEnv("DEV3_PANE_ID", "pane-2");
			mockSend.mockClear();
			await handleMessage(args(["later"], { in: "30m" }), SOCKET, CTX);
			expect(mockSend.mock.calls[0]![2]).toMatchObject({ sourcePaneId: "pane-2" });
		} finally {
			vi.unstubAllEnvs();
		}
	});
});

describe("message — text input", () => {
	it("reads the body from stdin when the text (or --message) is -, byte for byte", async () => {
		mockSend.mockResolvedValue(okResp({ taskId: CTX.taskId }));
		const body = "Rename `note.ts` addNote — keep $HOME and \"quotes\"\nПроверка 🙂";
		mockReadStdin.mockResolvedValue(`${body}\n`);

		await handleMessage(args(["-"]), SOCKET, CTX);

		expect(mockReadStdin).toHaveBeenCalledOnce();
		expect(mockSend.mock.calls[0]![2]!.text).toBe(body);

		mockReadStdin.mockResolvedValue("from stdin");
		await handleMessage(args([], { message: "-" }), SOCKET, CTX);
		expect(mockSend.mock.calls[1]![2]!.text).toBe("from stdin");
	});

	it("refuses positional text together with --message, and unquoted words, instead of dropping any", async () => {
		await expect(handleMessage(args(["short"], { message: "the long body" }), SOCKET, CTX)).rejects.toThrow("EXIT_3");
		expect(stderrOutput).toContain("given twice");

		await expect(handleMessage(args(["only", "the", "first"]), SOCKET, CTX)).rejects.toThrow("EXIT_3");

		expect(mockSend).not.toHaveBeenCalled();
		expect(mockReadStdin).not.toHaveBeenCalled();
	});
});

describe("message — --json and lost transports", () => {
	it("exits 11 (unconfirmed) when the app says so, and for every transport loss after sending — never a re-send prompt", async () => {
		mockSend.mockResolvedValue(okResp({ delivered: true, status: "unconfirmed", messageId: "m-1", taskId: CTX.taskId }));
		await expect(handleMessage(args(["hi"], { json: "true" }), SOCKET, CTX)).rejects.toThrow("EXIT_11");
		expect(JSON.parse(stdoutOutput)).toEqual({ status: "unconfirmed", messageId: "m-1" });

		const losses: Array<[string, Error]> = [
			["an empty response", Object.assign(new Error("Empty response from server"), { name: "EmptyResponseError" })],
			["a reset connection", Object.assign(new Error("reset"), { code: "ECONNRESET" })],
			["a broken pipe", Object.assign(new Error("pipe"), { code: "EPIPE" })],
			["a socket timeout", new Error("Socket timeout (30s)")],
			["an unreadable answer", new Error("Invalid JSON response: {oops")],
		];
		for (const [name, err] of losses) {
			stdoutOutput = "";
			mockSend.mockRejectedValue(err);
			await expect(handleMessage(args(["hi"], { json: "true" }), SOCKET, CTX), name).rejects.toThrow("EXIT_11");
			expect(JSON.parse(stdoutOutput), name).toEqual({ status: "unconfirmed", messageId: null });
		}
	});

	it("says not-delivered in JSON and leaves the exit to main for a connect that never happened or a stale endpoint", async () => {
		const errors: Array<[string, Error]> = [
			["APP_NOT_RUNNING", new Error("APP_NOT_RUNNING")],
			["STALE_ENDPOINT", Object.assign(new Error("STALE_ENDPOINT"), { name: "StaleEndpointError" })],
		];
		for (const [message, err] of errors) {
			stdoutOutput = "";
			mockSend.mockRejectedValue(err);
			await expect(handleMessage(args(["hi"], { json: "true" }), SOCKET, CTX), message).rejects.toThrow(message);
			expect(JSON.parse(stdoutOutput), message).toEqual({ status: "not-delivered", messageId: null });
		}
	});
});

describe("message — external senders", () => {
	it("sends --as-sender from outside a task with no source task", async () => {
		mockSend.mockResolvedValue(okResp({ delivered: true, status: "held", messageId: "m-9", taskId: "bbbbbbbb-1" }));
		await handleMessage(args(["status?"], { task: "seq:4", project: "proj-002", "as-sender": "openclaw:home:main", json: "true" }), SOCKET, null);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "message.sendAsSender", expect.objectContaining({ asSender: "openclaw:home:main", taskId: "seq:4" }));
		expect(mockSend.mock.calls[0]![2]).not.toHaveProperty("sourceTaskId");
	});

	it("fails closed on an app that predates senders: exit 1, never a success", async () => {
		mockSend.mockResolvedValue(errResp("Unknown method: message.sendAsSender"));
		await expect(handleMessage(args(["x"], { task: "seq:4", "as-sender": "cli", json: "true" }), SOCKET, null)).rejects.toThrow("EXIT_1");
		expect(JSON.parse(stdoutOutput)).toMatchObject({ status: "not-delivered", messageId: null });
		expect(stderrOutput).toContain("predates external senders");
	});

	it("posts --to-sender from a task into the sender inbox", async () => {
		mockSend.mockResolvedValue(okResp({ senderId: "cli", itemId: "item-1" }));
		await handleMessage(args(["done"], { "to-sender": "cli", "in-reply-to": "m-9", json: "true" }), SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "sender.post", {
			senderId: "cli",
			sourceTaskId: CTX.taskId,
			text: "done",
			subject: SUBJECT,
			inReplyTo: "m-9",
		});
		expect(JSON.parse(stdoutOutput)).toEqual({ status: "posted", itemId: "item-1" });
	});
});

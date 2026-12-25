import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleNotify, handleAttention } from "../commands/ui-control";
import type { CliContext } from "../context";
import type { ParsedArgs } from "../args";
import type { CliResponse } from "../../shared/types";

vi.mock("../socket-client", () => ({
	sendRequest: vi.fn(),
}));

// Only the endpoint enumeration is faked — the rest of the context module (id
// expansion, project resolution) is the real thing these tests already rely on.
vi.mock("../context", async (importOriginal) => ({
	...(await importOriginal<typeof import("../context")>()),
	allLiveSocketPaths: vi.fn(() => [] as string[]),
}));

import { sendRequest } from "../socket-client";
import { allLiveSocketPaths } from "../context";
const mockSend = vi.mocked(sendRequest);
const mockEndpoints = vi.mocked(allLiveSocketPaths);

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

function args(positional: string[] = [], flags: Record<string, string> = {}): ParsedArgs {
	return { positional, flags };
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
	mockEndpoints.mockReset();
	mockEndpoints.mockReturnValue([]);
	// The harness that runs these tests may itself be an agent session, and the
	// session id is read from the ambient environment — so every case states
	// whether one exists instead of inheriting the developer's.
	delete process.env.CLAUDE_CODE_SESSION_ID;
});

afterEach(() => {
	delete process.env.CLAUDE_CODE_SESSION_ID;
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
});

// ─── notify ──────────────────────────────────────────────────────────────────

describe("notify", () => {
	it("sends a toast with the in-context task attached", async () => {
		mockSend.mockResolvedValue(okResp({ delivered: true, mode: "toast", taskId: CTX.taskId }));

		await handleNotify(args(["build is green"]), SOCKET, CTX);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "ui.notify", {
			message: "build is green",
			level: "info",
			taskId: CTX.taskId,
			projectId: CTX.projectId,
			sourceTaskId: CTX.taskId,
		});
		expect(stdoutOutput).toContain("Toast sent");
	});

	it("delivers the toast to every live instance, marking only fan-out copies, and still succeeds when one refuses", async () => {
		mockEndpoints.mockReturnValue([SOCKET, "/tmp/guest-a.sock", "/tmp/guest-b.sock"]);
		mockSend.mockResolvedValue(okResp({ delivered: true, mode: "toast", taskId: CTX.taskId }));

		await handleNotify(args(["build is green"]), SOCKET, CTX);

		const dialed = mockSend.mock.calls.map((call) => call[0]);
		expect(dialed).toEqual([SOCKET, "/tmp/guest-a.sock", "/tmp/guest-b.sock"]);
		expect(new Set(mockSend.mock.calls.map((call) => call[1]))).toEqual(new Set(["ui.notify"]));
		expect(stdoutOutput).toContain("Toast sent to 3 instances");
		const [primary, fanout] = mockSend.mock.calls;
		expect(primary[2]).not.toHaveProperty("fanout");
		expect(fanout[2]).toMatchObject({ fanout: true });
		// A second instance that refuses the fan-out does not fail the toast.
		mockEndpoints.mockReturnValue([SOCKET, "/tmp/dying.sock"]);
		mockSend.mockImplementation(async (socket: string) => {
			if (socket !== SOCKET) throw new Error("Empty response from server");
			return okResp({ delivered: true, mode: "toast", taskId: CTX.taskId });
		});

		await handleNotify(args(["build is green"]), SOCKET, CTX);

		expect(stdoutOutput).toContain("Toast sent.");
		expect(stderrOutput).toBe("");
	});
});

// ─── attention ─────────────────────────────────────────────────────────────

describe("attention", () => {
	it("raises the badge with a reason on the in-context task", async () => {
		mockSend.mockResolvedValue(okResp({ delivered: true, taskId: CTX.taskId }));

		await handleAttention(args(["waiting for input"]), SOCKET, CTX);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "ui.attention", {
			taskId: CTX.taskId,
			reason: "waiting for input",
			projectId: CTX.projectId,
		});
		expect(stdoutOutput).toContain("Attention badge raised");
	});
});

// ─── ui state ────────────────────────────────────────────────────────────────


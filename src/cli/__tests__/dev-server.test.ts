import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleDevServer } from "../commands/dev-server";
import type { CliContext } from "../context";
import type { DevServerStatus, CliResponse } from "../../shared/types";
import { parseArgs } from "../args";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("../socket-client", async (importOriginal) => ({
	...(await importOriginal<typeof import("../socket-client")>()),
	sendRequest: vi.fn(),
}));

vi.mock("../context", async (importOriginal) => ({
	...(await importOriginal<typeof import("../context")>()),
	discoverSocketExcluding: vi.fn(() => null),
}));

import { sendRequest } from "../socket-client";
import { discoverSocketExcluding } from "../context";
const mockSend = vi.mocked(sendRequest);
const mockDiscoverExcluding = vi.mocked(discoverSocketExcluding);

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
	worktreePath: "/tmp/worktrees/proj/aaaaaaaa/worktree",
};

const STATUS: DevServerStatus = {
	projectId: "proj-001",
	taskId: "aaaaaaaa-1111-2222-3333-444444444444",
	running: true,
	hasDevScript: true,
	worktreePath: "/tmp/worktrees/proj/aaaaaaaa/worktree",
	tmuxSocket: "dev3",
	backend: "tmux",
	taskSessionName: "dev3-aaaaaaaa",
	assignedPorts: [50001, 55930, 55937],
	namedPorts: {},
	ports: [{ port: 5173, pid: 81298, processName: "bun" }],
	configErrors: [],
	servers: [{
		name: "dev",
		title: "Dev Server",
		isDefault: true,
		running: true,
		exitCode: null,
		devSessionName: "dev3-dev-aaaaaaaa",
		viewerPaneId: "%17",
		panePids: [81231],
		namedPorts: {},
		logPath: null,
		devPorts: [{ port: 5173, pid: 81298, processName: "bun" }],
		publishedPorts: [],
		portConflicts: [],
		extraEnvKeys: [],
		scriptArgs: [],
		resourceUsage: { cpu: 3.1, rss: 104857600 },
	}],
};

/** The same status with its single dev server's fields overridden. */
function withServer(over: Partial<DevServerStatus["servers"][number]>, statusOver: Partial<DevServerStatus> = {}): DevServerStatus {
	return { ...STATUS, ...statusOver, servers: [{ ...STATUS.servers[0], ...over }] };
}

function okResp(data: unknown): CliResponse {
	return { id: "test-id", ok: true, data };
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
	mockDiscoverExcluding.mockReset();
	mockDiscoverExcluding.mockReturnValue(null);
});

afterEach(() => {
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
});

describe("dev-server status", () => {
	it("defaults to status for the context task (or a positional task id) and prints a plain running server", async () => {
		mockSend.mockResolvedValue(okResp(STATUS));

		await handleDevServer(undefined, { positional: [], flags: {} }, SOCKET, CTX);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "devServer.status", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
		}, { retryEmptyResponse: true });
		expect(stdoutOutput).toContain("Dev server is running");
		expect(stdoutOutput).toContain("dev3-dev-aaaaaaaa");
		expect(stdoutOutput).toContain("DEV3_PORT0=50001");
		expect(stdoutOutput).toContain("DEV3_PORT2=55937");
		expect(stdoutOutput).toContain("5173 (bun pid 81298)");
		// Optional lines stay out when there is nothing to show.
		expect(stdoutOutput).not.toContain("WARNING: port");
		expect(stdoutOutput).not.toContain("Published Ports:");
		expect(stdoutOutput).not.toContain("Extra Env:");
		expect(stdoutOutput).not.toContain("Script Args:");

		await handleDevServer("status", { positional: ["bbbbbbbb"], flags: {} }, SOCKET, CTX);

		expect(mockSend).toHaveBeenLastCalledWith(SOCKET, "devServer.status", {
			taskId: "bbbbbbbb",
			projectId: CTX.projectId,
		}, { retryEmptyResponse: true });
	});

	// Regression: --task was never read, so the command silently answered for the
	// task the shell sits in — wrong ports handed to a linked task, no error.
	it("every subcommand targets --task over the context task", async () => {
		for (const action of ["status", "start", "stop", "restart", "logs"] as const) {
			mockSend.mockReset();
			mockSend.mockResolvedValue(okResp(withServer({ logPath: "/nonexistent/dev-server.log" })));

			await handleDevServer(action, parseArgs(["--task", "bbbbbbbb"]), SOCKET, CTX);

			const method = action === "logs" ? "devServer.status" : `devServer.${action}`;
			expect(mockSend, action).toHaveBeenCalledWith(SOCKET, method, {
				taskId: "bbbbbbbb",
				projectId: CTX.projectId,
			}, expect.objectContaining({ retryEmptyResponse: true }));
		}
	});
});

describe("dev-server start/stop/restart", () => {
	it("starts (without polling unless --wait), restarts, and stops with an explicit --project override", async () => {
		mockSend.mockResolvedValue(okResp(withServer({ devPorts: [] })));
		await handleDevServer("start", { positional: [], flags: {} }, SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledTimes(1);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "devServer.start", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
		}, { retryEmptyResponse: true, timeoutMs: 120_000 });
		expect(stdoutOutput).toContain("Started dev server");
		expect(stdoutOutput).not.toContain("Waiting for the dev server");

		mockSend.mockResolvedValue(okResp(STATUS));
		await handleDevServer("restart", { positional: [], flags: {} }, SOCKET, CTX);
		expect(mockSend).toHaveBeenLastCalledWith(SOCKET, "devServer.restart", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
		}, { retryEmptyResponse: true, timeoutMs: 120_000 });
		expect(stdoutOutput).toContain("Restarted dev server");

		stdoutOutput = "";
		mockSend.mockResolvedValue(okResp(withServer(
			{ running: false, viewerPaneId: null, panePids: [], resourceUsage: undefined },
			{ running: false, assignedPorts: [], ports: [] },
		)));
		await handleDevServer("stop", { positional: ["aaaaaaaa"], flags: { project: "other-proj" } }, SOCKET, CTX);
		expect(mockSend).toHaveBeenLastCalledWith(SOCKET, "devServer.stop", {
			taskId: CTX.taskId,
			projectId: "other-proj",
		}, { retryEmptyResponse: true });
		expect(stdoutOutput).toContain("Stopped dev server");
		expect(stdoutOutput).toContain("stopped");
		expect(stdoutOutput).toContain("(none detected)");
	});
});

describe("dev-server start --wait", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	// The assigned port is the one the caller is about to curl, so it is the only
	// port that ends the wait immediately.
	const ASSIGNED_UP = withServer({ devPorts: [{ port: 50001, pid: 81298, processName: "bun" }] });

	it("polls status until the dev server opens its assigned port, then prints Ready", async () => {
		vi.useFakeTimers();
		let statusCalls = 0;
		mockSend.mockImplementation(async (_socket: string, method: string) => {
			if (method === "devServer.start") return okResp(withServer({ devPorts: [] }));
			statusCalls++;
			return okResp(statusCalls >= 2 ? ASSIGNED_UP : { ...STATUS, devPorts: [] });
		});

		const promise = handleDevServer("start", { positional: [], flags: { wait: "true" } }, SOCKET, CTX);
		await vi.advanceTimersByTimeAsync(1000);
		await promise;

		expect(statusCalls).toBe(2);
		expect(stdoutOutput).toContain("Ready: listening on 50001");
	});

	it("exits with an error when the timeout elapses before a port appears, naming a squatter if any", async () => {
		vi.useFakeTimers();
		mockSend.mockResolvedValue(okResp(withServer({ devPorts: [] })));

		let promise = handleDevServer(
			"restart",
			{ positional: [], flags: { wait: "true", timeout: "1" } },
			SOCKET,
			CTX,
		).catch((err: Error) => err);
		await vi.advanceTimersByTimeAsync(5000);
		expect(String(await promise)).toContain("EXIT_1");
		expect(stderrOutput).toContain("did not open a port within 1s");

		mockSend.mockResolvedValue(okResp(withServer({
			devPorts: [],
			portConflicts: [{ port: 50001, pid: 999, processName: "node" }],
		})));
		promise = handleDevServer(
			"start",
			{ positional: [], flags: { wait: "true", timeout: "1" } },
			SOCKET,
			CTX,
		).catch((err: Error) => err);
		await vi.advanceTimersByTimeAsync(5000);
		await promise;
		expect(stderrOutput).toContain("50001 held by node (pid 999)");
	});

	it("exits with an error when the dev server dies while waiting", async () => {
		mockSend.mockImplementation(async (_socket: string, method: string) => {
			if (method === "devServer.start") return okResp(withServer({ devPorts: [] }));
			return okResp(withServer({ running: false, devPorts: [] }, { running: false }));
		});

		await expect(
			handleDevServer("start", { positional: [], flags: { wait: "true" } }, SOCKET, CTX),
		).rejects.toThrow("EXIT_1");
		expect(stderrOutput).toContain("exited before opening a port");
	});
});

// Instance failover: the app instance serving a devServer.* request can die
// mid-request when the dev session hosts a dev3 app of its own (dev-3.0
// dogfooding — devScript boots dev-3.0 inside dev-3.0). The teardown kills the
// responder itself, so the reply never arrives and reconnects to the same
// socket are refused. devServer.* ops are idempotent, so the CLI re-discovers
// (excluding the dead socket) and replays once against a surviving instance
// (issues #910/#920).
describe("dev-server instance failover", () => {
	const FALLBACK_SOCKET = "/tmp/main-app.sock";
	const stoppedStatus = {
		...STATUS,
		running: false,
		viewerPaneId: null,
		panePids: [],
		ports: [],
		devPorts: [],
		resourceUsage: undefined,
	};

	function appNotRunningError(): Error {
		const err = new Error("APP_NOT_RUNNING") as Error & { connectCode?: string };
		err.connectCode = "ECONNREFUSED";
		return err;
	}

	it("keeps a long restart timeout across instance loss before polling the survivor", async () => {
		mockDiscoverExcluding.mockReturnValue(FALLBACK_SOCKET);
		mockSend.mockRejectedValueOnce(appNotRunningError())
			.mockResolvedValue(okResp({ ...STATUS, assignedPorts: [] }));

		await handleDevServer("restart", parseArgs(["--wait", "--timeout", "180"]), SOCKET, CTX);

		const options = { retryEmptyResponse: true, timeoutMs: 180_000 };
		expect(mockSend).toHaveBeenNthCalledWith(1, SOCKET, "devServer.restart", expect.anything(), options);
		expect(mockSend).toHaveBeenNthCalledWith(2, FALLBACK_SOCKET, "devServer.restart", expect.anything(), options);
		expect(mockSend).toHaveBeenNthCalledWith(3, FALLBACK_SOCKET, "devServer.status", expect.anything(), { retryEmptyResponse: true });
	});

	it("replays stop against a surviving instance when the serving instance dies (refused)", async () => {
		mockSend
			.mockRejectedValueOnce(appNotRunningError())
			.mockResolvedValueOnce(okResp(stoppedStatus));
		mockDiscoverExcluding.mockReturnValue(FALLBACK_SOCKET);

		await handleDevServer("stop", { positional: [], flags: {} }, SOCKET, CTX);

		expect(mockDiscoverExcluding).toHaveBeenCalledWith([SOCKET]);
		expect(mockSend).toHaveBeenNthCalledWith(2, FALLBACK_SOCKET, "devServer.stop", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
		}, { retryEmptyResponse: true });
		expect(stdoutOutput).toContain("Stopped dev server");
	});

	it("rethrows the transport error with no other live instance, and never fails over on a server error response", async () => {
		mockSend.mockRejectedValue(appNotRunningError());
		mockDiscoverExcluding.mockReturnValue(null);

		await expect(
			handleDevServer("stop", { positional: [], flags: {} }, SOCKET, CTX),
		).rejects.toThrow("APP_NOT_RUNNING");
		expect(mockSend).toHaveBeenCalledTimes(1);

		mockDiscoverExcluding.mockClear();
		mockSend.mockResolvedValue({ id: "test-id", ok: false, error: "No dev script configured" });

		await expect(
			handleDevServer("stop", { positional: [], flags: {} }, SOCKET, CTX),
		).rejects.toThrow("EXIT_1");
		expect(mockDiscoverExcluding).not.toHaveBeenCalled();
	});
});

describe("dev-server --env", () => {
	it("passes every --env pair to devServer.start and devServer.restart", async () => {
		mockSend.mockResolvedValue(okResp(STATUS));

		await handleDevServer("start", parseArgs(["--env", "DEV3_QA_SCOPE=seeded", "--env", "DEBUG=1"]), SOCKET, CTX);
		await handleDevServer("restart", parseArgs(["--env", "DEV3_QA_SCOPE=virgin"]), SOCKET, CTX);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "devServer.start", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
			env: { DEV3_QA_SCOPE: "seeded", DEBUG: "1" },
		}, expect.objectContaining({ retryEmptyResponse: true }));
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "devServer.restart", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
			env: { DEV3_QA_SCOPE: "virgin" },
		}, expect.objectContaining({ retryEmptyResponse: true }));
	});

	// Names only: a value can be a token, and this output lands in transcripts.
	it("prints the extra env key names without their values", async () => {
		mockSend.mockResolvedValue(okResp(withServer({ extraEnvKeys: ["DEV3_QA_SCOPE", "SECRET_TOKEN"] })));

		await handleDevServer("status", parseArgs([]), SOCKET, CTX);

		expect(stdoutOutput).toContain("Extra Env:");
		expect(stdoutOutput).toContain("DEV3_QA_SCOPE, SECRET_TOKEN");
	});
});

// A project with several dev servers: which one a bare command means, how the
// CLI names them, and what it prints when it cannot guess.
describe("dev-server with several declared servers", () => {
	const MULTI: DevServerStatus = {
		...STATUS,
		running: true,
		namedPorts: { api: 55930 },
		servers: [
			{ ...STATUS.servers[0], name: "dev", isDefault: true, running: true },
			{
				...STATUS.servers[0],
				name: "api",
				title: "API",
				isDefault: false,
				running: false,
				devSessionName: "dev3-dev-aaaaaaaa-api",
				viewerPaneId: null,
				panePids: [],
				namedPorts: { api: 55930 },
				devPorts: [],
				resourceUsage: undefined,
			},
		],
	};

	// The positional has meant a task id since this command existed.
	it("reads a plain name as the server, a task-shaped positional as the task, and --server as an unambiguous name", async () => {
		mockSend.mockResolvedValue(okResp(MULTI));
		const cases: Array<[{ positional: string[]; flags: Record<string, string> }, string]> = [
			[{ positional: ["api"], flags: {} }, "api"],
			[{ positional: ["aaaaaaaa", "api"], flags: {} }, "api"],
			[{ positional: [], flags: { server: "abcdef" } }, "abcdef"],
		];
		for (const [parsed, server] of cases) {
			mockSend.mockClear();

			await handleDevServer("start", parsed, SOCKET, CTX);

			expect(mockSend, JSON.stringify(parsed)).toHaveBeenCalledWith(SOCKET, "devServer.start", {
				taskId: CTX.taskId,
				projectId: CTX.projectId,
				server,
			}, expect.objectContaining({ retryEmptyResponse: true }));
		}
	});
});

// One log per dev server, so `logs` resolves a name exactly like `start` does.
describe("dev-server logs", () => {
	const LOG_ROOT = mkdtempSync(join(tmpdir(), "dev3-cli-devlog-"));
	const LOG_PATH = join(LOG_ROOT, "dev-server.log");

	it("prints the tail of the captured output, or says nothing is captured yet when the file is not there", async () => {
		writeFileSync(LOG_PATH, "one\ntwo\nthree\n", "utf8");
		mockSend.mockResolvedValue(okResp(withServer({ logPath: LOG_PATH })));

		await handleDevServer("logs", parseArgs(["--lines", "2"]), SOCKET, CTX);

		expect(stdoutOutput).toContain(LOG_PATH);
		expect(stdoutOutput).toContain("two\nthree");
		expect(stdoutOutput).not.toContain("one\n");

		mockSend.mockResolvedValue(okResp(withServer({ logPath: join(LOG_ROOT, "absent.log") })));

		await handleDevServer("logs", parseArgs([]), SOCKET, CTX);

		expect(stdoutOutput).toContain("No dev-server output captured yet");
		expect(exitSpy).not.toHaveBeenCalled();
	});
});

describe("dev-server script args after --", () => {
	const startParams = { taskId: CTX.taskId, projectId: CTX.projectId };

	it("sends the args verbatim on start, together with a named server", async () => {
		mockSend.mockResolvedValue(okResp(withServer({ scriptArgs: ["--own-db", "a b"] })));
		await handleDevServer("start", parseArgs(["--", "--own-db", "a b"]), SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "devServer.start", {
			...startParams,
			args: ["--own-db", "a b"],
		}, expect.objectContaining({ retryEmptyResponse: true }));

		mockSend.mockResolvedValue(okResp(withServer({ name: "api", isDefault: false, scriptArgs: ["--verbose"] })));
		await handleDevServer("start", parseArgs(["api", "--", "--verbose"]), SOCKET, CTX);
		expect(mockSend.mock.calls[1][2]).toEqual({ ...startParams, server: "api", args: ["--verbose"] });
	});

	it("fails when an older app answers without scriptArgs, because it ignored the args", async () => {
		const { scriptArgs: _dropped, ...legacy } = STATUS.servers[0];
		mockSend.mockResolvedValue(okResp({ ...STATUS, servers: [legacy] }));

		await expect(
			handleDevServer("start", parseArgs(["--", "--x"]), SOCKET, CTX),
		).rejects.toThrow("EXIT_1");
		expect(stderrOutput).toContain("older than this CLI");
	});
});


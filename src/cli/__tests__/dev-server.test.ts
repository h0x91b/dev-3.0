import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleDevServer } from "../commands/dev-server";
import type { CliContext } from "../context";
import type { DevServerStatus, CliResponse } from "../../shared/types";
import { parseArgs } from "../args";
import { CLI_EXIT_CODE_DEV_SERVER_NAME_REQUIRED } from "../../shared/cli-exit-codes";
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
			}, { retryEmptyResponse: true });
		}
	});

	// Regression: a hex positional next to a task flag became a second task and
	// exited 3; before --task existed, `--id X abcdef` meant server `abcdef`.
	it("treats a hex positional after --task or --id as the server name", async () => {
		mockSend.mockResolvedValue(okResp(withServer({ name: "abcdef" })));
		for (const flag of ["--task", "--id"]) {
			mockSend.mockClear();

			await handleDevServer("stop", parseArgs([flag, "bbbbbbbb", "abcdef"]), SOCKET, CTX);

			expect(mockSend, flag).toHaveBeenCalledWith(SOCKET, "devServer.stop", expect.objectContaining({ taskId: "bbbbbbbb", server: "abcdef" }), { retryEmptyResponse: true });
		}
	});

	// Regression: `dev3 dev-server status` used to crash with
	// "undefined is not an object (evaluating 'ports.length')" when a CLI newer
	// than the running app received a status payload missing the array fields the
	// older backend never sent (`devPorts`/`portConflicts`, added after v1.27.4).
	it("renders a clean stopped status when the backend omits newer array fields", async () => {
		// Shape produced by a pre-v1.27.4 backend: no devPorts / portConflicts.
		const legacyStopped = {
			projectId: "proj-001",
			taskId: "aaaaaaaa-1111-2222-3333-444444444444",
			running: false,
			hasDevScript: true,
			worktreePath: "/tmp/worktrees/proj/aaaaaaaa/worktree",
			tmuxSocket: "dev3",
			backend: "tmux" as const,
			taskSessionName: "dev3-aaaaaaaa",
			devSessionName: "dev3-dev-aaaaaaaa",
			viewerPaneId: null,
			panePids: [],
			assignedPorts: [],
			ports: [],
			resourceUsage: undefined,
		};
		mockSend.mockResolvedValue(okResp(legacyStopped));

		await expect(
			handleDevServer("status", { positional: [], flags: {} }, SOCKET, CTX),
		).resolves.toBeUndefined();

		expect(stdoutOutput).toContain("Dev server is stopped");
		expect(stdoutOutput).toContain("Detected Ports:");
		expect(stdoutOutput).toContain("Dev Ports:");
		expect(stdoutOutput).toContain("(none detected)");
		expect(stdoutOutput).not.toContain("WARNING: port");
	});

	// Graceful degradation: a launch-time tmux failure (e.g. macOS Full Disk
	// Access lost) used to hard-crash `dev3 dev-server status` with a raw
	// `posix_spawn ENOENT`. Now the backend returns a degraded status carrying
	// `tmuxError`, and the CLI prints last-known state + a diagnostic, exit 0.
	it("renders an unknown state with a diagnostic when tmux is unreachable", async () => {
		const degraded = {
			...withServer(
				{ running: false, viewerPaneId: null, panePids: [], devPorts: [], portConflicts: [], resourceUsage: undefined },
				// assignedPorts survive (in-memory pool, no tmux) — "last-known state".
				{ running: false, ports: [], assignedPorts: [50001] },
			),
			tmuxError:
				"tmux failed to spawn (/opt/homebrew/bin/tmux): ENOENT. The path resolves but could not be executed — on macOS this usually means dev3 lost Full Disk Access. Re-add dev3 under System Settings → Privacy & Security → Full Disk Access, then retry.",
		};
		mockSend.mockResolvedValue(okResp(degraded));

		await expect(
			handleDevServer("status", { positional: [], flags: {} }, SOCKET, CTX),
		).resolves.toBeUndefined();

		expect(stdoutOutput).toContain("Dev server status is unknown");
		expect(stdoutOutput).toContain("unknown (tmux unavailable)");
		expect(stdoutOutput).toContain("WARNING: tmux failed to spawn");
		expect(stdoutOutput).toContain("Full Disk Access");
		// Last-known state still printed.
		expect(stdoutOutput).toContain("DEV3_PORT0=50001");
		// It must NOT falsely claim the server is stopped/running.
		expect(stdoutOutput).not.toContain("Dev server is stopped");
		expect(stdoutOutput).not.toContain("Dev server is running");
		// Graceful = no hard exit.
		expect(exitSpy).not.toHaveBeenCalled();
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
		}, { retryEmptyResponse: true });
		expect(stdoutOutput).toContain("Started dev server");
		expect(stdoutOutput).not.toContain("Waiting for the dev server");

		mockSend.mockResolvedValue(okResp(STATUS));
		await handleDevServer("restart", { positional: [], flags: {} }, SOCKET, CTX);
		expect(mockSend).toHaveBeenLastCalledWith(SOCKET, "devServer.restart", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
		}, { retryEmptyResponse: true });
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

describe("dev-server port conflicts", () => {
	it("prints a warning for each conflicting port holder", async () => {
		mockSend.mockResolvedValue(okResp(withServer({
			portConflicts: [
				{ port: 50001, pid: 999, processName: "node" },
				{ port: 55930, pid: 1001, processName: "python3" },
			],
		})));

		await handleDevServer("status", { positional: [], flags: {} }, SOCKET, CTX);

		expect(stdoutOutput).toContain("WARNING: port 50001 is already in use by node (pid 999)");
		expect(stdoutOutput).toContain("WARNING: port 55930 is already in use by python3 (pid 1001)");
	});

	// A container runtime publishes the port, so the listener is never in the
	// pane's process tree. That is the healthy state, not a conflict (#1427).
	it("prints published ports on their own line instead of a warning", async () => {
		mockSend.mockResolvedValue(okResp(withServer({
			devPorts: [],
			publishedPorts: [{ port: 10569, pid: 1380, processName: "com.docker.backend" }],
		})));

		await handleDevServer("status", { positional: [], flags: {} }, SOCKET, CTX);

		expect(stdoutOutput).toContain("Published Ports:");
		expect(stdoutOutput).toContain("10569 (com.docker.backend pid 1380)");
		expect(stdoutOutput).not.toContain("WARNING: port");
	});
});

describe("dev-server start --wait", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	// The wrapper keeps the pane open on a failed script, so `running` stays true.
	it("fails on the first poll when the script exited but its pane is still open, naming the code", async () => {
		mockSend.mockImplementation(async (_socket: string, method: string) => {
			if (method === "devServer.start") return okResp(withServer({ devPorts: [] }));
			return okResp(withServer({ exitCode: 1, devPorts: [] }));
		});

		await expect(
			handleDevServer("start", { positional: [], flags: { wait: "true", timeout: "600" } }, SOCKET, CTX),
		).rejects.toThrow("EXIT_1");
		expect(stderrOutput).toContain('Dev server "dev" exited with code 1 before opening a port');
		expect(mockSend.mock.calls.filter(([, method]) => method === "devServer.status")).toHaveLength(1);
	});

	it("keeps waiting for a server whose status carries no exitCode (older app)", async () => {
		vi.useFakeTimers();
		const { exitCode: _omitted, ...legacy } = STATUS.servers[0];
		let statusCalls = 0;
		mockSend.mockImplementation(async (_socket: string, method: string) => {
			if (method === "devServer.start") return okResp(withServer({ devPorts: [] }));
			statusCalls++;
			const entry = statusCalls >= 2 ? { ...legacy, devPorts: [{ port: 50001, pid: 1, processName: "bun" }] } : { ...legacy, devPorts: [] };
			return okResp({ ...STATUS, servers: [entry] });
		});

		const promise = handleDevServer("start", { positional: [], flags: { wait: "true" } }, SOCKET, CTX);
		await vi.advanceTimersByTimeAsync(1000);
		await promise;

		expect(stdoutOutput).toContain("Ready: listening on 50001");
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

	// The vent behind #1502: a bundler's HMR socket or a sidecar opens first, and
	// returning there made the caller's curl against $DEV3_PORT0 race the server.
	it("keeps waiting when only an auxiliary port is up, then reports the assigned one", async () => {
		vi.useFakeTimers();
		let statusCalls = 0;
		const auxOnly = withServer({ devPorts: [{ port: 5173, pid: 81298, processName: "bun" }] });
		mockSend.mockImplementation(async (_socket: string, method: string) => {
			if (method === "devServer.start") return okResp(withServer({ devPorts: [] }));
			statusCalls++;
			return okResp(statusCalls >= 6 ? ASSIGNED_UP : auxOnly);
		});

		const promise = handleDevServer("start", { positional: [], flags: { wait: "true" } }, SOCKET, CTX);
		await vi.advanceTimersByTimeAsync(4000);
		await promise;

		expect(stdoutOutput).toContain("but not yet on the assigned 50001, 55930, 55937");
		expect(stdoutOutput).toContain("Ready: listening on 50001");
		expect(stdoutOutput).not.toContain("Ready: listening on 5173");
	});

	// A devScript is free to bind a fixed port and ignore the pool — hanging on
	// that project until the timeout would be worse than a slightly early ready.
	it("falls back to the auxiliary port once the grace window expires", async () => {
		vi.useFakeTimers();
		mockSend.mockResolvedValue(okResp(withServer({ devPorts: [{ port: 3000, pid: 81298, processName: "bun" }] })));

		const promise = handleDevServer("start", { positional: [], flags: { wait: "true" } }, SOCKET, CTX);
		await vi.advanceTimersByTimeAsync(11_000);
		await promise;

		expect(stdoutOutput).toContain("Ready: listening on 3000");
		expect(stdoutOutput).toContain("the assigned 50001, 55930, 55937 never came up");
	});

	it("reports ready on any port when the task has no assigned ports", async () => {
		vi.useFakeTimers();
		mockSend.mockResolvedValue(okResp(withServer(
			{ devPorts: [{ port: 3000, pid: 81298, processName: "bun" }] },
			{ assignedPorts: [] },
		)));

		const promise = handleDevServer("start", { positional: [], flags: { wait: "true" } }, SOCKET, CTX);
		await vi.advanceTimersByTimeAsync(1000);
		await promise;

		expect(stdoutOutput).toContain("Ready: listening on 3000");
		expect(stdoutOutput).not.toContain("never came up");
	});

	// The whole point of #1427: for a containerised devScript the dev server's
	// own tree never owns the socket, so devPorts stays empty forever.
	it("becomes ready on a port published for the dev server by another process", async () => {
		vi.useFakeTimers();
		let statusCalls = 0;
		// Published ports are assigned pool ports by construction — a foreign
		// holder of anything else is never classified as published.
		const published = { port: 50001, pid: 1380, processName: "com.docker.backend" };
		mockSend.mockImplementation(async (_socket: string, method: string) => {
			if (method === "devServer.start") return okResp(withServer({ devPorts: [], publishedPorts: [] }));
			statusCalls++;
			return okResp(
				statusCalls >= 2
					? withServer({ devPorts: [], publishedPorts: [published] })
					: withServer({ devPorts: [], publishedPorts: [] }),
			);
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

	function emptyResponseError(): Error {
		const err = new Error("Empty response from server");
		err.name = "EmptyResponseError";
		return err;
	}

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

	it("replays restart when the response never arrives (empty response)", async () => {
		mockSend
			.mockRejectedValueOnce(emptyResponseError())
			.mockResolvedValueOnce(okResp(STATUS));
		mockDiscoverExcluding.mockReturnValue(FALLBACK_SOCKET);

		await handleDevServer("restart", { positional: [], flags: {} }, SOCKET, CTX);

		expect(mockSend).toHaveBeenNthCalledWith(2, FALLBACK_SOCKET, "devServer.restart", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
		}, { retryEmptyResponse: true });
		expect(stdoutOutput).toContain("Restarted dev server");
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

	it("keeps --wait polling alive across an instance loss mid-wait", async () => {
		let statusCalls = 0;
		mockSend.mockImplementation(async (socket: string, method: string) => {
			if (method === "devServer.start") return okResp(withServer({ devPorts: [] }));
			statusCalls++;
			if (statusCalls === 1) throw appNotRunningError();
			expect(socket).toBe(FALLBACK_SOCKET);
			return okResp(withServer({ devPorts: [{ port: 50001, pid: 81298, processName: "bun" }] }));
		});
		mockDiscoverExcluding.mockReturnValue(FALLBACK_SOCKET);

		await handleDevServer("start", { positional: [], flags: { wait: "true" } }, SOCKET, CTX);

		expect(stdoutOutput).toContain("Ready: listening on 50001");
	});
});

describe("dev-server errors", () => {
	it("exits with usage, server and timeout errors", async () => {
		mockSend.mockResolvedValue({ id: "test-id", ok: false, error: "No dev script configured" });
		const cases: Array<{ sub: string; flags: Record<string, string>; ctx: CliContext | null; exit: string; message: string }> = [
			{ sub: "start", flags: {}, ctx: null, exit: "EXIT_3", message: "Usage: dev3 dev-server start" },
			{ sub: "start", flags: {}, ctx: CTX, exit: "EXIT_1", message: "No dev script configured" },
			{ sub: "explode", flags: {}, ctx: CTX, exit: "EXIT_3", message: "Unknown subcommand: dev-server explode" },
			{ sub: "start", flags: { wait: "true", timeout: "zero" }, ctx: CTX, exit: "EXIT_3", message: "Invalid --timeout value" },
		];
		for (const { sub, flags, ctx, exit, message } of cases) {
			stderrOutput = "";
			if (sub === "start" && flags.timeout) mockSend.mockResolvedValue(okResp(withServer({ devPorts: [] })));

			await expect(handleDevServer(sub, { positional: [], flags }, SOCKET, ctx), message).rejects.toThrow(exit);
			expect(stderrOutput).toContain(message);
		}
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
		}, { retryEmptyResponse: true });
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "devServer.restart", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
			env: { DEV3_QA_SCOPE: "virgin" },
		}, { retryEmptyResponse: true });
	});

	// Without --clear-env, dropping a remembered variable took a stop and a fresh start.
	it("sends no env key without --env (restart reuses the last set), and an empty env for --clear-env", async () => {
		mockSend.mockResolvedValue(okResp(STATUS));

		await handleDevServer("restart", parseArgs([]), SOCKET, CTX);
		expect(mockSend).toHaveBeenLastCalledWith(SOCKET, "devServer.restart", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
		}, { retryEmptyResponse: true });

		await handleDevServer("restart", parseArgs(["--clear-env"]), SOCKET, CTX);
		expect(mockSend).toHaveBeenLastCalledWith(SOCKET, "devServer.restart", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
			env: {},
		}, { retryEmptyResponse: true });
	});

	it("exits 3 for --clear-env with --env, and for --clear-env or --env on stop", async () => {
		const cases: Array<[string, string[], string]> = [
			["restart", ["--clear-env", "--env", "A=1"], ""],
			["stop", ["--clear-env"], "--clear-env"],
			["stop", ["--env", "A=1"], "takes no --env"],
		];
		for (const [sub, argv, message] of cases) {
			stderrOutput = "";

			await expect(handleDevServer(sub, parseArgs(argv), SOCKET, CTX), argv.join(" ")).rejects.toThrow("EXIT_3");
			expect(stderrOutput).toContain(message);
		}
		expect(mockSend).not.toHaveBeenCalled();
	});

	// The one thing the CLI must never be able to do: move the server off the
	// port `--wait` is about to poll.
	it("refuses an assigned-port override, a malformed pair, and a bare --env with exit 21, starting nothing", async () => {
		const cases: Array<[string[], string]> = [
			[["--env", "DEV3_PORT0=1"], "DEV3_PORT0"],
			[["--env", "DEV3_QA_SCOPE"], "expected KEY=VALUE"],
			[["--env"], "--env needs a KEY=VALUE argument"],
		];
		for (const [argv, message] of cases) {
			stderrOutput = "";

			await expect(handleDevServer("start", parseArgs(argv), SOCKET, CTX), argv.join(" ")).rejects.toThrow("EXIT_21");
			expect(stderrOutput).toContain(message);
		}
		expect(mockSend).not.toHaveBeenCalled();
	});

	// Names only: a value can be a token, and this output lands in transcripts.
	it("prints the extra env key names without their values", async () => {
		mockSend.mockResolvedValue(okResp(withServer({ extraEnvKeys: ["DEV3_QA_SCOPE", "SECRET_TOKEN"] })));

		await handleDevServer("status", parseArgs([]), SOCKET, CTX);

		expect(stdoutOutput).toContain("Extra Env:");
		expect(stdoutOutput).toContain("DEV3_QA_SCOPE, SECRET_TOKEN");
	});

	// --wait polls status every 500ms; re-sending a possibly-secret value (or the
	// script args) on each poll is pointless, so they go with the start request only.
	it("does not repeat the env or the script args on the --wait status polls", async () => {
		// Ready on an assigned port right away, so the wait returns on its first poll.
		mockSend.mockResolvedValue(okResp(withServer({
			scriptArgs: ["--x"],
			devPorts: [{ port: 50001, pid: 81298, processName: "bun" }],
		})));

		await handleDevServer("start", parseArgs(["--wait", "--env", "SECRET_TOKEN=abc", "--", "--x"]), SOCKET, CTX);

		expect(mockSend.mock.calls[0][2]).toMatchObject({ env: { SECRET_TOKEN: "abc" }, args: ["--x"] });
		const statusCall = mockSend.mock.calls.find(([, method]) => method === "devServer.status");
		expect(statusCall).toBeDefined();
		expect(statusCall?.[2]).toEqual({ taskId: CTX.taskId, projectId: CTX.projectId });
	});
});

describe("dev-server status of a crashed script", () => {
	it("prints the exit code as the state, and does not count the server as running", async () => {
		mockSend.mockResolvedValue(okResp(withServer({ exitCode: 1, devPorts: [] })));

		await handleDevServer("status", { positional: [], flags: {} }, SOCKET, CTX);

		expect(stdoutOutput).toContain("Dev server has exited (code 1) for task");
		expect(stdoutOutput).toContain("State:");
		expect(stdoutOutput).toContain("exited (code 1)");
		expect(stdoutOutput).not.toMatch(/State:\s+running/);
	});

	it("keeps the running count honest across several servers", async () => {
		const crashed = { ...STATUS.servers[0], name: "api", isDefault: false, exitCode: 2 };
		mockSend.mockResolvedValue(okResp({ ...STATUS, servers: [STATUS.servers[0], crashed] }));

		await handleDevServer("status", { positional: [], flags: {} }, SOCKET, CTX);

		expect(stdoutOutput).toContain("1 of 2 dev servers running");
		expect(stdoutOutput).toContain("exited (code 2)");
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
			}, { retryEmptyResponse: true });
		}
	});

	it("--all asks for every server", async () => {
		mockSend.mockResolvedValue(okResp(MULTI));

		await handleDevServer("stop", { positional: [], flags: { all: "true" } }, SOCKET, CTX);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "devServer.stop", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
			all: true,
		}, { retryEmptyResponse: true });
	});

	it("refuses --all together with a name or with script args, sending nothing", async () => {
		await expect(
			handleDevServer("start", { positional: ["api"], flags: { all: "true" } }, SOCKET, CTX),
		).rejects.toThrow("EXIT_3");
		expect(stderrOutput).toContain("either a server name or --all");

		await expect(
			handleDevServer("start", parseArgs(["--all", "--", "--x"]), SOCKET, CTX),
		).rejects.toThrow("EXIT_3");
		expect(stderrOutput).toContain("name it instead of using --all");
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("prints one block per server, and the count instead of one state", async () => {
		mockSend.mockResolvedValue(okResp(MULTI));

		await handleDevServer("status", { positional: [], flags: {} }, SOCKET, CTX);

		expect(stdoutOutput).toContain("1 of 2 dev servers running");
		expect(stdoutOutput).toContain("dev (default)");
		expect(stdoutOutput).toContain("api");
		expect(stdoutOutput).toContain("Named Ports:");
		expect(stdoutOutput).toContain("api=55930");
	});

	// Its own exit code, so a script can fix the call instead of treating it as
	// a misspelled command.
	it("exits with the dedicated code when the backend cannot guess which server", async () => {
		mockSend.mockResolvedValue({
			id: "test-id",
			ok: false,
			error: "DEV3_DEV_SERVER_NAME_REQUIRED: this project declares several dev servers and none of them is the default — name one: api, web",
		});

		await expect(
			handleDevServer("start", { positional: [], flags: {} }, SOCKET, CTX),
		).rejects.toThrow(`EXIT_${CLI_EXIT_CODE_DEV_SERVER_NAME_REQUIRED}`);
		expect(stderrOutput).toContain("name one: api, web");
		expect(stderrOutput).toContain("--all");
		// The marker itself is machine plumbing, never shown to the reader.
		expect(stderrOutput).not.toContain("DEV3_DEV_SERVER_NAME_REQUIRED");
	});

	// `--wait` is per server: the front end being up says nothing about the API.
	it("waits on the named server's own port", async () => {
		vi.useFakeTimers();
		const apiUp = {
			...MULTI,
			servers: [
				MULTI.servers[0],
				{ ...MULTI.servers[1], running: true, devPorts: [{ port: 55930, pid: 900, processName: "bun" }] },
			],
		};
		mockSend.mockImplementation(async (_socket: string, method: string) =>
			okResp(method === "devServer.start" ? MULTI : apiUp));

		const promise = handleDevServer("start", { positional: ["api"], flags: { wait: "true" } }, SOCKET, CTX);
		await vi.advanceTimersByTimeAsync(1000);
		await promise;

		expect(stdoutOutput).toContain("Waiting for api");
		expect(stdoutOutput).toContain("Ready: listening on 55930");
		vi.useRealTimers();
	});

	it("fails at once naming the watched server whose script crashed, while another one is up", async () => {
		const apiCrashed = {
			...MULTI,
			servers: [MULTI.servers[0], { ...MULTI.servers[1], running: true, exitCode: 3 }],
		};
		mockSend.mockImplementation(async (_socket: string, method: string) =>
			okResp(method === "devServer.start" ? MULTI : apiCrashed));

		await expect(
			handleDevServer("start", { positional: ["api"], flags: { wait: "true" } }, SOCKET, CTX),
		).rejects.toThrow("EXIT_1");

		expect(stderrOutput).toContain('Dev server "api" exited with code 3');
	});
});

// One log per dev server, so `logs` resolves a name exactly like `start` does.
describe("dev-server logs", () => {
	const LOG_ROOT = mkdtempSync(join(tmpdir(), "dev3-cli-devlog-"));
	const LOG_PATH = join(LOG_ROOT, "dev-server.log");
	const API_LOG = join(LOG_ROOT, "dev-server-api.log");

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

	it("refuses a --lines beyond the cap, and reports a task with no worktree as having no log", async () => {
		mockSend.mockResolvedValue(okResp(withServer({ logPath: LOG_PATH })));
		await expect(handleDevServer("logs", parseArgs(["--lines", "99999"]), SOCKET, CTX))
			.rejects.toThrow(/EXIT_/);

		mockSend.mockResolvedValue(okResp(withServer({ logPath: null })));
		await expect(handleDevServer("logs", parseArgs([]), SOCKET, CTX)).rejects.toThrow(/EXIT_/);
		expect(stderrOutput).toContain("no worktree");
	});

	// Each server writes its own file, so naming one reads that one.
	it("reads the named server's own log", async () => {
		writeFileSync(API_LOG, "api output\n", "utf8");
		mockSend.mockResolvedValue(okResp({
			...STATUS,
			servers: [
				{ ...STATUS.servers[0], logPath: LOG_PATH },
				{ ...STATUS.servers[0], name: "api", isDefault: false, logPath: API_LOG },
			],
		}));

		await handleDevServer("logs", parseArgs(["api"]), SOCKET, CTX);

		expect(stdoutOutput).toContain(API_LOG);
		expect(stdoutOutput).toContain("api output");
	});

	it("refuses to guess which server's log, when there is no default", async () => {
		mockSend.mockResolvedValue(okResp({
			...STATUS,
			servers: [
				{ ...STATUS.servers[0], name: "api", isDefault: false, logPath: API_LOG },
				{ ...STATUS.servers[0], name: "web", isDefault: false, logPath: LOG_PATH },
			],
		}));

		await expect(handleDevServer("logs", parseArgs([]), SOCKET, CTX))
			.rejects.toThrow(`EXIT_${CLI_EXIT_CODE_DEV_SERVER_NAME_REQUIRED}`);
		expect(stderrOutput).toContain("api, web");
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
		}, { retryEmptyResponse: true });

		mockSend.mockResolvedValue(okResp(withServer({ name: "api", isDefault: false, scriptArgs: ["--verbose"] })));
		await handleDevServer("start", parseArgs(["api", "--", "--verbose"]), SOCKET, CTX);
		expect(mockSend.mock.calls[1][2]).toEqual({ ...startParams, server: "api", args: ["--verbose"] });
	});

	it("sends no args on restart without -- (last ones reused), and an empty list for a bare `restart --`", async () => {
		mockSend.mockResolvedValue(okResp(withServer({ scriptArgs: [] })));

		await handleDevServer("restart", parseArgs([]), SOCKET, CTX);
		expect(mockSend.mock.calls[0][2]).not.toHaveProperty("args");

		await handleDevServer("restart", parseArgs(["--"]), SOCKET, CTX);
		expect(mockSend.mock.calls[1][2]).toEqual({ ...startParams, args: [] });
	});

	it("refuses args on stop, status and logs", async () => {
		for (const subcommand of ["stop", "status", "logs"]) {
			stderrOutput = "";

			await expect(
				handleDevServer(subcommand, parseArgs(["--", "--x"]), SOCKET, CTX),
				subcommand,
			).rejects.toThrow("EXIT_3");
			expect(stderrOutput, subcommand).toContain("takes no script arguments");
		}
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("prints the args in full with shell quoting", async () => {
		mockSend.mockResolvedValue(okResp(withServer({ scriptArgs: ["--own-db", "a b", "it's"] })));

		await handleDevServer("status", parseArgs([]), SOCKET, CTX);

		expect(stdoutOutput).toContain("Script Args:");
		expect(stdoutOutput).toContain(`--own-db 'a b' 'it'\\''s'`);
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

// The generic parser gives the next bare word to any flag as its value.
describe("dev-server value-less flags", () => {
	it("start --wait api starts api, and restart --clear-env api restarts api with no env", async () => {
		mockSend.mockResolvedValue(okResp(withServer({ name: "api", devPorts: [{ port: 50001, pid: 81298, processName: "bun" }] })));

		await handleDevServer("start", parseArgs(["--wait", "api"]), SOCKET, CTX);
		expect(mockSend.mock.calls[0]?.[2]).toMatchObject({ server: "api" });

		await handleDevServer("restart", parseArgs(["--clear-env", "api"]), SOCKET, CTX);
		expect(mockSend).toHaveBeenLastCalledWith(SOCKET, "devServer.restart", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
			server: "api",
			env: {},
		}, { retryEmptyResponse: true });
	});
});

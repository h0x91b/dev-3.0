import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, win32 as windowsPath } from "node:path";
import { dev3TaskTempPath } from "../temp-paths";

const mocks = vi.hoisted(() => ({
	spawn: vi.fn(),
	whichSync: vi.fn((binary: string) => binary),
	kill: vi.fn(),
	isPidAlive: vi.fn(() => false),
	terminatePidsVerified: vi.fn(async () => [] as number[]),
	logWarn: vi.fn(),
}));
vi.mock("../spawn", () => ({ spawn: mocks.spawn }));
vi.mock("../which", () => ({ whichSync: mocks.whichSync }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: mocks.logWarn, error: vi.fn() }) }));
vi.mock("../process-reaper", () => ({
	isPidAlive: mocks.isPidAlive,
	waitForPidsGone: vi.fn(async () => []),
	terminatePidsVerified: mocks.terminatePidsVerified,
}));

import { prepareOpenCodeLaunch, resetOpenCodeServerStateForTests, startOpenCodePrompt, stopOpenCodeServer, stopOpenCodeServers, writeOpenCodeLaunchScript } from "../opencode-server";

function response(status: number, data: unknown = {}): Response {
	return { ok: status >= 200 && status < 300, status, json: async () => data } as Response;
}

/** A request that never answers, rejecting only when aborted — as real fetch does. */
function stalled(signal: AbortSignal): Promise<Response> {
	return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
}

function outputStream(text: string): ReadableStream<Uint8Array> {
	return new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(text)); controller.close(); } });
}

describe("OpenCode V2 managed server", () => {
	let requests: Array<{ path: string; method: string; body?: Record<string, unknown>; authorization?: string }>;
	let originalServe: unknown;
	let nextPort: number;
	let serveCalls: number;
	let windowsProcess: { createdAt: string; executablePath: string; commandLine: string } | null;
	let windowsServerReachable: boolean;
	let windowsTaskkill: ((force: boolean) => void) | undefined;
	let taskkillExitCode: number;
	let taskkillStderr: string;
	let infoStatus: number;
	let infoRequestError: Error | null;

	beforeEach(() => {
		requests = [];
		nextPort = 49152;
		serveCalls = 0;
		windowsProcess = null;
		windowsServerReachable = true;
		windowsTaskkill = undefined;
		taskkillExitCode = 0;
		taskkillStderr = "";
		infoStatus = 200;
		infoRequestError = null;
		originalServe = (globalThis as any).Bun.serve;
		(globalThis as any).Bun.serve = () => { serveCalls++; return { port: nextPort++, stop: async () => {} }; };
		mocks.kill.mockReset();
		mocks.whichSync.mockReset().mockImplementation((binary: string) => binary);
		mocks.isPidAlive.mockReset().mockReturnValue(false);
		mocks.terminatePidsVerified.mockReset().mockResolvedValue([]);
		mocks.logWarn.mockReset();
		mocks.spawn.mockReset().mockImplementation((argv: string[], options: { env: Record<string, string> }) => {
			const executable = argv[0] ?? "";
			if (/powershell\.exe$/i.test(executable)) {
				return {
					pid: 5678,
					stdout: outputStream(windowsProcess ? JSON.stringify(windowsProcess) : '{"missing":true}'),
					stderr: outputStream(""),
					exited: Promise.resolve(0),
					kill: vi.fn(),
					unref: vi.fn(),
					options,
				};
			}
			if (/taskkill\.exe$/i.test(executable)) {
				const force = argv.includes("/F");
				windowsTaskkill?.(force);
				return {
					pid: 5679,
					stdout: outputStream("taskkill diagnostic"),
					stderr: outputStream(taskkillStderr),
					exited: Promise.resolve(taskkillExitCode),
					kill: vi.fn(),
					unref: vi.fn(),
					options,
				};
			}
			if (vi.mocked(process).platform === "win32") {
				const port = argv[5];
				windowsProcess = {
					createdAt: "2026-11-29T21:00:00.0000000Z",
					executablePath: executable,
					commandLine: `"${executable}" serve --hostname 127.0.0.1 --port ${port}`,
				};
			}
			return {
				pid: 1234,
				exited: new Promise<number>(() => {}),
				kill: mocks.kill,
				unref: vi.fn(),
				options,
			};
		});
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
			const url = new URL(String(input));
			if (url.pathname === "/api/info" && infoRequestError) {
				const error = infoRequestError;
				infoRequestError = null;
				throw error;
			}
			if (process.platform === "win32" && url.pathname === "/api/info" && !windowsServerReachable) {
				throw new Error("connection refused");
			}
			const entry = {
				path: url.pathname,
				method: init.method ?? "GET",
				body: typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined,
				authorization: new Headers(init.headers).get("Authorization") ?? undefined,
			};
			requests.push(entry);
			if (entry.path === "/api/info") return response(infoStatus);
			if (entry.path === "/api/session" && entry.method === "POST") return response(200, { data: { id: "ses_api-created" } });
			if (entry.path === "/api/session/ses_api-created") return response(200, { data: { id: "ses_api-created" } });
			if (entry.path === "/api/session/ses_api-created/prompt") return response(200, { data: {} });
			if (entry.path === "/api/session/ses_saved") return response(200, { data: { id: "ses_saved" } });
			if (entry.path.startsWith("/api/session/ses_panel-")) {
				return response(200, { data: { id: entry.path.slice("/api/session/".length) } });
			}
			if (entry.path === "/api/session/ses_missing") return response(404);
			return response(500);
		}));
	});

	afterEach(() => {
		resetOpenCodeServerStateForTests();
		(globalThis as any).Bun.serve = originalServe;
		vi.unstubAllGlobals();
	});

	it("creates the selected session without running its prompt before the launch gate", async () => {
		const prompt = "First line\nSecond 'line' with $HOME";
		const result = await prepareOpenCodeLaunch({
			taskId: "task-a",
			baseCommand: "env /opt/opencode/bin/opencode",
			cwd: "/worktree",
			env: { PROVIDER_TOKEN: "test-token" },
			spec: {
				agent: "sisyphus",
				model: { providerID: "anthropic", id: "claude-opus-4-6", variant: "high" },
				prompt,
				additionalArgs: [],
			},
		});

		expect(result.sessionId).toBe("ses_api-created");
		expect(result.command).toMatch(/^\/opt\/opencode\/bin\/opencode --server 'http:\/\/127\.0\.0\.1:\d+' --session 'ses_api-created'$/);
		expect(mocks.spawn).toHaveBeenCalledWith(
			["/opt/opencode/bin/opencode", "serve", "--hostname", "127.0.0.1", "--port", expect.any(String)],
			expect.objectContaining({
				detached: true,
				windowsHide: true,
				env: expect.objectContaining({ PROVIDER_TOKEN: "test-token", OPENCODE_PASSWORD: expect.any(String) }),
			}),
		);
		expect(requests.find((request) => request.path === "/api/session" && request.method === "POST")?.body).toEqual({
			location: { directory: "/worktree" },
			agent: "sisyphus",
			model: { providerID: "anthropic", id: "claude-opus-4-6", variant: "high" },
		});
		expect(requests.some((request) => request.path.endsWith("/prompt"))).toBe(false);
		expect(result.passwordEnv).toEqual({ OPENCODE_PASSWORD: expect.any(String), OPENCODE_SERVER_PASSWORD: result.passwordEnv.OPENCODE_PASSWORD });
		await startOpenCodePrompt("task-a", result.sessionId, prompt);
		const promptRequests = requests.filter((request) => request.path === "/api/session/ses_api-created/prompt");
		expect(promptRequests).toHaveLength(1);
		expect(promptRequests[0]?.body).toMatchObject({ text: prompt, id: expect.stringMatching(/^msg_/) });
		expect(promptRequests[0]?.authorization).toMatch(/^Basic /);
		await startOpenCodePrompt("task-a", result.sessionId, prompt);
		expect(requests.filter((request) => request.path.endsWith("/prompt"))).toHaveLength(1);
	});

	it("launches the native executable from an npm cmd shim on Windows", async () => {
		const root = mkdtempSync(join(tmpdir(), "opencode-npm-shim-"));
		const shim = join(root, "opencode.cmd");
		writeFileSync(shim, [
			"@ECHO off",
			"GOTO start",
			":find_dp0",
			"SET dp0=%~dp0",
			"EXIT /b",
			":start",
			"SETLOCAL",
			"CALL :find_dp0",
			'"%dp0%\\node_modules\\@opencode\\cli\\bin\\opencode.exe"   %*',
		].join("\r\n"));
		mocks.whichSync.mockReturnValue(shim);
		const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
		try {
			await prepareOpenCodeLaunch({
				taskId: "task-npm-shim",
				baseCommand: "opencode",
				cwd: "C:\\worktree",
				env: {},
				spec: { sessionId: "ses_saved", additionalArgs: [] },
			});
			const executable = windowsPath.resolve(windowsPath.dirname(shim), "node_modules\\@opencode\\cli\\bin\\opencode.exe");
			expect(mocks.spawn).toHaveBeenCalledWith(
				[executable, "serve", "--hostname", "127.0.0.1", "--port", expect.any(String)],
				expect.objectContaining({ detached: true, windowsHide: true }),
			);
		} finally {
			platform.mockRestore();
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("shares one atomic prompt submission between concurrent callers", async () => {
		const prepared = await prepareOpenCodeLaunch({
			taskId: "task-prompt-race",
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { prompt: "one brief", additionalArgs: [] },
		});

		const first = startOpenCodePrompt("task-prompt-race", prepared.sessionId, "one brief");
		const second = startOpenCodePrompt("task-prompt-race", prepared.sessionId, "one brief");
		expect(second).toBe(first);
		await Promise.all([first, second]);
		expect(requests.filter((request) => request.path.endsWith("/prompt"))).toHaveLength(1);
	});

	it("opens only the stored session on resume and refuses a missing one", async () => {
		const resume = await prepareOpenCodeLaunch({
			taskId: "task-b",
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { sessionId: "ses_saved", additionalArgs: [] },
		});
		expect(resume.command).toMatch(/--session 'ses_saved'$/);
		expect(requests.some((request) => request.method === "POST" && request.path === "/api/session")).toBe(false);
		expect(requests.some((request) => request.path.endsWith("/prompt"))).toBe(false);

		await expect(prepareOpenCodeLaunch({
			taskId: "task-c",
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { sessionId: "ses_missing", additionalArgs: [] },
		})).rejects.toThrow("no other session was selected");
		expect(mocks.terminatePidsVerified).toHaveBeenCalledTimes(1);
	});

	it("bounds an HTTP request even when the fetch implementation does not settle", async () => {
		const prepared = await prepareOpenCodeLaunch({
			taskId: "task-http-deadline",
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { sessionId: "ses_api-created", additionalArgs: [] },
		});
		let requestSignal: AbortSignal | undefined;
		vi.mocked(fetch).mockImplementation((input, init) => {
			if (new URL(String(input)).pathname.endsWith("/prompt")) {
				requestSignal = init?.signal as AbortSignal;
				return stalled(requestSignal);
			}
			return Promise.resolve(response(200, { data: {} }));
		});
		vi.useFakeTimers();
		try {
			const prompt = startOpenCodePrompt("task-http-deadline", prepared.sessionId, "bounded prompt");
			const rejected = expect(prompt).rejects.toThrow("exceeded its deadline");
			await vi.advanceTimersByTimeAsync(15_000);
			await rejected;
			expect(requestSignal?.aborted).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it("aborts and bounds a stalled startup readiness probe", async () => {
		let probeSignal: AbortSignal | undefined;
		vi.mocked(fetch).mockImplementation((input, init) => {
			if (new URL(String(input)).pathname === "/api/info") {
				probeSignal = init?.signal as AbortSignal;
				return stalled(probeSignal);
			}
			return Promise.resolve(response(200, { data: { id: "ses_api-created" } }));
		});
		vi.useFakeTimers();
		try {
			const launch = prepareOpenCodeLaunch({
				taskId: "task-startup-deadline",
				baseCommand: "opencode",
				cwd: "/worktree",
				env: {},
				spec: { sessionId: "ses_api-created", additionalArgs: [] },
			});
			const rejected = expect(launch).rejects.toThrow("did not become ready within 12 seconds");
			await vi.advanceTimersByTimeAsync(13_000);
			await rejected;
			expect(probeSignal?.aborted).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it("retains server ownership until verified termination succeeds", async () => {
		const prepared = await prepareOpenCodeLaunch({
			taskId: "task-stop-unverified",
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { sessionId: "ses_api-created", additionalArgs: [] },
		});
		mocks.terminatePidsVerified.mockResolvedValueOnce([-1234]).mockResolvedValueOnce([]);

		await expect(stopOpenCodeServer("task-stop-unverified", prepared.sessionId)).rejects.toThrow("ownership is retained");
		await expect(startOpenCodePrompt("task-stop-unverified", prepared.sessionId, "must not run on a stopping server"))
			.rejects.toThrow("owner is stopping");
		await expect(stopOpenCodeServer("task-stop-unverified", prepared.sessionId)).resolves.toBeUndefined();
		expect(requests.some((request) => request.path.endsWith("/prompt"))).toBe(false);
		expect(mocks.terminatePidsVerified).toHaveBeenNthCalledWith(1, [-1234], expect.any(Object));
		expect(mocks.terminatePidsVerified).toHaveBeenNthCalledWith(2, [-1234], expect.any(Object));
	});

	it("keeps a task launch gate closed while task-wide termination is unverified", async () => {
		await prepareOpenCodeLaunch({
			taskId: "task-stop-all-unverified",
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { sessionId: "ses_api-created", additionalArgs: [] },
		});
		mocks.terminatePidsVerified.mockResolvedValueOnce([-1234]).mockResolvedValueOnce([]);

		await expect(stopOpenCodeServers("task-stop-all-unverified")).rejects.toThrow("ownership is retained");
		await expect(prepareOpenCodeLaunch({
			taskId: "task-stop-all-unverified",
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { sessionId: "ses_api-created", additionalArgs: [] },
		})).rejects.toThrow("owner is stopping");
		await expect(stopOpenCodeServers("task-stop-all-unverified")).resolves.toBeUndefined();
	});

	it("treats a dead Windows PID as already terminated without taskkill", async () => {
		const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
		try {
			mocks.whichSync.mockReturnValue("C:\\OpenCode\\opencode.exe");
			const prepared = await prepareOpenCodeLaunch({
				taskId: "task-windows-already-dead",
				baseCommand: "opencode",
				cwd: "C:\\worktree",
				env: {},
				spec: { sessionId: "ses_saved", additionalArgs: [] },
			});
			windowsProcess = null;
			windowsServerReachable = false;

			await expect(stopOpenCodeServer("task-windows-already-dead", prepared.sessionId)).resolves.toBeUndefined();
			expect(mocks.spawn.mock.calls.some(([argv]) => /taskkill\.exe$/i.test(argv[0] ?? ""))).toBe(false);
		} finally {
			platform.mockRestore();
		}
	});

	it("verifies Windows pane-server exit even when taskkill reports an error", async () => {
		const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
		try {
			mocks.whichSync.mockReturnValue("C:\\OpenCode\\opencode.exe");
			const prepared = await prepareOpenCodeLaunch({
				taskId: "task-windows-pane-close",
				baseCommand: "opencode",
				cwd: "C:\\worktree",
				env: {},
				spec: { sessionId: "ses_saved", additionalArgs: [] },
			});
			taskkillExitCode = 128;
			taskkillStderr = "password=must-not-be-logged";
			windowsTaskkill = () => {
				windowsProcess = null;
				windowsServerReachable = false;
			};

			await expect(stopOpenCodeServer("task-windows-pane-close", prepared.sessionId)).resolves.toBeUndefined();
			expect(mocks.logWarn).toHaveBeenCalledWith("Windows OpenCode taskkill returned a nonzero exit code", expect.objectContaining({
				exitCode: 128,
				stderr: "password=[redacted]",
			}));
			expect(JSON.stringify(mocks.logWarn.mock.calls)).not.toContain("must-not-be-logged");
			expect(mocks.spawn.mock.calls.some(([argv]) => /taskkill\.exe$/i.test(argv[0] ?? ""))).toBe(true);
		} finally {
			platform.mockRestore();
		}
	});

	it("waits for verified Windows server exit before task cancellation cleanup returns", async () => {
		const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
		try {
			mocks.whichSync.mockReturnValue("C:\\OpenCode\\opencode.exe");
			await prepareOpenCodeLaunch({
				taskId: "task-windows-cancel",
				baseCommand: "opencode",
				cwd: "C:\\worktree",
				env: {},
				spec: { sessionId: "ses_saved", additionalArgs: [] },
			});
			windowsTaskkill = () => {
				windowsProcess = null;
				windowsServerReachable = false;
			};

			await expect(stopOpenCodeServers("task-windows-cancel")).resolves.toBeUndefined();
			expect(mocks.spawn.mock.calls.filter(([argv]) => /taskkill\.exe$/i.test(argv[0] ?? ""))).toHaveLength(1);
		} finally {
			platform.mockRestore();
		}
	});

	it("does not kill a reused Windows PID and leaves a failed stop retryable", async () => {
		const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
		try {
			mocks.whichSync.mockReturnValue("C:\\OpenCode\\opencode.exe");
			const prepared = await prepareOpenCodeLaunch({
				taskId: "task-windows-retry",
				baseCommand: "opencode",
				cwd: "C:\\worktree",
				env: {},
				spec: { sessionId: "ses_saved", additionalArgs: [] },
			});
			const ownedIdentity = windowsProcess!;
			windowsProcess = { ...ownedIdentity, createdAt: "2026-11-29T22:00:00.0000000Z" };
			await expect(stopOpenCodeServer("task-windows-retry", prepared.sessionId)).rejects.toThrow("still responding");
			expect(mocks.spawn.mock.calls.some(([argv]) => /taskkill\.exe$/i.test(argv[0] ?? ""))).toBe(false);

			windowsProcess = ownedIdentity;
			windowsTaskkill = (force) => {
				if (force) {
					windowsProcess = null;
					windowsServerReachable = false;
				}
			};
			await expect(prepareOpenCodeLaunch({
				taskId: "task-windows-retry",
				baseCommand: "opencode",
				cwd: "C:\\worktree",
				env: {},
				spec: { sessionId: prepared.sessionId, additionalArgs: [] },
			})).resolves.toMatchObject({ sessionId: prepared.sessionId });
			await expect(stopOpenCodeServers("task-windows-retry")).resolves.toBeUndefined();
		} finally {
			platform.mockRestore();
		}
	});

	it("treats a persisted Windows PID reused by another process as gone when its endpoint is closed", async () => {
		const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
		try {
			mocks.whichSync.mockReturnValue("C:\\OpenCode\\opencode.exe");
			const prepared = await prepareOpenCodeLaunch({
				taskId: "task-windows-pid-reuse",
				baseCommand: "opencode",
				cwd: "C:\\worktree",
				env: {},
				spec: { sessionId: "ses_saved", additionalArgs: [] },
			});
			resetOpenCodeServerStateForTests(true);
			mocks.isPidAlive.mockReturnValue(true);
			windowsProcess = { ...windowsProcess!, createdAt: "2026-11-29T22:00:00.0000000Z" };
			windowsServerReachable = false;

			await expect(stopOpenCodeServer("task-windows-pid-reuse", prepared.sessionId)).resolves.toBeUndefined();
			expect(mocks.spawn.mock.calls.some(([argv]) => /taskkill\.exe$/i.test(argv[0] ?? ""))).toBe(false);
		} finally {
			platform.mockRestore();
		}
	});

	it("allows a Windows owner to resume and retry after taskkill cannot stop it", async () => {
		const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
		try {
			mocks.whichSync.mockReturnValue("C:\\OpenCode\\opencode.exe");
			const prepared = await prepareOpenCodeLaunch({
				taskId: "task-windows-stop-retry",
				baseCommand: "opencode",
				cwd: "C:\\worktree",
				env: {},
				spec: { sessionId: "ses_saved", additionalArgs: [] },
			});
			taskkillExitCode = 128;

			await expect(stopOpenCodeServer("task-windows-stop-retry", prepared.sessionId)).rejects.toThrow("survived forced termination");
			await expect(prepareOpenCodeLaunch({
				taskId: "task-windows-stop-retry",
				baseCommand: "opencode",
				cwd: "C:\\worktree",
				env: {},
				spec: { sessionId: prepared.sessionId, additionalArgs: [] },
			})).resolves.toMatchObject({ sessionId: prepared.sessionId });

			windowsTaskkill = (force) => {
				if (force) {
					windowsProcess = null;
					windowsServerReachable = false;
				}
			};
			await expect(stopOpenCodeServers("task-windows-stop-retry")).resolves.toBeUndefined();
		} finally {
			platform.mockRestore();
		}
	});

	it("validates the executable and reserved arguments before starting a server", async () => {
		for (const additionalArg of ["--standalone=true", "--dir=/other", "--continue=true"]) {
			await expect(prepareOpenCodeLaunch({
				taskId: `task-invalid-${additionalArg}`,
				baseCommand: "opencode",
				cwd: "/worktree",
				env: {},
				spec: { prompt: "must not be submitted", additionalArgs: [additionalArg] },
			})).rejects.toThrow("cannot override the managed server");
		}
		await expect(prepareOpenCodeLaunch({
			taskId: "task-invalid-binary",
			baseCommand: "opencode --bad",
			cwd: "/worktree",
			env: {},
			spec: { prompt: "must not be submitted", additionalArgs: [] },
		})).rejects.toThrow("without command-line arguments");
		expect(serveCalls).toBe(0);
		expect(mocks.spawn).not.toHaveBeenCalled();
		expect(requests.some((request) => request.path === "/api/session" && request.method === "POST")).toBe(false);
	});

	it("reuses a fresh session's managed server when that session is resumed", async () => {
		const fresh = await prepareOpenCodeLaunch({
			taskId: "task-fresh-resume",
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { prompt: "first turn", additionalArgs: [] },
		});
		const resumed = await prepareOpenCodeLaunch({
			taskId: "task-fresh-resume",
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { sessionId: fresh.sessionId, additionalArgs: [] },
		});
		expect(resumed.passwordEnv).toEqual(fresh.passwordEnv);
		expect(mocks.spawn).toHaveBeenCalledTimes(1);
	});

	it("re-adopts a detached server and its credential after the app restarts", async () => {
		const fresh = await prepareOpenCodeLaunch({
			taskId: "task-re-adopt",
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { prompt: "first turn", additionalArgs: [] },
		});
		const serverUrl = fresh.command.match(/--server '([^']+)'/)![1]!;
		const originalPassword = fresh.passwordEnv.OPENCODE_PASSWORD;
		resetOpenCodeServerStateForTests(true);
		mocks.isPidAlive.mockReturnValue(true);

		const resumed = await prepareOpenCodeLaunch({
			taskId: "task-re-adopt",
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { sessionId: fresh.sessionId, additionalArgs: [] },
		});

		expect(resumed.command).toContain(serverUrl);
		expect(mocks.spawn).toHaveBeenCalledTimes(1);
		expect(requests[requests.length - 1]?.authorization).toBe(`Basic ${Buffer.from(`opencode:${originalPassword}`).toString("base64")}`);
	});

	it("restarts a POSIX server whose saved endpoint is unreachable and resumes its session", async () => {
		const taskId = "task-unreachable-server-resume";
		const fresh = await prepareOpenCodeLaunch({
			taskId,
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { prompt: "first turn", additionalArgs: [] },
		});
		resetOpenCodeServerStateForTests(true);
		mocks.isPidAlive.mockReturnValue(true);
		infoRequestError = new TypeError("fetch failed");
		const platform = vi.spyOn(process, "platform", "get").mockReturnValue("linux");
		try {
			const resumed = await prepareOpenCodeLaunch({
				taskId,
				baseCommand: "opencode",
				cwd: "/worktree",
				env: {},
				spec: { sessionId: fresh.sessionId, additionalArgs: [] },
			});
			expect(resumed.sessionId).toBe(fresh.sessionId);
			expect(mocks.spawn).toHaveBeenCalledTimes(2);
		} finally {
			platform.mockRestore();
		}
	});

	it("lets POSIX task cleanup discard an unreachable saved server", async () => {
		const taskId = "task-unreachable-server-cleanup";
		const fresh = await prepareOpenCodeLaunch({
			taskId,
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { prompt: "first turn", additionalArgs: [] },
		});
		const recordPath = dev3TaskTempPath(taskId, `opencode-${createHash("sha256").update(fresh.sessionId).digest("hex")}.json`);
		resetOpenCodeServerStateForTests(true);
		mocks.isPidAlive.mockReturnValue(true);
		infoRequestError = new TypeError("fetch failed");
		const platform = vi.spyOn(process, "platform", "get").mockReturnValue("linux");
		try {
			await expect(stopOpenCodeServers(taskId)).resolves.toBeUndefined();
			expect(existsSync(recordPath)).toBe(false);
			expect(mocks.terminatePidsVerified).not.toHaveBeenCalled();
		} finally {
			platform.mockRestore();
		}
	});

	it.each([401, 403])("retains POSIX ownership when the saved endpoint rejects credentials with %i", async (status) => {
		const taskId = `task-auth-rejected-${status}`;
		const fresh = await prepareOpenCodeLaunch({
			taskId,
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { prompt: "first turn", additionalArgs: [] },
		});
		const recordPath = dev3TaskTempPath(taskId, `opencode-${createHash("sha256").update(fresh.sessionId).digest("hex")}.json`);
		resetOpenCodeServerStateForTests(true);
		mocks.isPidAlive.mockReturnValue(true);
		infoStatus = status;
		const platform = vi.spyOn(process, "platform", "get").mockReturnValue("linux");
		try {
			await expect(stopOpenCodeServers(taskId)).rejects.toThrow(`credentials (${status})`);
			expect(existsSync(recordPath)).toBe(true);
			expect(mocks.terminatePidsVerified).not.toHaveBeenCalled();
		} finally {
			platform.mockRestore();
		}
	});

	it("still stops the servers it reclaimed when one saved record cannot be verified", async () => {
		const taskId = "task-partial-adoption";
		const recordOf = (sessionId: string) =>
			dev3TaskTempPath(taskId, `opencode-${createHash("sha256").update(sessionId).digest("hex")}.json`);
		const launch = (sessionId: string) => prepareOpenCodeLaunch({
			taskId, baseCommand: "opencode", cwd: "/worktree", env: {}, spec: { sessionId, additionalArgs: [] },
		});
		await launch("ses_panel-a");
		await launch("ses_panel-b");
		resetOpenCodeServerStateForTests(true);
		mocks.isPidAlive.mockReturnValue(true);
		// Only A is back in memory; B stays on disk and will fail its credential check below.
		await launch("ses_panel-a");
		infoStatus = 401;
		const platform = vi.spyOn(process, "platform", "get").mockReturnValue("linux");
		try {
			await expect(stopOpenCodeServers(taskId)).rejects.toThrow("credentials (401)");
			expect(mocks.terminatePidsVerified).toHaveBeenCalled();
			expect(existsSync(recordOf("ses_panel-a"))).toBe(false);
			expect(existsSync(recordOf("ses_panel-b"))).toBe(true);
		} finally {
			platform.mockRestore();
			rmSync(recordOf("ses_panel-b"), { force: true });
		}
	});

	it("discards POSIX ownership when a non-auth response cannot identify the saved server", async () => {
		const taskId = "task-unexpected-server-response";
		const fresh = await prepareOpenCodeLaunch({
			taskId,
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { prompt: "first turn", additionalArgs: [] },
		});
		const recordPath = dev3TaskTempPath(taskId, `opencode-${createHash("sha256").update(fresh.sessionId).digest("hex")}.json`);
		resetOpenCodeServerStateForTests(true);
		mocks.isPidAlive.mockReturnValue(true);
		infoStatus = 503;
		const platform = vi.spyOn(process, "platform", "get").mockReturnValue("linux");
		try {
			await expect(stopOpenCodeServers(taskId)).resolves.toBeUndefined();
			expect(existsSync(recordPath)).toBe(false);
			expect(mocks.terminatePidsVerified).not.toHaveBeenCalled();
		} finally {
			platform.mockRestore();
		}
	});

	it("accepts Windows owner records whose POSIX mode bits appear permissive", async () => {
		const taskId = "task-windows-owner-record";
		const fresh = await prepareOpenCodeLaunch({
			taskId,
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { prompt: "first turn", additionalArgs: [] },
		});
		const recordPath = dev3TaskTempPath(taskId, `opencode-${createHash("sha256").update(fresh.sessionId).digest("hex")}.json`);
		const port = new URL(fresh.command.match(/--server '([^']+)'/)![1]!).port;
		chmodSync(recordPath, 0o666);
		resetOpenCodeServerStateForTests(true);
		mocks.isPidAlive.mockReturnValue(true);
		windowsProcess = {
			createdAt: "2026-11-29T21:00:00.0000000Z",
			executablePath: "C:\\OpenCode\\opencode.exe",
			commandLine: `"C:\\OpenCode\\opencode.exe" serve --hostname 127.0.0.1 --port ${port}`,
		};
		const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
		try {
			mocks.whichSync.mockReturnValue("C:\\OpenCode\\opencode.exe");
			const resumed = await prepareOpenCodeLaunch({
				taskId,
				baseCommand: "opencode",
				cwd: "/worktree",
				env: {},
				spec: { sessionId: fresh.sessionId, additionalArgs: [] },
			});
			expect(resumed.sessionId).toBe(fresh.sessionId);
			expect(mocks.spawn.mock.calls.filter(([argv]) => argv[1] === "serve")).toHaveLength(1);
		} finally {
			platform.mockRestore();
		}
	});

	it("restarts a dead managed server and resumes its exact saved session", async () => {
		const taskId = "task-dead-server-resume";
		const fresh = await prepareOpenCodeLaunch({
			taskId,
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { prompt: "first turn", additionalArgs: [] },
		});
		resetOpenCodeServerStateForTests(true);
		mocks.isPidAlive.mockReturnValue(false);

		const resumed = await prepareOpenCodeLaunch({
			taskId,
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { sessionId: fresh.sessionId, additionalArgs: [] },
		});

		expect(resumed.sessionId).toBe(fresh.sessionId);
		expect(mocks.spawn).toHaveBeenCalledTimes(2);
		expect(requests.filter((request) => request.method === "POST" && request.path === "/api/session")).toHaveLength(1);
		expect(requests.some((request) => request.method === "GET" && request.path === `/api/session/${fresh.sessionId}`)).toBe(true);
	});

	it("cancels startup during port reservation and waits before task cleanup returns", async () => {
		let releaseReservation!: () => void;
		(globalThis as any).Bun.serve = () => ({
			port: 49152,
			stop: () => new Promise<void>((resolve) => { releaseReservation = resolve; }),
		});
		const launch = prepareOpenCodeLaunch({
			taskId: "task-cancel-reserve",
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { prompt: "not started", additionalArgs: [] },
		});
		let cleanupFinished = false;
		const cleanup = stopOpenCodeServers("task-cancel-reserve").then(() => { cleanupFinished = true; });
		expect(cleanupFinished).toBe(false);
		releaseReservation();
		await expect(launch).rejects.toThrow("cancelled");
		await cleanup;
		expect(mocks.spawn).not.toHaveBeenCalled();
	});

	it("stops only the server for a closed pane while sibling pane servers continue", async () => {
		const firstPane = await prepareOpenCodeLaunch({
			taskId: "task-shared",
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { sessionId: "ses_panel-first", additionalArgs: [] },
		});
		const secondPane = await prepareOpenCodeLaunch({
			taskId: "task-shared",
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { sessionId: "ses_panel-second", additionalArgs: [] },
		});

		await stopOpenCodeServer("task-shared", firstPane.sessionId);

		expect(mocks.terminatePidsVerified).toHaveBeenCalledTimes(1);
		await expect(prepareOpenCodeLaunch({
			taskId: "task-shared",
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { sessionId: "ses_panel-second", additionalArgs: [] },
		})).resolves.toMatchObject({ sessionId: secondPane.sessionId });
		expect(mocks.spawn).toHaveBeenCalledTimes(2);
		expect(mocks.terminatePidsVerified).toHaveBeenCalledTimes(1);

		await stopOpenCodeServer("task-shared", secondPane.sessionId);
		expect(mocks.terminatePidsVerified).toHaveBeenCalledTimes(2);
	});

	it("writes credential scripts privately and removes them with their server owner", async () => {
		const root = mkdtempSync(join(tmpdir(), "opencode-script-owner-"));
		const path = join(root, "launch.sh");
		const prepared = await prepareOpenCodeLaunch({
			taskId: "task-private-script",
			baseCommand: "opencode",
			cwd: "/worktree",
			env: {},
			spec: { sessionId: "ses_saved", additionalArgs: [] },
		});
		try {
			const password = prepared.passwordEnv.OPENCODE_SERVER_PASSWORD;
			await writeOpenCodeLaunchScript("task-private-script", prepared.sessionId, path, `export OPENCODE_SERVER_PASSWORD=${password}\n`);
			expect(statSync(path).mode & 0o777).toBe(0o600);
			expect(readFileSync(path, "utf8")).toContain(password);
			await stopOpenCodeServer("task-private-script", prepared.sessionId);
			expect(existsSync(path)).toBe(false);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

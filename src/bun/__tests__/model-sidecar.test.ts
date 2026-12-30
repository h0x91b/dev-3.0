import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { ModelCatalog } from "../../shared/model-catalog";

const h = vi.hoisted(() => ({
	spawnMock: vi.fn(),
	getDescendantPids: vi.fn<(pid: number) => Promise<number[]>>(),
	findPortHolders: vi.fn(),
	freePorts: null as Set<number> | null,
	fs: {
		existsSync: vi.fn((p: string) => p === "/opt/dev3/bifrost-http"),
		mkdirSync: vi.fn(),
		readFileSync: vi.fn((_p: string): string => {
			throw new Error("ENOENT");
		}),
		writeFileSync: vi.fn(),
		chmodSync: vi.fn(),
		appendFileSync: vi.fn(),
		realpathSync: vi.fn((_path?: string) => "/apps/dev3.app/Contents/MacOS/bun"),
	},
	catalog: vi.fn<() => ModelCatalog>(),
	keys: vi.fn<() => Record<string, string>>(),
}));

vi.mock("../spawn", () => ({ spawn: h.spawnMock }));
vi.mock("node:net", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:net")>();
	return {
		...actual,
		createServer: (...args: Parameters<typeof actual.createServer>) => {
			if (!h.freePorts) return actual.createServer(...args);
			let error!: () => void;
			let port = 0;
			const server = {
				unref() {},
				once(_event: string, callback: () => void) { error = callback; },
				listen(options: { port: number }, callback: () => void) {
					port = options.port || 47312;
					queueMicrotask(() => options.port === 0 || h.freePorts?.has(port) ? callback() : error());
				},
				address: () => ({ port }),
				close(callback?: () => void) { callback?.(); },
			};
			return server;
		},
	};
});
vi.mock("../port-scanner", () => ({
	getDescendantPids: h.getDescendantPids,
	findPortHolders: h.findPortHolders,
}));
vi.mock("node:fs", () => h.fs);
vi.mock("../paths", () => ({ DEV3_HOME: "/tmp/dev3-model-catalog-test" }));
vi.mock("../model-catalog-store", () => ({
	loadModelCatalog: h.catalog,
	loadProviderKeys: h.keys,
	loadOrCreateEncryptionKey: () => "0".repeat(64),
}));

const CATALOG: ModelCatalog = {
	providers: [
		{ id: "p-or", kind: "openrouter", label: "OpenRouter" },
		{ id: "p-custom", kind: "custom", label: "My Box", baseUrl: "https://llm.example.com/v1" },
		{ id: "p-oai", kind: "openai", label: "OpenAI" },
	],
	models: [
		{ id: "m-fast", providerId: "p-or", name: "fast", modelId: "deepseek/flash" },
		{ id: "m-local", providerId: "p-custom", name: "local", modelId: "qwen3" },
	],
};

/** A spawned process that stays alive and prints `banner`. */
function liveProcess(pid = 5150, banner = "bifrost up") {
	return {
		pid,
		exited: new Promise<number>(() => {}),
		stdout: streamOf(banner),
		stderr: streamOf(""),
		kill: vi.fn(),
	};
}

/** A spawned process that dies immediately with the given output. */
function deadProcess(output: string) {
	return {
		pid: 5151,
		exited: Promise.resolve(1),
		stdout: streamOf(output),
		stderr: streamOf(""),
		kill: vi.fn(),
	};
}

function streamOf(text: string): ReadableStream<Uint8Array> {
	return new ReadableStream({
		start(controller) {
			if (text) controller.enqueue(new TextEncoder().encode(text));
			controller.close();
		},
	});
}

/** Answer /health and /v1/models. `healthy` decides per call, so a test can
 *  make the port refuse connections until the attempt that should succeed. */
function stubHttp(models: string[] = [], healthy: () => boolean = () => true) {
	vi.stubGlobal("fetch", vi.fn(async (url: string) => {
		if (String(url).endsWith("/health")) {
			if (!healthy()) throw new Error("connection refused");
			return { ok: true, status: 200 } as Response;
		}
		return {
			ok: true,
			status: 200,
			json: async () => ({ data: models.map((id) => ({ id })) }),
		} as unknown as Response;
	}));
}

let loaded: typeof import("../model-sidecar") | null = null;

async function freshModule() {
	loaded?.cancelScheduledRestart();
	vi.resetModules();
	loaded = await import("../model-sidecar");
	return loaded;
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.unstubAllGlobals();
	process.env.DEV3_BIFROST_BINARY = "/opt/dev3/bifrost-http";
	h.getDescendantPids.mockResolvedValue([]);
	h.findPortHolders.mockResolvedValue([]);
	h.freePorts = null;
	h.fs.realpathSync.mockImplementation((path?: string) =>
		path?.includes("model-catalog-runtime") ? path : "/apps/dev3.app/Contents/MacOS/bun");
	h.catalog.mockReturnValue(CATALOG);
	h.keys.mockReturnValue({ "p-or": "sk-or-live", "p-custom": "sk-custom" });
	h.fs.existsSync.mockImplementation((p: string) => p === "/opt/dev3/bifrost-http");
	h.fs.readFileSync.mockImplementation(() => {
		throw new Error("ENOENT");
	});
	h.spawnMock.mockImplementation(() => liveProcess());
	stubHttp();
});

afterEach(() => {
	// A failed start queues a restart; it must not fire into the next test's mocks.
	loaded?.cancelScheduledRestart();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function remember(endpoint: unknown) {
	h.fs.readFileSync.mockImplementation((target: string) => {
		if (String(target).endsWith("endpoint.json")) return JSON.stringify(endpoint);
		throw new Error("ENOENT");
	});
}

describe("starting", () => {
	it("finds the app's proxy from the CLI copy the desktop app keeps outside its bundle", async () => {
		delete process.env.DEV3_BIFROST_BINARY;
		vi.stubEnv("DEV3_VIEWS_DIR", "/apps/dev3.app/Contents/Resources/app/views");
		h.fs.realpathSync.mockReturnValue("/home/me/.dev3.0/bin/dev3");
		const proxy = resolve(`/apps/dev3.app/Contents/Resources/app/bifrost/bifrost-http${process.platform === "win32" ? ".exe" : ""}`);
		h.fs.existsSync.mockImplementation((path: string) => path === proxy);
		const { resolveSidecarBinary } = await freshModule();
		expect(resolveSidecarBinary()).toBe(proxy);
		vi.unstubAllEnvs();
	});

	it("comes up on a loopback port and serves concurrent launches from one process instead of racing two", async () => {
		const { ensureModelSidecar, getModelSidecarStatus } = await freshModule();
		const [runtime, other] = await Promise.all([ensureModelSidecar(), ensureModelSidecar()]);
		expect(runtime.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
		expect(runtime.sessionKey).toMatch(/^sk-bf-/);
		expect(other.baseUrl).toBe(runtime.baseUrl);
		expect(h.spawnMock).toHaveBeenCalledTimes(1);
		expect(getModelSidecarStatus().running).toBe(true);
	});

	it("writes the config with the key only as a reference and never puts a credential on the command line", async () => {
		const { ensureModelSidecar } = await freshModule();
		await ensureModelSidecar();
		const [, written] = h.fs.writeFileSync.mock.calls[0];
		expect(String(written)).toContain("env.DEV3_LLM_KEY_OPENROUTER");
		expect(String(written)).not.toContain("sk-or-live");
		expect(h.spawnMock.mock.calls[0][0].join(" ")).not.toContain("sk-");
	});

	it("never publishes a proxy that died right after passing its health check", async () => {
		// It answers /health, then exits before it is handed out — a bad provider
		// config it only notices on the first real request looks exactly like this.
		h.spawnMock.mockImplementation(() => {
			let release: (code: number) => void = () => undefined;
			const exited = new Promise<number>((resolve) => (release = resolve));
			vi.stubGlobal("fetch", vi.fn(async (url: string) => {
				if (!String(url).endsWith("/health")) throw new Error("unexpected call");
				release(1);
				// Let the exit handler run before the health check returns.
				await Promise.resolve();
				await Promise.resolve();
				await Promise.resolve();
				return { ok: true, status: 200 } as Response;
			}));
			return { pid: 5152, exited, stdout: streamOf("upstream refused the key"), stderr: streamOf(""), kill: vi.fn() };
		});
		const { ensureModelSidecar, getModelSidecarStatus } = await freshModule();
		await expect(ensureModelSidecar()).rejects.toThrow(/exited right after starting/);
		const status = getModelSidecarStatus();
		expect(status.running).toBe(false);
		expect(status.lastError).toMatch(/exited right after starting/);
	});
});

describe("surviving a restart", () => {
	/** What the last start wrote to endpoint.json, or null. */
	function rememberedEndpoint(): { port: number; sessionKey: string; pid: number; ownerPid: number } | null {
		const call = h.fs.writeFileSync.mock.calls.find(([target]) => String(target).endsWith("endpoint.json"));
		return call ? JSON.parse(String(call[1])) : null;
	}

	it("remembers the port and the session key it launched on, and comes back with the same key", async () => {
		const { ensureModelSidecar } = await freshModule();
		const runtime = await ensureModelSidecar();
		const saved = rememberedEndpoint();
		expect(saved).toBeTruthy();
		expect(runtime.baseUrl).toBe(`http://127.0.0.1:${saved?.port}`);
		expect(saved?.sessionKey).toBe(runtime.sessionKey);
		expect(saved?.pid).toBe(5150);
		expect(saved?.ownerPid).toBe(process.pid);

		// A running agent has the base URL and token baked into its launch env, so a
		// proxy that comes back elsewhere strands every session it was serving.
		remember({ port: 47311, sessionKey: "sk-bf-rememberedkey" });
		expect((await (await freshModule()).ensureModelSidecar()).sessionKey).toBe("sk-bf-rememberedkey");
	});
});

describe("reclaiming leaked proxies", () => {
	const PROXY = 7001;
	const OWNER = 7002;
	const DEFAULT_PORT = 32123;
	const REMEMBERED_PORT = 47311;
	const RUNTIME = "/tmp/dev3-model-catalog-test/model-catalog-runtime";
	let alive: Set<number>;
	let table: string;
	let files: string;
	let holders: Map<number, number>;
	let kill: MockInstance<typeof process.kill>;

	beforeEach(() => {
		alive = new Set([PROXY]);
		table = `${PROXY} 1 /Applications/dev 3.app/bifrost-http\n`;
		files = `p${PROXY}\nn${RUNTIME}/config.db\nn${RUNTIME}/logs.db\n`;
		holders = new Map([[DEFAULT_PORT, PROXY]]);
		h.freePorts = new Set([REMEMBERED_PORT]);
		remember({ port: DEFAULT_PORT, sessionKey: "sk-bf-stable", pid: PROXY, ownerPid: OWNER });
		h.findPortHolders.mockImplementation(async (ports: number[]) =>
			ports.filter((port) => holders.has(port)).map((port) => ({ port, pid: holders.get(port), processName: "bifrost" })));
		h.spawnMock.mockImplementation((cmd: string[]) => {
			if (cmd[0] === "ps" || cmd[0] === "lsof") {
				return { stdout: streamOf(cmd[0] === "ps" ? table : files), exited: Promise.resolve(0) };
			}
			return liveProcess();
		});
		kill = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
			if (!alive.has(pid)) throw Object.assign(new Error("gone"), { code: "ESRCH" });
			if (signal === "SIGTERM" || signal === "SIGKILL") {
				alive.delete(pid);
				for (const [port, holder] of holders) {
					if (holder === pid) {
						h.freePorts?.add(port);
						holders.delete(port);
					}
				}
			}
			return true;
		});
	});

	const signals = () => kill.mock.calls.filter(([, signal]) => signal !== 0);

	it("terminates the recorded orphan before launching on the same default port and key", async () => {
		const { ensureModelSidecar } = await freshModule();
		expect(await ensureModelSidecar()).toEqual({ baseUrl: `http://127.0.0.1:${DEFAULT_PORT}`, sessionKey: "sk-bf-stable" });
		expect(signals()).toEqual([[PROXY, "SIGTERM"]]);
		expect(h.findPortHolders).not.toHaveBeenCalled();
		const launchIndex = h.spawnMock.mock.calls.findIndex(([cmd]) => cmd[0] === "/opt/dev3/bifrost-http");
		const signalIndex = kill.mock.calls.findIndex(([, signal]) => signal === "SIGTERM");
		expect(kill.mock.invocationCallOrder[signalIndex]).toBeLessThan(h.spawnMock.mock.invocationCallOrder[launchIndex]);
	});

	it("never reclaims a proxy owned by another live instance", async () => {
		alive.add(OWNER);
		const { ensureModelSidecar } = await freshModule();
		expect((await ensureModelSidecar()).baseUrl).not.toBe(`http://127.0.0.1:${DEFAULT_PORT}`);
		expect(signals()).toEqual([]);
	});

	it("never signals a recorded pid that has already exited", async () => {
		alive.delete(PROXY);
		const { ensureModelSidecar } = await freshModule();
		await ensureModelSidecar();
		expect(signals()).toEqual([]);
	});

	it("leaves a reused pid or unrelated listener alone", async () => {
		table = `${PROXY} 1 /usr/bin/other-server\n`;
		const { ensureModelSidecar } = await freshModule();
		expect((await ensureModelSidecar()).baseUrl).not.toBe(`http://127.0.0.1:${DEFAULT_PORT}`);
		expect(signals()).toEqual([]);
	});

	it("fails closed when ps or lsof is unavailable", async () => {
		const original = h.spawnMock.getMockImplementation()!;
		for (const tool of ["ps", "lsof"]) {
			h.spawnMock.mockImplementation((cmd, ...args) => {
				if (cmd[0] === tool) throw new Error("ENOENT");
				return original(cmd, ...args);
			});
			await (await freshModule()).ensureModelSidecar();
			expect(signals(), tool).toEqual([]);
		}
	});

	it("fails closed on Windows instead of trusting a reused pid", async () => {
		vi.spyOn(process, "platform", "get").mockReturnValue("win32");
		const { ensureModelSidecar } = await freshModule();
		await ensureModelSidecar();
		expect(signals()).toEqual([]);
		expect(h.spawnMock.mock.calls.every(([cmd]) => cmd[0] === "/opt/dev3/bifrost-http")).toBe(true);
	});
});

describe("autostart", () => {
	it("never throws when the proxy refuses to come up — the app still boots", async () => {
		h.spawnMock.mockImplementation(() => deadProcess("bind: address already in use"));
		stubHttp([], () => false);
		const { autostartModelSidecar, getModelSidecarStatus } = await freshModule();
		await expect(autostartModelSidecar()).resolves.toBeUndefined();
		expect(getModelSidecarStatus().running).toBe(false);
		expect(getModelSidecarStatus().lastError).toContain("address already in use");
	});
});

describe("restarting after a failed start", () => {
	/** Every launch dies until `upAfter` spawns have happened; the next one serves. */
	function failUntil(upAfter: number) {
		h.spawnMock.mockImplementation(() =>
			h.spawnMock.mock.calls.length > upAfter ? liveProcess() : deadProcess("failed to download pricing data: HTTP 503"),
		);
		stubHttp([], () => h.spawnMock.mock.calls.length > upAfter);
	}

	/** Fake time in small steps, letting real I/O (port probes) through between them. */
	async function advanceUntil(done: () => boolean, maxMs = 300_000): Promise<void> {
		for (let elapsed = 0; elapsed < maxMs && !done(); elapsed += 50) {
			await vi.advanceTimersByTimeAsync(50);
			await new Promise((resolve) => setImmediate(resolve));
		}
		expect(done()).toBe(true);
	}

	async function failedStart(start: Promise<unknown>): Promise<void> {
		let settled = false;
		const outcome = start.then(
			() => "resolved",
			() => "rejected",
		).finally(() => (settled = true));
		await advanceUntil(() => settled, 4_000);
		expect(await outcome).toBe("rejected");
	}

	beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));

	it("drops the queued restart when the user stops the proxy, and never restarts after the app starts quitting", async () => {
		failUntil(Number.POSITIVE_INFINITY);
		for (const how of ["stop", "quit"] as const) {
			const { ensureModelSidecar, stopModelSidecar, killModelSidecarNow, getModelSidecarStatus } = await freshModule();
			await failedStart(ensureModelSidecar());
			const spawned = h.spawnMock.mock.calls.length;
			if (how === "stop") await stopModelSidecar();
			else killModelSidecarNow();
			expect(getModelSidecarStatus().restart, how).toBeUndefined();
			await vi.advanceTimersByTimeAsync(600_000);
			expect(h.spawnMock, how).toHaveBeenCalledTimes(spawned);
		}
	});
});

describe("stopping", () => {
	it("signals the running proxy before the synchronous quit call returns, and nothing when none exists", async () => {
		const { ensureModelSidecar, killModelSidecarNow } = await freshModule();
		await ensureModelSidecar();
		const kill = vi.spyOn(process, "kill").mockReturnValue(true);
		killModelSidecarNow();
		expect(kill).toHaveBeenCalledExactlyOnceWith(5150, "SIGTERM");
		expect(h.getDescendantPids).not.toHaveBeenCalled();

		// With no proxy at all, neither quit nor stop signals anything.
		kill.mockClear();
		const empty = await freshModule();
		expect(empty.killModelSidecarNow).not.toThrow();
		await expect(empty.stopModelSidecar()).resolves.toBeUndefined();
		expect(kill).not.toHaveBeenCalled();
	});

	it("terminates the process tree, not only the parent", async () => {
		h.getDescendantPids.mockResolvedValue([6001]);
		const killed: number[] = [];
		const killSpy = vi.spyOn(process, "kill").mockImplementation(((pid: number) => {
			killed.push(pid);
			return true;
		}) as typeof process.kill);

		const { ensureModelSidecar, stopModelSidecar, getModelSidecarStatus } = await freshModule();
		await ensureModelSidecar();
		await stopModelSidecar();

		expect(killed).toEqual([6001, 5150]);
		expect(getModelSidecarStatus().running).toBe(false);
		killSpy.mockRestore();
	});

	// Quitting seconds after a launch triggered a start used to kill nothing: the
	// instance is only published when the start resolves, so the finished process
	// outlived the app holding the loopback port and the provider keys.
	it("cuts a start in flight short, so it cannot leave an orphan", async () => {
		const killed: number[] = [];
		const killSpy = vi.spyOn(process, "kill").mockImplementation(((pid: number) => {
			killed.push(pid);
			return true;
		}) as typeof process.kill);
		h.getDescendantPids.mockResolvedValue([]);

		const { ensureModelSidecar, stopModelSidecar, getModelSidecarStatus } = await freshModule();
		const start = ensureModelSidecar().catch((err: unknown) => err);
		await stopModelSidecar();

		expect(String(await start)).toMatch(/start was stopped/);
		for (const { value } of h.spawnMock.mock.results) expect(value.kill).toHaveBeenCalled();
		expect(killed).toEqual([]);
		expect(getModelSidecarStatus()).toMatchObject({ running: false, starting: false });
		killSpy.mockRestore();
	});
});

describe("preflight", () => {
	const bindings = { opus: "m-fast", sonnet: "m-local" };

	it("names the role whose catalog model was deleted, or whose model the proxy will not serve", async () => {
		const { preflightModelRoles } = await freshModule();
		const result = await preflightModelRoles("claude", { opus: "m-gone" }, CATALOG);
		expect(result).toEqual({ ok: false, problems: [{ roleId: "opus", code: "missing-model" }] });

		stubHttp(["openrouter/fast"]);
		const unserved = await preflightModelRoles("claude", bindings, CATALOG);
		expect(unserved.ok).toBe(false);
		expect(unserved.problems).toEqual([
			expect.objectContaining({ roleId: "sonnet", code: "model-unreachable", detail: "custom-my-box/local" }),
		]);
	});
});

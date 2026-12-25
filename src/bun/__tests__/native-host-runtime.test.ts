/**
 * Which host runtime THIS build launches a native terminal from (seq 1292), and
 * the env contract the detached host is spawned with. Hermetic on purpose:
 * packaged-image discovery is mocked to "absent" so the resolution order is
 * driven entirely by the env override and the source-checkout probe.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { logWarn } = vi.hoisted(() => ({ logWarn: vi.fn() }));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: logWarn, error: vi.fn() }),
}));

vi.mock("node:child_process", () => ({
	spawn: vi.fn(() => ({ pid: 4242, on: vi.fn(), unref: vi.fn() })),
}));

vi.mock("../native-terminal-registry/host-images/packaged-image", () => ({
	PACKAGED_HOST_IMAGE_PARENT: "native-host-image",
	PACKAGED_HOST_ENTRYPOINT: "dev3-terminal-host.js",
	discoverPackagedImage: vi.fn(() => ({ status: "absent", reason: "no native-host-image/ in this test package" })),
	stagePackagedImage: vi.fn(() => ({ status: "failed", tag: null, reason: "not reached" })),
}));

// Never let a launch test prune the real staging root.
vi.mock("../native-terminal-registry/host-images/prune", () => ({ pruneHostImages: vi.fn(async () => ({ status: "busy" })) }));

// The source-checkout probe must be switchable: this repo genuinely has the
// registry CLI on disk, and one case needs a build that does not.
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return { ...actual, default: actual, existsSync: vi.fn(actual.existsSync), realpathSync: vi.fn(actual.realpathSync) };
});

import { existsSync, realpathSync } from "node:fs";
import { spawn } from "node:child_process";
const realFs = await vi.importActual<typeof import("node:fs")>("node:fs");
import { NATIVE_HOST_ENTRYPOINT_ENV, NATIVE_HOST_RUNTIME_ENV, nativeHostLauncher, resolveNativeHostRuntime } from "../native-host-runtime";
import { discoverPackagedImage } from "../native-terminal-registry/host-images/packaged-image";
import { encodeShellLaunchSpec, NATIVE_SESSION_LAUNCH_ENV } from "../native-terminal-registry/shell-launch";

const TEST_ROOT = join(process.env.DEV3_TEST_ROOT ?? "/tmp", "native-host-runtime");
const ENTRYPOINT = join(TEST_ROOT, "dev3-terminal-host.js");

const SESSION_ID = "dev3-task-aabbccdd-1111-2222-3333-444444444444";

function launchSpec() {
	return { executable: "/bin/zsh", argv: ["/tmp/dev3/run.sh"], cwd: "/tmp/wt", env: { DEV3_TASK_ID: "aabbccdd" } };
}

/**
 * `nativeHostLauncher` builds the child env by spreading `process.env`, so any
 * DEV3_NATIVE_SESSION_* variable already in the ambient environment lands in the
 * assertion. A shell running inside a dev3 NATIVE pane (not tmux) has exactly
 * those exported by its host, which made this suite fail for an agent working in
 * one and pass everywhere else — read as pre-existing repo breakage twice before
 * the cause was found. The environment is the test's to control, not the run's.
 */
function clearAmbientNativeSessionEnv(): void {
	for (const key of Object.keys(process.env)) {
		if (key.indexOf("DEV3_NATIVE_SESSION") === 0) delete process.env[key];
	}
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(existsSync).mockImplementation(realFs.existsSync);
	vi.mocked(realpathSync).mockImplementation(realFs.realpathSync as never);
	mkdirSync(TEST_ROOT, { recursive: true });
	writeFileSync(ENTRYPOINT, "// built host bundle\n");
	clearAmbientNativeSessionEnv();
	delete process.env[NATIVE_HOST_ENTRYPOINT_ENV];
	delete process.env[NATIVE_HOST_RUNTIME_ENV];
});

afterEach(() => {
	delete process.env[NATIVE_HOST_ENTRYPOINT_ENV];
	delete process.env[NATIVE_HOST_RUNTIME_ENV];
	// clearAllMocks keeps implementations, so restore the hermetic "no image" one.
	vi.mocked(discoverPackagedImage).mockImplementation(
		() => ({ status: "absent", reason: "no native-host-image/ in this test package" }) as never,
	);
});

describe("nativeHostLauncher", () => {
	beforeEach(() => {
		process.env[NATIVE_HOST_ENTRYPOINT_ENV] = ENTRYPOINT;
	});

	it("spawns <runtime> <entrypoint> <verb> <sessionId> detached onto the log fd, handing state over through the env", () => {
		const runtime = resolveNativeHostRuntime();

		const launch = nativeHostLauncher(runtime)(SESSION_ID, { launch: launchSpec() }, 7);

		expect(launch.childPid).toBe(4242);
		expect(spawn).toHaveBeenCalledTimes(1);
		const [runtimePath, argv, options] = vi.mocked(spawn).mock.calls[0];
		expect(runtimePath).toBe(process.execPath);
		expect(argv).toEqual([ENTRYPOINT, "session-host", SESSION_ID]);
		expect(options).toMatchObject({ stdio: ["ignore", 7, 7], detached: true });

		// The session id, launch spec, and geometry travel through the environment.
		vi.mocked(spawn).mockClear();
		const spec = launchSpec();

		nativeHostLauncher(runtime)(
			SESSION_ID,
			{ launch: spec, cols: 120, rows: 40, captureMode: "semantic" },
			7,
		);

		const env = vi.mocked(spawn).mock.calls[0][2]?.env ?? {};
		expect(env.DEV3_NATIVE_SESSION_ID).toBe(SESSION_ID);
		expect(env[NATIVE_SESSION_LAUNCH_ENV]).toBe(encodeShellLaunchSpec(spec));
		expect(env.DEV3_NATIVE_SESSION_COLS).toBe("120");
		expect(env.DEV3_NATIVE_SESSION_ROWS).toBe("40");
		expect(env.DEV3_NATIVE_SESSION_CAPTURE_MODE).toBe("semantic");

		// Every capture mode is carried verbatim, never as a boolean.
		for (const mode of ["semantic", "compact", "semantic-and-compact"] as const) {
			vi.mocked(spawn).mockClear();
			nativeHostLauncher(resolveNativeHostRuntime())(SESSION_ID, { launch: launchSpec(), captureMode: mode }, 7);
			expect(vi.mocked(spawn).mock.calls[0][2]?.env?.DEV3_NATIVE_SESSION_CAPTURE_MODE).toBe(mode);
		}
	});

	it("STATES none rather than omitting it, so an ambient mode cannot activate capture", () => {
		// The child inherits this process's environment. Omitting the variable let an
		// inherited DEV3_NATIVE_SESSION_CAPTURE_MODE turn the parser on for every
		// ordinary task host — production activation was never actually forced off.
		process.env.DEV3_NATIVE_SESSION_CAPTURE_MODE = "semantic-and-compact";
		process.env.DEV3_NATIVE_SESSION_STATE_TAP = "1";
		try {
			nativeHostLauncher(resolveNativeHostRuntime())(SESSION_ID, { launch: launchSpec() }, 7);
			const env = vi.mocked(spawn).mock.calls[0][2]?.env ?? {};
			expect(env.DEV3_NATIVE_SESSION_CAPTURE_MODE).toBe("none");
			expect(env.DEV3_NATIVE_SESSION_STATE_TAP).toBe("");

			vi.mocked(spawn).mockClear();
			nativeHostLauncher(resolveNativeHostRuntime())(SESSION_ID, { launch: launchSpec(), captureMode: "none" }, 7);
			expect(vi.mocked(spawn).mock.calls[0][2]?.env?.DEV3_NATIVE_SESSION_CAPTURE_MODE).toBe("none");
			// Geometry genuinely has a host-side default, so absence is meaningful there.
			expect(env).not.toHaveProperty("DEV3_NATIVE_SESSION_COLS");

			// A mode the call site intentionally supplies still wins over the hostile parent env.
			vi.mocked(spawn).mockClear();
			nativeHostLauncher(resolveNativeHostRuntime())(SESSION_ID, { launch: launchSpec(), captureMode: "semantic" }, 7);
			expect(vi.mocked(spawn).mock.calls[0][2]?.env?.DEV3_NATIVE_SESSION_CAPTURE_MODE).toBe("semantic");
		} finally {
			delete process.env.DEV3_NATIVE_SESSION_CAPTURE_MODE;
			delete process.env.DEV3_NATIVE_SESSION_STATE_TAP;
		}
	});
});

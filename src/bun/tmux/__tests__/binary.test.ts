import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Shim/binary-selection tests moved verbatim from pty-server.test.ts together
// with the code (decision: the v1.29.1 ELOOP incident coverage travels with
// the module, see src/bun/tmux/binary.ts).

// ---- Mocks (hoisted before imports) ----

vi.mock("../../logger", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		accessSync: vi.fn(),
		existsSync: vi.fn(() => true),
		writeFileSync: vi.fn(),
		// Shim-management fns (updateTmuxShim) must never touch the real
		// ~/.dev3.0/bin of whoever runs the tests.
		mkdirSync: vi.fn(),
		lstatSync: vi.fn(() => { throw new Error("ENOENT"); }),
		statSync: vi.fn(() => ({ isFile: () => true })),
		readlinkSync: vi.fn(() => { throw new Error("EINVAL"); }),
		realpathSync: vi.fn((p: string) => p),
		unlinkSync: vi.fn(),
		symlinkSync: vi.fn(),
	};
});

vi.mock("../../spawn", () => ({
	spawn: vi.fn(),
	spawnSync: vi.fn(),
}));

// ---- Imports ----

import { accessSync, existsSync, lstatSync, statSync, readlinkSync, realpathSync, unlinkSync, symlinkSync } from "node:fs";
import { spawn } from "../../spawn";
import { selectTmuxBinary, updateTmuxShim, dereferenceTmuxShim, probeTmuxVersion, TMUX_SHIM_PATH, getTmuxBinary, getTmuxServerVersionMismatch, setTmuxBinary } from "../binary";

const mockSpawn = vi.mocked(spawn);
const mockExistsSync = vi.mocked(existsSync);

beforeEach(() => {
	vi.clearAllMocks();
	mockExistsSync.mockReturnValue(true);
	vi.mocked(lstatSync).mockImplementation(() => { throw new Error("ENOENT"); });
	vi.mocked(statSync).mockReturnValue({ isFile: () => true } as any);
	vi.mocked(readlinkSync).mockImplementation(() => { throw new Error("EINVAL"); });
	vi.mocked(realpathSync).mockImplementation(((p: string) => p) as any);
	vi.mocked(accessSync).mockImplementation(() => undefined);
});

// ---- tmux binary selection (pinned tmux@3.6 rollout) ----

describe("selectTmuxBinary", () => {
	const PREFERRED = "/opt/homebrew/opt/tmux@3.6/bin/tmux";
	const PATH_TMUX = "/opt/homebrew/bin/tmux";

	function probeResult(exitCode: number, stderr = "") {
		return { exited: Promise.resolve(exitCode), stderr, stdout: "tmux 3.6a\n" } as any;
	}

	afterEach(() => {
		setTmuxBinary("tmux");
	});

	it("falls back to a candidate that can talk to a version-mismatched server", async () => {
		mockSpawn.mockImplementation(((args: string[]) =>
			args[1] === "-V"
				? probeResult(0)
				: args[0] === PREFERRED
				? probeResult(1, "server exited unexpectedly")
				: probeResult(0, "")) as any);
		const chosen = await selectTmuxBinary(PREFERRED, [PATH_TMUX]);
		expect(chosen).toBe(PATH_TMUX);
		expect(getTmuxBinary()).toBe(PATH_TMUX);
	});

	it("detects version skew when non-interactive server commands still succeed", async () => {
		mockSpawn.mockImplementation(((args: string[]) => {
			if (args[1] === "-V") {
				return {
					exited: Promise.resolve(0),
					stderr: "",
					stdout: args[0] === PREFERRED ? "tmux 3.6a\n" : "tmux 3.7a\n",
				};
			}
			if (args.includes("display-message")) {
				return { exited: Promise.resolve(0), stderr: "", stdout: "3.7a\n" };
			}
			// tmux/tmux#4356: list-sessions can still succeed across the protocol
			// skew even though an attached client loses its terminal file descriptor.
			return { exited: Promise.resolve(0), stderr: "", stdout: "" };
		}) as any);

		const chosen = await selectTmuxBinary(PREFERRED, [PATH_TMUX]);

		expect(chosen).toBe(PATH_TMUX);
		expect(getTmuxBinary()).toBe(PATH_TMUX);
		expect(getTmuxServerVersionMismatch()).toBeNull();
	});

	// A tmux client talking to a wedged server never exits. These probes used to
	// `await proc.exited` unbounded, so checkSystemRequirements never settled and
	// the app sat on "Checking system…" forever, with Retry re-arming the hang.
	// See decisions/2026/08/16/bound-every-tmux-spawn.md.
	describe("a tmux process that never exits", () => {
		/** Never resolves — exactly what a client blocked on a wedged server does. */
		function wedgedProc() {
			return { exited: new Promise<number>(() => {}), stdout: "", stderr: "", kill: vi.fn() } as any;
		}

		/** Run `work` while pushing fake time past the probe timeout + kill grace. */
		async function underFakeTimers<T>(work: () => Promise<T>): Promise<T> {
			vi.useFakeTimers();
			try {
				const promise = work();
				await vi.advanceTimersByTimeAsync(10_000);
				return await promise;
			} finally {
				vi.useRealTimers();
			}
		}

		it("does not hang probeTmuxVersion — it reports the binary unusable and kills the abandoned probe", async () => {
			const proc = wedgedProc();
			mockSpawn.mockReturnValue(proc);
			expect(await underFakeTimers(() => probeTmuxVersion(PREFERRED))).toBeUndefined();
			expect(proc.kill).toHaveBeenCalled();
		});
	});

	it("dereferences the PATH shim instead of committing it (ELOOP regression)", async () => {
		// ~/.dev3.0/bin is first in PATH, so whichSync can hand us our own shim
		// as "preferred". Committing it and then repointing the shim at it
		// created a self-referential symlink that broke every tmux spawn.
		mockSpawn.mockReturnValue(probeResult(0, ""));
		mockExistsSync.mockReturnValue(true);
		vi.mocked(lstatSync).mockReturnValue({ isSymbolicLink: () => true } as any);
		vi.mocked(readlinkSync).mockReturnValue(PATH_TMUX);
		vi.mocked(realpathSync).mockReturnValue(PATH_TMUX);
		const chosen = await selectTmuxBinary(TMUX_SHIM_PATH, [TMUX_SHIM_PATH]);
		expect(chosen).toBe(PATH_TMUX);
		expect(getTmuxBinary()).toBe(PATH_TMUX);
		expect(vi.mocked(symlinkSync)).not.toHaveBeenCalledWith(TMUX_SHIM_PATH, TMUX_SHIM_PATH);
	});

	it("rejects an executable that is not tmux and uses a real fallback", async () => {
		const WRONG_BINARY = "/usr/bin/true";
		mockExistsSync.mockReturnValue(true);
		mockSpawn.mockImplementation(((args: string[]) => {
			if (args[1] === "-V") {
				return args[0] === WRONG_BINARY
					? { exited: Promise.resolve(0), stdout: "true (GNU coreutils) 9.5\n", stderr: "" }
					: { exited: Promise.resolve(0), stdout: "tmux 3.6a\n", stderr: "" };
			}
			return probeResult(1, "no server running on /tmp/tmux-501/dev3");
		}) as any);

		const chosen = await selectTmuxBinary(WRONG_BINARY, [PATH_TMUX]);

		expect(chosen).toBe(PATH_TMUX);
		expect(getTmuxBinary()).toBe(PATH_TMUX);
	});
});

describe("dereferenceTmuxShim", () => {

	it("leaves a regular file at the shim path alone and uses it as-is", () => {
		// The app only ever creates a symlink there — a regular file is the
		// user's own binary and must never be deleted.
		vi.mocked(lstatSync).mockReturnValue({ isSymbolicLink: () => false } as any);
		mockExistsSync.mockReturnValue(true);
		expect(dereferenceTmuxShim(TMUX_SHIM_PATH)).toBe(TMUX_SHIM_PATH);
		expect(vi.mocked(unlinkSync)).not.toHaveBeenCalled();
	});
});

describe("updateTmuxShim", () => {
	const TARGET = "/opt/homebrew/opt/tmux@3.6/bin/tmux";
	const mockLstatSync = vi.mocked(lstatSync);
	const mockReadlinkSync = vi.mocked(readlinkSync);
	const mockUnlinkSync = vi.mocked(unlinkSync);
	const mockSymlinkSync = vi.mocked(symlinkSync);

	beforeEach(() => {
		mockExistsSync.mockReturnValue(true);
		vi.mocked(statSync).mockReturnValue({ isFile: () => true } as any);
		vi.mocked(accessSync).mockImplementation(() => undefined);
	});

	it("touches nothing for a bare name, a directory, a user's regular file, or a shim already on target", () => {
		updateTmuxShim("tmux");

		vi.mocked(statSync).mockReturnValueOnce({ isFile: () => false } as any);
		updateTmuxShim("/Users/tester");

		// A regular file at the shim path is the user's own binary.
		mockLstatSync.mockReturnValueOnce({ isSymbolicLink: () => false } as any);
		updateTmuxShim(TARGET);

		mockLstatSync.mockReturnValue({ isSymbolicLink: () => true } as any);
		mockReadlinkSync.mockReturnValue(TARGET);
		updateTmuxShim(TARGET);

		expect(mockUnlinkSync).not.toHaveBeenCalled();
		expect(mockSymlinkSync).not.toHaveBeenCalled();
	});
});

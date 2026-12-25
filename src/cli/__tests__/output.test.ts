import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { exitError, exitAppNotRunning } from "../output";
import { CLI_EXIT_CODE_COMMAND_FAILED } from "../../shared/cli-exit-codes";

let stderrOutput: string;
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	stderrOutput = "";
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
	stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
		stderrOutput += String(chunk);
		return true;
	});
	exitSpy = vi.spyOn(process, "exit").mockImplementation((_code?: string | number | null) => {
		throw new Error(`EXIT_${_code ?? 0}`);
	}) as ReturnType<typeof vi.spyOn>;
});

afterEach(() => {
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
});

describe("exitError", () => {
	it("writes error to stderr and exits with the default command-failed code or a custom one", () => {
		expect(() => exitError("something broke")).toThrow(`EXIT_${CLI_EXIT_CODE_COMMAND_FAILED}`);
		expect(stderrOutput).toContain("error: something broke");
		expect(exitSpy).toHaveBeenCalledWith(CLI_EXIT_CODE_COMMAND_FAILED);
		expect(() => exitError("bad input", undefined, 42)).toThrow("EXIT_42");
		expect(exitSpy).toHaveBeenCalledWith(42);
	});
});

describe("exitAppNotRunning", () => {
	it("--tolerate-app-offline keeps the notice but exits 0 (hooks with no POSIX shell)", () => {
		expect(() => exitAppNotRunning({ stage: "discovery", tolerate: true })).toThrow("EXIT_0");
		expect(stderrOutput).toContain("warning: app not running");
		expect(stderrOutput).not.toContain("error:");
		expect(exitSpy).toHaveBeenCalledWith(0);
		// Tolerating also covers a connect-stage failure.
		expect(() =>
			exitAppNotRunning({ stage: "connect", socketPath: "/tmp/x.sock", tolerate: true }),
		).toThrow("EXIT_0");
		expect(stderrOutput).toContain("warning: cannot reach the dev3.0 app");
	});
});


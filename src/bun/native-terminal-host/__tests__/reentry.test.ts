import { afterEach, describe, expect, it, vi } from "vitest";
import { NATIVE_TERMINAL_HOST_READY_MARKER, type NativeTerminalHostProofState } from "../../../shared/native-terminal-runtime";
import { computeTerminalHostReentryArgs, requireLiveTerminalHostState } from "../reentry";

afterEach(() => vi.useRealTimers());

describe("native terminal host detached re-entry", () => {
	const state: NativeTerminalHostProofState = {
		marker: NATIVE_TERMINAL_HOST_READY_MARKER,
		bunVersion: "1.3.14",
		hostPid: 101,
		shellPid: 202,
		executable: "C:\\staged\\dev3-terminal-host.exe",
		entrypoint: "C:\\staged\\dev3-terminal-host.js",
		ffiModuleAvailable: true,
	};

	it("re-enters a compiled host, a source host, or an explicitly staged script without forwarding Bun's virtual entrypoint", () => {
		expect(
			computeTerminalHostReentryArgs(
				["C:\\app\\dev3-terminal-host.exe", "/$bunfs/root/main.js", "start"],
				"C:\\app\\dev3-terminal-host.exe",
			),
		).toEqual(["__host"]);
		{
			expect(
				computeTerminalHostReentryArgs(
					["C:\\bun\\bun.exe", "C:\\repo\\src\\bun\\native-terminal-host\\main.ts", "start"],
					"C:\\bun\\bun.exe",
				),
			).toEqual(["C:\\repo\\src\\bun\\native-terminal-host\\main.ts", "__host"]);
		}
		{
			expect(
				computeTerminalHostReentryArgs(
					["C:\\staged\\dev3-terminal-host.exe", "C:\\staged\\dev3-terminal-host.js", "start"],
					"C:\\staged\\dev3-terminal-host.exe",
					"C:\\staged\\dev3-terminal-host.js",
				),
			).toEqual(["C:\\staged\\dev3-terminal-host.js", "__host"]);
		}
	});

	it("reattaches to a live host and PowerShell process, and rejects reattach when either has exited", () => {
		expect(requireLiveTerminalHostState(state, () => true)).toBe(state);
		{
			expect(() => requireLiveTerminalHostState(state, (pid) => pid === state.hostPid)).toThrow(
				"PowerShell 202 is no longer running",
			);
			expect(() => requireLiveTerminalHostState(state, (pid) => pid === state.shellPid)).toThrow(
				"host 101 is no longer running",
			);
		}
	});
});


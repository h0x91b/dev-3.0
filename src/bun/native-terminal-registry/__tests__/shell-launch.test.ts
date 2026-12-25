import { describe, expect, it } from "vitest";
import { decodeShellLaunchSpec, defineShellLaunchSpec, type RequiredWindowsShell, windowsShellLaunchSpec } from "../shell-launch";

function requiredWindowsLaunch(shell: RequiredWindowsShell, executable: string) {
	return windowsShellLaunchSpec(shell, {
		executable,
		cwd: "C:\\proof dir\\Живой 日本語",
		env: { DEV3_UNICODE_VALUE: "✓" },
	});
}

describe("native-session shell launch specification", () => {
	it("rejects malformed or incomplete descriptors and an empty executable without a fallback", () => {
		expect(() => decodeShellLaunchSpec("not-json")).toThrow("invalid shell launch specification");
		{
			expect(() => decodeShellLaunchSpec(JSON.stringify({ executable: "cmd.exe", argv: [] }))).toThrow(
				"invalid shell launch specification",
			);
		}
		{
			expect(() =>
				defineShellLaunchSpec({ executable: "", argv: [], cwd: "C:\\", env: {} }),
			).toThrow("invalid shell launch specification");
		}
	});

	it("maps Windows PowerShell 5.1, PowerShell 7 and cmd.exe to their explicit argv", () => {
		expect(
			requiredWindowsLaunch(
				"windows-powershell-5.1",
				"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
			),
		).toEqual({
			executable: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
			argv: ["-NoLogo", "-NoProfile", "-NoExit"],
			cwd: "C:\\proof dir\\Живой 日本語",
			env: { DEV3_UNICODE_VALUE: "✓" },
		});
		{
			expect(requiredWindowsLaunch("powershell-7", "C:\\Program Files\\PowerShell\\7\\pwsh.exe")).toEqual({
				executable: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
				argv: ["-NoLogo", "-NoProfile", "-NoExit"],
				cwd: "C:\\proof dir\\Живой 日本語",
				env: { DEV3_UNICODE_VALUE: "✓" },
			});
		}
		{
			expect(requiredWindowsLaunch("cmd", "C:\\Windows\\System32\\cmd.exe")).toEqual({
				executable: "C:\\Windows\\System32\\cmd.exe",
				argv: ["/D", "/Q", "/V:OFF"],
				cwd: "C:\\proof dir\\Живой 日本語",
				env: { DEV3_UNICODE_VALUE: "✓" },
			});
		}
	});

	it("rejects an unknown Windows shell instead of using PowerShell arguments", () => {
		expect(() =>
			windowsShellLaunchSpec("git-bash" as RequiredWindowsShell, {
				executable: "C:\\Program Files\\Git\\bin\\bash.exe",
				cwd: "C:\\proof dir",
				env: {},
			}),
		).toThrow("unsupported Windows shell: git-bash");
	});
});

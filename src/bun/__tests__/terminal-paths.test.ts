import { describe, expect, it } from "vitest";
import { panePathShell, quoteTerminalPaths } from "../../shared/terminal-paths";

describe("literal file arguments for the pane's launch shell", () => {
	it.each([
		["darwin", "/bin/zsh", ["/tmp/my file", "/tmp/Ж.png"], ["/tmp/my\\ file", "/tmp/Ж.png"]],
		["linux", "/bin/bash", ["/tmp/it's $(id)"], ["'/tmp/it'\\''s $(id)'"]],
		["win32", "C:\\Windows\\PowerShell.EXE", ["C:/Ж '’ & ^ % $`"], ["'C:/Ж ''’’ & ^ % $`'"]],
		["win32", "pwsh.exe", ["a\"b"], ["'a\"b'"]],
		["win32", "C:\\Windows\\cmd.exe", ["C:/Ж ' & ^ 50% $`"], ['"C:/Ж \' & ^ 50% $`"']],
		["win32", "cmd", ['a"&b'], null],
		["win32", "cmd", ["a%PATH%"], null],
		["win32", "powershell", ["a\rb"], null],
		["win32", "other.exe", ["a & b"], null],
	] as const)("%s %s: %j", (platform, executable, paths, expected) => {
		expect(quoteTerminalPaths(paths, panePathShell(platform, executable))).toEqual(expected);
	});
});

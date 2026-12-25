import { describe, it, expect } from "vitest";
import { hookCliDialect, POSIX_DEV3_CLI, resolveDev3CliPath } from "../../shared/dev3-cli-path";

describe("resolveDev3CliPath", () => {
	it("returns the frozen POSIX string on darwin and linux, without touching the filesystem", () => {
		const exists = () => {
			throw new Error("must not probe the filesystem on POSIX");
		};
		expect(resolveDev3CliPath({ platform: "darwin", exists })).toBe(POSIX_DEV3_CLI);
		expect(resolveDev3CliPath({ platform: "linux", exists })).toBe(POSIX_DEV3_CLI);
	});
});

describe("hookCliDialect", () => {
	it("never emits a bare backslash — Git Bash would strip it (the hook repro)", () => {
		const cli = hookCliDialect({ platform: "win32", execDir: "C:\\dev3", homeDir: "C:\\home", exists: () => false }).cli;
		expect(cli).toBe('"C:/home/.dev3.0/bin/dev3.exe"');
		expect(cli).not.toContain("\\");
	});
});

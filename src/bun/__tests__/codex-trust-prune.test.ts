import { describe, it, expect } from "vitest";
import { isDev3TrustPath, pruneCodexProjectEntries } from "../codex-config";

const HOME = "/Users/testuser";
const DEV3_HOME = `${HOME}/.dev3.0`;
const WORKTREES_PATH = `${DEV3_HOME}/worktrees`;

const trustBlock = (path: string) => `[projects."${path}"]\ntrust_level = "trusted"\n`;

describe("pruneCodexProjectEntries", () => {
	it("removes the selected block and leaves the rest byte-identical", () => {
		const config = `# my own notes
model = "gpt-5.4"

${trustBlock(`${HOME}/my-project`)}
${trustBlock(`${WORKTREES_PATH}/proj/aaaa/worktree`)}
${trustBlock(`${HOME}/other-project`)}`;

		const result = pruneCodexProjectEntries(config, (p) => p.startsWith(WORKTREES_PATH));

		expect(result).not.toContain(WORKTREES_PATH);
		expect(result).toContain("# my own notes");
		expect(result).toContain('[projects."/Users/testuser/my-project"]');
		expect(result).toContain('[projects."/Users/testuser/other-project"]');
		expect(result.indexOf("my-project")).toBeLessThan(result.indexOf("other-project"));
		// Nothing matching is a byte-identical no-op.
		expect(pruneCodexProjectEntries(config, () => false)).toBe(config);
	});

	it("leaves the file alone when it is unparsable, or a header-looking line or the edit lives inside a string", () => {
		const unparsable = `[projects."C:\\Users\\test"]\ntrust_level = "trusted"\n`;
		expect(pruneCodexProjectEntries(unparsable, () => true)).toBe(unparsable);

		const headerInString = `notes = """
[projects."${WORKTREES_PATH}/proj/aaaa/worktree"]
still inside the string
"""

${trustBlock(`${HOME}/keep`)}`;
		expect(pruneCodexProjectEntries(headerInString, (p) => p.startsWith(WORKTREES_PATH))).toBe(headerInString);

		// Blank-line collapsing is safe in TOML syntax but not inside a multi-line
		// string: the result still parses, so only the before/after comparison catches it.
		const config = `${trustBlock(`${WORKTREES_PATH}/proj/aaaa/worktree`)}
[notes]
body = """
first


second
"""
`;

		expect(pruneCodexProjectEntries(config, (p) => p.startsWith(WORKTREES_PATH))).toBe(config);
	});
});

describe("isDev3TrustPath", () => {
	it("accepts worktree and ops paths, rejects the roots themselves and user paths", () => {
		expect(isDev3TrustPath(`${WORKTREES_PATH}/proj/aaaa/worktree`, DEV3_HOME)).toBe(true);
		expect(isDev3TrustPath(`${DEV3_HOME}/ops/something`, DEV3_HOME)).toBe(true);
		expect(isDev3TrustPath(WORKTREES_PATH, DEV3_HOME)).toBe(false);
		expect(isDev3TrustPath("/Users/u/acme/.dev3/worktrees/abcd1234/worktree", DEV3_HOME)).toBe(true);
		expect(isDev3TrustPath("/Users/u/acme/.dev3/worktrees", DEV3_HOME)).toBe(false);
		expect(isDev3TrustPath(`${HOME}/my-project`, DEV3_HOME)).toBe(false);
		expect(isDev3TrustPath(`${HOME}/.dev3.0-elsewhere/worktrees/x`, DEV3_HOME)).toBe(false);

		// Windows roots.
		const home = "C:\\Users\\test\\.dev3.0";
		expect(isDev3TrustPath(`${home}\\worktrees\\proj\\aaaa`, home)).toBe(true);
		expect(isDev3TrustPath("C:\\Users\\test\\code", home)).toBe(false);
	});
});


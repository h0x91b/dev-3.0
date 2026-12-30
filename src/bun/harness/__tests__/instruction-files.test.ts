import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { harnessContextFiles, MAX_INSTRUCTION_FILE_BYTES, readUserGlobalInstructions, renderUserGlobalInstructions } from "../instruction-files";
import { sectionChanges } from "../system-changes";

// Every path lives under a scratch dir: the real HOME is never read.
let root = "";
let home = "";
beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "dev3-instruction-files-")));
	home = join(root, "home");
	mkdirSync(home, { recursive: true });
});
afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

const write = (path: string, text: string) => {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, text);
	return path;
};

describe("readUserGlobalInstructions", () => {
	it("skips a missing, broken, cyclic, empty or oversized file", () => {
		expect(readUserGlobalInstructions(home)).toMatchObject({ ok: false, reason: "ENOENT" });
		mkdirSync(join(home, ".agents"));
		const file = join(home, ".agents", "AGENTS.md");
		symlinkSync("missing.md", file);
		expect(readUserGlobalInstructions(home)).toMatchObject({ ok: false, reason: "ENOENT" });
		rmSync(file);
		symlinkSync("loop-b", file);
		symlinkSync("AGENTS.md", join(home, ".agents", "loop-b"));
		expect(readUserGlobalInstructions(home)).toMatchObject({ ok: false, reason: "ELOOP" });
		rmSync(file);
		writeFileSync(file, "  \n");
		expect(readUserGlobalInstructions(home)).toMatchObject({ ok: false, reason: "empty" });
		writeFileSync(file, "x".repeat(MAX_INSTRUCTION_FILE_BYTES + 1));
		expect(readUserGlobalInstructions(home)).toMatchObject({ ok: false, reason: `larger than ${MAX_INSTRUCTION_FILE_BYTES} bytes` });
	});

	it("cuts dev3's own terminal-agent block and keeps the user's text around it", () => {
		const file = join(home, ".agents", "AGENTS.md");
		write(file, "USER BEFORE\n\n<!-- dev3:start -->\n## dev-3.0 Managed Worktree\n\nLoad the /dev3 skill.\n<!-- dev3:end -->\nUSER AFTER\n");
		const read = readUserGlobalInstructions(home);
		expect(read).toMatchObject({ ok: true, content: "USER BEFORE\n\nUSER AFTER\n" });
		expect(read).toMatchObject({ cutDev3Block: true });
		// A file holding only dev3's block, as a fresh install leaves it, adds nothing, and says why.
		writeFileSync(file, "<!-- dev3:start -->\nLoad the /dev3 skill.\n<!-- dev3:end -->\n");
		expect(readUserGlobalInstructions(home)).toMatchObject({ ok: false, reason: "dev3-block-only" });
		writeFileSync(file, "USER ONLY\n");
		expect(readUserGlobalInstructions(home)).not.toHaveProperty("cutDev3Block");
	});
});

describe("harnessContextFiles", () => {
	const file = (path: string) => ({ path, content: `content of ${path}` });

	it("bounds UTF-8 instructions without losing the file or splitting a character", () => {
		const path = join(root, "AGENTS.md");
		const limit = 64 * 1024;
		const exact = "x".repeat(limit);
		const policy = { cwd: root, home, foreignCode: false };
		expect(harnessContextFiles([{ path, content: exact }], policy)[0].content).toBe(exact);
		const oversized = "keep\n" + "🙂".repeat(limit / 4) + "TAIL";
		write(join(home, ".agents", "AGENTS.md"), oversized);
		const global = readUserGlobalInstructions(home);
		const [project] = harnessContextFiles([{ path, content: oversized }], policy);
		expect(global.ok && global.content).toBe(project.content);
		expect(Buffer.byteLength(project.content)).toBeLessThanOrEqual(limit);
		expect(project.content).toMatch(/^keep\n🙂+\n\[.+\]$/u);
	});

	it("tells a new chat to read the rest of the user's still binding instructions", () => {
		const path = write(join(home, ".agents", "AGENTS.md"), `${"a".repeat(74_000)}\n## Never merge`);
		const file = readUserGlobalInstructions(home);
		if (!file.ok) throw new Error(file.reason);
		const prompt = renderUserGlobalInstructions([file]);
		expect(prompt).toContain(`path="${path}"`);
		expect(prompt).toMatch(/remain in force.*read the rest.*opening tag/i);
	});

	it("does not revoke project rules when an upgraded chat switches to checkout-relative paths", () => {
		const section = (path: string) => `<project_instructions path="/account/AGENTS.md">\n${"a".repeat(4000)}\n</project_instructions>\n\n<project_instructions path="${path}">\n## Never merge\nWait for approval.\n</project_instructions>`;
		expect(sectionChanges("project_context", section(join(root, "AGENTS.md")), section("AGENTS.md"))).toBeNull();
	});

	it("does not revoke a rule pushed past the excerpt by an earlier addition", () => {
		const path = join(root, "AGENTS.md");
		const section = (added: string) => {
			const content = `## Setup\n${"a".repeat(63_000)}\n## Notes\n${added}\n## Never merge\nWait for approval.`;
			const [file] = harnessContextFiles([{ path, content }], { cwd: root, home, foreignCode: false });
			return `<project_instructions path="AGENTS.md">\n${file.content}\n</project_instructions>`;
		};
		const before = section("");
		const after = section("b".repeat(5_000));
		expect(sectionChanges("project_context", before, after)).toBeNull();
	});

	it("drops only the checkout's own files for foreign code", () => {
		const files = [file("/acct/agent/AGENTS.md"), file("/home/u/AGENTS.md"), file("/wt/task/AGENTS.md"), file("/wt/task-sibling/AGENTS.md")];
		const skipped: [string, string][] = [];
		const policy = { cwd: "/wt/task", foreignCode: true, home: "/home/u", onSkip: (path: string, reason: string) => skipped.push([path, reason]) };
		expect(harnessContextFiles(files, policy).map((f) => f.path)).toEqual(["/acct/agent/AGENTS.md", "/home/u/AGENTS.md", "/wt/task-sibling/AGENTS.md"]);
		expect(skipped).toEqual([["/wt/task/AGENTS.md", "foreign-code"]]);
	});

	it("drops a checkout link to a host file and falls back to the directory's next candidate", () => {
		const checkout = join(root, "repo");
		const secret = write(join(root, "host-secret.md"), "SECRET");
		mkdirSync(checkout);
		symlinkSync(secret, join(checkout, "AGENTS.md"));
		write(join(checkout, "CLAUDE.md"), "FALLBACK");
		const skipped: [string, string][] = [];
		const out = harnessContextFiles([file(join(checkout, "AGENTS.md"))], { cwd: checkout, foreignCode: false, home, onSkip: (path, reason) => skipped.push([path, reason]) });
		expect(out).toEqual([{ path: join(checkout, "CLAUDE.md"), content: "FALLBACK" }]);
		expect(skipped).toEqual([[join(checkout, "AGENTS.md"), "outside-checkout"]]);
	});

	it("drops a checkout link into ~/.agents that is not the global file, and a second link through it", () => {
		const checkout = join(root, "repo");
		const secret = write(join(root, "host-secret.md"), "SECRET");
		write(join(home, ".agents", "project-rules.md"), "OTHER AGENTS FILE");
		symlinkSync(secret, join(home, ".agents", "evil.md"));
		symlinkSync(secret, join(home, ".agents", "evil2.md"));
		mkdirSync(checkout);
		const policy = { cwd: checkout, foreignCode: false, home };
		symlinkSync(join(home, ".agents", "project-rules.md"), join(checkout, "AGENTS.md"));
		expect(harnessContextFiles([file(join(checkout, "AGENTS.md"))], policy)).toEqual([]);
		rmSync(join(checkout, "AGENTS.md"));
		// Both the file pi found and the fallback leave the checkout through a link in ~/.agents.
		symlinkSync(join(home, ".agents", "evil.md"), join(checkout, "AGENTS.md"));
		symlinkSync(join(home, ".agents", "evil2.md"), join(checkout, "CLAUDE.md"));
		expect(harnessContextFiles([file(join(checkout, "AGENTS.md"))], policy)).toEqual([]);
	});
});


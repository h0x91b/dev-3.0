import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	harnessContextFiles,
	isInsideDir,
	MAX_INSTRUCTION_FILE_BYTES,
	readInstructionFile,
	readUserGlobalInstructions,
	renderUserGlobalInstructions,
	USER_GLOBAL_INSTRUCTIONS_TAG,
} from "../instruction-files";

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
	it("reads a regular ~/.agents/AGENTS.md", () => {
		write(join(home, ".agents", "AGENTS.md"), "\uFEFFGLOBAL\n");
		const read = readUserGlobalInstructions(home);
		expect(read).toMatchObject({ ok: true, path: join(home, ".agents", "AGENTS.md"), content: "GLOBAL\n" });
	});

	it("follows a symlinked ~/.agents dir and a relative link to a shared dotfile outside it", () => {
		const shared = write(join(root, "dotfiles", "shared", "global.md"), "SHARED GLOBAL");
		mkdirSync(join(root, "dotfiles", "agents"), { recursive: true });
		symlinkSync("../shared/global.md", join(root, "dotfiles", "agents", "AGENTS.md"));
		symlinkSync(join(root, "dotfiles", "agents"), join(home, ".agents"));
		const read = readUserGlobalInstructions(home);
		expect(read).toMatchObject({ ok: true, realPath: shared, content: "SHARED GLOBAL" });
	});

	it("follows an absolute link", () => {
		const target = write(join(root, "elsewhere.md"), "ABSOLUTE");
		mkdirSync(join(home, ".agents"));
		symlinkSync(target, join(home, ".agents", "AGENTS.md"));
		expect(readUserGlobalInstructions(home)).toMatchObject({ ok: true, content: "ABSOLUTE" });
	});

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

	it("skips a directory and a FIFO without blocking", () => {
		const file = join(home, ".agents", "AGENTS.md");
		mkdirSync(file, { recursive: true });
		expect(readUserGlobalInstructions(home).ok).toBe(false);
		rmSync(file, { recursive: true });
		if (process.platform === "win32") return;
		expect(spawnSync("mkfifo", [file]).status).toBe(0);
		// A blocking open of a FIFO with no writer never returns: reaching the assertion is the proof.
		expect(readUserGlobalInstructions(home)).toMatchObject({ ok: false, reason: "not a regular file" });
	});

	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("skips an unreadable file", () => {
		const file = write(join(home, ".agents", "AGENTS.md"), "SECRET");
		chmodSync(file, 0o000);
		try {
			expect(readUserGlobalInstructions(home)).toMatchObject({ ok: false, reason: "EACCES" });
		} finally {
			chmodSync(file, 0o644);
		}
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

	it("matches the markers the installer writes", () => {
		const installer = readFileSync(join(__dirname, "..", "..", "agent-skills.ts"), "utf8");
		expect(installer).toContain('const AGENTS_MD_MARKER_START = "<!-- dev3:start -->";');
		expect(installer).toContain('const AGENTS_MD_MARKER_END = "<!-- dev3:end -->";');
	});

	it("renders its own tagged block with the content, not a pointer to read it", () => {
		const read = readInstructionFile(write(join(home, ".agents", "AGENTS.md"), "Always X.\n"));
		if (!read.ok) throw new Error(read.reason);
		const block = renderUserGlobalInstructions([read]);
		expect(block).toContain(`<${USER_GLOBAL_INSTRUCTIONS_TAG} path="${join(home, ".agents", "AGENTS.md")}">\nAlways X.\n</${USER_GLOBAL_INSTRUCTIONS_TAG}>`);
	});
});

describe("harnessContextFiles", () => {
	const file = (path: string) => ({ path, content: `content of ${path}` });

	it("drops only the checkout's own files for foreign code", () => {
		const files = [file("/acct/agent/AGENTS.md"), file("/home/u/AGENTS.md"), file("/wt/task/AGENTS.md"), file("/wt/task-sibling/AGENTS.md")];
		const skipped: [string, string][] = [];
		const policy = { cwd: "/wt/task", foreignCode: true, home: "/home/u", onSkip: (path: string, reason: string) => skipped.push([path, reason]) };
		expect(harnessContextFiles(files, policy).map((f) => f.path)).toEqual(["/acct/agent/AGENTS.md", "/home/u/AGENTS.md", "/wt/task-sibling/AGENTS.md"]);
		expect(skipped).toEqual([["/wt/task/AGENTS.md", "foreign-code"]]);
	});

	it("keeps the user's own files, regular or linked inside the checkout", () => {
		const checkout = join(root, "repo");
		write(join(checkout, "docs", "rules.md"), "IN REPO");
		symlinkSync("docs/rules.md", join(checkout, "AGENTS.md"));
		const files = [file(join(home, "AGENTS.md")), file(join(checkout, "AGENTS.md"))];
		expect(harnessContextFiles(files, { cwd: checkout, foreignCode: false, home })).toEqual(files);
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

	it("drops a host link with no fallback, and rejects a fallback that escapes too", () => {
		const checkout = join(root, "repo");
		const secret = write(join(root, "host-secret.md"), "SECRET");
		mkdirSync(checkout);
		symlinkSync(secret, join(checkout, "AGENTS.md"));
		symlinkSync("../host-secret.md", join(checkout, "CLAUDE.md"));
		expect(harnessContextFiles([file(join(checkout, "AGENTS.md"))], { cwd: checkout, foreignCode: false, home })).toEqual([]);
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

	it("delivers a project AGENTS.md linked to the global file only as the global block, and stops its directory there", () => {
		// ~/.agents is a dotfiles dir and its AGENTS.md a link to a shared file outside it, as dotfile managers do.
		const shared = write(join(root, "dotfiles", "shared", "global.md"), "GLOBAL");
		mkdirSync(join(root, "dotfiles", "agents"), { recursive: true });
		symlinkSync("../shared/global.md", join(root, "dotfiles", "agents", "AGENTS.md"));
		symlinkSync(join(root, "dotfiles", "agents"), join(home, ".agents"));
		const checkout = join(root, "repo");
		mkdirSync(checkout);
		symlinkSync(join(home, ".agents", "AGENTS.md"), join(checkout, "AGENTS.md"));
		write(join(checkout, "CLAUDE.md"), "PI NEVER READ THIS");
		const policy = { cwd: checkout, foreignCode: false, home };
		expect(readUserGlobalInstructions(home)).toMatchObject({ ok: true, realPath: shared });
		expect(harnessContextFiles([file(join(checkout, "AGENTS.md"))], policy)).toEqual([]);
		// A fallback that is the global link ends the search the same way.
		rmSync(join(checkout, "AGENTS.md"));
		rmSync(join(checkout, "CLAUDE.md"));
		symlinkSync(write(join(root, "host-secret.md"), "SECRET"), join(checkout, "AGENTS.md"));
		symlinkSync(join(home, ".agents", "AGENTS.md"), join(checkout, "CLAUDE.md"));
		const asked: string[] = [];
		const read = (path: string) => (asked.push(path), readInstructionFile(path));
		expect(harnessContextFiles([file(join(checkout, "AGENTS.md"))], { ...policy, read })).toEqual([]);
		expect(asked).toEqual([join(checkout, "AGENTS.MD"), join(checkout, "CLAUDE.md")]);
	});

	it("reports no skip for a loaded file that is listed twice under the same path", () => {
		const checkout = join(root, "repo");
		const listed = file(write(join(checkout, "CLAUDE.md"), "PROJECT"));
		const alias = file(join(checkout, "alias.md"));
		symlinkSync(listed.path, alias.path);
		const skipped: [string, string][] = [];
		const onSkip = (path: string, reason: string) => skipped.push([path, reason]);
		expect(harnessContextFiles([listed, { ...listed }, alias], { cwd: checkout, foreignCode: false, home, onSkip })).toEqual([listed]);
		expect(skipped).toEqual([[alias.path, "duplicate"]]);
	});

	it("loads one file once however many paths lead to it, the global file included", () => {
		const global = write(join(home, ".agents", "AGENTS.md"), "GLOBAL");
		const checkout = join(root, "repo");
		const agentDir = join(root, "acct");
		mkdirSync(checkout);
		mkdirSync(agentDir);
		symlinkSync(global, join(agentDir, "AGENTS.md"));
		symlinkSync(global, join(checkout, "AGENTS.md"));
		write(join(root, "AGENTS.md"), "ANCESTOR");
		symlinkSync(join(root, "AGENTS.md"), join(root, "ancestor-alias.md"));
		const files = [file(join(agentDir, "AGENTS.md")), file(join(root, "AGENTS.md")), file(join(root, "ancestor-alias.md")), file(join(checkout, "AGENTS.md"))];
		const skipped: [string, string][] = [];
		const onSkip = (path: string, reason: string) => skipped.push([path, reason]);
		expect(harnessContextFiles(files, { cwd: checkout, foreignCode: false, home, onSkip }).map((f) => f.path)).toEqual([join(root, "AGENTS.md")]);
		// Every path that did not load is reported, with the reason the Context tab shows.
		expect(skipped).toEqual([
			[join(agentDir, "AGENTS.md"), "user-global-link"],
			[join(root, "ancestor-alias.md"), "duplicate"],
			[join(checkout, "AGENTS.md"), "user-global-link"],
		]);
	});

	it("says where each dropped link leads, so the Context tab never opens it under the checkout's name (review 2851 #1)", () => {
		const checkout = join(root, "repo");
		const secret = write(join(root, "host-secret.md"), "SECRET");
		const global = write(join(home, ".agents", "AGENTS.md"), "GLOBAL");
		mkdirSync(checkout);
		symlinkSync(secret, join(checkout, "AGENTS.md"));
		symlinkSync(global, join(checkout, "CLAUDE.md"));
		const dropped: [string, string, string | undefined][] = [];
		const onSkip = (path: string, reason: string, linkTarget?: string) => dropped.push([path, reason, linkTarget]);
		harnessContextFiles([file(join(checkout, "AGENTS.md"))], { cwd: checkout, foreignCode: false, home, onSkip });
		expect(dropped).toEqual([
			[join(checkout, "AGENTS.md"), "outside-checkout", secret],
			[join(checkout, "CLAUDE.md"), "user-global-link", global],
		]);
		// Someone else's branch: a link names its target, a plain file has none.
		write(join(checkout, "sub", "AGENTS.md"), "PLAIN");
		dropped.length = 0;
		harnessContextFiles([file(join(checkout, "AGENTS.md")), file(join(checkout, "sub", "AGENTS.md"))], { cwd: checkout, foreignCode: true, home, onSkip });
		expect(dropped).toEqual([
			[join(checkout, "AGENTS.md"), "foreign-code", secret],
			[join(checkout, "sub", "AGENTS.md"), "foreign-code", undefined],
		]);
	});
});

describe("isInsideDir", () => {
	it("does not mistake a sibling with a shared prefix for the dir", () => {
		expect(isInsideDir("/wt/task", "/wt/task")).toBe(true);
		expect(isInsideDir("/wt/task-sibling/x", "/wt/task")).toBe(false);
		expect(isInsideDir("/wt/..task/x", "/wt")).toBe(true);
	});
});

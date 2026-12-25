import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shared/agent-hooks", async (importActual) => ({
	...(await importActual<typeof import("../../shared/agent-hooks")>()),
	writeClaudeHooks: vi.fn(),
	writeCodexHooks: vi.fn(),
}));
vi.mock("../../shared/omp-status-extension", () => ({ writeOmpStatusExtension: vi.fn(() => "/omp") }));
vi.mock("../../shared/pi-status-extension", () => ({ writePiStatusExtension: vi.fn(() => "/pi") }));
vi.mock("../../bun/cursor-hooks", async (importActual) => ({
	...(await importActual<typeof import("../../bun/cursor-hooks")>()),
	writeCursorHooks: vi.fn(async () => ({ status: "installed", path: "/cursor" })),
}));
vi.mock("../../bun/claude-config-git", () => ({
	excludeTaskClaudeSettings: vi.fn(),
	excludeTaskCodexHooks: vi.fn(),
}));

import { writeClaudeHooks, writeCodexHooks } from "../../shared/agent-hooks";
import { resolveDev3Home } from "../../shared/dev3-home";
import { excludeTaskClaudeSettings, excludeTaskCodexHooks } from "../../bun/claude-config-git";
import { handleInstallHooks, handleRemoveCursorHooks } from "../commands/install-hooks";

describe("remove Cursor hooks command", () => {
	let root: string;
	beforeEach(() => { root = mkdtempSync(join(tmpdir(), "dev3-remove-cursor-")); });
	afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });

	it("removes managed user hooks without a running app or worktree context", async () => {
		const directory = join(root, ".cursor");
		mkdirSync(directory);
		const path = join(directory, "hooks.json");
		writeFileSync(path, JSON.stringify({ version: 1, theme: "custom", hooks: {
			stop: [{ command: "./audit.sh" }, { command: "/old/dev3 hook cursor-usage" }],
		} }));
		vi.spyOn(process.stdout, "write").mockImplementation(() => true);
		await handleRemoveCursorHooks(root);
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ version: 1, theme: "custom", hooks: { stop: [{ command: "./audit.sh" }] } });
	});
});

describe("install-hooks git exclusion", () => {
	const worktree = `${resolveDev3Home()}/worktrees/proj/abcd1234/worktree`;
	beforeEach(() => {
		vi.spyOn(process, "cwd").mockReturnValue(worktree);
		vi.spyOn(process.stdout, "write").mockImplementation(() => true);
		vi.spyOn(process.stderr, "write").mockImplementation(() => true);
		vi.mocked(writeClaudeHooks).mockReturnValue({ written: true, skippedSymlink: null });
		vi.mocked(writeCodexHooks).mockReturnValue(null);
		vi.mocked(excludeTaskClaudeSettings).mockClear();
		vi.mocked(excludeTaskCodexHooks).mockClear();
	});
	afterEach(() => { vi.restoreAllMocks(); });

	it("excludes both hook files it wrote", async () => {
		await handleInstallHooks();
		expect(excludeTaskClaudeSettings).toHaveBeenCalledWith(worktree);
		expect(excludeTaskCodexHooks).toHaveBeenCalledWith(worktree);
	});
});

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { load } from "js-toml";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { codexInstallReadRoots, ensureCodexConfig } from "../codex-config";

const WORKTREES = "/Users/testuser/.dev3.0/worktrees";
const SOCKETS = "/Users/testuser/.dev3.0/sockets";

const dirs: string[] = [];
function tmp(): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "codex-install-")));
	dirs.push(dir);
	return dir;
}
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function touch(path: string): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, "");
}

function filesystem(config: string): Record<string, unknown> {
	const parsed = load(config) as { permissions: { dev3: { filesystem: Record<string, unknown> } } };
	return parsed.permissions.dev3.filesystem;
}

describe.skipIf(process.platform === "win32")("codexInstallReadRoots", () => {
	describe("with HOME pointing at a fixture", () => {
		const savedHome = process.env.HOME;
		afterEach(() => {
			process.env.HOME = savedHome;
		});

		it("never grants home, its ancestors or ~/.codex itself", () => {
			const home = tmp();
			process.env.HOME = home;
			touch(join(home, ".codex", "codex"));
			touch(join(home, "codex"));
			expect(codexInstallReadRoots(join(home, ".codex", "codex"))).toEqual([]);
			expect(codexInstallReadRoots(join(home, "codex"))).toEqual([]);
			expect(codexInstallReadRoots(join(dirname(home), "nope"))).toEqual([]);
		});
	});
});

describe.skipIf(process.platform === "win32")("ensureCodexConfig codexInstallRoots", () => {
	it("never grants write to a root", () => {
		const before = filesystem(ensureCodexConfig(null, WORKTREES, SOCKETS));
		const after = filesystem(ensureCodexConfig(null, WORKTREES, SOCKETS, [], { codexInstallRoots: ["/opt/a/bin", "/opt/a/pkg"] }));
		const added = Object.keys(after).filter((key) => !(key in before));
		expect(added.sort()).toEqual(["/opt/a/bin", "/opt/a/pkg"]);
		for (const key of added) expect(after[key]).toBe("read");
		expect(Object.values(after).filter((mode) => mode === "write")).toHaveLength(
			Object.values(before).filter((mode) => mode === "write").length,
		);
	});
});

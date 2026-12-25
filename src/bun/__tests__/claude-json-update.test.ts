import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

import { acquireClaudeJsonLock, claudeJsonLockPath, updateClaudeJson } from "../claude-json-update";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function addKey(key: string) {
	return (data: Record<string, unknown>) => {
		const projects = (data.projects ?? {}) as Record<string, unknown>;
		if (projects[key]) return false;
		data.projects = { ...projects, [key]: { hasTrustDialogAccepted: true } };
		return true;
	};
}

function projectKeys(file: string): string[] {
	return Object.keys(JSON.parse(readFileSync(file, "utf-8")).projects ?? {}).sort();
}

/**
 * What Claude Code 2.1.310 does on every config save: take `<file>.lock` by
 * mkdir, read the file under it, write its own change, rename it into place.
 * `holdMs` widens the window between its read and its write.
 */
async function claudeLikeLockedSave(file: string, key: string, holdMs: number): Promise<void> {
	await mkdir(claudeJsonLockPath(file));
	try {
		const data = JSON.parse(await readFile(file, "utf-8"));
		await wait(holdMs);
		data.projects = { ...data.projects, [key]: { hasTrustDialogAccepted: true } };
		await writeFile(`${file}.claude.tmp`, JSON.stringify(data));
		await rename(`${file}.claude.tmp`, file);
	} finally {
		await rmdir(claudeJsonLockPath(file));
	}
}

describe("updateClaudeJson", () => {
	let dir = "";
	let file = "";

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "dev3-claude-json-"));
		file = join(dir, ".claude.json");
		writeFileSync(file, JSON.stringify({ oauthAccount: { id: "x" }, projects: { "/repo/a": { hasTrustDialogAccepted: true } } }));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("keeps a trust entry written while Claude Code holds its lock (#2034)", async () => {
		const claude = claudeLikeLockedSave(file, "/claude/own", 150);
		await wait(30);
		expect(await updateClaudeJson(file, addKey("/wt/new"))).toBe("written");
		await claude;

		expect(projectKeys(file)).toEqual(["/claude/own", "/repo/a", "/wt/new"]);
		expect(JSON.parse(readFileSync(file, "utf-8")).oauthAccount).toEqual({ id: "x" });
		expect(existsSync(claudeJsonLockPath(file))).toBe(false);
	});

	it("re-reads instead of clobbering a writer that ignores the lock", async () => {
		let calls = 0;
		const result = await updateClaudeJson(file, (data) => {
			calls++;
			if (calls === 1) {
				// Someone rewrote the file after our read; our copy is now stale.
				writeFileSync(file, JSON.stringify({ projects: { "/repo/a": {}, "/other/writer": {} }, extra: true }, null, 4));
			}
			return addKey("/wt/new")(data);
		});

		expect(result).toBe("written");
		expect(calls).toBe(2);
		expect(projectKeys(file)).toEqual(["/other/writer", "/repo/a", "/wt/new"]);
		expect(JSON.parse(readFileSync(file, "utf-8")).extra).toBe(true);
	});

	it("never rewrites a file it cannot parse", async () => {
		writeFileSync(file, "{ not json");
		expect(await updateClaudeJson(file, addKey("/wt/new"))).toBe("unparsable");
		expect(readFileSync(file, "utf-8")).toBe("{ not json");
	});
});

describe("acquireClaudeJsonLock", () => {
	let dir = "";
	let file = "";

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "dev3-claude-lock-"));
		file = join(dir, ".claude.json");
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("waits out the whole stale window for a live lock, then gives up leaving it in place", async () => {
		mkdirSync(claudeJsonLockPath(file));
		let clock = 0;
		const release = await acquireClaudeJsonLock(file, { now: () => clock, sleep: async (ms) => { clock += ms; } });

		expect(release).toBeNull();
		expect(existsSync(claudeJsonLockPath(file))).toBe(true);
	});
});

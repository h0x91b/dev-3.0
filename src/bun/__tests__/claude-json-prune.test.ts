import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sweepStaleClaudeTrustEntries } from "../claude-json-prune";

let dir: string;
let file: string;
const ROOT = "/home/u/.dev3.0/worktrees";
const live = `${ROOT}/proj/aaaaaaaa/worktree`;
const dead = `${ROOT}/proj/bbbbbbbb/worktree`;
const deadToo = `${ROOT}/proj/cccccccc/worktree`;

/** The same shapes `worktree-trust.ts` passes in. */
const normalize = (p: string) => p.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
const isUnderRoot = (p: string) => normalize(p).startsWith(`${normalize(ROOT)}/`);

function write(data: unknown): void {
	writeFileSync(file, JSON.stringify(data, null, 2));
}

function sweepOpts(overrides: Record<string, unknown> = {}) {
	return { files: [file], exists: (p: string) => p === live, ...overrides };
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dev3-prune-"));
	file = join(dir, ".claude.json");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("sweepStaleClaudeTrustEntries", () => {
	it("removes only dev3 entries whose directory is gone", () => {
		write({
			projects: {
				[live]: { hasTrustDialogAccepted: true },
				[dead]: { hasTrustDialogAccepted: true },
				[deadToo]: { hasTrustDialogAccepted: true },
				"/home/u/code/app": { hasTrustDialogAccepted: true },
			},
		});

		expect(sweepStaleClaudeTrustEntries(isUnderRoot, sweepOpts())).toEqual([
			{ file, removed: 2, skipped: null },
		]);
		expect(Object.keys(JSON.parse(readFileSync(file, "utf-8")).projects)).toEqual([live, "/home/u/code/app"]);
	});

	it("never touches a non-dev3 entry, even when its directory is gone", () => {
		write({ projects: { "/home/u/deleted-repo": { hasTrustDialogAccepted: true } } });

		expect(sweepStaleClaudeTrustEntries(isUnderRoot, sweepOpts())[0]!.removed).toBe(0);
		expect(JSON.parse(readFileSync(file, "utf-8")).projects["/home/u/deleted-repo"]).toBeTruthy();
	});

	it("leaves an unparsable file byte-identical", () => {
		const broken = '{"projects": {"a": ';
		writeFileSync(file, broken);

		expect(sweepStaleClaudeTrustEntries(isUnderRoot, sweepOpts())).toEqual([
			{ file, removed: 0, skipped: "unparsable" },
		]);
		expect(readFileSync(file, "utf-8")).toBe(broken);
	});

	it("keeps a concurrent Claude Code write instead of clobbering it", () => {
		write({ projects: { [live]: { hasTrustDialogAccepted: true }, [dead]: { hasTrustDialogAccepted: true } } });
		let calls = 0;
		// Simulate Claude Code rewriting the file between our read and our rename,
		// on every attempt, by touching it while we probe for existence.
		const exists = (p: string) => {
			calls++;
			utimesSync(file, new Date(), new Date(Date.now() + calls * 1000));
			return p === live;
		};

		expect(sweepStaleClaudeTrustEntries(isUnderRoot, sweepOpts({ exists }))).toEqual([
			{ file, removed: 0, skipped: "busy" },
		]);
		expect(JSON.parse(readFileSync(file, "utf-8")).projects[dead]).toBeTruthy();
	});
});


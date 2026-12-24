/** A frozen Canary must be visible: when it counts as frozen, and the one issue that says so. */

import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isFrozen, renderFrozenIssue, type CanaryState } from "../../shared/canary-freshness";

const LIVE = "b".repeat(40);
const HEAD = "a".repeat(40);
const state: CanaryState = { waiting: 3, since: "2026-12-24T06:00:00Z", liveSha: LIVE, headSha: HEAD, failed: [], stuckRuns: [], repoUrl: "https://github.com/h0x91b/dev-3.0" };

describe("frozen", () => {
	it("starts after two hours of waiting, and never while Canary is at main", () => {
		expect(isFrozen(state, Date.parse("2026-12-24T07:59:00Z"))).toBe(false);
		expect(isFrozen(state, Date.parse("2026-12-24T08:01:00Z"))).toBe(true);
		expect(isFrozen({ ...state, waiting: 0, since: null }, Date.parse("2027-01-01T00:00:00Z"))).toBe(false);
	});

	it("is explained with the failed jobs, the stuck run and what is waiting, and pings nobody", () => {
		const { body } = renderFrozenIssue({ ...state, failed: [{ name: "build-linux-arm64 / build", url: "https://job/1" }], stuckRuns: ["https://run/9"] });
		expect(body).toContain("[build-linux-arm64 / build](https://job/1) failed");
		expect(body).toContain("https://run/9");
		expect(body).toContain(`[3 commits](https://github.com/h0x91b/dev-3.0/compare/${LIVE}...${HEAD})`);
		expect(body).toContain("2026-12-24T06:00:00Z");
		expect(body).not.toMatch(/@\w/);
	});
});

const GH = `#!/bin/bash
case "$1 $2" in
  api*compare*) cat "$WORLD/compare" ;;
  api*jobs*) echo '[{"name":"build-win-x64 / build","url":"https://job/win"}]' ;;
  api*runs*) cat "$WORLD/runs" ;;
  "issue list") if [ -f "$WORLD/issue" ]; then jq -n --rawfile body "$WORLD/issue" '[{number: 7, body: $body}]'; else echo '[]'; fi ;;
  "issue create") echo "create" >> "$WORLD/writes"; printf %s "\${@: -1}" > "$WORLD/issue" ;;
  "issue edit") echo "edit" >> "$WORLD/writes"; printf %s "\${@: -1}" > "$WORLD/issue" ;;
  "issue close") echo "close" >> "$WORLD/writes"; rm "$WORLD/issue" ;;
  "label create") ;;
  *) echo "unexpected: $*" >&2; exit 64 ;;
esac
`;

describe.skipIf(process.platform === "win32")("report-canary-freshness.ts", () => {
	let world: string;
	let feed: Server;
	beforeEach(async () => {
		world = mkdtempSync(join(tmpdir(), "dev3-freshness-"));
		writeFileSync(join(world, "gh"), GH);
		chmodSync(join(world, "gh"), 0o755);
		feed = createServer((_, response) => response.end(JSON.stringify({ sha: LIVE })));
		await new Promise<void>((ready) => feed.listen(0, "127.0.0.1", ready));
	});
	afterEach(() => {
		feed.close();
		rmSync(world, { recursive: true, force: true });
	});

	const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
	const tick = (waiting: { waiting: number; since: string | null }) => {
		writeFileSync(join(world, "compare"), JSON.stringify(waiting));
		writeFileSync(join(world, "runs"), JSON.stringify([{ id: 100, status: "in_progress", conclusion: null, startedAt: hoursAgo(0) }, { id: 99, status: "completed", conclusion: "failure", startedAt: hoursAgo(1) }]));
		return new Promise<string>((done, fail) => {
			const child = spawn("bun", ["scripts/report-canary-freshness.ts"], {
				cwd: resolve(dirname(fileURLToPath(import.meta.url)), "../../.."),
				env: { ...process.env, PATH: `${world}:${process.env.PATH}`, WORLD: world, GITHUB_REPOSITORY: "h0x91b/dev-3.0", GITHUB_SHA: HEAD, GITHUB_RUN_ID: "100", DEV3_CANARY_FEED: `http://127.0.0.1:${(feed.address() as AddressInfo).port}` },
			});
			let output = "";
			child.stdout.on("data", (chunk) => (output += chunk));
			child.stderr.on("data", (chunk) => (output += chunk));
			child.on("close", (code) => (code === 0 ? done(output) : fail(new Error(output))));
		});
	};
	const writes = () => (existsSync(join(world, "writes")) ? readFileSync(join(world, "writes"), "utf8").trim().split("\n") : []);

	it("opens one issue, leaves it alone while nothing changes, updates it, and closes it", async () => {
		const since = hoursAgo(3);
		await tick({ waiting: 1, since: hoursAgo(1) });
		expect(writes()).toEqual([]);
		await tick({ waiting: 2, since });
		expect(readFileSync(join(world, "issue"), "utf8")).toContain("[build-win-x64 / build](https://job/win) failed");
		await tick({ waiting: 2, since });
		expect(writes()).toEqual(["create"]);
		await tick({ waiting: 4, since });
		expect(writes()).toEqual(["create", "edit"]);
		await tick({ waiting: 0, since: null });
		expect(writes()).toEqual(["create", "edit", "close"]);
	}, 60_000);
});

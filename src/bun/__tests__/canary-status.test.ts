/** A Canary run must say on its own page what failed and how many commits wait. */

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderCanaryStatus, type CanaryStatus } from "../../shared/canary-status";

const LIVE = "b".repeat(40);
const HEAD = "a".repeat(40);
const status: CanaryStatus = { waiting: 3, liveSha: LIVE, headSha: HEAD, failed: [], waitedFor: null, repoUrl: "https://github.com/h0x91b/dev-3.0" };

describe("renderCanaryStatus", () => {
	it("names the failed jobs and the waiting commits", () => {
		const failed = renderCanaryStatus({ ...status, failed: [{ name: "build-win-x64 / build", url: "https://job/win" }] });
		expect(failed.level).toBe("warning");
		expect(failed.line).toBe("Canary run failed: build-win-x64 / build. 3 commits wait, users stay on bbbbbbbbb.");
		expect(failed.summary).toContain("[build-win-x64 / build](https://job/win)");
		expect(failed.summary).toContain(`[3 commits](https://github.com/h0x91b/dev-3.0/compare/${LIVE}...${HEAD})`);
	});

	it("says why a run built nothing, and when there was nothing to build", () => {
		expect(renderCanaryStatus({ ...status, waiting: 1, waitedFor: 9 }).line).toBe("No Canary came out of this run: 1 commit wait, users stay on bbbbbbbbb. Run 9 is still building.");
		expect(renderCanaryStatus({ ...status, waiting: 0 }).line).toBe("Canary is up to date: every platform serves bbbbbbbbb.");
	});
});

const GH = `#!/bin/bash
[ -n "$GH_BROKEN" ] && { echo "HTTP 500" >&2; exit 1; }
case "$2" in
  */compare/*) echo 3 ;;
  */jobs*) echo '[{"name":"build-win-x64 / build","url":"https://job/win"}]' ;;
  */runs*) echo '[]' ;;
  *) echo "unexpected: $*" >&2; exit 64 ;;
esac
`;

describe.skipIf(process.platform === "win32")("report-canary-status.ts", () => {
	let world: string;
	let feed: Server;
	beforeEach(async () => {
		world = mkdtempSync(join(tmpdir(), "dev3-canary-status-"));
		writeFileSync(join(world, "gh"), GH, { mode: 0o755 });
		feed = createServer((_, response) => response.end(JSON.stringify({ sha: LIVE })));
		await new Promise<void>((ready) => feed.listen(0, "127.0.0.1", ready));
	});
	afterEach(() => {
		feed.close();
		rmSync(world, { recursive: true, force: true });
	});

	const report = (env: Record<string, string> = {}) =>
		new Promise<{ code: number | null; output: string }>((done) => {
			const child = spawn("bun", ["scripts/report-canary-status.ts"], {
				cwd: resolve(dirname(fileURLToPath(import.meta.url)), "../../.."),
				env: { ...process.env, PATH: `${world}:${process.env.PATH}`, GITHUB_REPOSITORY: "h0x91b/dev-3.0", GITHUB_SHA: HEAD, GITHUB_RUN_ID: "100", GITHUB_STEP_SUMMARY: join(world, "summary"), DEV3_CANARY_FEED: `http://127.0.0.1:${(feed.address() as AddressInfo).port}`, ...env },
			});
			let output = "";
			child.stdout.on("data", (chunk) => (output += chunk));
			child.stderr.on("data", (chunk) => (output += chunk));
			child.on("close", (code) => done({ code, output }));
		});

	it("writes the outcome to the run's page", async () => {
		const { code, output } = await report();
		expect(code, output).toBe(0);
		expect(output).toContain("::warning title=Canary::Canary run failed: build-win-x64 / build. 3 commits wait");
		expect(readFileSync(join(world, "summary"), "utf8")).toContain("https://job/win");
	}, 30_000);

	it("never turns a good Canary red because GitHub did not answer", async () => {
		const { code, output } = await report({ GH_BROKEN: "1" });
		expect(code, output).toBe(0);
		expect(output).toContain("could not be read");
		expect(existsSync(join(world, "summary"))).toBe(false);
	}, 30_000);
});

/**
 * Live-tmux integration test: runs a REAL tmux server on a throwaway socket
 * and exercises the TmuxClient methods end-to-end — the automatic grammar
 * safety net for the big-bang client migration. Excluded from the fast suite
 * (package.json `test` script) like the other slow e2e files; runs in CI/PR
 * via `bun run test:full`.
 *
 * The client's spawn seam is injected with a node:child_process adapter —
 * the vitest environment stubs the Bun global, so the project spawn wrapper
 * cannot start real processes here. spawnAttachedSession is the one method
 * not covered live (it needs a real Bun PTY); its argv construction is
 * covered by client.test.ts and the attach path by manual QA.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn as nodeSpawn, execFileSync } from "node:child_process";
import { Readable } from "node:stream";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TmuxClient } from "../client";
import { PANE_ID_FORMAT } from "../formats";

function tmuxOnPath(): string | null {
	try {
		const version = execFileSync("tmux", ["-V"], { encoding: "utf-8" }).trim();
		return /^tmux \d/.test(version) ? version : null;
	} catch {
		return null;
	}
}

const TMUX_VERSION = tmuxOnPath();
const SOCKET = `dev3-live-test-${process.pid}`;
const SESSION = "dev3-livetest";

// Bun-spawn-shaped adapter over node:child_process for the injected seam.
function liveSpawn(cmd: string[], opts?: { cwd?: string }) {
	const child = nodeSpawn(cmd[0], cmd.slice(1), { cwd: opts?.cwd, env: process.env });
	return {
		pid: child.pid ?? 0,
		kill: () => child.kill(),
		stdout: Readable.toWeb(child.stdout!),
		stderr: Readable.toWeb(child.stderr!),
		exited: new Promise<number>((resolve) => child.on("close", (code) => resolve(code ?? -1))),
	};
}

const client = new TmuxClient({ spawn: liveSpawn as never, socket: SOCKET });

let workDir = "";

describe.skipIf(!TMUX_VERSION)("TmuxClient against a live tmux server", () => {
	beforeAll(async () => {
		workDir = mkdtempSync(join(tmpdir(), "dev3-tmux-live-"));
		await client.newSessionDetached({ sessionName: SESSION, cwd: workDir, env: {}, command: "sh" });
		await client.splitWindow({ target: SESSION, orientation: "vertical", cwd: workDir, command: "sh" });
	});

	afterAll(async () => {
		// Killing every session shuts the throwaway server down with it.
		await client.killSession(SESSION, { bestEffort: true }).catch(() => {});
		// The pid-keyed socket FILE outlives the server unless we unlink it.
		await client.killServer({ socket: SOCKET });
		rmSync(workDir, { recursive: true, force: true });
	});

	it("sendKeys types into a pane and capturePane reads it back", async () => {
		const active = await client.activePaneId(SESSION);
		await client.sendKeys(active!, ["echo dev3-roundtrip-marker", "Enter"]);
		// Poll: the shell needs a moment to echo the output.
		let captured = "";
		for (let i = 0; i < 40 && !captured.includes("dev3-roundtrip-marker"); i++) {
			await new Promise((r) => setTimeout(r, 100));
			captured = await client.capturePane({ target: active!, escapes: true });
		}
		expect(captured).toContain("dev3-roundtrip-marker");
	});

	it("killPane removes exactly the targeted pane", async () => {
		const before = await client.listPanes(PANE_ID_FORMAT, { target: SESSION, scope: "session" });
		const victim = before[before.length - 1].paneId;
		await client.killPane(victim);
		const after = await client.listPanes(PANE_ID_FORMAT, { target: SESSION, scope: "session" });
		expect(after.map((p) => p.paneId)).not.toContain(victim);
		expect(after.length).toBe(before.length - 1);
	});
});

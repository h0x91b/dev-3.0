/**
 * Live tmux: a Shift-select quote (`> word …` + LF) may only reach a pane while its launch
 * wrapper's agent runs. The payload is the review's repro: pasted into a shell that does not
 * bracket pastes, `> victim.txt was changed` truncates victim.txt. Private socket; slow e2e.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawn as nodeSpawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buildCmdScript } from "../../rpc-handlers/shared-pure";
import { TmuxClient } from "../client";
import { TMUX_AGENT_LIVE_OPTION } from "../constants";
import { agentLiveFlag } from "../../agent-live-flag";

function tmuxOnPath(): boolean {
	try {
		return /^tmux \d/.test(execFileSync("tmux", ["-V"], { encoding: "utf-8" }));
	} catch {
		return false;
	}
}

const runnable = process.platform !== "win32" && tmuxOnPath();
const SOCKET = `dev3-test-quote-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const INNER_SOCKET = `${SOCKET}-inner`;
const SESSION = "dev3-quote-live";
const TOKEN = "quote-live-token";
const QUOTE = "> victim.txt was changed\n";
const root = runnable ? mkdtempSync(join(tmpdir(), "dev3-quote-live-")) : "";

function liveSpawn(cmd: string[], opts?: { cwd?: string }) {
	const child = nodeSpawn(cmd[0]!, cmd.slice(1), { cwd: opts?.cwd, env: process.env });
	return {
		pid: child.pid ?? 0,
		kill: () => child.kill(),
		stdout: Readable.toWeb(child.stdout!),
		stderr: Readable.toWeb(child.stderr!),
		exited: new Promise<number>((resolve) => child.on("close", (code) => resolve(code ?? -1))),
	};
}

const client = new TmuxClient({ spawn: liveSpawn as never, socket: SOCKET });

function tmux(...args: string[]): string {
	return execFileSync("tmux", ["-L", SOCKET, ...args], { encoding: "utf-8" }).trim();
}

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean, what: string, ms = 8_000): Promise<void> {
	for (const deadline = Date.now() + ms; Date.now() < deadline;) {
		if (check()) return;
		await settle(50);
	}
	throw new Error(`timed out waiting for ${what}`);
}

let dir = "";
const DEFAULT_FLAG = () => ({ tmuxBinary: client.binaryPath(), option: TMUX_AGENT_LIVE_OPTION });

function write(name: string, body: string): string {
	const path = join(dir, name);
	writeFileSync(path, body, { mode: 0o755 });
	return path;
}

/** A shell that brackets nothing and runs every line it reads: the worst case the guard must survive. */
function evalShell(): string {
	return write("eval-shell", ["#!/bin/bash", 'touch "$PWD/shell-ready"', 'while IFS= read -r line; do eval "$line"; done', ""].join("\n"));
}

/** Start the production run wrapper around `agent` in a fresh pane, with `evalShell` as the hand-over shell. */
/** `liveFlag: null` launches without the flag, as the launch decision does for a non-agent. */
function launch(agent: string, liveFlag: ReturnType<typeof agentLiveFlag> | null = DEFAULT_FLAG()): string {
	const wrapper = write(
		"run.sh",
		buildCmdScript(`bash ${agent}`, undefined, { keepShell: true, shellPath: evalShell(), agentLiveFlag: liveFlag ?? undefined }),
	);
	execFileSync("tmux", ["-L", SOCKET, "-f", "/dev/null", "new-session", "-d", "-s", SESSION, "-c", dir, "-x", "120", "-y", "30", `bash ${wrapper}`]);
	tmux("set-option", "-g", "@dev3_server_token", TOKEN);
	return tmux("display", "-p", "-t", SESSION, "#{pane_id}");
}

const guarded = (pane: string, requireFlag: boolean) =>
	client.sendKeysGuarded({
		pane,
		serverToken: TOKEN,
		session: SESSION,
		socket: SOCKET,
		chunks: [{ literal: QUOTE }],
		timeoutMs: 5_000,
		...(requireFlag ? { requirePaneFlag: TMUX_AGENT_LIVE_OPTION } : {}),
	});

const victim = () => readFileSync(join(dir, "victim.txt"), "utf-8");
const agentLive = (pane: string) => tmux("display", "-p", "-t", pane, `#{${TMUX_AGENT_LIVE_OPTION}}`);
const shellReady = () => existsSync(join(dir, "shell-ready"));

describe.skipIf(!runnable)("Shift-select quote guard against a live tmux server", () => {
	beforeEach(() => {
		dir = mkdtempSync(join(root, "case-"));
		writeFileSync(join(dir, "victim.txt"), "precious\n");
	});
	afterEach(() => {
		for (const socket of [INNER_SOCKET, SOCKET]) {
			try {
				execFileSync("tmux", ["-L", socket, "kill-server"], { stdio: "ignore" });
			} catch { /* already gone */ }
		}
	});
	afterAll(() => {
		rmSync(root, { recursive: true, force: true });
		// kill-server leaves the socket files behind; tmux keeps them under $TMUX_TMPDIR (default /tmp).
		const socketDir = join(process.env.TMUX_TMPDIR ?? "/tmp", `tmux-${process.getuid?.() ?? 0}`);
		for (const socket of [SOCKET, INNER_SOCKET]) rmSync(join(socketDir, socket), { force: true });
	});

	it("refuses the shell left behind once the agent exited — which would run the quote", async () => {
		const pane = launch(write("agent.sh", "#!/bin/bash\nexit 0\n"));
		await until(() => shellReady() && agentLive(pane) === "", "the hand-over shell");

		expect(await guarded(pane, true)).toEqual({ sent: false, inMode: false, refusedNoFlag: true });
		await settle(300);
		expect(victim()).toBe("precious\n");

		// Control: the same paste without the flag requirement runs as `> victim.txt …`.
		expect((await guarded(pane, false)).sent).toBe(true);
		await until(() => victim() === "", "the unguarded paste to truncate victim.txt");
	}, 20_000);

	// The agent never reads its input, so a quote pasted while it runs is still queued on the
	// tty when it exits. The wrapper drops it instead of handing it to the shell.
	it("drops a quote still queued on the tty when the agent exits, and the shell stays usable", async () => {
		const pane = launch(write("agent.sh", "#!/bin/bash\nsleep 2\n"));
		await until(() => agentLive(pane) === "1", "the agent to start");

		expect((await guarded(pane, true)).sent).toBe(true);
		await until(() => shellReady() && agentLive(pane) === "", "the hand-over shell", 10_000);
		await settle(500);
		expect(victim()).toBe("precious\n");

		tmux("send-keys", "-t", pane, "-l", 'echo alive > "$PWD/alive.txt"\n');
		await until(() => existsSync(join(dir, "alive.txt")), "the shell to run a typed line");
		expect(victim()).toBe("precious\n");
	}, 25_000);
});

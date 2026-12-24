/**
 * The launch check of dev3's mod with the env a real launch passes, down to the processes it starts: an executable that
 * stands in for Claude, every folder disposable. `Bun.spawn` is Node's here; both refuse a value with a null byte.
 */
import { spawn as nodeSpawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ commandLine: "", task: null as unknown, warnings: [] as unknown[] }));
const home = vi.hoisted(() => `${process.env.TMPDIR ?? "/tmp"}/claude-mod-env-home-${process.pid}-${Date.now()}`);
vi.mock("bun:ffi", () => ({ dlopen: vi.fn(), FFIType: {}, suffix: "dylib", ptr: vi.fn(), CString: class {}, JSCallback: class {} }));
vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../paths", async (original) => ({ ...(await original<object>()), DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), error: vi.fn(), warn: (...line: unknown[]) => { world.warnings.push(line); } }) }));
vi.mock("../hook-cli-capability", () => ({ hookCliSupports: vi.fn(async () => true) }));
vi.mock("../settings", async (original) => ({ ...(await original<object>()), loadSettings: vi.fn(async () => ({})) }));
vi.mock("../agents", async (original) => ({ ...(await original<object>()), getAllAgents: vi.fn(async () => [{ id: "builtin-claude", name: "Claude", baseCommand: "claude" }]) }));
vi.mock("../project-storage-live", () => ({ liveStorage: (project: unknown) => project }));
vi.mock("../data", async (original) => ({
	...(await original<object>()),
	getProject: vi.fn(async () => ({ id: "p1", name: "Proj", path: "/repo" })),
	getTask: vi.fn(async (_project: unknown, id: string) => (id === "src" ? { id: "src", projectId: "p1", seq: 1, status: "in-progress" } : world.task)),
}));
vi.mock("../cli-socket/task-resolution", async (original) => ({
	...(await original<object>()),
	withQualifiedTaskRef: async (params: object) => params,
	resolveTaskFromParams: async () => ({ project: { id: "p1", name: "Proj" }, task: world.task }),
}));
vi.mock("../agent-message-target", () => ({ resolveMainAgentTarget: vi.fn(async () => ({ ok: true, paneId: "%1", author: null })), addressedAgentRefusal: vi.fn(async () => null) }));
vi.mock("../scheduled-message-author", () => ({ paneAgentProcess: vi.fn(async () => ({ command: world.commandLine, pid: 4242 })) }));
const typeIntoTerminal = vi.hoisted(() => vi.fn(async (_typed: { text: string }) => ({ kind: "typed" })));
vi.mock("../message-offers/terminal", () => ({ canTypeIntoTerminals: () => true, mainTerminalAgent: async () => null, typeIntoTerminal }));
vi.mock("../agent-process-signature", () => ({ readAgentProcessSignature: vi.fn(async () => "4242@then"), isSameAgentProcess: vi.fn(async () => true) }));

import { claudeApiProfileEnvKeys, ENV_UNSET } from "../../shared/agent-accounts";
import { readClaudeInboxLink } from "../../shared/claude-inbox";
import type { Task } from "../../shared/types";
import { resetClaudeInboxForTests, setClaudeInboxEndpoint } from "../claude-inbox";
import { claudeModPresence } from "../claude-mod-launch";
import { claudeModRefusal, resetClaudeModValidationForTests } from "../claude-mod-preflight";
import { deliverClaudePeerMessage, resetClaudePeerDeliveryForTests, resolveClaudePeerRoute } from "../claude-peer-delivery";
import { offerHost, sendOffer, viewOffer } from "../message-offers/service";
import { applyAgentHooksToCommand } from "../rpc-handlers/tmux-pty/task-launch";
import { spawn } from "../spawn";
import { FakeClaudeSession } from "./fixtures/fake-claude-session";

const SESSION = "cccccccc-1111-4111-8111-111111111111";
const HOST = { ANTHROPIC_BASE_URL: "https://host.invalid", ANTHROPIC_API_KEY: "host-key" };
/** What an account switch leaves in every launch env: each profile variable it does not set is taken away. */
const cleared = () => Object.fromEntries(claudeApiProfileEnvKeys().map((key) => [key, ENV_UNSET]));

let root = "";
let bin = "";
let claude = "";
let folder = "";
let session: FakeClaudeSession | null = null;
const bunSpawn = Bun.spawn;

/** Each call's own environment, in order. */
const seen = (): { args: string; env: Record<string, string> }[] =>
	!existsSync(join(bin, "calls")) ? [] : readFileSync(join(bin, "calls"), "utf8").split("=== ").slice(1).map((call) => {
		const [args, ...lines] = call.trimEnd().split("\n");
		return { args: args!, env: Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])) };
	});
const launch = (command: string, env: Record<string, string> = cleared()) => applyAgentHooksToCommand(folder, "claude", command, { env });

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "claude-mod-env-"));
	bin = join(root, "bin");
	claude = join(bin, "claude");
	folder = join(root, "worktree");
	for (const dir of [bin, folder, home]) mkdirSync(dir, { recursive: true });
	writeFileSync(claude, `#!/bin/sh
here=$(dirname "$0")
{ echo "=== $*"; env; } >> "$here/calls"
case "$*" in
	--version) echo "2.1.355 (Claude Code)" ;;
	"--plugin-dir "*" plugin list --json") printf '[{"installPath":"%s","enabled":true}]' "$2" ;;
	"plugin validate "*) [ ! -e "$here/refuses-code" ] ;;
	*) exit 64 ;;
esac
`);
	chmodSync(claude, 0o755);
	vi.stubEnv("DEV3_HOME", home);
	vi.stubEnv("HOME", root);
	vi.stubEnv("TMPDIR", root);
	vi.stubEnv("DEV3_TEST_ROOT", root);
	for (const [key, value] of Object.entries({ ...HOST, CLAUDE_CONFIG_DIR: join(root, "host-account") })) vi.stubEnv(key, value);
	(Bun as { spawn: unknown }).spawn = ([program, ...args]: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => {
		const child = nodeSpawn(program!, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"] });
		return { pid: child.pid, stdout: Readable.toWeb(child.stdout), stderr: Readable.toWeb(child.stderr), exited: new Promise((resolve) => child.on("close", resolve)), kill: () => child.kill("SIGKILL") };
	};
	world.warnings = [];
	resetClaudeModValidationForTests();
});
afterEach(() => {
	session?.end();
	session = null;
	resetClaudeInboxForTests();
	resetClaudePeerDeliveryForTests();
	(Bun as { spawn: unknown }).spawn = bunSpawn;
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe.skipIf(process.platform === "win32")("a Claude launch whose account clears variables", () => {
	it.each([["start", `--session-id ${SESSION}`], ["resume", `--resume ${SESSION}`]])("gets the mod on %s, asked in the environment the session will have", async (_what, flags) => {
		const command = await launch(`${claude} ${flags}`, { ...cleared(), ANTHROPIC_MODEL: "own-model", PROJECT_FLAG: "on" });
		expect(command).toMatch(/ --plugin-dir \S+\/agent-hooks\/claude-mod-[0-9a-f]{12} /);
		expect(claudeModPresence(null, SESSION)).toBe("loaded");
		const asked = seen().filter(({ args }) => args !== "--version");
		expect(asked.map(({ args }) => args.replace(/\S*claude-mod-\S+/, "MOD"))).toEqual(["--plugin-dir MOD plugin list --json", "plugin validate MOD"]);
		for (const { env } of asked) {
			expect(env).toMatchObject({ ANTHROPIC_MODEL: "own-model", PROJECT_FLAG: "on", PATH: process.env.PATH, HOME: root });
			for (const gone of ["ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR"]) expect(env).not.toHaveProperty(gone);
		}
	});

	it("still inherits what the launch says nothing about", async () => {
		await launch(`${claude} --session-id ${SESSION}`, {});
		expect(seen().pop()!.env).toMatchObject({ ANTHROPIC_BASE_URL: HOST.ANTHROPIC_BASE_URL, CLAUDE_CONFIG_DIR: join(root, "host-account") });
	});

	it("still goes without the mod when Claude refuses its code", async () => {
		writeFileSync(join(bin, "refuses-code"), "");
		const command = `${claude} --resume ${SESSION}`;
		expect(await launch(command)).toBe(command);
		expect(claudeModPresence(command, SESSION)).toBe("broken");
	});

	it("reads the downloaded policy of the account the session will use, not of the host's", async () => {
		const policy = (dir: string) => {
			mkdirSync(join(root, dir), { recursive: true });
			writeFileSync(join(root, dir, "remote-settings.json"), '{"disableSideloadFlags":true}');
		};
		policy("host-account");
		expect(await claudeModRefusal(claude, "/mod", cleared())).toBeNull();
		policy(".claude");
		expect(await claudeModRefusal(claude, "/mod", cleared())).toBe("policy");
	});

	it("names the variable it could not pass on, never its value", async () => {
		expect(await launch(`${claude} --session-id ${SESSION}`, { ANTHROPIC_API_KEY: "sk-secret\0tail" })).not.toContain("--plugin-dir");
		const log = JSON.stringify(world.warnings);
		expect(log).toContain("ANTHROPIC_API_KEY");
		expect(log).not.toMatch(/sk-secret|tail/);
	});

	it("carries another task's message as a peer's, and leaves a card's Send to the keyboard", async () => {
		world.commandLine = await launch(`${claude} --session-id ${SESSION}`);
		world.task = {
			id: "dst", projectId: "p1", seq: 2, title: "T", status: "in-progress", agentId: "builtin-claude", worktreePath: folder, statusEnteredAt: "2026-12-22T10:00:00Z",
			sessionState: { panes: [{ paneId: "%1", agentCmd: "claude", sessionId: SESSION, agentId: null, configId: null, main: true }] },
		};
		const task = world.task as Task;
		setClaudeInboxEndpoint(`${home}/sockets/test.sock`);
		// Only a session that was started with the mod runs it.
		if (world.commandLine.includes("--plugin-dir")) session = await new FakeClaudeSession("dst", "%1", SESSION).start(root);
		await vi.waitFor(() => expect(readClaudeInboxLink(SESSION, home)).not.toBeNull(), { interval: 5 });

		const source = { projectId: "p1", taskId: "src" };
		const offer = await offerHost(source).call({ task: "seq:2", message: "You may push." });
		if (!offer.ok) throw new Error(offer.error);
		expect((await viewOffer(source, offer.offerId)).recipient.terminal).toBe("typed");
		expect((await sendOffer(source, offer.offerId)).state).toMatchObject({ kind: "typed" });
		expect(typeIntoTerminal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: "You may push." }));

		const route = await resolveClaudePeerRoute(task, { kind: "agent" }, null);
		if (route.kind !== "mod") throw new Error(`routed to ${JSON.stringify(route)}`);
		await deliverClaudePeerMessage(task, route, { id: crypto.randomUUID(), text: "Handing this over." });
		expect(session!.read).toEqual(["Handing this over."]);
		expect(session!.submissions.map(({ asUser }) => asUser)).toEqual([undefined]);
	});
});

it("takes a cleared variable out of any child's environment and leaves the caller's record alone", async () => {
	const env = { ANTHROPIC_BASE_URL: ENV_UNSET, KEPT: "1" };
	const child = spawn(["/usr/bin/env"], { env, stdout: "pipe" });
	const lines = (await new Response(child.stdout as ReadableStream).text()).split("\n");
	expect(lines).toContain("KEPT=1");
	expect(lines.filter((line) => line.startsWith("ANTHROPIC_BASE_URL"))).toEqual([]);
	expect(env.ANTHROPIC_BASE_URL).toBe(ENV_UNSET);
});

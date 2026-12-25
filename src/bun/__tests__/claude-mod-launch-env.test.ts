/**
 * The launch check of dev3's mod with the env a real launch passes, down to the processes it starts: an executable that
 * stands in for Claude, every folder disposable. `Bun.spawn` is Node's here; both refuse a value with a null byte.
 */
import { spawn as nodeSpawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import { resetClaudeModValidationForTests } from "../claude-mod-preflight";
import { applyAgentHooksToCommand } from "../rpc-handlers/tmux-pty/task-launch";

const SESSION = "cccccccc-1111-4111-8111-111111111111";
const HOST = { ANTHROPIC_BASE_URL: "https://host.invalid", ANTHROPIC_API_KEY: "host-key" };
/** What an account switch leaves in every launch env: each profile variable it does not set is taken away. */
const cleared = () => Object.fromEntries(claudeApiProfileEnvKeys().map((key) => [key, ENV_UNSET]));

let root = "";
let bin = "";
let claude = "";
let folder = "";
const bunSpawn = Bun.spawn;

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
	(Bun as { spawn: unknown }).spawn = bunSpawn;
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe.skipIf(process.platform === "win32")("a Claude launch whose account clears variables", () => {
	it("names the variable it could not pass on, never its value", async () => {
		expect(await launch(`${claude} --session-id ${SESSION}`, { ANTHROPIC_API_KEY: "sk-secret\0tail" })).not.toContain("--plugin-dir");
		const log = JSON.stringify(world.warnings);
		expect(log).toContain("ANTHROPIC_API_KEY");
		expect(log).not.toMatch(/sk-secret|tail/);
	});
});


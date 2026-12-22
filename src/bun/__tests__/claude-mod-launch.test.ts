/** When a Claude launch gets dev3's mod, and that every doubt leaves the command as it was. */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("bun:ffi", () => ({ dlopen: vi.fn(), FFIType: {}, suffix: "dylib", ptr: vi.fn(), CString: class {}, JSCallback: class {} }));
vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../hook-cli-capability", () => ({ hookCliSupports: vi.fn() }));
vi.mock("../claude-version", () => ({ detectClaudeVersion: vi.fn() }));
vi.mock("../spawn", () => ({ spawn: vi.fn(), spawnSync: vi.fn(() => ({ exitCode: 1, stdout: "", stderr: "" })) }));

import { readClaudeInboxLink, writeClaudeInboxLink } from "../../shared/claude-inbox";
import { setupAgentHooks } from "../agent-hooks";
import { claudePolicyFiles, policyMentionsSideloading, resetClaudeModValidationForTests } from "../claude-mod-preflight";
import { detectClaudeVersion } from "../claude-version";
import { hookCliSupports } from "../hook-cli-capability";
import { applyAgentHooksToCommand } from "../rpc-handlers/tmux-pty/task-launch";
import { spawn } from "../spawn";

let home = "";
let folder = "";
let config = "";
const before = process.env.DEV3_HOME;
/** What `claude --plugin-dir <dir> plugin list --json` answers. */
let list: (dir: string) => { exitCode: number; stdout: string; stderr?: string };
/** The exit code of `claude plugin validate <dir>`. */
let validateExit = 0;
const loaded = (dir: string) => ({ exitCode: 0, stdout: JSON.stringify([{ id: "dev3-inbox@inline", installPath: dir, enabled: true }]) });
const launch = (program = "claude") => setupAgentHooks(folder, "claude", { program, env: { CLAUDE_CONFIG_DIR: config } });
const flag = async () => (await launch())?.flag;
const validations = () => vi.mocked(spawn).mock.calls.filter(([argv]) => (argv as string[])[2] === "validate").length;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "claude-mod-launch-"));
	folder = join(home, "worktrees", "p", "t", "worktree");
	config = join(home, "account");
	mkdirSync(folder, { recursive: true });
	mkdirSync(config);
	process.env.DEV3_HOME = home;
	list = loaded;
	validateExit = 0;
	resetClaudeModValidationForTests();
	vi.mocked(hookCliSupports).mockResolvedValue(true);
	vi.mocked(detectClaudeVersion).mockResolvedValue({ major: 2, minor: 1, patch: 352 });
	vi.mocked(spawn).mockReset().mockImplementation(((argv: string[]) => {
		const { exitCode, stdout, stderr = "" } = argv[2] === "validate" ? { exitCode: validateExit, stdout: "" } : list(argv[2]!);
		return { stdout: new Response(stdout).body, stderr: new Response(stderr).body, exited: Promise.resolve(exitCode), kill: vi.fn() };
	}) as never);
});
afterEach(() => {
	if (before === undefined) delete process.env.DEV3_HOME;
	else process.env.DEV3_HOME = before;
	rmSync(home, { recursive: true, force: true });
});

describe("a Claude launch", () => {
	it("gets the mod once Claude itself says it loads and runs it, under the launch's own account", async () => {
		const got = await flag();
		expect(got).toMatch(new RegExp(`^--plugin-dir ${home}/data/agent-hooks/claude-mod-[0-9a-f]{12}$`));
		expect(existsSync(got!.split(" ")[1]!)).toBe(true);
		expect(spawn).toHaveBeenCalledWith(["claude", "--plugin-dir", got!.split(" ")[1], "plugin", "list", "--json"], expect.objectContaining({ env: { CLAUDE_CONFIG_DIR: config } }));
		expect(spawn).toHaveBeenCalledWith(["claude", "plugin", "validate", got!.split(" ")[1]], expect.objectContaining({ env: { CLAUDE_CONFIG_DIR: config } }));
	});

	it.each([
		["an older Claude", "unsupported", () => vi.mocked(detectClaudeVersion).mockResolvedValue({ major: 2, minor: 1, patch: 351 })],
		["an unknown version", "unsupported", () => vi.mocked(detectClaudeVersion).mockResolvedValue(null)],
		["a hook CLI of another dev3", "unsupported", () => vi.mocked(hookCliSupports).mockResolvedValue(false)],
		["a policy in the account's downloaded settings", "policy", () => writeFileSync(join(config, "remote-settings.json"), '{"settings":{"disableSideloadFlags":true}}')],
		["a policy only Claude knows of", "policy", () => { list = () => ({ exitCode: 1, stdout: "", stderr: "Ask your administrator to remove disableSideloadFlags from managed settings" }); }],
		["a Claude that exits on the flag", "unknown", () => { list = () => ({ exitCode: 1, stdout: "" }); }],
		["a Claude that lists it as disabled", "unknown", () => { list = (dir) => ({ exitCode: 0, stdout: JSON.stringify([{ installPath: dir, enabled: false }]) }); }],
		["an answer that is no JSON", "unknown", () => { list = () => ({ exitCode: 0, stdout: "Error" }); }],
		["code this Claude refuses, though it lists it as enabled", "broken", () => { validateExit = 1; }],
	])("stays as it was with %s, and says why: %s", async (_what, modRefused, arrange) => {
		arrange();
		expect(await launch()).toEqual({ modRefused });
	});

	it("asks about the code once per Claude and mod, and about the policy at every launch", async () => {
		await launch();
		expect(await launch()).toHaveProperty("flag");
		expect(validations()).toBe(1);
		list = () => ({ exitCode: 1, stdout: "", stderr: "disableSideloadFlags" });
		expect(await launch()).toEqual({ modRefused: "policy" });
	});

	it.each(["my-claude-wrapper", "npx", "'/opt/my", "claude-next"])("never adds a flag to %s", async (program) => {
		expect(await launch(program)).toEqual({ modRefused: "unsupported" });
		expect(spawn).not.toHaveBeenCalled();
	});
});

it("never leaves a session resumed without the mod looking connected through its earlier process", async () => {
	const session = "aaaaaaaa-1111-4111-8111-111111111111";
	writeClaudeInboxLink(session, { protocol: 1, taskId: "t1", paneId: "%1" }, home);
	validateExit = 1;
	const command = `claude --resume ${session}`;
	expect(await applyAgentHooksToCommand(folder, "claude", command, { env: { CLAUDE_CONFIG_DIR: config } })).toBe(command);
	expect(readClaudeInboxLink(session, home)).toBeNull();
});

it("finds the key in any policy file, a drop-in and a binary one included", () => {
	const managed = join(home, "managed");
	mkdirSync(join(managed, "managed-settings.d"), { recursive: true });
	const files = () => claudePolicyFiles(config, "linux", managed);
	expect(policyMentionsSideloading(files())).toBe(false);
	writeFileSync(join(managed, "managed-settings.d", "10-corp.json"), Buffer.concat([Buffer.from([0, 255, 1]), Buffer.from("disableSideloadFlags")]));
	expect(policyMentionsSideloading(files())).toBe(true);
});

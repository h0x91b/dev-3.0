/** When a Claude launch gets dev3's mod, and that every doubt leaves the command as it was. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("bun:ffi", () => ({ dlopen: vi.fn(), FFIType: {}, suffix: "dylib", ptr: vi.fn(), CString: class {}, JSCallback: class {} }));
vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../hook-cli-capability", () => ({ hookCliSupports: vi.fn() }));
vi.mock("../claude-version", () => ({ detectClaudeVersion: vi.fn() }));
vi.mock("../settings", async (original) => ({ ...(await original<typeof import("../settings")>()), loadSettings: vi.fn() }));
// Its git calls are not what these tests count.
vi.mock("../claude-config-git", () => ({ excludeTaskClaudeSettings: vi.fn() }));
vi.mock("../spawn", () => ({ spawn: vi.fn(), spawnSync: vi.fn(() => ({ exitCode: 1, stdout: "", stderr: "" })) }));

import { readClaudeInboxLink, writeClaudeInboxLink } from "../../shared/claude-inbox";
import { CLAUDE_LIFECYCLE_REPORT } from "../../shared/claude-lifecycle";
import { buildClaudeMod } from "../../shared/claude-mod";
import { setupAgentHooks } from "../agent-hooks";
import { claudeModPresence } from "../claude-mod-launch";
import { claudePolicyFiles, policyForbidsSideloading, resetClaudeModValidationForTests } from "../claude-mod-preflight";
import { detectClaudeVersion } from "../claude-version";
import { hookCliSupports } from "../hook-cli-capability";
import { applyAgentHooksToCommand } from "../rpc-handlers/tmux-pty/task-launch";
import { spawn, spawnSync } from "../spawn";
import { loadSettings } from "../settings";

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
	vi.mocked(hookCliSupports).mockReset().mockResolvedValue(true);
	vi.mocked(loadSettings).mockResolvedValue({} as never);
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
		["an unknown version", "unknown", () => vi.mocked(detectClaudeVersion).mockResolvedValue(null)],
		["a hook CLI of another dev3", "cli", () => vi.mocked(hookCliSupports).mockResolvedValue(false)],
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

	it("asks once more when Claude gives no answer, and only once", async () => {
		const answers = vi.mocked(spawn).getMockImplementation()!;
		const silent = () => { throw new Error("no answer"); };
		vi.mocked(spawn).mockImplementationOnce(silent);
		expect(await launch()).toHaveProperty("flag");
		vi.mocked(spawn).mockClear().mockImplementation(silent);
		expect(await launch()).toEqual({ modRefused: "unknown" });
		expect(spawn).toHaveBeenCalledTimes(2);
		vi.mocked(spawn).mockClear().mockImplementation(answers);
		list = () => ({ exitCode: 1, stdout: "", stderr: "disableSideloadFlags" });
		expect(await launch()).toEqual({ modRefused: "policy" });
		expect(spawn, "a refusal is an answer").toHaveBeenCalledTimes(1);
	});

	it("asks for the version once more when the first probe gives none", async () => {
		vi.mocked(detectClaudeVersion).mockResolvedValueOnce(null);
		expect(await launch()).toHaveProperty("flag");
	});

	it("asks about the code once per Claude and mod, and about the policy at every launch", async () => {
		await launch();
		expect(await launch()).toHaveProperty("flag");
		expect(validations()).toBe(1);
		list = () => ({ exitCode: 1, stdout: "", stderr: "disableSideloadFlags" });
		expect(await launch()).toEqual({ modRefused: "policy" });
	});

	it("watches the session only when the comparison is on and the hook CLI can carry it", async () => {
		const watching = async () => readFileSync(join((await flag())!.split(" ")[1]!, "hooks/register.js"), "utf8").includes("session.state");
		expect(await watching()).toBe(false);
		expect(buildClaudeMod({ lifecycleShadow: false })).toEqual(buildClaudeMod());
		expect(JSON.stringify(buildClaudeMod())).not.toMatch(/lifecycle|session\.(state|stop|end|load)|turn\./);
		vi.mocked(loadSettings).mockResolvedValue({ claudeLifecycleShadow: true } as never);
		expect(await watching()).toBe(true);
		vi.mocked(hookCliSupports).mockImplementation(async (method) => method !== CLAUDE_LIFECYCLE_REPORT);
		expect(await watching()).toBe(false);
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

it("starts Claude with its usual command when the check of the mod hangs, after two short waits", async () => {
	vi.useFakeTimers();
	const kill = vi.fn();
	try {
		vi.mocked(spawn).mockImplementation((() => ({ stdout: new ReadableStream(), stderr: new ReadableStream(), exited: new Promise(() => {}), kill })) as never);
		const started = applyAgentHooksToCommand(folder, "claude", "claude --model x 'go'", { env: { CLAUDE_CONFIG_DIR: config } });
		await vi.advanceTimersByTimeAsync(6_000);
		expect(await started).toBe("claude --model x 'go'");
		expect(kill).toHaveBeenCalledTimes(2);
	} finally {
		vi.useRealTimers();
	}
});

it("finds the key in any policy file, a drop-in and a binary one included", () => {
	const managed = join(home, "managed");
	mkdirSync(join(managed, "managed-settings.d"), { recursive: true });
	const files = () => claudePolicyFiles(config, "linux", managed);
	expect(policyForbidsSideloading(files())).toBe(false);
	writeFileSync(join(managed, "managed-settings.d", "10-corp.json"), Buffer.concat([Buffer.from([0, 255, 1]), Buffer.from("disableSideloadFlags")]));
	expect(policyForbidsSideloading(files())).toBe(true);
});

it("reads an explicit false as permission, in JSON and in a device manager's plist, and nothing else", () => {
	const file = join(home, "policy");
	const forbids = (content: string) => {
		writeFileSync(file, content);
		return policyForbidsSideloading([file]);
	};
	expect(forbids('{"disableSideloadFlags": false}')).toBe(false);
	expect(forbids("<key>disableSideloadFlags</key>\n\t<false/>")).toBe(false);
	expect(forbids('{"disableSideloadFlags": true}')).toBe(true);
	expect(forbids('{"disableSideloadFlags": "false"}')).toBe(true);
	expect(forbids('{"a":{"disableSideloadFlags":false},"b":{"disableSideloadFlags":true}}')).toBe(true);
	expect(forbids("<key>disableSideloadFlags</key><true/>")).toBe(true);
	expect(forbids("bplist00 disableSideloadFlags"), "a plist nobody could read").toBe(true);
	vi.mocked(spawnSync).mockReturnValueOnce({ exitCode: 0, stdout: "<key>disableSideloadFlags</key><false/>" } as never);
	expect(forbids("bplist00 disableSideloadFlags")).toBe(false);
});

describe("the reason a session started without the mod", () => {
	const session = "bbbbbbbb-1111-4111-8111-111111111111";
	const start = () => applyAgentHooksToCommand(folder, "claude", `claude --session-id ${session}`, { env: { CLAUDE_CONFIG_DIR: config } });
	const hooksCannotBeWritten = () => writeFileSync(join(folder, ".claude"), "a file where the folder belongs");

	it.each([
		["code Claude refuses", "broken", () => { validateExit = 1; }],
		["a check without an answer", "unknown", () => { list = () => ({ exitCode: 1, stdout: "" }); }],
		["a policy", "policy", () => { list = () => ({ exitCode: 1, stdout: "", stderr: "disableSideloadFlags" }); }],
		["a hook CLI of another dev3", "cli", () => vi.mocked(hookCliSupports).mockResolvedValue(false)],
		["an older Claude beside a hook CLI of another dev3", "none", () => { vi.mocked(hookCliSupports).mockResolvedValue(false); vi.mocked(detectClaudeVersion).mockResolvedValue({ major: 2, minor: 1, patch: 351 }); }],
		["an older Claude", "none", () => vi.mocked(detectClaudeVersion).mockResolvedValue({ major: 2, minor: 1, patch: 351 })],
		["hooks that could not be written", "unknown", hooksCannotBeWritten],
		["hooks that could not be written for an older Claude", "none", () => { hooksCannotBeWritten(); vi.mocked(detectClaudeVersion).mockResolvedValue({ major: 2, minor: 1, patch: 351 }); }],
	])("is noted for %s: %s", async (_what, expected, arrange) => {
		arrange();
		expect(await start()).not.toContain("--plugin-dir");
		expect(claudeModPresence(`claude --session-id ${session}`, session)).toBe(expected);
	});
});

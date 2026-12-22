/** When a Claude launch gets dev3's mod, and that every doubt leaves the command as it was. */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../hook-cli-capability", () => ({ hookCliSupports: vi.fn() }));
vi.mock("../claude-version", () => ({ detectClaudeVersion: vi.fn() }));
vi.mock("../spawn", () => ({ spawn: vi.fn(), spawnSync: vi.fn(() => ({ exitCode: 1, stdout: "", stderr: "" })) }));

import { setupAgentHooks } from "../agent-hooks";
import { claudePolicyFiles, policyMentionsSideloading } from "../claude-mod-preflight";
import { detectClaudeVersion } from "../claude-version";
import { hookCliSupports } from "../hook-cli-capability";
import { spawn } from "../spawn";

let home = "";
let folder = "";
let config = "";
const before = process.env.DEV3_HOME;
/** What `claude --plugin-dir <dir> plugin list --json` answers. */
let list: (dir: string) => { exitCode: number; stdout: string };
const loaded = (dir: string) => ({ exitCode: 0, stdout: JSON.stringify([{ id: "dev3-inbox@inline", installPath: dir, enabled: true }]) });
const flag = async (program = "claude") => (await setupAgentHooks(folder, "claude", { program, env: { CLAUDE_CONFIG_DIR: config } }))?.flag;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "claude-mod-launch-"));
	folder = join(home, "worktrees", "p", "t", "worktree");
	config = join(home, "account");
	mkdirSync(folder, { recursive: true });
	mkdirSync(config);
	process.env.DEV3_HOME = home;
	list = loaded;
	vi.mocked(hookCliSupports).mockResolvedValue(true);
	vi.mocked(detectClaudeVersion).mockResolvedValue({ major: 2, minor: 1, patch: 352 });
	vi.mocked(spawn).mockReset().mockImplementation(((argv: string[]) => {
		const { exitCode, stdout } = list(argv[2]!);
		return { stdout: new Response(stdout).body, exited: Promise.resolve(exitCode), kill: vi.fn() };
	}) as never);
});
afterEach(() => {
	if (before === undefined) delete process.env.DEV3_HOME;
	else process.env.DEV3_HOME = before;
	rmSync(home, { recursive: true, force: true });
});

describe("a Claude launch", () => {
	it("gets the mod once Claude itself says it loads it, under the launch's own account", async () => {
		const got = await flag();
		expect(got).toMatch(new RegExp(`^--plugin-dir ${home}/data/agent-hooks/claude-mod-[0-9a-f]{12}$`));
		expect(existsSync(got!.split(" ")[1]!)).toBe(true);
		expect(spawn).toHaveBeenCalledExactlyOnceWith(["claude", "--plugin-dir", got!.split(" ")[1], "plugin", "list", "--json"], expect.objectContaining({ env: { CLAUDE_CONFIG_DIR: config } }));
	});

	it.each([
		["an older Claude", () => vi.mocked(detectClaudeVersion).mockResolvedValue({ major: 2, minor: 1, patch: 351 })],
		["an unknown version", () => vi.mocked(detectClaudeVersion).mockResolvedValue(null)],
		["a hook CLI of another dev3", () => vi.mocked(hookCliSupports).mockResolvedValue(false)],
		["a policy in the account's downloaded settings", () => writeFileSync(join(config, "remote-settings.json"), '{"settings":{"disableSideloadFlags":true}}')],
		["a Claude that exits on the flag", () => { list = () => ({ exitCode: 1, stdout: "" }); }],
		["a Claude that lists it as disabled", () => { list = (dir) => ({ exitCode: 0, stdout: JSON.stringify([{ installPath: dir, enabled: false }]) }); }],
		["an answer that is no JSON", () => { list = () => ({ exitCode: 0, stdout: "Error" }); }],
	])("stays as it was with %s", async (_what, arrange) => {
		arrange();
		expect(await flag()).toBeUndefined();
	});

	it.each(["my-claude-wrapper", "npx", "'/opt/my", "claude-next"])("never adds a flag to %s", async (program) => {
		expect(await flag(program)).toBeUndefined();
		expect(spawn).not.toHaveBeenCalled();
	});
});

it("finds the key in any policy file, a drop-in and a binary one included", () => {
	const managed = join(home, "managed");
	mkdirSync(join(managed, "managed-settings.d"), { recursive: true });
	const files = () => claudePolicyFiles(config, "linux", managed);
	expect(policyMentionsSideloading(files())).toBe(false);
	writeFileSync(join(managed, "managed-settings.d", "10-corp.json"), Buffer.concat([Buffer.from([0, 255, 1]), Buffer.from("disableSideloadFlags")]));
	expect(policyMentionsSideloading(files())).toBe(true);
});

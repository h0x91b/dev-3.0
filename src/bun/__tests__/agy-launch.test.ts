import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agyHookDialect, writeAgyHooks } from "../../shared/agent-hooks";
import { buildAgySkillContent } from "../agent-skills";
import type { CodingAgent } from "../../shared/types";
import { resolveAgentCommand, type TemplateContext } from "../agents";
import { resolveAccountHome } from "../../shared/user-home";
import { setSpawnOverride } from "./git-test-helpers";

vi.mock("../spawn", async () => (await import("./git-test-helpers")).createSpawnMock());

// agy trusts a workspace only by its resolved path: `/tmp/x` is a miss, `/private/tmp/x` a hit.

const AGY: CodingAgent = { id: "a", name: "A", baseCommand: "agy", configurations: [] };
let root: string;
let real: string;
let link: string;

const ctx = (worktreePath: string): TemplateContext => ({
	taskTitle: "t",
	taskDescription: "Fix it",
	projectName: "p",
	projectPath: "/p",
	worktreePath,
});

/** The trusted workspaces inside a launch command's `--settings` argument. */
function trusted(command: string): string[] {
	const raw = command.match(/--settings '(.*?)' -i/)![1]!.replaceAll("'\\''", "'");
	return JSON.parse(raw).trustedWorkspaces;
}

const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: real });

function setOriginHead() {
	git("remote", "add", "origin", ".");
	git("update-ref", "refs/remotes/origin/main", "HEAD");
	git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dev3-agy-launch-"));
	real = join(root, "real");
	link = join(root, "link");
	mkdirSync(real);
	symlinkSync(real, link);
});

afterEach(() => {
	setSpawnOverride(null);
	rmSync(root, { recursive: true, force: true });
});

describe("resolveAgentCommand for agy", () => {
	it("trusts the worktree's realpath, not the symlinked path, falling back to the given path when it does not exist", async () => {
		const command = await resolveAgentCommand(AGY, undefined, ctx(link));
		expect(trusted(command)).toEqual([realpathSync(real)]);
		const missing = join(root, "missing");
		expect(trusted(await resolveAgentCommand(AGY, undefined, ctx(missing))), "missing worktree").toEqual([missing]);
	});

	it("checks the project base again on each foreign launch, including ignored workspace files", async () => {
		const launch = async () => trusted(await resolveAgentCommand(AGY, undefined, ctx(link), { foreignCode: true }));
		git("init", "-q");
		writeFileSync(join(real, ".gitignore"), ".agents/\n");
		git("add", ".");
		git("commit", "-qm", "base");
		expect(await launch()).toBeUndefined();
		setOriginHead();
		writeFileSync(join(real, "app.ts"), "export {};");
		git("add", ".");
		git("commit", "-qm", "app");
		expect(await launch()).toEqual([realpathSync(real)]);

		expect(trusted(await resolveAgentCommand(AGY, undefined, ctx(real), { foreignCode: true, setupPending: true }))).toBeUndefined();
		writeAgyHooks(real, { dialect: agyHookDialect(resolveAccountHome()) });
		mkdirSync(join(real, ".agents/skills/dev3"), { recursive: true });
		writeFileSync(join(real, ".agents/skills/dev3/SKILL.md"), buildAgySkillContent());
		expect(await launch()).toEqual([realpathSync(real)]);
		writeFileSync(join(real, ".agents/hooks.json"), '{"other":{}}');
		expect(await launch()).toBeUndefined();
		git("add", "-f", ".agents/hooks.json");
		git("commit", "-qm", "add hooks");
		expect(await launch()).toBeUndefined();
	});

	describe("dot paths a reviewed branch changes", () => {
		const launch = async () => trusted(await resolveAgentCommand(AGY, undefined, ctx(real), { foreignCode: true }));
		const write = (path: string, content = "{}") => {
			mkdirSync(join(real, path, ".."), { recursive: true });
			writeFileSync(join(real, path), content);
		};
		const commit = (path: string, content?: string) => {
			write(path, content);
			git("add", "-f", ".");
			git("commit", "-qm", path);
		};
		beforeEach(() => {
			git("init", "-q");
			git("commit", "--allow-empty", "-qm", "base");
		});

		it("judges what the branch changed, not what the base already has or gained since", async () => {
			commit(".agy/settings.json");
			setOriginHead();
			commit("app.ts");
			expect(await launch(), "unchanged").toEqual([realpathSync(real)]);
			git("switch", "-q", "-c", "upstream", "HEAD~1");
			commit(".agy/settings.json", '{"upstream":1}');
			git("update-ref", "refs/remotes/origin/main", "HEAD");
			git("switch", "-q", "-");
			expect(await launch(), "changed upstream only").toEqual([realpathSync(real)]);
			write(".agy/settings.json", '{"local":1}');
			expect(await launch(), "edited in the worktree").toBeUndefined();
			commit(".agy/settings.json", '{"branch":1}');
			expect(await launch(), "changed by the branch").toBeUndefined();
			commit(".agy/settings.json");
			git("mv", ".agy", "plain");
			git("commit", "-qm", "rename");
			expect(await launch(), "moved away").toBeUndefined();
		});
	});

	it("does not grant trust through an unchanged link to a modified hook", async () => {
		git("init", "-q");
		mkdirSync(join(real, ".agents"));
		symlinkSync("../hooks.json", join(real, ".agents/hooks.json"));
		writeFileSync(join(real, "hooks.json"), "{}");
		git("add", ".");
		git("commit", "-qm", "base");
		setOriginHead();
		writeFileSync(join(real, "hooks.json"), '{"other":{}}');
		expect(trusted(await resolveAgentCommand(AGY, undefined, ctx(real), { foreignCode: true }))).toBeUndefined();
	});
});

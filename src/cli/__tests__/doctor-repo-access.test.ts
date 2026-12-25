import { describe, expect, it } from "vitest";
import { checkRepositoryAccess, type RepoAccessDeps } from "../commands/doctor-repo-access";

const HOME = "/Users/tester";
const WORKTREE = `${HOME}/.dev3.0/worktrees/Users-tester-Desktop-app/abc12345/worktree`;
const GITDIR = `${HOME}/Desktop/app/.git/worktrees/worktree3`;
const TMUX = "/Applications/dev-3.0.app/Contents/Resources/app/tmux/tmux";

const TMUX_TREE: Record<number, { ppid: number; path: string }> = {
	500: { ppid: 400, path: "/Users/tester/.dev3.0/bin/dev3" },
	400: { ppid: 300, path: "/opt/homebrew/bin/zsh" },
	300: { ppid: 1, path: TMUX },
};

function deps(overrides: Partial<RepoAccessDeps> = {}, gitDirError: string | null = null): RepoAccessDeps {
	return {
		platform: "darwin",
		home: HOME,
		cwd: WORKTREE,
		pid: 500,
		probeDir: (p) => (p === GITDIR ? gitDirError : null),
		readDotGit: (p) => (p === `${WORKTREE}/.git` ? `gitdir: ${GITDIR}\n` : null),
		processInfo: (pid) => TMUX_TREE[pid] ?? null,
		...overrides,
	};
}

describe("repository access check", () => {
	it("reports EPERM on a Desktop repo as access denied, listing privacy protection as one possible cause", () => {
		const result = checkRepositoryAccess(deps({}, "EPERM"));
		expect(result?.status).toBe("fail");
		expect(result?.detail).toContain("access denied");
		expect(result?.detail).not.toContain("privacy");
		expect(result?.detail).toContain(`tmux server ${TMUX}`);
		const hints = result?.hints?.join("\n") ?? "";
		expect(hints).toContain("~/Desktop");
		expect(hints).toContain(`adding ${TMUX}`);
		expect(hints).toContain("sandbox");
	});
});


import type { TestSuite } from "./test-workers";

/**
 * Two tiers. `bun run test` (DEV3_TEST_TIER=fast) runs the fast tier; CI runs every file,
 * sharded. A file is CI-only when it breaks FAST_TIER_BUDGET: it costs at least a second
 * AND its tests average 100 ms or more, so the cost is per test (real git, real processes,
 * real timers, heavy mounts) rather than a big file of cheap assertions.
 * Rule and measurements: decisions/2026/12/20/fast-local-test-tier.md
 */
export const FAST_TIER_BUDGET = { fileMs: 1000, meanTestMs: 100 } as const;

export function breaksFastTierBudget(durationMs: number, tests: number): boolean {
	return (
		durationMs >= FAST_TIER_BUDGET.fileMs &&
		durationMs / Math.max(1, tests) >= FAST_TIER_BUDGET.meanTestMs
	);
}

export const SUITE_ROOTS: Record<TestSuite, string> = {
	mainview: "src/mainview",
	bun: "src/bun",
	cli: "src/cli",
};

/**
 * The only list of CI-only files, by repo-relative path, each with why it is here.
 * A measured entry quotes the run that broke the budget (2026-12-20: a local
 * `bun run test`, and the per-file times of CI shards on main).
 */
export const CI_ONLY_TESTS: Record<TestSuite, Record<string, string>> = {
	mainview: {
		"src/mainview/__tests__/TerminalView.test.tsx": "33.9 s, 215 tests at 158 ms (CI)",
		"src/mainview/__tests__/ghostty-core.test.ts": "1.7 s, 6 tests at 283 ms (CI)",
		"src/mainview/__tests__/merge-completion-batch.test.tsx": "6.7 s, 19 tests at 353 ms (local)",
		"src/mainview/__tests__/paste-after-remount-e2e.test.ts": "live terminal e2e",
		"src/mainview/__tests__/shift-keys-e2e.test.ts": "live terminal e2e",
		"src/mainview/__tests__/terminal-link-viewport-reads.test.ts": "2.5 s, 9 tests at 282 ms (local)",
		"src/mainview/__tests__/traffic-conversation.test.tsx": "3.7 s, 12 tests at 309 ms (CI)",
		"src/mainview/components/__tests__/AutomationEditModal.test.tsx": "1.3 s, 10 tests at 128 ms (CI)",
		"src/mainview/components/__tests__/Changelog.test.tsx": "1.5 s, 13 tests at 117 ms (local)",
		"src/mainview/components/__tests__/ScheduleMessageModal.test.tsx": "3.5 s, 24 tests at 145 ms (local)",
		"src/mainview/components/__tests__/TaskDiffViewer.test.tsx": "13.3 s, 97 tests at 137 ms (local)",
		"src/mainview/components/__tests__/TaskHeader.test.tsx": "16.9 s, 159 tests at 106 ms (local)",
		"src/mainview/components/__tests__/TaskTerminalNative.test.tsx": "7.8 s, 22 tests at 354 ms (CI)",
		"src/mainview/components/__tests__/TerminalSearchBar.test.tsx": "4.8 s, 23 tests at 207 ms (local)",
		"src/mainview/components/__tests__/board-perf-budget-e2e.test.tsx": "perf budget e2e, 2400 cards",
		"src/mainview/components/global-settings/__tests__/AgentSettingsSection.test.tsx": "10.8 s, 49 tests at 221 ms (CI)",
		"src/mainview/terminal-bidi/__tests__/reorder-fuzz.test.ts": "4.0 s, 6 tests at 663 ms (CI)",
		"src/mainview/utils/__tests__/artifactTemplateFileProtocol.test.ts": "2.4 s, 1 tests at 2402 ms (CI)",
		"src/mainview/utils/__tests__/imageDataUrlCache.test.tsx": "2.3 s, 11 tests at 205 ms (CI)",
	},
	bun: {
		"src/bun/__tests__/agent-message-log-watch.test.ts": "5.6 s, 5 tests at 1114 ms (local)",
		"src/bun/__tests__/agents-agent-dir-account-env.test.ts": "2.2 s, 9 tests at 242 ms (local)",
		"src/bun/__tests__/agents-agy-account-env.test.ts": "2.9 s, 13 tests at 222 ms (CI)",
		"src/bun/__tests__/agents-codex-home-override.test.ts": "2.5 s, 7 tests at 360 ms (CI)",
		"src/bun/__tests__/agents-store-integrity.test.ts": "7.8 s, 19 tests at 411 ms (local)",
		"src/bun/__tests__/bedrock-profile-resolve.test.ts": "2.8 s, 10 tests at 283 ms (CI)",
		"src/bun/__tests__/board-operations-parity.test.ts": "2.9 s, 14 tests at 204 ms (CI)",
		"src/bun/__tests__/cancelled-worktree-add.test.ts": "10.8 s, 7 tests at 1547 ms (local)",
		"src/bun/__tests__/ci-bun-install-retry.test.ts": "2.2 s, 7 tests at 319 ms (local)",
		"src/bun/__tests__/claude-config-git.test.ts": "3.3 s, 10 tests at 331 ms (local)",
		"src/bun/__tests__/cli-instance-routing.test.ts": "3.2 s, 10 tests at 316 ms (local)",
		"src/bun/__tests__/cli-socket-label-delete-race.test.ts": "1.0 s, 6 tests at 173 ms (local)",
		"src/bun/__tests__/clipboard-image-reader.test.ts": "2.6 s, 9 tests at 292 ms (CI)",
		"src/bun/__tests__/codex-version-probe.test.ts": "6.0 s, 10 tests at 603 ms (CI)",
		"src/bun/__tests__/cow-clone-tracked.test.ts": "2.1 s, 6 tests at 356 ms (local)",
		"src/bun/__tests__/create-cli-tarball.test.ts": "1.2 s, 3 tests at 393 ms (CI)",
		"src/bun/__tests__/create-release-artifacts.test.ts": "3.9 s, 8 tests at 489 ms (local)",
		"src/bun/__tests__/dev3-task-runs.test.ts": "2.2 s, 9 tests at 240 ms (local)",
		"src/bun/__tests__/file-lock-stale-toctou.test.ts": "1.0 s, 2 tests at 501 ms (local)",
		"src/bun/__tests__/file-lock.test.ts": "1.7 s, 14 tests at 124 ms (CI)",
		"src/bun/__tests__/git-diff-no-remote.test.ts": "1.1 s, 4 tests at 285 ms (local)",
		"src/bun/__tests__/git-init-in-place.test.ts": "6.7 s, 12 tests at 560 ms (local)",
		"src/bun/__tests__/git-merge-detection.test.ts": "real git, ~150 spawns",
		"src/bun/__tests__/git-ops-worktree.test.ts": "6.9 s, 30 tests at 230 ms (local)",
		"src/bun/__tests__/git-preserved-outside-branch.test.ts": "3.0 s, 6 tests at 498 ms (local)",
		"src/bun/__tests__/git-probe-timeout.test.ts": "2.6 s, 4 tests at 658 ms (local)",
		"src/bun/__tests__/git-remote-branch-tips.test.ts": "1.9 s, 6 tests at 323 ms (local)",
		"src/bun/__tests__/git-shallow-no-merge-base.test.ts": "1.3 s, 2 tests at 650 ms (local)",
		"src/bun/__tests__/git-unpreserved-count.test.ts": "real git",
		"src/bun/__tests__/git-worktree.test.ts": "real git worktrees, ~100 spawns",
		"src/bun/__tests__/omp-status-extension.test.ts": "2.2 s, 6 tests at 360 ms (local)",
		"src/bun/__tests__/opencode-server.test.ts": "8.6 s, 28 tests at 307 ms (CI)",
		"src/bun/__tests__/pane-input-ledger.test.ts": "11.2 s, 28 tests at 399 ms (CI)",
		"src/bun/__tests__/pi-status-extension.test.ts": "2.2 s, 4 tests at 546 ms (local)",
		"src/bun/__tests__/project-autoconfig.test.ts": "2.4 s, 19 tests at 124 ms (local)",
		"src/bun/__tests__/self-update-apply.test.ts": "1.4 s, 4 tests at 350 ms (CI)",
		"src/bun/__tests__/setup-tracing-secrets.test.ts": "3.3 s, 18 tests at 186 ms (local)",
		"src/bun/__tests__/shared-images.test.ts": "3.2 s, 24 tests at 135 ms (CI)",
		"src/bun/__tests__/shell-init.test.ts": "5.2 s, 17 tests at 306 ms (local)",
		"src/bun/__tests__/sign-cli-binaries.test.ts": "2.1 s, 4 tests at 523 ms (local)",
		"src/bun/__tests__/todo-reset-git.test.ts": "27.3 s, 39 tests at 700 ms (local)",
		"src/bun/harness/__tests__/harness-contract.test.ts": "40.5 s, 150 tests at 270 ms (CI)",
		"src/bun/harness/__tests__/harness-lock.test.ts": "4.2 s, 18 tests at 235 ms (local)",
		"src/bun/lifecycle/__tests__/attached-repo-symlink-escape.test.ts": "2.9 s, 14 tests at 207 ms (local)",
		"src/bun/lifecycle/__tests__/failure-cleanup-preserves-work.test.ts": "6.7 s, 4 tests at 1683 ms (local)",
		"src/bun/linux-update/__tests__/apply.test.ts": "1.5 s, 11 tests at 137 ms (local)",
		"src/bun/rpc-handlers/__tests__/ops-attached-repo.test.ts": "7.8 s, 44 tests at 177 ms (local)",
		"src/bun/rpc-handlers/__tests__/restart-tmux-server-restore.test.ts": "1.3 s, 10 tests at 133 ms (CI)",
		"src/bun/terminal-backend/__tests__/tmux-backend.live-e2e.test.ts": "live tmux server",
		"src/bun/terminal-parity/__tests__/parity-corpus.live-e2e.test.ts": "live tmux server",
		"src/bun/tmux/__tests__/client-server-version-skew.test.ts": "1.9 s, 8 tests at 242 ms (local)",
		"src/bun/tmux/__tests__/tmux-client-live-e2e.test.ts": "live tmux server",
		"src/bun/tmux/__tests__/tmux-client-live-exit-empty.test.ts": "live tmux server",
		"src/bun/tmux/__tests__/tmux-client-live-pane-titles.test.ts": "live tmux server",
		"src/bun/tmux/__tests__/tmux-client-live-selection-quote.test.ts": "live tmux server",
		"src/bun/tmux/__tests__/tmux-client-live-status-bar.test.ts": "live tmux server",
		"src/bun/tmux/__tests__/tmux-client-live-terminal-reset.test.ts": "live tmux server",
	},
	cli: {
		"src/cli/__tests__/epipe.test.ts": "2.4 s, 5 tests at 476 ms (CI)",
		"src/cli/__tests__/message-unreachable.test.ts": "1.3 s, 2 tests at 655 ms (local)",
		"src/cli/__tests__/project-scope.test.ts": "1.6 s, 6 tests at 266 ms (local)",
	},
};

export function isFastTierRun(env: NodeJS.ProcessEnv = process.env): boolean {
	return env.DEV3_TEST_TIER === "fast";
}

/** Exclude globs for a suite's vitest config: CI-only files in a fast run, nothing otherwise. */
export function tierExcludes(suite: TestSuite, env: NodeJS.ProcessEnv = process.env): string[] {
	if (!isFastTierRun(env)) return [];
	const root = `${SUITE_ROOTS[suite]}/`;
	return Object.keys(CI_ONLY_TESTS[suite]).map((file) => file.slice(root.length));
}

export function isCiOnlyTest(repoRelativePath: string): boolean {
	return Object.values(CI_ONLY_TESTS).some((files) => repoRelativePath in files);
}

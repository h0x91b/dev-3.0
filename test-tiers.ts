import type { TestSuite } from "./test-workers";

/**
 * Two tiers. `bun run test` (DEV3_TEST_TIER=fast) runs the fast tier; CI runs every file,
 * sharded. A file is CI-only when it breaks FAST_TIER_BUDGET: it costs at least a second
 * AND its tests average 100 ms or more, so the cost is per test (real git, real processes,
 * real timers, heavy mounts) rather than a big file of cheap assertions. A file that spawns
 * nothing is judged on CI's numbers; one that spawns real processes also on a macOS run.
 * Rule and measurements: decisions/2026/12/20/fast-local-test-tier.md
 */
export const FAST_TIER_BUDGET = { fileMs: 1000, meanTestMs: 100 } as const;

/** Distance from the budget before the CI audit speaks, so files near the line do not flip. */
export const TIER_AUDIT_MARGIN = 1.25;

export function breaksFastTierBudget(durationMs: number, tests: number, scale = 1): boolean {
	return (
		durationMs >= FAST_TIER_BUDGET.fileMs * scale &&
		durationMs / Math.max(1, tests) >= FAST_TIER_BUDGET.meanTestMs * scale
	);
}

export const SUITE_ROOTS: Record<TestSuite, string> = {
	mainview: "src/mainview",
	bun: "src/bun",
	cli: "src/cli",
};

/**
 * Why an entry is CI-only. Only a `ci` entry can be re-judged by the CI audit:
 * - `ci`: over budget on CI's Linux runners.
 * - `macos-spawn`: spawns real git or processes, over budget on macOS where spawns cost several
 *   times more; CI under-reads it, so CI never offers it back.
 * - `structural`: a live tmux/terminal e2e, a perf budget or a real-git suite, CI-only by kind.
 */
export type CiOnlyBasis = "ci" | "macos-spawn" | "structural";

export interface CiOnlyEntry {
	basis: CiOnlyBasis;
	why: string;
}

/**
 * The only list of CI-only files, by repo-relative path. Measured on 2026-12-20: a local
 * `bun run test` on macOS and the per-file times of two CI runs (main, and this split's PR).
 */
export const CI_ONLY_TESTS: Record<TestSuite, Record<string, CiOnlyEntry>> = {
	mainview: {
		"src/mainview/__tests__/FeatureFlagsModal.test.tsx": { basis: "ci", why: "1.4 s, 12 tests at 120 ms (CI)" },
		"src/mainview/__tests__/ghostty-core.test.ts": { basis: "ci", why: "1.7 s, 6 tests at 283 ms (CI)" },
		"src/mainview/__tests__/merge-completion-batch.test.tsx": { basis: "ci", why: "6.7 s, 19 tests at 350 ms (CI)" },
		"src/mainview/__tests__/paste-after-remount-e2e.test.ts": { basis: "structural", why: "live terminal e2e" },
		"src/mainview/__tests__/shift-keys-e2e.test.ts": { basis: "structural", why: "live terminal e2e" },
		"src/mainview/__tests__/terminal-link-viewport-reads.test.ts": { basis: "ci", why: "1.3 s, 9 tests at 144 ms (CI)" },
		"src/mainview/__tests__/traffic-conversation.test.tsx": { basis: "ci", why: "3.8 s, 12 tests at 313 ms (CI)" },
		"src/mainview/components/__tests__/AutomationEditModal.test.tsx": { basis: "ci", why: "1.4 s, 10 tests at 135 ms (CI)" },
		"src/mainview/components/__tests__/board-perf-budget-e2e.test.tsx": { basis: "structural", why: "perf budget e2e, 2400 cards" },
		"src/mainview/components/__tests__/ScheduleMessageModal.test.tsx": { basis: "ci", why: "3.6 s, 24 tests at 148 ms (CI)" },
		"src/mainview/components/__tests__/TaskTerminalNative.test.tsx": { basis: "ci", why: "7.8 s, 22 tests at 354 ms (CI)" },
		"src/mainview/components/__tests__/TerminalSearchBar.test.tsx": { basis: "ci", why: "4.7 s, 23 tests at 203 ms (CI)" },
		"src/mainview/components/__tests__/Tooltip.test.tsx": { basis: "ci", why: "1.1 s, 6 tests at 182 ms (CI)" },
		"src/mainview/components/global-settings/__tests__/AgentSettingsSection.test.tsx": { basis: "ci", why: "10.8 s, 49 tests at 221 ms (CI)" },
		"src/mainview/terminal-bidi/__tests__/reorder-fuzz.test.ts": { basis: "ci", why: "4.0 s, 6 tests at 663 ms (CI)" },
		"src/mainview/utils/__tests__/artifactTemplateFileProtocol.test.ts": { basis: "ci", why: "2.4 s, 1 tests at 2402 ms (CI)" },
		"src/mainview/utils/__tests__/imageDataUrlCache.test.tsx": { basis: "ci", why: "2.3 s, 11 tests at 205 ms (CI)" },
	},
	bun: {
		"src/bun/__tests__/agent-kill-guard.test.ts": { basis: "macos-spawn", why: "27.8 s, 20 tests at 1.4 s (macOS under load)" },
		"src/bun/__tests__/agent-message-log-watch.test.ts": { basis: "ci", why: "3.9 s, 5 tests at 770 ms (CI)" },
		"src/bun/__tests__/agents-agent-dir-account-env.test.ts": { basis: "ci", why: "2.6 s, 9 tests at 284 ms (CI)" },
		"src/bun/__tests__/agents-agy-account-env.test.ts": { basis: "ci", why: "2.9 s, 13 tests at 222 ms (CI)" },
		"src/bun/__tests__/agents-codex-home-override.test.ts": { basis: "ci", why: "2.5 s, 7 tests at 360 ms (CI)" },
		"src/bun/__tests__/agents-store-integrity.test.ts": { basis: "ci", why: "7.7 s, 19 tests at 403 ms (CI)" },
		"src/bun/__tests__/bedrock-profile-resolve.test.ts": { basis: "ci", why: "2.8 s, 10 tests at 283 ms (CI)" },
		"src/bun/__tests__/board-clone-write.test.ts": { basis: "ci", why: "10.0 s, 13 tests at 769 ms (CI)" },
		"src/bun/__tests__/board-file-cache-processes.test.ts": { basis: "ci", why: "2.6 s, 3 tests at 870 ms (CI)" },
		"src/bun/__tests__/board-operations-parity.test.ts": { basis: "ci", why: "2.9 s, 14 tests at 204 ms (CI)" },
		"src/bun/__tests__/cancelled-worktree-add.test.ts": { basis: "ci", why: "1.8 s, 7 tests at 264 ms (CI)" },
		"src/bun/__tests__/card-delivery-busy-board.test.ts": { basis: "ci", why: "2.4 s, 11 tests at 218 ms (CI)" },
		"src/bun/__tests__/ci-bun-install-retry.test.ts": { basis: "macos-spawn", why: "2.2 s, 7 tests at 319 ms (macOS)" },
		"src/bun/__tests__/claude-config-git.test.ts": { basis: "ci", why: "2.0 s, 10 tests at 196 ms (CI)" },
		"src/bun/__tests__/claude-mod-engine.test.ts": { basis: "macos-spawn", why: "runs the installed Claude's own mod engine, about 1 s in 4 spawns" },
		"src/bun/__tests__/cli-instance-routing.test.ts": { basis: "ci", why: "2.4 s, 10 tests at 235 ms (CI)" },
		"src/bun/__tests__/cli-socket-codex-capture.test.ts": { basis: "ci", why: "2.6 s, 24 tests at 109 ms (CI)" },
		"src/bun/__tests__/clipboard-image-reader.test.ts": { basis: "ci", why: "2.6 s, 9 tests at 292 ms (CI)" },
		"src/bun/__tests__/codex-version-probe.test.ts": { basis: "ci", why: "6.0 s, 10 tests at 603 ms (CI)" },
		"src/bun/__tests__/cow-clone-tracked.test.ts": { basis: "ci", why: "1.4 s, 6 tests at 228 ms (CI)" },
		"src/bun/__tests__/create-cli-tarball.test.ts": { basis: "ci", why: "1.2 s, 3 tests at 393 ms (CI)" },
		"src/bun/__tests__/create-release-artifacts.test.ts": { basis: "macos-spawn", why: "3.9 s, 8 tests at 489 ms (macOS)" },
		"src/bun/__tests__/dev3-task-runs.test.ts": { basis: "ci", why: "1.8 s, 9 tests at 197 ms (CI)" },
		"src/bun/__tests__/file-lock.test.ts": { basis: "ci", why: "1.7 s, 14 tests at 124 ms (CI)" },
		"src/bun/__tests__/find-shipped-app-file.test.ts": { basis: "macos-spawn", why: "1.9 s, 7 tests at 276 ms (macOS)" },
		"src/bun/__tests__/git-diff-no-remote.test.ts": { basis: "macos-spawn", why: "1.1 s, 4 tests at 285 ms (macOS)" },
		"src/bun/__tests__/git-init-in-place.test.ts": { basis: "macos-spawn", why: "6.7 s, 12 tests at 560 ms (macOS)" },
		"src/bun/__tests__/git-merge-detection.test.ts": { basis: "structural", why: "real git, ~150 spawns" },
		"src/bun/__tests__/git-ops-worktree.test.ts": { basis: "macos-spawn", why: "6.9 s, 30 tests at 230 ms (macOS)" },
		"src/bun/__tests__/git-preserved-outside-branch.test.ts": { basis: "macos-spawn", why: "3.0 s, 6 tests at 498 ms (macOS)" },
		"src/bun/__tests__/git-probe-timeout.test.ts": { basis: "ci", why: "1.8 s, 4 tests at 446 ms (CI)" },
		"src/bun/__tests__/git-remote-branch-tips.test.ts": { basis: "macos-spawn", why: "1.9 s, 6 tests at 323 ms (macOS)" },
		"src/bun/__tests__/git-shallow-no-merge-base.test.ts": { basis: "macos-spawn", why: "1.3 s, 2 tests at 650 ms (macOS)" },
		"src/bun/__tests__/git-unpreserved-count.test.ts": { basis: "structural", why: "real git" },
		"src/bun/__tests__/git-worktree.test.ts": { basis: "structural", why: "real git worktrees, ~100 spawns" },
		"src/bun/__tests__/omp-status-extension.test.ts": { basis: "ci", why: "1.1 s, 6 tests at 186 ms (CI)" },
		"src/bun/__tests__/opencode-server.test.ts": { basis: "ci", why: "8.6 s, 28 tests at 307 ms (CI)" },
		"src/bun/__tests__/pane-input-ledger.test.ts": { basis: "ci", why: "11.2 s, 28 tests at 399 ms (CI)" },
		"src/bun/__tests__/pi-status-extension.test.ts": { basis: "ci", why: "1.1 s, 4 tests at 275 ms (CI)" },
		"src/bun/__tests__/project-autoconfig.test.ts": { basis: "macos-spawn", why: "2.4 s, 19 tests at 124 ms (macOS)" },
		"src/bun/__tests__/qa-scope-real-home.test.ts": { basis: "structural", why: "boots the headless app and a tmux server" },
		"src/bun/__tests__/canary-status.test.ts": { basis: "macos-spawn", why: "real bun and a stub gh" },
		"src/bun/__tests__/publish-release-cli.test.ts": { basis: "macos-spawn", why: "real bun, zstd, tar and git, ~100 spawns" },
		"src/bun/__tests__/release-build-powershell.test.ts": { basis: "ci", why: "4.3 s, 6 tests at 723 ms (CI)" },
		"src/bun/__tests__/reply-reminders-restart.test.ts": { basis: "macos-spawn", why: "40 s, 35 tests at 1143 ms (macOS)" },
		"src/bun/__tests__/reply-route.test.ts": { basis: "ci", why: "1.7 s, 12 tests at 139 ms (CI)" },
		"src/bun/__tests__/retained-workspace-adoption.test.ts": { basis: "macos-spawn", why: "5.5 s, 14 tests at 392 ms (macOS)" },
		"src/bun/__tests__/self-update-apply.test.ts": { basis: "ci", why: "1.4 s, 4 tests at 350 ms (CI)" },
		"src/bun/__tests__/setup-tracing-secrets.test.ts": { basis: "macos-spawn", why: "3.3 s, 18 tests at 186 ms (macOS)" },
		"src/bun/__tests__/shared-images.test.ts": { basis: "ci", why: "3.4 s, 24 tests at 142 ms (CI)" },
		"src/bun/__tests__/shell-init.test.ts": { basis: "macos-spawn", why: "5.2 s, 17 tests at 306 ms (macOS)" },
		"src/bun/__tests__/sign-cli-binaries.test.ts": { basis: "macos-spawn", why: "2.1 s, 4 tests at 523 ms (macOS)" },
		"src/bun/__tests__/terminal-card-move-busy-board.test.ts": { basis: "ci", why: "3.5 s, 24 tests at 147 ms (CI)" },
		"src/bun/__tests__/todo-reset-git.test.ts": { basis: "macos-spawn", why: "27.3 s, 39 tests at 700 ms (macOS)" },
		"src/bun/harness/__tests__/context-cleanup.test.ts": { basis: "ci", why: "3.8 s, 27 tests at 140 ms (CI)" },
		"src/bun/harness/__tests__/harness-contract.test.ts": { basis: "ci", why: "40.5 s, 150 tests at 270 ms (CI)" },
		"src/bun/harness/__tests__/in-memory/account-provider-gone.test.ts": { basis: "ci", why: "5.4 s, 14 tests at 386 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/approvals.test.ts": { basis: "ci", why: "8.9 s, 14 tests at 636 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/ask-user.test.ts": { basis: "ci", why: "6.0 s, 11 tests at 545 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/astra-chatgpt.test.ts": { basis: "ci", why: "3.6 s, 10 tests at 360 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/async-subagents.test.ts": { basis: "ci", why: "5.4 s, 15 tests at 360 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/background-commands.test.ts": { basis: "ci", why: "10.7 s, 14 tests at 767 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/chat-settings.test.ts": { basis: "ci", why: "6.7 s, 8 tests at 838 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/claude-default.test.ts": { basis: "ci", why: "2.4 s, 7 tests at 343 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/claude-limits.test.ts": { basis: "ci", why: "4.1 s, 8 tests at 510 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/context-budget.test.ts": { basis: "ci", why: "10.8 s, 6 tests at 1800 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/discuss-running-turn.test.ts": { basis: "ci", why: "7.4 s, 5 tests at 1480 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/context.test.ts": { basis: "ci", why: "14.5 s, 71 tests at 204 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/conversation.test.ts": { basis: "ci", why: "8.4 s, 33 tests at 255 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/deadlines.test.ts": { basis: "ci", why: "19.3 s, 6 tests at 3217 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/images.test.ts": { basis: "ci", why: "3.3 s, 3 tests at 1100 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/loaded-files.test.ts": { basis: "ci", why: "5.2 s, 55 tests at 95 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/mcp.test.ts": { basis: "ci", why: "9.5 s, 31 tests at 306 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/meter.test.ts": { basis: "ci", why: "13.7 s, 19 tests at 721 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/provider-auth.test.ts": { basis: "ci", why: "2.9 s, 13 tests at 223 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/removed-discussions.test.ts": { basis: "ci", why: "2.5 s, 5 tests at 503 ms (CI)" },
		"src/bun/harness/__tests__/in-memory/routing.test.ts": { basis: "ci", why: "18.3 s, 13 tests at 1408 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/sign-in.test.ts": { basis: "ci", why: "0.7 s, 6 tests at 123 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/skill-lifecycle.test.ts": { basis: "ci", why: "2.6 s, 11 tests at 236 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/steering.test.ts": { basis: "ci", why: "15.8 s, 20 tests at 790 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/stopping.test.ts": { basis: "ci", why: "23.0 s, 12 tests at 1917 ms (macOS)" },
		"src/bun/harness/__tests__/in-memory/system-context.test.ts": { basis: "ci", why: "7.0 s, 11 tests at 620 ms (macOS)" },
		"src/bun/harness/__tests__/harness-background-process.test.ts": { basis: "structural", why: "real processes and a real thread, about 5 s" },
		"src/bun/harness/__tests__/in-memory/task-watch.test.ts": { basis: "ci", why: "1.7 s, 17 tests at 100 ms (macOS)" },
		"src/bun/harness/__tests__/harness-import-boundary.test.ts": { basis: "ci", why: "2.1 s, 6 tests at 353 ms (CI)" },
		"src/bun/harness/__tests__/harness-runner-gate.test.ts": { basis: "ci", why: "2.7 s, 19 tests at 143 ms (CI)" },
		"src/bun/harness/__tests__/harness-worker-watchdog.test.ts": { basis: "structural", why: "real workers against scaled 10 s and 60 s silences, about 40 s" },
		"src/bun/harness/__tests__/harness-image-gen.test.ts": { basis: "macos-spawn", why: "11 s, 15 tests at 730 ms (macOS)" },
		"src/bun/harness/__tests__/harness-lock.test.ts": { basis: "ci", why: "4.1 s, 18 tests at 227 ms (CI)" },
		"src/bun/harness/__tests__/meter-incremental.test.ts": { basis: "ci", why: "10.4 s, 3 tests at 3474 ms (CI)" },
		"src/bun/lifecycle/__tests__/attached-repo-symlink-escape.test.ts": { basis: "macos-spawn", why: "2.9 s, 14 tests at 207 ms (macOS)" },
		"src/bun/lifecycle/__tests__/failure-cleanup-preserves-work.test.ts": { basis: "macos-spawn", why: "6.7 s, 4 tests at 1683 ms (macOS)" },
		"src/bun/lifecycle/__tests__/retained-retry-route.test.ts": { basis: "macos-spawn", why: "2.0 s, 7 tests at 286 ms (macOS)" },
		"src/bun/linux-update/__tests__/apply.test.ts": { basis: "macos-spawn", why: "1.5 s, 11 tests at 137 ms (macOS)" },
		"src/bun/rpc-handlers/__tests__/agent-loss.test.ts": { basis: "ci", why: "1.5 s, 5 tests at 305 ms (CI)" },
		"src/bun/rpc-handlers/__tests__/rebase-task-direct.test.ts": { basis: "macos-spawn", why: "5.6 s, 11 tests at 510 ms (macOS)" },
		"src/bun/rpc-handlers/__tests__/ops-attached-repo.test.ts": { basis: "macos-spawn", why: "7.8 s, 44 tests at 177 ms (macOS)" },
		"src/bun/rpc-handlers/__tests__/restart-tmux-server-restore.test.ts": { basis: "ci", why: "1.3 s, 10 tests at 133 ms (CI)" },
		"src/bun/terminal-backend/__tests__/tmux-backend.live-e2e.test.ts": { basis: "structural", why: "live tmux server" },
		"src/bun/terminal-parity/__tests__/parity-corpus.live-e2e.test.ts": { basis: "structural", why: "live tmux server" },
		"src/bun/tmux/__tests__/client-server-version-skew.test.ts": { basis: "macos-spawn", why: "1.9 s, 8 tests at 242 ms (macOS)" },
		"src/bun/tmux/__tests__/tmux-client-live-e2e.test.ts": { basis: "structural", why: "live tmux server" },
		"src/bun/tmux/__tests__/tmux-client-live-exit-empty.test.ts": { basis: "structural", why: "live tmux server" },
		"src/bun/tmux/__tests__/tmux-client-live-pane-titles.test.ts": { basis: "structural", why: "live tmux server" },
		"src/bun/tmux/__tests__/tmux-client-live-selection-quote.test.ts": { basis: "structural", why: "live tmux server" },
		"src/bun/tmux/__tests__/tmux-client-live-status-bar.test.ts": { basis: "structural", why: "live tmux server" },
		"src/bun/tmux/__tests__/tmux-client-live-terminal-reset.test.ts": { basis: "structural", why: "live tmux server" },
	},
	cli: {
		"src/cli/__tests__/epipe.test.ts": { basis: "ci", why: "2.6 s, 5 tests at 515 ms (CI)" },
		"src/cli/__tests__/message-unreachable.test.ts": { basis: "ci", why: "1.3 s, 2 tests at 634 ms (CI)" },
		"src/cli/__tests__/pr-stdin.test.ts": { basis: "macos-spawn", why: "1.9 s, 4 tests at 479 ms (macOS)" },
		"src/cli/__tests__/project-scope.test.ts": { basis: "ci", why: "1.6 s, 6 tests at 274 ms (CI)" },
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

export function ciOnlyEntry(repoRelativePath: string): CiOnlyEntry | undefined {
	for (const files of Object.values(CI_ONLY_TESTS)) {
		if (repoRelativePath in files) return files[repoRelativePath];
	}
	return undefined;
}

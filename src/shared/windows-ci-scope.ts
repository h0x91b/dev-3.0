/**
 * Single source of truth for whether a change puts the packaged Windows proof in scope.
 *
 * The list used to live in `windows-conpty-package.yml` as an `on.pull_request.paths`
 * filter. It moved here so a gate could read it, back when the required `test` context
 * waited on that workflow. It no longer does: the proof runs POST-MERGE on `main` and
 * this list decides which pushes dispatch it.
 *
 * The list is still what stands between a Windows regression and nobody noticing, but
 * its failure mode is back to the mild one: a missing entry means "Windows was not
 * proved on this merge", not a required context asserting Windows was checked. See
 * decisions/2026/08/06/windows-proof-post-merge-not-pull-request.md.
 */
/**
 * Changed files matching any of these dispatch the packaged Windows workflow.
 *
 * THIS LIST IS A UNION OF TWO INVARIANTS, not one, and every entry is tagged with the
 * one that earned it:
 *   (1) SHIPS INTO / IS EXERCISED BY the packaged Windows proof — change it and the
 *       packaged Windows app itself may differ.
 *   (2) CARRIES THE BUN PIN that every workflow must hold in lockstep — drift there means
 *       the repo's pins no longer agree, so the packaged proof stops being evidence about
 *       the runtime anyone actually ships. This is why `electrobun.config.ts` and
 *       `package.json` are here even though neither builds Windows.
 *
 * An entry may only be deleted by defeating the SPECIFIC reason that earned it. Deleting
 * one because the other reason does not apply is how coverage silently disappears.
 */
export const WINDOWS_SCOPE_PATHS = [
	// (1) the proof itself
	".github/workflows/windows-conpty-package.yml",
	// The post-merge caller. RULE: a workflow that DISPATCHES the proof must itself be
	// in this list — it pins Bun, a pin change is a packaged-runtime change, and a
	// workflow outside the list cannot dispatch the proof for its own edits.
	".github/workflows/windows-proof-main.yml",
	// The hourly canary publisher. In under BOTH criteria: it dispatches the proof (same
	// rule as the line above) and it pins Bun for the builds it calls.
	".github/workflows/canary-publish.yml",
	// (2) these carry the Bun pin that builds and ships the app, so a pin change here is
	// a packaged-runtime change and the proof has to re-run. release.yml still pins Bun in
	// its `prepare` and `release` jobs after the per-platform builds moved out; the two
	// reusable build workflows below pin it for the builds themselves. NOTE that the
	// reusable files are in under (2) ONLY — release.yml packages nothing itself: it CALLS the
	// proof and (since windows-zip-on-the-release-page.md) the Windows build leg, so nothing in
	// it ships into the packaged Windows app.
	".github/workflows/build.yml",
	".github/workflows/release.yml",
	".github/workflows/release-build-macos.yml",
	".github/workflows/release-build-linux.yml",
	// The Windows leg, and unlike its two siblings above it is in under BOTH criteria: it pins
	// Bun AND it is the only workflow that packages the app a Windows user installs. An edit
	// here changes the shipped Windows build directly, so it must re-run the proof.
	".github/workflows/release-build-windows.yml",
	".github/workflows/native-terminal-soak.yml",
	// Pins Bun only to run the site changelog generator; in under (2) like every pin, so
	// the pin never drifts from the packaged runtime unseen. Edits here are rare.
	".github/workflows/pages.yml",
	// Pins Bun only to run the release-retention tagger; in under (2) like every pin.
	".github/workflows/release-retention.yml",
	// Pins Bun only to boot the model-proxy sidecar on PRs that touch it; in under (2).
	".github/workflows/bifrost-smoke.yml",
	"electrobun.config.ts",
	"package.json",
	"scripts/fixtures/windows-conpty-package/**",
	"scripts/build-cli.ts",
	// (1) the own-harness pi chunk: its build and its entry ship into every packaged app as
	// harness/pi-sdk.js (decisions/2026/12/12/pi-harness-chunk-build.md).
	"scripts/build-harness-chunk.ts",
	"src/bun/harness/pi-entry.ts",
	// (1) every bash call of dev3 Agent, exercised by the proof's `dev3 Agent commands` step.
	"src/bun/harness/command-*.ts",
	"src/bun/harness/background-bash.ts",
	"src/bun/harness/__tests__/agent-commands.bun-e2e.ts",
	"src/bun/workers/background-commands-worker.ts",
	"src/bun/native-terminal-registry/windows-job.ts",
	"scripts/build-native.ts",
	"scripts/build-terminal-host.ts",
	"scripts/package-native-host.ts",
	"scripts/package-posix-native-host.ts",
	// (1) the HTTP request limit the packaged Bun starts with, and its proof through launcher.exe.
	"scripts/raise-http-request-limit.ts",
	"src/bun/packaged-http-request-limit.ts",
	"src/shared/http-request-limit.ts",
	"scripts/package-windows-launched-tree.ts",
	"scripts/windows-installer/**",
	"scripts/windows-git.ts",
	"scripts/windows-git-licenses/**",
	"src/bun/windows-git.ts",
	"src/bun/git-binary.ts",
	"scripts/verify-windows-installer.ts",
	"src/shared/windows-names.ts",
	"src/bun/windows-shortcuts/**",
	// The prose that ships WITH the Windows download — the unsigned-launch warning and the entry
	// point, rendered into both the run summary and the release body. Under (1): a break here
	// reaches a human as wrong instructions for a build nothing else describes.
	"scripts/windows-release-notes.ts",
	"scripts/verify-packaged-windows-conpty.ts",
	"scripts/verify-windows-app-launch.ts",
	"scripts/verify-windows-conpty-update-archive.ts",
	"src/bun/app-ready-marker.ts",
	"src/bun/renderer-readiness.ts",
	"src/bun/windows-launch.ts",
	"src/bun/index.ts",
	// (1) the size the window opens with; an unusable one leaves the packaged app without a webview.
	"src/bun/window-manager.ts",
	"src/bun/window-state.ts",
	"scripts/native-terminal-host-manifest/**",
	"src/bun/native-terminal-host/**",
	"src/bun/native-task-terminal.ts",
	"src/bun/native-host-runtime.ts",
	"src/bun/task-terminal-backend.ts",
	"src/bun/pty-server.ts",
	"src/shared/resize-protocol.ts",
	"src/bun/__tests__/native-task-terminal.bun-e2e.ts",
	"src/bun/__tests__/native-task-terminal-controller.ts",
	"src/shared/native-terminal-runtime.ts",
	"src/bun/native-terminal-registry/**",
	"src/bun/native-terminal-multipane/**",
	"src/bun/native-terminal-adapter/**",
	"src/bun/terminal-parity/**",
	// Windows CLI control transport (seq 1296): both loopback E2E steps.
	"src/shared/cli-endpoint.ts",
	"src/bun/cli-listener.ts",
	"src/bun/cli-socket-server.ts",
	"src/bun/cli-socket/**",
	"src/bun/cli-self-install.ts",
	"src/bun/instance-broadcast.ts",
	"src/cli/context.ts",
	"src/cli/socket-client.ts",
	"src/bun/__tests__/cli-loopback-transport.bun-e2e.ts",
	"src/cli/__tests__/cli-packaged-loopback.bun-e2e.ts",
	// The compiled CLI's entry: every packaged command, `dev3 remote` included, starts there.
	"src/cli/entry.ts",
	// The Codex config dev3 writes into ~/.codex/config.toml. A raw Windows path in a
	// TOML basic string killed codex machine-wide (Seq 1540); only a Windows run proves
	// the generated file parses, so an edit here must re-dispatch the proof.
	"src/bun/codex-config.ts",
	"src/bun/__tests__/codex-config-windows-paths.test.ts",
	"src/bun/__tests__/codex-hooks-file.test.ts",
	// The shell a pane's generated wrapper runs under: the dialect spells it, and a
	// hardcoded `/bin/bash` in the agent-spawn path killed "+ Agent" on Windows
	// (Seq 1544). Only a Windows run can tell the two dialects apart.
	"src/shared/platform-launch.ts",
	"src/shared/launch-failure.ts",
	"src/bun/rpc-handlers/shared-pure.ts",
	"src/bun/rpc-handlers/tmux-pty.ts",
	"src/bun/rpc-handlers/tmux-pty/**",
	"src/bun/rpc-handlers/__tests__/agent-spawn-shell-launch.test.ts",
	// The agent command line itself (Seq 1737). It is TEXT the wrapper re-parses, so
	// POSIX quoting reached PowerShell as a syntax error and every Claude launch on
	// Windows died before the binary was looked up. Two parsers stand between the
	// quoting and the agent's argv, and only a Windows run puts both of them in line.
	"src/shared/agent-adapters/**",
	"src/bun/agents.ts",
	"src/bun/__tests__/agent-launch-args.test.ts",
	"src/bun/__tests__/agent-launch-args.bun-e2e.ts",
	"src/bun/agent-system-prompt-file.ts",
	"src/bun/__tests__/agent-command-golden.test.ts",
	// The length budget and the prose it caps. Same criterion (1): a body over the
	// Windows ceiling means no agent starts there at all, and the OS says nothing
	// useful about why — so a prompt edit has to re-prove Windows.
	"src/shared/agent-command-line-budget.ts",
	"src/shared/agent-skill-content.ts",
	"src/bun/__tests__/agent-command-line-budget.test.ts",
	// The git-operation panes (Seq 1547). Same criterion (1): these scripts push,
	// rebase and squash-merge, and only a Windows run can tell the two dialects
	// apart — a bash body handed to PowerShell half-runs instead of failing.
	"src/bun/git-op-script.ts",
	"src/bun/rpc-handlers/git-operations.ts",
	"src/bun/__tests__/git-op-script.test.ts",
	"src/bun/__tests__/git-op-pane.bun-e2e.ts",
	"src/bun/rpc-handlers/__tests__/git-op-pane-launch.test.ts",
	// Worktree creation with parallel checkout. Criterion (1): git starts its workers differently on Windows.
	"src/bun/__tests__/worktree-parallel-checkout.test.ts",
	// The dev-server pane (Seq 1546, issue #1387). Same criterion (1): its wrapper is
	// the user's own dev command surrounded by dev3's, and only a Windows run can tell
	// the two dialects apart. `task-aux-panes.ts` is in for the marker that re-finds
	// the pane — it used to carry a `.sh`, which matches nothing on Windows.
	"src/bun/dev-server-script.ts",
	"src/bun/dev3-task-runs.ts",
	"src/bun/windows-dev-server.ts",
	"src/bun/rpc-handlers/tmux-pty/dev-servers.ts",
	"src/bun/__tests__/windows-bobr-dev-server.bun-e2e.ts",
	"src/bun/task-aux-panes.ts",
	"src/bun/__tests__/dev-server-script.test.ts",
	"src/bun/__tests__/dev-server-pane.bun-e2e.ts",
	"src/bun/rpc-handlers/__tests__/dev-server-pane-launch.test.ts",
	// The same dialect as spoken by `dev3 pane run` (Seq 1548): its command composition
	// and the runner that executes it. Under (1) for the same reason — only the Windows
	// leg runs PowerShell, so an edit to either has to re-run the proof that executes it.
	"src/bun/pane-run-store.ts",
	"src/cli/commands/pane-exec.ts",
	"src/cli/__tests__/pane-run-exec.bun-e2e.ts",
	// Headless `dev3 remote` from the app-installed CLI (h0x91b/dev-3.0#2499): Unix `which`
	// and `tail` killed it on Windows, and only the packaged run there lacks both.
	"src/bun/headless-entry.ts",
	"src/bun/headless-views.ts",
	"src/bun/cloudflare-tunnel.ts",
	"src/bun/managed-cli-install.ts",
	"src/cli/commands/remote.ts",
	"src/cli/log-tail.ts",
	"src/cli/__tests__/remote-packaged.bun-e2e.ts",
	// This list and the script reading it decide the whole thing; changing either
	// has to re-prove Windows rather than judging its own change out of scope.
	"src/shared/windows-ci-scope.ts",
	"scripts/windows-ci-scope.ts",
] as const;

function toRegExp(pattern: string): RegExp {
	const source = pattern
		.split("**")
		.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll("\\*", "[^/]*"))
		.join(".*");
	return new RegExp(`^${source}$`);
}

const MATCHERS = WINDOWS_SCOPE_PATHS.map(toRegExp);

/** True when one repo-relative path (POSIX separators) is in Windows packaging scope. */
export function matchesWindowsScope(file: string): boolean {
	return MATCHERS.some((matcher) => matcher.test(file));
}

/** The changed files that put Windows in scope — empty means out of scope. */
export function windowsScopeHits(files: readonly string[]): string[] {
	return files.filter((file) => matchesWindowsScope(file));
}

import { dirname, join } from "node:path";
import { exitError } from "../output";
import { writeClaudeHooks, writeCodexHooks } from "../../shared/agent-hooks";
import { writeOmpStatusExtension } from "../../shared/omp-status-extension";
import { writePiStatusExtension } from "../../shared/pi-status-extension";
import { resolveDev3Home } from "../../shared/dev3-home";
import { parseInProjectTaskPath } from "../../shared/project-storage";
import { excludeTaskClaudeSettings, excludeTaskCodexHooks } from "../../bun/claude-config-git";
import { setMinLevel } from "../../bun/logger";
import { removeCursorHooks, writeCursorHooks } from "../../bun/cursor-hooks";

const WORKTREES_DIR = `${resolveDev3Home()}/worktrees`;

/**
 * Walk up from cwd to find the worktree root
 * (path matching ~/.dev3.0/worktrees/{slug}/{id}/worktree).
 */
function detectWorktreePath(cwd: string): string | null {
	const inProject = parseInProjectTaskPath(cwd);
	if (inProject?.inWorktree) return `${inProject.taskDir}/worktree`;
	let dir = cwd;
	for (let i = 0; i < 30; i++) {
		if (dir.startsWith(WORKTREES_DIR + "/")) {
			const relative = dir.slice(WORKTREES_DIR.length + 1);
			const parts = relative.split("/");
			if (parts.length >= 3 && parts[2] === "worktree") {
				return join(WORKTREES_DIR, parts[0], parts[1], "worktree");
			}
		}
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return null;
}

export async function handleRemoveCursorHooks(home?: string): Promise<void> {
	const result = await removeCursorHooks(home);
	const action = result.status === "removed" ? "Removed" : result.status === "skipped" ? "Skipped" : "No installed";
	process.stdout.write(`${action} Cursor hooks → ${result.path}${result.reason ? ` (${result.reason})` : ""}\n`);
}

export async function handleInstallHooks(options: { removeCursor?: boolean } = {}): Promise<void> {
	if (options.removeCursor) return handleRemoveCursorHooks();
	setMinLevel("error");
	const worktreePath = detectWorktreePath(process.cwd());
	if (!worktreePath) {
		exitError("Cannot detect worktree path", "Run this command from inside a dev-3.0 worktree.");
	}

	const claudeSettingsPath = join(worktreePath, ".claude", "settings.local.json");
	const codexHooksPath = join(worktreePath, ".codex", "hooks.json");

	const claudeSymlink = writeClaudeHooks(worktreePath).skippedSymlink;
	const codexSymlink = writeCodexHooks(worktreePath);
	if (!claudeSymlink) await excludeTaskClaudeSettings(worktreePath);
	if (!codexSymlink) await excludeTaskCodexHooks(worktreePath);
	const ompExtensionPath = writeOmpStatusExtension();
	const piExtensionPath = writePiStatusExtension();
	const cursorHooks = await writeCursorHooks();
	for (const link of [claudeSymlink, codexSymlink]) {
		if (link) process.stderr.write(`Warning: ${link} is a symlink; dev3 does not write through it, so the hooks under it were not installed.\n`);
	}
	process.stdout.write(`${cursorHooks.status === "skipped" ? "Skipped" : "Installed"} Cursor hooks → ${cursorHooks.path}${cursorHooks.reason ? ` (${cursorHooks.reason})` : ""}\n`);
	if (cursorHooks.status !== "skipped") {
		process.stdout.write(`  beforeSubmitPrompt/postToolUse → in-progress (only in a dev3 pane); stop → review-by-ai or review-by-user\n`);
	}

	if (claudeSymlink) {
		process.stdout.write(`Skipped Claude Code hooks → ${claudeSettingsPath} (symlink)\n`);
	} else {
		process.stdout.write(`Installed Claude Code hooks → ${claudeSettingsPath}\n`);
		process.stdout.write(`  SessionStart (startup/clear/compact) → recent task notes as context\n`);
		process.stdout.write(`  UserPromptSubmit → in-progress\n`);
		process.stdout.write(`  PreToolUse/PostToolUse → resume work without clearing another agent's approval\n`);
		process.stdout.write(`  PermissionRequest / permission or elicitation notification → user-questions\n`);
		process.stdout.write(`  Stop → review-by-user\n`);
	}
	if (codexSymlink) {
		process.stdout.write(`Skipped Codex hooks → ${codexHooksPath} (symlink)\n`);
	} else {
		process.stdout.write(`Installed Codex hooks → ${codexHooksPath}\n`);
		process.stdout.write(`  SessionStart → in-progress; on startup also recent task notes as context\n`);
		process.stdout.write(`  UserPromptSubmit → in-progress\n`);
		process.stdout.write(`  PreToolUse/PostToolUse → in-progress\n`);
		process.stdout.write(`  PermissionRequest → user-questions\n`);
		process.stdout.write(`  Stop → review-by-ai or review-by-user\n`);
		process.stdout.write(`  Trust: registered automatically when dev3 launches Codex\n`);
	}
	process.stdout.write(`Installed omp status extension → ${ompExtensionPath}\n`);
	process.stdout.write(`  Loaded with --hook on every dev3 omp launch; session/prompt/tool → in-progress,\n`);
	process.stdout.write(`  approval wait → user-questions, agent stop → review-by-ai or review-by-user\n`);
	process.stdout.write(`Installed pi status extension → ${piExtensionPath}\n`);
	process.stdout.write(`  Loaded with --extension on every dev3 pi launch; session/prompt/tool → in-progress,\n`);
	process.stdout.write(`  extension prompt wait → user-questions, agent settled → review-by-ai or review-by-user\n`);
}

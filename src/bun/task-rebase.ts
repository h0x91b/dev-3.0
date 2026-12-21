import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { TaskRebaseOutcome } from "../shared/types";
import { run, type GitRunResult } from "./git";

/**
 * Nobody can answer a prompt: the rebase runs in the app process, not a terminal.
 * `GIT_EDITOR=true` keeps each commit's message on `--continue` instead of opening
 * the user's `core.editor`, which would wait forever for a window nobody sees.
 */
const NON_INTERACTIVE_GIT_ENV = {
	GIT_EDITOR: "true",
	GIT_SEQUENCE_EDITOR: "true",
	GIT_MERGE_AUTOEDIT: "no",
	GIT_TERMINAL_PROMPT: "0",
};

/** The fetch before it may take 30 s; the two together stay inside the 2-minute RPC deadline. */
export const REBASE_GIT_TIMEOUT_MS = 75_000;

type PausedRebase = { token: string; conflictedFiles: string[] };

function readStateFile(dir: string, name: string): string {
	try {
		return readFileSync(join(dir, name), "utf-8").trim();
	} catch {
		return "";
	}
}

/**
 * The worktree's own git dir: `.git` itself, or — in a linked worktree — the
 * directory its `gitdir:` file names. Read from disk, not `git rev-parse`, so the
 * branch-status poll spawns nothing for it.
 */
function worktreeGitDir(worktree: string): string | null {
	const dotGit = join(worktree, ".git");
	try {
		if (statSync(dotGit).isDirectory()) return dotGit;
		const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf-8"))?.[1]?.trim();
		if (!pointer) return null;
		return isAbsolute(pointer) ? pointer : resolve(worktree, pointer);
	} catch {
		return null;
	}
}

/**
 * The rebase state directory, or null when no rebase is paused. `rebase-apply`
 * is shared with `git am`, which marks itself `applying`, not `rebasing`.
 */
function pausedRebaseDir(worktree: string): string | null {
	const gitDir = worktreeGitDir(worktree);
	if (!gitDir) return null;
	const merge = join(gitDir, "rebase-merge");
	if (existsSync(merge)) return merge;
	const apply = join(gitDir, "rebase-apply");
	return existsSync(join(apply, "rebasing")) ? apply : null;
}

/**
 * The paused rebase this worktree holds right now. Its token names WHICH rebase —
 * the branch, where it started and what it goes onto — so a popup opened on one
 * paused rebase can never continue or abort another one started since.
 */
async function readPausedRebase(worktree: string): Promise<PausedRebase | null> {
	const dir = pausedRebaseDir(worktree);
	if (!dir) return null;
	const token = [dir, readStateFile(dir, "head-name"), readStateFile(dir, "orig-head"), readStateFile(dir, "onto")].join("\n");
	const unmerged = await run(["git", "diff", "--name-only", "--diff-filter=U"], worktree);
	const conflictedFiles = unmerged.ok ? unmerged.stdout.split("\n").filter(Boolean) : [];
	return { token, conflictedFiles };
}

function gitOutput(result: GitRunResult): string {
	return [result.stdout, result.stderr].filter(Boolean).join("\n");
}

/** What git left behind is the verdict — read it, never infer it from the exit code alone. */
async function settle(worktree: string, result: GitRunResult, success: "rebased" | "aborted"): Promise<TaskRebaseOutcome> {
	const paused = await readPausedRebase(worktree);
	if (paused) {
		return { kind: "paused", pausedRebase: paused.token, conflictedFiles: paused.conflictedFiles, output: gitOutput(result), alreadyPaused: false };
	}
	if (result.ok) return { kind: success };
	return { kind: "refused", output: gitOutput(result), timedOut: result.timedOut === true };
}

/** The rebase already paused in the worktree, as Rebase hands it back: nothing re-run. */
export async function pausedTaskRebase(worktree: string): Promise<TaskRebaseOutcome | null> {
	const paused = await readPausedRebase(worktree);
	return paused && { kind: "paused", pausedRebase: paused.token, conflictedFiles: paused.conflictedFiles, output: "", alreadyPaused: true };
}

/**
 * Rebase the worktree's branch onto `target`. A rebase already paused there is
 * handed back untouched: starting another one, or abandoning it, is the user's call.
 */
export async function startTaskRebase(worktree: string, target: string): Promise<TaskRebaseOutcome> {
	const paused = await pausedTaskRebase(worktree);
	if (paused) return paused;
	const result = await run(["git", "rebase", target], worktree, { timeoutMs: REBASE_GIT_TIMEOUT_MS, env: NON_INTERACTIVE_GIT_ENV });
	return settle(worktree, result, "rebased");
}

/**
 * Continue or abort the paused rebase the caller saw. Anything else paused there —
 * or nothing at all — answers `changed` and runs no git: no implicit staging, no
 * stash, no abort of a rebase the popup never showed.
 */
export async function resolveTaskRebase(worktree: string, action: "continue" | "abort", expectedToken: string): Promise<TaskRebaseOutcome> {
	const current = await readPausedRebase(worktree);
	if (!current || current.token !== expectedToken) return { kind: "changed" };
	const result = await run(["git", "rebase", action === "continue" ? "--continue" : "--abort"], worktree, {
		timeoutMs: REBASE_GIT_TIMEOUT_MS,
		env: NON_INTERACTIVE_GIT_ENV,
	});
	return settle(worktree, result, action === "continue" ? "rebased" : "aborted");
}

/** Cheap enough for the branch-status poll: a few stats, no git process. */
export function isRebasePaused(worktree: string): boolean {
	return pausedRebaseDir(worktree) !== null;
}

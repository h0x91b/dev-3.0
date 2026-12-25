import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * The own-harness filter (`decisions/2026/12/09/own-harness-design.md`, D5) sits in
 * `data.loadTasks`/`getTask`: while the setting is off, harness tasks are not there.
 * A reader that would lose data or mislead a decision by not seeing one must read
 * `loadTasksUnfiltered` instead. Every caller is classified here, with its reason;
 * a new caller fails this suite until someone decides which side it is on.
 */
type Classification = { filtered?: string; unfiltered?: string; port?: string };

const CALLERS: Record<string, Classification> = {
	"src/bun/agent-exit-probe.ts": { filtered: "probes agents of running tasks; a hidden task runs nothing" },
	"src/bun/automation-outcomes.ts": { filtered: "a hidden run keeps its last outcome, and nobody can answer it, so it holds back no run on the terminal default" },
	"src/bun/auto-hibernate.ts": { filtered: "hibernation candidates; a hidden task has no terminal" },
	"src/bun/board-copy.ts": {
		filtered: "export: the copy may be committed, so a hidden harness task stays out of it",
		unfiltered: "restore: an empty-board check and id clashes must count hidden tasks too",
	},
	"src/bun/board-operations/labels.ts": { filtered: "label edits on the visible board; a hidden task keeps its ids" },
	"src/bun/chat-image-retention.ts": { port: "takes its reader as a dependency; the scheduler passes loadTasksUnfiltered" },
	"src/bun/claude-folder-notice.ts": { filtered: "the folder-switch warning counts active tasks; a hidden one runs no agent" },
	"src/bun/cli-socket/approvals.ts": { filtered: "approval dialogs name visible tasks only" },
	"src/bun/cli-socket/board-metadata-commands.ts": { filtered: "CLI surface: hidden means hidden from the CLI" },
	"src/bun/cli-socket/system-commands.ts": { filtered: "CLI surface: hidden means hidden from the CLI" },
	"src/bun/cli-socket/task-commands.ts": { filtered: "CLI surface: hidden means hidden from the CLI" },
	"src/bun/cli-socket/task-resolution.ts": { filtered: "task refs resolve to visible tasks; a hidden one gets exit 54" },
	"src/bun/coordinator-board.ts": { filtered: "coordinator board view" },
	"src/bun/deep-link.ts": { filtered: "a deep link opens visible tasks only" },
	"src/bun/launch-after.ts": { filtered: "arming refusals and dependency summaries for the visible board; the tick gets every task" },
	"src/bun/lifecycle/activities.ts": { filtered: "merge and rebase hand-offs skip a hidden task (W10)" },
	"src/bun/lifecycle/rehydrate.ts": { unfiltered: "boot recovery: a hidden task's worktree stays protected; harness tasks are skipped" },
	"src/bun/lifecycle/service.ts": { filtered: "lifecycle events address visible tasks" },
	"src/bun/live-artifact-url.ts": { filtered: "live artifact links of visible tasks" },
	"src/bun/port-scanner.ts": { unfiltered: "port attribution: a hidden task's port must not look foreign" },
	"src/bun/project-config-dir.ts": { filtered: "config writes into visible tasks' worktrees only" },
	"src/bun/rate-limit-monitor.ts": { filtered: "the sessions screen lists visible tasks" },
	"src/bun/resource-monitor.ts": { unfiltered: "resource attribution: a hidden task's process must not look orphaned" },
	"src/bun/rpc-handlers/agent-usage.ts": { filtered: "Claude API-profile billing lookup; a hidden harness task runs no Claude pane" },
	"src/bun/rpc-handlers/artifact-messages.ts": { filtered: "RPC surface" },
	"src/bun/rpc-handlers/conversation-import-handlers.ts": { filtered: "RPC surface; harness tasks import no terminal sessions" },
	"src/bun/rpc-handlers/task-conversation-handlers.ts": { filtered: "a hidden task's conversation is not shown" },
	"src/bun/rpc-handlers/epics.ts": { filtered: "RPC surface" },
	"src/bun/rpc-handlers/library.ts": { filtered: "RPC surface" },
	"src/bun/rpc-handlers/notes-labels.ts": {
		filtered: "custom-column deletion moves visible tasks; a hidden one's dangling column heals on load",
		unfiltered: "shared-media delete preview: a hidden task may still reference the file",
	},
	"src/bun/rpc-handlers/productivity-stats.ts": { filtered: "stats show the visible board" },
	"src/bun/rpc-handlers/settings-config.ts": {
		filtered: "update and tmux-restart impact count running tasks; hidden ones run nothing",
		unfiltered: "storage and git-workflow switch blockers must see every task that holds a worktree",
	},
	"src/bun/rpc-handlers/task-lifecycle.ts": { filtered: "RPC surface" },
	"src/bun/rpc-handlers/tmux-pty/task-launch.ts": { filtered: "launches visible tasks only" },
	"src/bun/rpc-handlers/tmux-pty/tmux-control.ts": { filtered: "tmux sessions of visible tasks" },
	"src/bun/reply-reminders.ts": { unfiltered: "a hidden recipient still holds the message a reminder waits for; hidden is not gone" },
	"src/bun/scheduled-launch-scheduler.ts": { unfiltered: "a hidden prerequisite is waiting, not gone; hidden waiters are skipped" },
	"src/bun/scheduled-message-scheduler.ts": { filtered: "a hidden task's queue waits untouched until the setting is on" },
	"src/bun/self-update-watch.ts": { filtered: "counts agents at risk; a hidden task runs no agent in H1" },
	"src/bun/shared-media-delete.ts": { port: "takes its reader as a parameter; every caller passes loadTasksUnfiltered" },
	"src/bun/shared-media-retention.ts": { port: "takes its reader as a dependency; the scheduler passes loadTasksUnfiltered" },
	"src/bun/task-dependencies.ts": { filtered: "dependency edits on the visible board" },
	"src/bun/task-keep-alive-scheduler.ts": { filtered: "keep-alive revives terminal agents; a hidden task has none" },
	"src/bun/task-lineage.ts": { filtered: "lineage of visible tasks" },
	"src/bun/task-pr-refs.ts": { filtered: "PR refs of visible tasks" },
	"src/bun/telemetry-profile.ts": { filtered: "bucketed board size of what the user sees" },
	"src/bun/worktree-cleanup-scheduler.ts": {
		port: "fills the `loadTasks` dependency of shared-media-retention and chat-image-retention",
		unfiltered: "media retention: a hidden task may still reference a file",
	},
	"src/bun/worktree-disk-usage.ts": { unfiltered: "disk attribution: a hidden task's worktree must not look orphaned" },
	"src/bun/harness-visibility-switch.ts": { unfiltered: "the Own harness switch counts and announces exactly the hidden harness tasks" },
};

/** Generated text, not code: the bundled changelog quotes identifiers. */
const NOT_CODE = new Set(["src/bun/changelog-bundled.ts"]);

/** The only files allowed to name `tasks.json`, each with its reason. */
const TASK_FILE_READERS: Record<string, string> = {
	"src/bun/leftover-sweep.ts": "looks at the ends of the file, to see that a half-written copy beside it is not the only good one; reads no task",
	"src/bun/data.ts": "the data layer: owns the file and filters dev3 tasks while the setting is off",
	"src/shared/project-storage.ts": "defines the path",
	"src/shared/project-task-files.ts": "the sync reader for the CLI and doctor; its \"visible\" mode filters dev3 tasks",
	"src/cli/commands/doctor-worktrees.ts": "decides which worktrees are orphaned, so it must see every task, hidden ones included",
	"src/cli/context.ts": "diagnostics name the file; no task is read from it",
	"src/bun/project-storage-switch.ts": "restamps unstarted tasks in place; a hidden one moves with the board",
	"src/bun/rpc-handlers/settings-config.ts": "locks the file across a storage switch; reads nothing",
};

/** The legacy file is read once by the importer; doctor still counts its worktrees as owned. */
const LEGACY_HARNESS_FILE_READERS = new Set([
	"src/bun/data.ts",
	"src/shared/project-storage.ts",
	"src/cli/commands/doctor-worktrees.ts",
]);

const ROOT = join(__dirname, "../../..");

function sourceFiles(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) {
			if (name === "__tests__" || name === "node_modules") continue;
			out.push(...sourceFiles(path));
		} else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
			out.push(relative(ROOT, path));
		}
	}
	return out;
}

function code(file: string): string {
	return readFileSync(join(ROOT, file), "utf8")
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/^\s*\/\/.*$/gm, "");
}

const FILES = ["src/bun", "src/cli", "src/shared", "src/mainview"].flatMap((dir) => sourceFiles(join(ROOT, dir)))
	.filter((file) => !NOT_CODE.has(file));

describe("loadTasks callers under the own-harness filter", () => {
	const usesFiltered = FILES.filter((f) => f !== "src/bun/data.ts" && /\bloadTasks\b/.test(code(f)));
	const usesUnfiltered = FILES.filter((f) => f !== "src/bun/data.ts" && /\bloadTasksUnfiltered\b/.test(code(f)));

	it("classifies every caller of loadTasks", () => {
		const unclassified = usesFiltered.filter((f) => !CALLERS[f]?.filtered && !CALLERS[f]?.port);
		expect(unclassified, "add the file to CALLERS: filtered, or switch it to loadTasksUnfiltered and say why").toEqual([]);
	});

	it("gives every caller of loadTasksUnfiltered a reason", () => {
		expect(usesUnfiltered.filter((f) => !CALLERS[f]?.unfiltered)).toEqual([]);
	});

	it("keeps no stale entry", () => {
		const stale = Object.entries(CALLERS).filter(([file, c]) =>
			(c.filtered || c.port ? !usesFiltered.includes(file) : false) || (c.unfiltered ? !usesUnfiltered.includes(file) : false));
		expect(stale.map(([file]) => file)).toEqual([]);
	});
});

describe("direct reads of a task file", () => {
	const TASK_FILE = /tasks\.json["'`]|\bprojectTasksFile\(|\bTASKS_FILE_NAME\b/;
	const LEGACY_FILE = /\bHARNESS_TASKS_FILE_NAME\b|\bprojectHarnessTasksFile\(/;

	it("happen only in the files that know dev3 tasks live in tasks.json", () => {
		const offenders = FILES.filter((f) => !TASK_FILE_READERS[f] && TASK_FILE.test(code(f)));
		expect(offenders, "read task records through src/shared/project-task-files.ts or the data layer").toEqual([]);
	});

	it("keep no stale reader", () => {
		expect(Object.keys(TASK_FILE_READERS).filter((f) => !TASK_FILE.test(code(f)))).toEqual([]);
	});

	it("leave harness-tasks.json to the one-time import and doctor", () => {
		expect(FILES.filter((f) => LEGACY_FILE.test(code(f))).sort()).toEqual([...LEGACY_HARNESS_FILE_READERS].sort());
	});
});

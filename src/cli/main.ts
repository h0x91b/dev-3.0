import { extractInstanceFlag, parseArgs, resolveFileArgs } from "./args";
import { detectContext, resolveInstanceSocket, resolveSocketPath, resolveSocketPathWithRetry, socketDiagnostics } from "./context";
import { exitAppNotRunning, exitUsage } from "./output";
import { handleProjects } from "./commands/projects";
import { handleSpaces } from "./commands/spaces";
import { handleEpic } from "./commands/epic";
import { handleSubagent } from "./commands/subagent";
import { handleUserProfile } from "./commands/user-profile";
import { handleMesh } from "./commands/mesh";
import { handleTasks } from "./commands/tasks";
import { handleTask } from "./commands/task";
import { handleCurrent } from "./commands/current";
import { handleNote } from "./commands/note";
import { handleReview } from "./commands/review";
import { handleEvents } from "./commands/events";
import { handleApprovals, handleStats } from "./commands/stats";
import { handleVents } from "./commands/vents";
import { handleFailureStats } from "./commands/failure-stats";
import { handleOverview } from "./commands/overview";
import { handleKeepAlive } from "./commands/keep-alive";
import { handleLabel } from "./commands/label";
import { handleBoard } from "./commands/board";
import { handleAutomations } from "./commands/automations";
import { handleInstallHooks } from "./commands/install-hooks";
import { handleInstallSkills } from "./commands/install-skills";
import { OFFLINE_CONFIG_SUBCOMMANDS, handleConfig } from "./commands/config";
import { handleDevServer } from "./commands/dev-server";
import { handleRemote } from "./commands/remote";
import { LOCAL_HELP, expandLocalAlias, localHostError } from "./commands/local";
import { handleGui } from "./commands/gui";
import { handleConversations, handleImportCurrentSession, resolveImportTarget } from "./commands/conversations";
import { handleNotify, handleAttention, handleUi } from "./commands/ui-control";
import { handleMessage, unreachableAppVerdict } from "./commands/message";
import { handlePeek } from "./commands/peek";
import { OFFLINE_EXTENSION_SUBCOMMANDS, handleExtension, handleExtensionOffline, runExtensionDevHostVerb } from "./commands/extension";
import { EXTENSION_DEV_VERB } from "../shared/extension-dev";
import { handlePr } from "./commands/pr";
import { handlePrWatch } from "./commands/pr-watch";
import { handleSecret } from "./commands/secret";
import { handlePane } from "./commands/pane";
import { handleAgent } from "./commands/agent";
import { handleSender } from "./commands/sender";
import { handlePaneExec } from "./commands/pane-exec";
import { PANE_RUN_VERB } from "../bun/pane-run-store";
import { DEV_SERVER_LOG_SINK_VERB } from "../shared/dev-server-log";
import { handleDevServerLogSink } from "./commands/dev-server-log-sink";
import { handleShowImage, handleShowMedia } from "./commands/show-image";
import { handleShowArtifact } from "./commands/show-artifact";
import { handleLive } from "./commands/live";
import { handleArtifactTemplate } from "./commands/artifact-template";
import { handleInlineHtml } from "./commands/inline-html";
import { handleAgyStatusLine } from "./commands/agy-statusline";
import { handleSettings } from "./commands/settings";
import { handleStatusLine } from "./commands/statusline";
import { handleAgyHook } from "./commands/agy-hook";
import { handleCodexHook } from "./commands/codex-hook";
import { handleCodexPermissionWait } from "./commands/codex-permission-wait";
import { handleCopilotHook } from "./commands/copilot-hook";
import { handleCursorUsage } from "./commands/cursor-usage";
import { handleCursorHook } from "./commands/cursor-hook";
import { handleExtensionHook } from "./commands/extension-hook";
import { handleClaudePrompt } from "./commands/claude-prompt";
import { handleClaudePreTool } from "./commands/claude-pre-tool";
import { handleClaudePostTool } from "./commands/claude-post-tool";
import { handleClaudeInbox } from "./commands/claude-inbox";
import { handleClaudePermission } from "./commands/claude-permission";
import { handleClaudePermissionWait } from "./commands/claude-permission-wait";
import { handleClaudePostToolFailed } from "./commands/claude-post-tool-failed";
import { handleClaudeTurnEnded } from "./commands/claude-turn-ended";
import { handleClaudeClaim } from "./commands/claude-claim";
import { handleClaudeSessionStart, handleNoteRecent } from "./commands/recent-notes";
import { handleAgentExitedHook } from "./commands/agent-exited";
import { handleClaudeStopFailure } from "./commands/claude-stop-failure";
import { handleDoctor } from "./commands/doctor";
import { handleUpdate } from "./commands/update";
import { TOLERATE_APP_OFFLINE_FLAG } from "../shared/agent-hooks";
import { BUILD_TIME, BUILD_COMMIT, BUILD_VERSION } from "../shared/build-info.generated";
import { CLI_EXIT_CODE_CODEX_SANDBOX_APPROVAL_REQUIRED, CLI_EXIT_CODE_INSTANCE_NOT_FOUND, CLI_EXIT_CODE_SUCCESS } from "../shared/cli-exit-codes";
import { INSTANCE_FLAG, INSTANCE_SELECTOR_SYNTAX, parseInstanceSelector } from "../shared/cli-instance";
import { codexSandboxRefusal } from "./codex-sandbox-guard";
import { exitOnUnhandledError, installEpipeGuard } from "./epipe";
import { recordExit } from "./failure-exit";
import { resolveHelp } from "./help";

const HELP = `dev3 — AI-facing CLI for the dev-3.0 Kanban board.
Auto-detects project and task from the worktree context.

Commands:
  dev3 secret run --env NAME -- command [args...]  Ask for a secret in the app; run once, discard output
  dev3 agent list [--json]              List agent and preset IDs for managed launches
  dev3 agent spawn [--task <id>] [--agent <id>] [--config <id>] [--prompt <text>|-] [--handoff [--from <handle>] [--close-source]] [--as-main] [--window [name]] [--json]
  dev3 agent resume [--task <id>] [--allow-agent-latest] [--json]
                                         Add one managed agent to an existing task (asks for approval from a task worktree)
  dev3 agent exit [--agent <handle>] [--task <id>] [--json]  An extra agent ends its own session after its turn (or closes another extra agent)
  dev3 agent promote [--agent <handle>] [--task <id>] [--json]  Make an agent pane the task's main agent
  dev3 current [--brief]                Show current project, task, status
                                         (--brief: hide the full description if you already have it in your prompt)
  dev3 task show [--task <id>] [--notes] [--history] [--json]  Full task details
                                         (always shows current overview; --notes inlines note bodies, --history shows title/overview change log; --json prints a stable object)
  dev3 task move [--task <id>] --status <status> [--agent <id> [--config <id>]]  Change task status
  dev3 task terminal-backend [--task <id>] [--to tmux|native]  Inspect/switch this task's terminal backend
  dev3 task hibernate [<id>|--task <id>] [--json]  Park a task: stop agent, terminal, dev server; keep the worktree
  dev3 task wake [<id>|--task <id>] --resume|--shell [--json]  Wake a hibernated task (resume the agent, or a plain shell)
  dev3 task update [--task <id>] --title "..." [--description "..." | --description -] [--manual-completion on|off] [--type coordinator|pr-review|board-cleanup|standard] [--epic <name|id> | --no-epic] [--depends-on <id>[,<id>...]] [--no-depends-on [<id>...]] [--start-after <id> [--until completed|merged] | --no-start-after] [--branch <ref> | --no-branch]  Update task fields
  dev3 task create --title "..." [--description "..." | --description -] [--pr <n> | --branch <ref>] [--priority P0..P4] [--json] [--type coordinator|pr-review|board-cleanup|standard] [--epic <name|id> | --no-epic] [--depends-on <id>[,<id>...]] [--start-after <id> [--until completed|merged]]  Create a new task (To Do)
                                         (--pr <n> starts the worktree on that pull request's branch and implies --type pr-review)
  dev3 note add "..." [--content "..."] [--task <id>] [--source user]  Add note to a task
  dev3 note list [--task <id>]          List notes
  dev3 note show <id> [--task <task>]   Show one note's full body (8-char prefix works)
  dev3 note recent [--task <task>]      The 5 newest notes, size-bounded (what new sessions get)
  dev3 note delete <id> [--task <task>] Delete note (8-char prefix works)
  dev3 review list [--unresolved] [--json] [--task <id>]  The user's review comments on your diff and artifacts
  dev3 review resolve <id> ["..."|--reply "..."] [--task <id>]  Close a comment you handled (8-char prefix works)
  dev3 review reply <id> "..."|--reply "..." [--task <id>]  Answer a comment without closing it
  dev3 review reopen <id> [--task <id>]  Reopen a resolved comment
  dev3 vents "name" "markdown"          File anonymous dev3-platform feedback
  dev3 events [--from <id|cursor|duration>] [--project <ref>|all] [--json]  Cross-task feed of notes and column moves
  dev3 stats productivity|usage|limits|memory|prices [--project <id>] [--since <dur|date>] [--json]  Read-only Stats page numbers
  dev3 stats failures [--json]          dev3's own failures per kind against the vents filed (no app needed)
  dev3 approvals list [--project <id>] [--json]  Requests waiting for the user's answer (read only)
  dev3 sender inbox|ack --as-sender <id> [--json]  An outside agent reads or acknowledges task replies
  dev3 overview set "..." [--task <id>] Set task overview (one paragraph)
  dev3 overview show [--task <id>]      Show task overview (or description fallback)
  dev3 overview clear [--task <id>]     Remove task overview
  dev3 keep-alive on [--task <id>]      Auto-revive this task's agent when its process exits
  dev3 keep-alive off [--task <id>]     Stop auto-reviving this task
  dev3 keep-alive status [--task <id>]  Show keep-alive state for a task
  dev3 keep-alive list [--all]          List kept-alive tasks (current project, or --all)
  dev3 board export [--project <id>] [--json]  Write the board copy in .dev3/board/ now (copy must be on)
  dev3 label list                       List project labels
  dev3 label create "name" [--color "#hex"]  Create label
  dev3 label delete <id>                Delete label
  dev3 label set <id> [<id>...] [--task <task>]  REPLACE the task's labels with exactly these
  dev3 label add <id> [<id>...] [--task <task>]  Add labels, keeping the existing ones
  dev3 label remove <id> [<id>...] [--task <task>]  Remove only these labels
  dev3 label set --clear [--task <id>]  Remove all labels from a task
  dev3 tasks list [--open] [--json] [--status <s>] [--label <id>] [--priority P0,P1] [--sort priority|seq] [--limit <n>] [--offset <n>]  List tasks (highest priority first, default 50)
  dev3 tasks list --children-of seq:<N> [--project <id>] [--json]  Tasks created from inside that task, across projects
  dev3 tasks list --epic <name|id> [--json]  Every task in that epic, across projects and statuses
  dev3 epic list [--all] [--json]       List epics (id, colour, name, state, task count); --all includes archived
  dev3 epic create --name "..." [--color #hex]  Create an epic (the user, or a coordinator task; exit 45 otherwise)
  dev3 epic update <name|id> [--name "..."] [--color #hex]  Rename or recolour an epic
  dev3 epic archive|unarchive <name|id>  Close or reopen an epic (there is no delete)
  dev3 subagent propose --name "..." --when "..."  Show the user a subagent you wrote for them; they save it (exit 64 refused)
  dev3 user-profile [--json]            How well the user knows each topic, and how they like answers
  dev3 user-profile set "<topic>" newcomer|working|expert --reason "..." [--new]  Record a level (exit 60 read-only, 61 refused)
  dev3 automations list                 List project automations (scheduled agent runs)
  dev3 automations show <id>            Automation details + run history
  dev3 automations create --name "..." [--prompt "..." | --prompt -] --rrule "FREQ=DAILY;BYHOUR=9" [--template shipped-report]
  dev3 automations update <id> [--enable|--disable] [--rrule ...] [--prompt ... | --prompt -]
  dev3 automations delete <id>          Delete an automation
  dev3 automations run <id>             Fire an automation now (creates its task)
  dev3 automations templates            List built-in templates
  dev3 conversations search "<query>" [--limit N] [--all-statuses] [--full] [--json]  Search past task conversations (completed/cancelled)
  dev3 conversations dump [--latest] [--stdout]  Parse this task's agent transcripts into JSON
  dev3 conversations handoff [--for claude|codex]  Retell this conversation as one message for another agent
  dev3 import [--json]                  Put the Claude Code conversation you are running inside onto the board as a task
                                         (takes nothing: the working directory picks the project, CLAUDE_CODE_SESSION_ID picks the conversation)
  dev3 dev-server start [task-id] [server] [--all] [--wait] [--env KEY=VALUE ...] [-- <script args>...]  Start a task dev server (--wait blocks until it listens; --env is repeatable; args after -- are appended to the script)
  dev3 dev-server stop [task-id] [server] [--all]  Stop a task dev server
  dev3 dev-server restart [task-id] [server] [--all] [--wait]  Restart a task dev server (reuses the env and args of the last start)
  dev3 dev-server status [task-id]      Show task dev server status
  dev3 dev-server logs [task-id] [--lines N]  Print the tail of the dev server's own output
  dev3 notify "msg" [--level info|success|error] [--duration <seconds>] [--desktop]  Show an in-app toast (or OS notification); clicking opens the task
  dev3 attention "reason" [--task <id>] Light the red attention badge on the task card (reason shows on hover)
  dev3 attention --clear [--task <id>]  Lower the attention badge and drop its accumulated reasons
  dev3 message --subject "<about 6 words>" "text" [--in <dur> | --at <hh:mm[Z|±hh:mm]>] [--task <id>]  Send text to the task's live agent now, or schedule it (Send later); --subject is required and stored with the message
  dev3 message --list [--json] [--task <id>]  Pending scheduled messages (id, due in local + UTC, sender)
  dev3 message --cancel <id> [--task <id>]  Cancel one pending scheduled message
  dev3 show-image <path> [--caption "..."] [<path> ...]  Show images (screenshots/renders) in an in-app viewer bound to the task; each --caption annotates the preceding image
  dev3 show-media <video|audio> [--caption "..."] [<path> ...]  Play MP4/WebM video and MP3/M4A/WAV/OGG audio (max 300 MB each) in the same viewer as show-image; never autoplays
  dev3 show-media a.mp4 --vs b.mp4  Compare two versions A/B (side by side or wipe, synced); show-image takes --vs for two images
  dev3 show-artifact <report-dir | file.html> [--assets <file...>] [--title "..."]  Show a task-bound HTML artifact; a directory publishes with every CSS, JS, image, video and audio file under it
  dev3 live <publish|adopt|url|status|list|get|set|patch|delete|events|ack|clear>  The task's one Live Artifact: a page replaced in place plus a store it shares with the agent (dev3 live for usage)
  dev3 artifact-template [--task <id>]   Copy this task's dev3 artifact starter into ./dev3-artifact-report — recovery when $DEV3_ARTIFACT_TEMPLATE_DIR is missing
  dev3 inline-html <index.html|dir> -o <out.html> [--json]  Fold a multi-file HTML report into one self-contained file (for a gist / preview URL); refuses on missing assets or embedded credentials
  dev3 peek [--task <id>] [--pane <N|paneId>] [--lines <N>] [--json] [--follow [--interval <s>]]  Read-only glance at a task's terminal: pane summary with output freshness + the tail of one pane; --follow re-prints only changed screens
  dev3 pane list [--json]                Which terminal backend you are on, which panes exist, which one is yours
  dev3 pane run "<command>" [--below] [--label <name>]  Run a command in a neighbouring pane of your own terminal
  dev3 pane logs <run-id> [--lines <N>]  That run's outcome (running / exit code) + the tail of what it printed
  dev3 pane close <run-id>               Close the run's pane (kills the command)
  dev3 ui state [--json]                 Show focused task/project, foreground, user idle time + the worktree's tmux layout (ASCII pane map)
  dev3 pr create --title "..." [--description "..." | --description -] [--base <branch>] [--draft] [--assignee <login>] [--auto-merge[=squash|merge|rebase]]
                                         Push this branch and open a pull request for it via gh
                                         (needs an authenticated gh — exits 23 before pushing if not;
                                          inside a task the body links back to the originating task)
  dev3 pr auto-merge [<number|url>] [--strategy squash|merge|rebase] [--off]
                                         Set (or clear) auto-merge on an existing pull request —
                                         defaults to the one for the branch checked out here
  dev3 config show [--json]              Effective project settings, each with the layer it came from
  dev3 config get <key>[.<name>] [--json]  One effective value
  dev3 config set <key>[.<name>] <value> [--local] [--main]  Validated write to .dev3/config.json (--local: config.local.json)
  dev3 config unset <key>[.<name>] [--local] [--main]  Remove a key from that file
  dev3 config validate [--file <path>] [--json]  Check the .dev3 config files against the schema (exit 47 on errors; no app needed)
  dev3 config schema [<key>] [--json]    Every configurable field: type, default, example (--json: JSON Schema; no app needed)
  dev3 config export                     Export settings to .dev3/config.json
  dev3 extension status [<id>] [--json] [--wait [--timeout <s>]]  Whether each installed extension runs, and why not (exit 58 broken, 59 still undecided)
  dev3 extension types                   Print the extension API's TypeScript types (no app needed)
  dev3 extension dev <path>              Run an extension you are writing on a throwaway board, reloading on every save (no app needed)
  dev3 doctor [--json]                   Check install health (app bundle, tmux shim, brew state); works without the app running
  dev3 doctor --processes [--json]       Which task owns each native terminal host/shell (seq, pane, role, pid, liveness)
  dev3 install-hooks [--remove-cursor]   Install agent hooks, or remove global Cursor hooks
  dev3 install-skills                    Install agent skills globally
  dev3 projects list [--json]           List all projects with the spaces they belong to
  dev3 projects add <path> [--name "..."] [--space <id|name>]... [--new-space "..."]... [--no-space] [--init | --no-git-workflow] [--json]
                                         Register a local git repo (or, with --no-git-workflow, a plain folder) as a project (exit 33 if already registered)
  dev3 projects clone <git-url> [--dir <parent>] [--name "..."] [--space ...] [--new-space ...] [--no-space] [--json]
                                         Clone a repo into the app's clone folder (or --dir) and register it
  dev3 projects get [<key>] [--project <id>] [--json]  Machine-local Project Settings switches (gitWorkflow, storageRoot, ...)
  dev3 projects set <key> <value> [--project <id>]  Change one (user or coordinator only; exit 49 otherwise)
  dev3 settings get [<key>] [--json]    App-wide statusline switches (statusLineHideUsage, statusLineShowAccount)
  dev3 settings set <key> on|off        Change one (user or coordinator only; exit 62 otherwise)
  dev3 spaces list [--json]             List spaces with their projects and ids
  dev3 spaces create "name" [--project <id>]...  Create a space (never empty: defaults to the current project)
  dev3 spaces set|add|remove <space>... [--project <id>]  Change a project's spaces (set REPLACES; set --no-space = none)
  dev3 remote [start|status|url|stop]    Run headless — serve the UI to a browser
                                         (backgrounds by default; manage it with
                                          status / url / restart / logs / stop.
                                          See "dev3 remote --help" for full usage)
  dev3 local [<remote subcommand>]       Same as dev3 remote --no-tunnel --host 127.0.0.1:
                                         this machine only, no LAN, no public URL
  dev3 update [--check|--dry-run]         Install a newer dev3 (brew or CLI tarball, auto-detected).
                                         On a box running \`dev3 remote\`, the server does the restart
                                         itself and keeps its public tunnel URL and your session.
  dev3 gui                               Launch the dev-3.0 desktop app
                                         (Linux: lazily downloads bundle on first run.
                                          See "dev3 gui --help" for full usage)

Statuses: todo, in-progress, user-questions, review-by-ai, review-by-user
  ("completed" and "cancelled" ask the user to approve first; see "dev3 task move --help")

@file syntax: any argument starting with @ reads from file (e.g. @plan.md).
  Double @@ for literal @.
  Use - for stdin on task and PR descriptions, note content, and automation prompts.

Options: --project <id> (override auto-detect), --task <id> / --task-id <id> (override task target), --help, --version

Run "dev3 <command> --help" (e.g. "dev3 task --help") for command-specific usage,
or "dev3 <command> <subcommand> --help" (e.g. "dev3 task create --help") for a single subcommand.
`;


/**
 * Turn an `--instance` value into a socket path, or leave. A bad spelling is a
 * usage error; a well-formed selector nothing answers to is its own exit code,
 * so a script can tell "I asked for the wrong instance" from "no app running".
 */
function resolveRequestedInstance(value: string): string {
	const selector = parseInstanceSelector(value);
	if (!selector) {
		exitUsage(`Invalid ${INSTANCE_FLAG} value "${value}". Expected: ${INSTANCE_SELECTOR_SYNTAX}`);
	}
	const { socketPath, error } = resolveInstanceSocket(selector);
	if (socketPath) return socketPath;
	process.stderr.write(`${error}\n`);
	process.exit(CLI_EXIT_CODE_INSTANCE_NOT_FOUND);
}

async function main(): Promise<void> {
	// `--instance` targets the whole invocation, not one command, so it leaves
	// argv before help routing and per-command flag validation ever see it.
	const { rest: argvRest, value: instanceValue } = extractInstanceFlag(process.argv.slice(2));

	// `dev3 local` is `dev3 remote` with loopback-only defaults, so it is rewritten
	// before help routing and the EPIPE guard ever see it.
	if (argvRest[0] === "local" && (argvRest.includes("--help") || argvRest.includes("-h"))) {
		process.stdout.write(LOCAL_HELP);
		process.exit(CLI_EXIT_CODE_SUCCESS);
	}
	const rawArgs = argvRest[0] === "local" ? expandLocalAlias(argvRest) : argvRest;
	if (argvRest[0] === "local") {
		const problem = localHostError(rawArgs);
		if (problem) exitUsage(problem);
	}

	// Every short print-and-exit command may have its stdout closed early by a
	// downstream consumer (`dev3 … | head`, `| grep -m1`, quitting a pager).
	// Install the broken-pipe guard so that turns into a clean exit instead of a
	// raw Bun EPIPE stack trace. `remote`/`gui` are long-running and install
	// their own crash handlers, so we leave them untouched.
	if (rawArgs[0] !== "remote" && rawArgs[0] !== "gui") {
		installEpipeGuard();
	}

	// `--help` routing (pure decision in help.ts so it stays unit-testable):
	// a known command/subcommand gets focused help from the declarative registry,
	// `remote`/`gui --help` fall through to their own handlers, and everything
	// else (incl. no args) prints the generic top-level help.
	const help = resolveHelp(rawArgs);
	if (help.action === "command") {
		process.stdout.write(help.text);
		process.exit(CLI_EXIT_CODE_SUCCESS);
	}
	if (help.action === "top") {
		process.stdout.write(HELP);
		process.exit(CLI_EXIT_CODE_SUCCESS);
	}

	const ownArgs = rawArgs.includes("--") ? rawArgs.slice(0, rawArgs.indexOf("--")) : rawArgs;
	if (ownArgs.includes("--version") || ownArgs.includes("-v")) {
		process.stdout.write(`dev3 v${BUILD_VERSION} (${BUILD_COMMIT}) ${BUILD_TIME}\n`);
		process.exit(CLI_EXIT_CODE_SUCCESS);
	}

	const command = rawArgs[0];
	if (process.env.DEV3_FORK === "1" && !["current", "peek", "vents", "help"].includes(command)) {
		exitUsage("A conversation copy cannot act for its parent. Return the result to the parent instead.");
	}
	const subcommand = rawArgs[1] && !rawArgs[1].startsWith("--") ? rawArgs[1] : undefined;
	if (command === "hook" && subcommand === "cursor-usage") {
		try { handleCursorUsage(await Bun.stdin.text()); }
		catch { /* Accounting remains successful if stdin cannot be read. */ }
		return;
	}
	const restArgs = subcommand ? rawArgs.slice(2) : rawArgs.slice(1);
	const parsedArgs = parseArgs(restArgs, `${command} ${subcommand ?? ""}`);
	const sandboxRefusal = codexSandboxRefusal(process.env, {
		command, subcommand, instance: instanceValue, helpFlag: parsedArgs.flags.help === "true",
	});
	if (sandboxRefusal) {
		process.stderr.write(`${sandboxRefusal}\n`);
		process.exit(CLI_EXIT_CODE_CODEX_SANDBOX_APPROVAL_REQUIRED);
	}
	const args = resolveFileArgs(parsedArgs);

	// Generated agent hooks on platforms without a POSIX shell cannot collapse
	// CLI_EXIT_CODE_APP_NOT_RUNNING themselves, so they ask for it here: still
	// warn on stderr, but exit 0 so a closed app never blocks the agent.
	const tolerateAppOffline = args.flags[TOLERATE_APP_OFFLINE_FLAG.slice(2)] === "true";

	if (command === "statusline" && subcommand !== "agy") {
		// Internal: Claude Code statusLine wrapper (see commands/statusline.ts); works without the app.
		// Runs before context detection, which parses the whole task store and is never needed here.
		if (instanceValue !== null) resolveRequestedInstance(instanceValue);
		return await handleStatusLine(
			args.flags["capture-only"] === "true" ? "hidden" : args.flags.account === "true" ? "account" : "usage",
		);
	}

	const context = detectContext();
	// An explicit selector wins over DEV3_CLI_SOCKET, which wins over discovery.
	// It never falls back: silently reaching a different instance than the one
	// the human named is the whole confusion this flag exists to end.
	let socketPath = instanceValue === null ? resolveSocketPath() : resolveRequestedInstance(instanceValue);

	// Commands that work without the app running
	if (command === "current") {
		return await handleCurrent(socketPath, { brief: Boolean(args.flags.brief) });
	}
	if (command === "note" && subcommand === "recent") {
		// Runs as a `/dev3` skill injection, so it answers offline too (exit 0).
		return await handleNoteRecent(args, socketPath || context?.socketPath || null, context);
	}
	if (command === "install-hooks") {
		return await handleInstallHooks({ removeCursor: args.flags["remove-cursor"] === "true" });
	}
	if (command === "statusline" && subcommand === "agy") {
		// Internal: Antigravity's statusLine (see commands/agy-statusline.ts). Prints
		// nothing and always exits 0, so it can never disturb agy's own status line.
		return await handleAgyStatusLine(
			await Bun.stdin.text(),
			{ noLimits: args.flags["no-limits"] === "true" },
			socketPath || context?.socketPath || null,
			context,
		);
	}
	if (command === "hook" && subcommand === "codex") {
		// Internal lifecycle adapter. It intentionally remains successful when
		// the app is offline so a status-sync failure can never block Codex.
		return await handleCodexHook(
			await Bun.stdin.text(),
			socketPath || context?.socketPath || null,
			context,
		);
	}
	if (command === "hook" && subcommand === "codex-permission-wait") {
		return await handleCodexPermissionWait(await Bun.stdin.text(), socketPath || context?.socketPath || null, context);
	}
	if (command === "hook" && subcommand === "agy") {
		// Internal lifecycle adapter. Answers SessionStart with the dev3 protocol and
		// stays successful whatever happens, so agy is never blocked.
		return await handleAgyHook(
			rawArgs[2] ?? "",
			await Bun.stdin.text(),
			socketPath || context?.socketPath || null,
			context,
		);
	}
	if (command === "hook" && subcommand === "copilot") {
		// Internal lifecycle adapter. Also answers sessionStart with the dev3
		// protocol, and stays successful when the app is offline — a non-zero exit
		// here is fail-closed on preToolUse and would block Copilot's tool call.
		return await handleCopilotHook(
			rawArgs[2] ?? "",
			await Bun.stdin.text(),
			socketPath || context?.socketPath || null,
			context,
		);
	}
	if (command === "hook" && subcommand === "cursor") {
		// Internal lifecycle adapter for Cursor's user-level hooks; always prints
		// `{}` and exits 0, so a status-sync failure never blocks Cursor.
		return await handleCursorHook(
			rawArgs[2] ?? "",
			await Bun.stdin.text(),
			socketPath || context?.socketPath || null,
			context,
		);
	}
	if (command === "hook" && (subcommand === "omp" || subcommand === "pi")) {
		// Internal lifecycle adapter for the generated omp/pi status extensions.
		// Same contract as the Codex one: silent, and successful whatever happens.
		return await handleExtensionHook(
			subcommand,
			await Bun.stdin.text(),
			socketPath || context?.socketPath || null,
			context,
		);
	}
	if (command === "hook" && subcommand === "claude-session-start") {
		// Internal: Claude Code's SessionStart, answered with this task's recent
		// notes as additionalContext. Always quiet and successful.
		return await handleClaudeSessionStart(
			await Bun.stdin.text(),
			socketPath || context?.socketPath || null,
			context,
		);
	}
	if (command === "hook" && subcommand === "agent-exited") {
		// Internal: the launch wrapper's report that its agent process ended.
		return await handleAgentExitedHook(args, socketPath || context?.socketPath || null, context);
	}
	if (command === "hook" && subcommand === "claude-prompt") {
		// Record the prompt and start its lifecycle observation atomically.
		return await handleClaudePrompt(
			await Bun.stdin.text(),
			socketPath || context?.socketPath || null,
			context,
		);
	}
	if (command === "hook" && subcommand === "claude-pre-tool") {
		return await handleClaudePreTool(await Bun.stdin.text(), socketPath || context?.socketPath || null, context);
	}
	if (command === "hook" && subcommand === "claude-permission") {
		// A prompt is on screen: Has Questions, and nothing typed into that pane.
		return await handleClaudePermission(await Bun.stdin.text(), socketPath || context?.socketPath || null, context);
	}
	if (command === "hook" && subcommand === "claude-permission-wait") {
		// Waits for the user's click in a dev3 chat; silent unless they clicked.
		return await handleClaudePermissionWait(await Bun.stdin.text(), socketPath || context?.socketPath || null, context);
	}
	if (command === "hook" && subcommand === "claude-inbox") {
		// dev3's mod inside a Claude session fetching what the user sent it.
		return await handleClaudeInbox(await Bun.stdin.text(), socketPath || context?.socketPath || null, context);
	}
	if (command === "hook" && subcommand === "claude-post-tool") {
		// Status move plus the hook mailbox, in one request per tool call.
		return await handleClaudePostTool(await Bun.stdin.text(), socketPath || context?.socketPath || null, context);
	}
	if (command === "hook" && subcommand === "claude-post-tool-failed") {
		// The failed call leaves the prompt ledger; nothing moves.
		return await handleClaudePostToolFailed(await Bun.stdin.text(), socketPath || context?.socketPath || null, context);
	}
	if (command === "hook" && subcommand === "claude-turn-ended") {
		return await handleClaudeTurnEnded(await Bun.stdin.text(), socketPath || context?.socketPath || null, context, process.env, args.flags["stop-target"]);
	}
	if (command === "hook" && subcommand === "claude-claim") {
		// Internal: Claude Code's PreToolUse on its edit tools in a shared folder.
		// Denies the edit only when another live task holds the file.
		return await handleClaudeClaim(
			await Bun.stdin.text(),
			socketPath || context?.socketPath || null,
			context,
		);
	}
	if (command === "hook" && subcommand === "claude-stop-failure") {
		// Internal: Claude Code fires StopFailure instead of Stop when an API error
		// ended the turn. Stays silent and successful whatever happens.
		return await handleClaudeStopFailure(
			await Bun.stdin.text(),
			socketPath || context?.socketPath || null,
			context,
		);
	}
	if (command === "install-skills") {
		return await handleInstallSkills();
	}
	if (command === "pr" && subcommand !== "watch") {
		// Pure git + gh against the checked-out branch: the app has nothing to say
		// about it, and opening a pull request must work while dev3 is closed.
		return await handlePr(subcommand, args, context);
	}
	if (command === DEV_SERVER_LOG_SINK_VERB) {
		// Internal: the sink `tmux pipe-pane` writes the dev-server pane into. Needs
		// no socket — the capture outlives the app, exactly like a pane run.
		return await handleDevServerLogSink(rawArgs.slice(1));
	}
	if (command === PANE_RUN_VERB) {
		// Internal: the process a `dev3 pane run` pane actually runs. It mirrors the
		// command's output to the pane and to the run's log file, and needs no socket
		// — a run must keep printing even if the app goes away mid-build.
		return await handlePaneExec(rawArgs.slice(1));
	}
	if (command === EXTENSION_DEV_VERB) {
		// Internal: the process behind `dev3 extension dev`, already inside its throwaway home.
		return await runExtensionDevHostVerb(rawArgs.slice(1));
	}
	if (command === "extension" && OFFLINE_EXTENSION_SUBCOMMANDS.has(subcommand)) {
		return await handleExtensionOffline(subcommand, args);
	}
	if (command === "config" && subcommand !== undefined && OFFLINE_CONFIG_SUBCOMMANDS.has(subcommand)) {
		// Reads the schema and local files only, so CI can validate a repo's
		// committed config with no dev3 app on the machine.
		return await handleConfig(subcommand, args, null, context, restArgs);
	}
	if (command === "doctor") {
		// Install health check — must work precisely when the app is broken
		// or not running, so it never touches the socket.
		return await handleDoctor(args);
	}
	if (command === "stats" && subcommand === "failures") {
		// Counter files only: it answers while the app is down, too.
		return handleFailureStats(args);
	}
	if (command === "inline-html") {
		// Pure local file transform (fold a multi-file report into one HTML) —
		// runs before publishing an artifact and needs no app or socket.
		return await handleInlineHtml(rawArgs.slice(1));
	}
	if (command === "import") {
		// It takes nothing: the session id comes from the environment and the
		// project from the working directory, so an argument here is a mistake
		// worth naming (`dev3 conversations import --sessions <id>` is next door).
		if (subcommand) {
			exitUsage(`\`dev3 import\` takes no arguments (got "${subcommand}"). It imports the conversation it is run from.`);
		}
		// Both of those are answered from local files, so they are answered FIRST:
		// "no project owns this directory" is the commonest outcome, and hiding it
		// behind "dev3 is not running" sends the reader off to restart the app.
		const target = resolveImportTarget();
		// Creating the task is a write, so from here it needs the socket like
		// every other write.
		if (!socketPath) socketPath = await resolveSocketPathWithRetry();
		if (!socketPath) {
			exitAppNotRunning({
				stage: "discovery",
				tolerate: tolerateAppOffline,
				...debugAppNotRunning("discovery"),
			});
		}
		return await handleImportCurrentSession(args, socketPath ?? null, target);
	}
	if (command === "conversations") {
		// search/dump/handoff are read-only over local transcript files and answer
		// with no app at all. `import` creates tasks, so it takes the socket like
		// every other write — except in `--dry-run`, which is the same local scan.
		if (subcommand === "import" && args.flags["dry-run"] !== "true") {
			if (!socketPath) socketPath = await resolveSocketPathWithRetry();
			if (!socketPath) {
				exitAppNotRunning({
					stage: "discovery",
					tolerate: tolerateAppOffline,
					...debugAppNotRunning("discovery"),
				});
			}
		}
		return await handleConversations(subcommand, args, context, socketPath ?? null);
	}
	if (command === "remote") {
		// `dev3 remote` IS the app in headless mode — it must not require a
		// running instance socket. It starts its own CLI socket once up.
		return await handleRemote(subcommand, args);
	}
	if (command === "update") {
		// Install a newer dev3. Needs no socket of its own: it either hands the job
		// to a running headless server (found via the remote lifecycle state file,
		// not socket discovery) or replaces the files itself.
		return await handleUpdate(args);
	}
	if (command === "gui") {
		// `dev3 gui` launches the desktop app (mac) or the bundled launcher
		// (Linux). It does not need the headless server, and on Linux it
		// lazily installs the GUI bundle on first run.
		return await handleGui(subcommand, args);
	}

	// All other commands require the socket. A single discovery probe can miss
	// transiently (filesystem hiccup, app momentarily recreating its socket),
	// so retry briefly before declaring the app offline (see issue #714).
	if (!socketPath) {
		socketPath = await resolveSocketPathWithRetry();
	}
	if (!socketPath) {
		// `dev3 message --json` promises one parseable verdict, even when it never ran.
		const verdict = command === "message" ? unreachableAppVerdict(rawArgs) : null;
		if (verdict) process.stdout.write(`${verdict}\n`);
		exitAppNotRunning({
			stage: "discovery",
			tolerate: tolerateAppOffline,
			...debugAppNotRunning("discovery"),
		});
	}

	try {
		switch (command) {
			case "secret":
				return await handleSecret(subcommand, args, socketPath, context);
			case "projects":
			// Alias: the plural is the real command, but `dev3 project list` is the
			// natural mistype and used to answer "Unknown command" with no hint —
			// the same forwarding `task list` already does for `tasks list`.
			case "project":
				return await handleProjects(subcommand, args, socketPath, context);
			case "settings":
				return await handleSettings(subcommand, args, socketPath, context);
			case "spaces":
			case "space":
				return await handleSpaces(subcommand, args, socketPath, context);
			case "epic":
			case "epics":
				return await handleEpic(subcommand, args, socketPath, context);
			case "subagent":
				return await handleSubagent(subcommand, args, socketPath, context);
			case "mesh":
				return await handleMesh(subcommand, args, socketPath, context);
			case "user-profile":
				return await handleUserProfile(subcommand, args, socketPath, context);
			case "tasks":
				return await handleTasks(subcommand, args, socketPath, context);
			case "task":
				return await handleTask(subcommand, args, socketPath, context);
			case "note":
				return await handleNote(subcommand, args, socketPath, context);
			case "review":
				return await handleReview(subcommand, args, socketPath, context);
			case "events":
				// `events` takes no subcommand — re-parse from the raw args so a
				// stray positional is reported instead of silently swallowed.
				return await handleEvents(resolveFileArgs(parseArgs(rawArgs.slice(1))), socketPath, context);
			case "stats":
				return await handleStats(subcommand, args, socketPath, context);
			case "approvals":
				return await handleApprovals(subcommand, args, socketPath, context);
			case "vents":
				// `vents` takes no subcommand — its first positional is the vent
				// name, so re-parse from the raw args without the subcommand split.
				return await handleVents(resolveFileArgs(parseArgs(rawArgs.slice(1))), socketPath);
			case "pr":
				// Only `pr watch` gets here; the other verbs returned above.
				return await handlePrWatch(args, socketPath, context);
			case "overview":
				return await handleOverview(subcommand, args, socketPath, context);
				case "keep-alive":
					return await handleKeepAlive(subcommand, args, socketPath, context);
			case "label":
				return await handleLabel(subcommand, args, socketPath, context);
			case "board":
				return await handleBoard(subcommand, args, socketPath, context);
			case "automations":
				return await handleAutomations(subcommand, args, socketPath, context);
			case "config":
				return await handleConfig(subcommand, args, socketPath, context, restArgs);
			case "dev-server":
				return await handleDevServer(subcommand, args, socketPath, context);
			case "notify":
				// `notify` takes no subcommand — its first positional is the message,
				// so re-parse from the raw args without the subcommand split.
				return await handleNotify(resolveFileArgs(parseArgs(rawArgs.slice(1))), socketPath, context);
			case "attention":
				// Same shape as `notify`: first positional is the reason.
				return await handleAttention(resolveFileArgs(parseArgs(rawArgs.slice(1))), socketPath, context);
			case "message":
				// `message` takes no subcommand — its first positional is the text
				// (supports @file), so re-parse from the raw args without the split.
				return await handleMessage(resolveFileArgs(parseArgs(rawArgs.slice(1))), socketPath, context);
			case "show-image":
				// Parsing is order-aware (a `--caption` binds to the preceding image
				// path), so hand the raw tokens straight to the handler rather than
				// through the order-losing `parseArgs`.
				return await handleShowImage(rawArgs.slice(1), socketPath, context);
			case "show-media":
				return await handleShowMedia(rawArgs.slice(1), socketPath, context);
			case "show-artifact":
				return await handleShowArtifact(rawArgs.slice(1), socketPath, context);
			case "artifact-template":
				return await handleArtifactTemplate(args, socketPath, context);
			case "live":
				return await handleLive(subcommand, args, socketPath, context);
			case "extension":
				return await handleExtension(subcommand, args, socketPath);
			case "peek":
				return await handlePeek(args, socketPath, context);
			case "pane":
				return await handlePane(subcommand, args, socketPath, context);
			case "agent":
				return await handleAgent(subcommand, args, socketPath, context);
			case "sender":
				return await handleSender(subcommand, args, socketPath, context);
			case "ui":
				return await handleUi(subcommand, args, socketPath, context);
			default:
				exitUsage(`Unknown command: ${command}\nRun "dev3 --help" for usage.`);
		}
	} catch (err) {
		// Matched by name, not instanceof, so it survives module mocks (same
		// convention as isInstanceLossError in socket-client).
		if (err instanceof Error && err.name === "StaleEndpointError") {
			const reason = (err as Error & { reason?: string }).reason;
			exitAppNotRunning({ stage: "endpoint", socketPath, reason, ...debugAppNotRunning("endpoint") });
		}
		if (err instanceof Error && err.message === "APP_NOT_RUNNING") {
			const connectCode = (err as Error & { connectCode?: string }).connectCode;
			exitAppNotRunning({
				stage: "connect",
				socketPath,
				tolerate: tolerateAppOffline,
				...debugAppNotRunning("connect", connectCode),
			});
		}
		throw err;
	}
}

/**
 * Build the diagnostics payload for exitAppNotRunning. Returns the stage + full
 * socket diagnostics only when DEV3_DEBUG is set, so normal output stays terse
 * while bug reporters can rerun with DEV3_DEBUG=1 to capture the actual cause.
 */
function debugAppNotRunning(
	stage: "discovery" | "connect" | "endpoint",
	connectCode?: string,
): { diagnostics?: string } {
	if (process.env.DEV3_DEBUG !== "1" && process.env.DEV3_DEBUG !== "true") return {};
	// The human-readable stage line is added by exitAppNotRunning; here we only
	// attach the raw socket diagnostics + last connect errno.
	void stage;
	const parts = [socketDiagnostics()];
	if (connectCode) parts.push(`  last connect errno: ${connectCode}`);
	return { diagnostics: parts.join("\n") };
}

// A broken pipe that surfaced as a promise rejection (rather than the
// uncaughtException the guard already handles) is still a clean stop.
process.on("exit", (code) => recordExit(process.argv.slice(2), code));
main().catch(exitOnUnhandledError);

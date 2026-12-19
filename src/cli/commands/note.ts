import type { Task, TaskNote, NoteSource } from "../../shared/types";
import { withAbsolutePaths } from "../path-refs";
import { sendRequest } from "../socket-client";
import { printTable, printDetail, exitError, exitUsage } from "../output";
import type { ParsedArgs } from "../args";
import { expandShortId, resolveProjectId, type CliContext } from "../context";
import { rejectUnknownFlags } from "../flag-validation";
import { readStdin } from "../stdin";
import { singleTextInput } from "../text-input";
import { BULK_FLAGS, readBulkTaskRefs, implicitTaskRef, runBulk } from "../bulk";
import { describeDryRunTask, dryRunResolver } from "../bulk-resolve";

const VALID_SOURCES: NoteSource[] = ["user", "ai"];

function formatDate(iso: string): string {
	const d = new Date(iso);
	return d.toLocaleDateString("en-GB", {
		year: "numeric",
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});
}

function truncate(text: string, maxLen: number): string {
	const oneLine = text.replace(/\n/g, " ").trim();
	if (oneLine.length <= maxLen) return oneLine;
	return oneLine.slice(0, maxLen - 1) + "…";
}

async function addNote(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["task", "task-id", "project", "content", "source", ...BULK_FLAGS, "json"]);
	const bulkRefs = await readBulkTaskRefs(args, undefined, implicitTaskRef(args, context, false));
	if (bulkRefs) return addNoteInBulk(bulkRefs, args, socketPath, context);
	if ("json" in args.flags) exitUsage("--json applies to a bulk note add (several --task ids).");
	const rawTaskId = args.flags.task || args.flags["task-id"] || context?.taskId;
	if (!rawTaskId) {
		exitUsage("Usage: dev3 note add \"content\" [--task <id>[,<id>...]|--task-id <id>|--tasks-from <file|->] (or run from inside a worktree)");
	}
	const taskId = expandShortId(rawTaskId, context);

	const rawContent = singleTextInput(args, "content") ?? "";
	const content = (rawContent === "-" ? await readStdin() : rawContent).trim();
	if (!content) {
		exitUsage("Content is required. Usage: dev3 note add \"your note text\"");
	}

	const source = (args.flags.source as NoteSource) || "ai";
	if (!VALID_SOURCES.includes(source)) {
		exitUsage(`Invalid --source: ${source}. Valid: ${VALID_SOURCES.join(", ")}`);
	}

	const params: Record<string, unknown> = { taskId, content, source };
	// A note written from a task on another board gets that board's refs qualified.
	if (context?.taskId) params.sourceTaskId = context.taskId;
	const projectId = resolveProjectId(args.flags.project, context);
	if (projectId) params.projectId = projectId;

	const resp = await sendRequest(socketPath, "note.add", params);
	if (!resp.ok) exitError(resp.error || "Failed to add note");

	const task = resp.data as Task;
	const note = task.notes![task.notes!.length - 1];
	process.stdout.write(`Added note ${note.id.slice(0, 8)} [${source}] to task ${task.id.slice(0, 8)}\n`);
}

/** `dev3 note add "text" --task a,b,c`: the same note on every task; stdin (`-`) is read once. */
async function addNoteInBulk(refs: string[], args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<never> {
	const raw = singleTextInput(args, "content") ?? "";
	if (raw === "-" && args.flags["tasks-from"] === "-") exitUsage("Only one of the note text and --tasks-from can come from stdin.");
	const content = (raw === "-" ? await readStdin() : raw).trim();
	if (!content) exitUsage("Content is required. Usage: dev3 note add \"your note text\" --task <id>,<id>");
	const withContent: ParsedArgs = { ...args, positional: [], flags: { ...args.flags, content }, repeated: { ...(args.repeated ?? {}), content: [content] } };
	return runBulk({
		command: "note add",
		args: withContent, refs,
		run: (rowArgs) => addNote(rowArgs, socketPath, context),
		resolve: dryRunResolver(socketPath, args, context),
		describe: (task) => `would add the note to ${describeDryRunTask(task)}`,
	});
}

async function listNotes(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["task", "task-id", "project"]);
	const rawTaskId = args.flags.task || args.flags["task-id"] || args.positional[0] || context?.taskId;
	if (!rawTaskId) {
		exitUsage("Usage: dev3 note list [--task <id>|--task-id <id>] (or run from inside a worktree)");
	}
	const taskId = expandShortId(rawTaskId, context);

	const params: Record<string, unknown> = { taskId };
	const projectId = resolveProjectId(args.flags.project, context);
	if (projectId) params.projectId = projectId;

	const resp = await sendRequest(socketPath, "note.list", params);
	if (!resp.ok) exitError(resp.error || "Failed to list notes");

	const notes = resp.data as TaskNote[];
	if (notes.length === 0) {
		process.stdout.write("No notes\n");
		return;
	}

	const headers = ["ID", "SOURCE", "CREATED", "CONTENT"];
	const rows = notes.map((n) => [
		n.id.slice(0, 8),
		n.source,
		formatDate(n.createdAt),
		truncate(n.content, 60),
	]);
	printTable(headers, rows);
}

async function showNote(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["task", "task-id", "project"]);
	const noteId = args.positional[0];
	if (!noteId) {
		exitUsage("Usage: dev3 note show <note-id> [--task <id>|--task-id <id>]");
	}

	const rawTaskId = args.flags.task || args.flags["task-id"] || context?.taskId;
	if (!rawTaskId) {
		exitUsage("--task <id> or --task-id <id> is required (or run from inside a worktree)");
	}
	const taskId = expandShortId(rawTaskId, context);

	const params: Record<string, unknown> = { taskId };
	const projectId = resolveProjectId(args.flags.project, context);
	if (projectId) params.projectId = projectId;

	const resp = await sendRequest(socketPath, "note.list", params);
	if (!resp.ok) exitError(resp.error || "Failed to list notes");

	const notes = resp.data as TaskNote[];
	const matches = notes.filter((n) => n.id === noteId || n.id.startsWith(noteId));
	if (matches.length === 0) {
		exitError(`Note not found: ${noteId}`);
	}
	if (matches.length > 1) {
		exitError(
			`Ambiguous note id: ${noteId}`,
			`Matches ${matches.length} notes: ${matches.map((n) => n.id.slice(0, 8)).join(", ")}`,
		);
	}

	const note = matches[0];
	printDetail([
		["ID:", note.id.slice(0, 8)],
		["Source:", note.source],
		["Created:", formatDate(note.createdAt)],
	]);
	process.stdout.write("\nContent:\n");
	for (const line of withAbsolutePaths(note.content).split("\n")) {
		process.stdout.write(`  ${line}\n`);
	}
}

async function deleteNote(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["task", "task-id", "project"]);
	const noteId = args.positional[0];
	if (!noteId) {
		exitUsage("Usage: dev3 note delete <note-id>");
	}

	const rawTaskId = args.flags.task || args.flags["task-id"] || context?.taskId;
	if (!rawTaskId) {
		exitUsage("--task <id> or --task-id <id> is required (or run from inside a worktree)");
	}
	const taskId = expandShortId(rawTaskId, context);

	const params: Record<string, unknown> = { taskId, noteId };
	const projectId = resolveProjectId(args.flags.project, context);
	if (projectId) params.projectId = projectId;

	const resp = await sendRequest(socketPath, "note.delete", params);
	if (!resp.ok) exitError(resp.error || "Failed to delete note");

	process.stdout.write(`Deleted note ${noteId.slice(0, 8)}\n`);
}

export async function handleNote(
	subcommand: string | undefined,
	args: ParsedArgs,
	socketPath: string,
	context: CliContext | null,
): Promise<void> {
	switch (subcommand) {
		case "add":
			return addNote(args, socketPath, context);
		case "list":
			return listNotes(args, socketPath, context);
		case "show":
			return showNote(args, socketPath, context);
		case "delete":
			return deleteNote(args, socketPath, context);
		default:
			exitUsage(
				`Unknown subcommand: note ${subcommand || "(none)"}` +
				"\nAvailable: note add, note list, note show, note recent, note delete",
			);
	}
}

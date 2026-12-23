import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ParsedArgs } from "../args";
import { exitError, exitUsage } from "../output";
import { rejectUnknownFlags } from "../flag-validation";
import { sendRequest } from "../socket-client";
import { CLI_EXIT_CODE_COMMAND_FAILED, CLI_EXIT_CODE_EXTENSION_PROBLEM, CLI_EXIT_CODE_EXTENSION_WAIT_TIMEOUT, CLI_EXIT_CODE_SUCCESS } from "../../shared/cli-exit-codes";
import { EXTENSION_MANIFEST_FILE } from "../../shared/extensions";
import { describeExtensionState, type ExtensionStatusEntry, type ExtensionStatusReport } from "../../shared/extension-status";
import { EXTENSION_DEV_VERB } from "../../shared/extension-dev";
import { createExtensionDevRoot, extensionDevEnv, prepareExtensionDevRoot, removeExtensionDevRoot } from "../../bun/extension-dev/scope";
import { EXTENSION_TYPES } from "../../shared/extension-types/text";

const DEFAULT_WAIT_SECONDS = 20;
const MAX_WAIT_SECONDS = 300;
const POLL_MS = 200;
/** A view that just appeared can still crash in its first effects, so a good answer is read twice this far apart. */
const SETTLE_MS = 700;

/** The subcommands that need no running app. */
export const OFFLINE_EXTENSION_SUBCOMMANDS: ReadonlySet<string | undefined> = new Set(["dev", "types"]);

export function handleExtensionOffline(subcommand: string | undefined, args: ParsedArgs): Promise<void> {
	return subcommand === "dev" ? runDev(args) : printTypes(args);
}

export async function handleExtension(subcommand: string | undefined, args: ParsedArgs, socketPath: string): Promise<void> {
	if (subcommand !== "status") exitUsage(`Unknown subcommand: extension ${subcommand ?? ""}\nUsage: dev3 extension <status|types|dev>`);
	await status(args, socketPath);
}

// ── status ───────────────────────────────────────────────────────────────────

function waitSeconds(args: ParsedArgs): number | null {
	if (args.flags.timeout !== undefined && args.flags.wait !== "true") exitUsage("--timeout only applies with --wait");
	if (args.flags.wait === undefined) return null;
	if (args.flags.wait !== "true") exitUsage("--wait takes no value; use --timeout <seconds>");
	if (args.flags.timeout === undefined) return DEFAULT_WAIT_SECONDS;
	const seconds = Number(args.flags.timeout);
	if (!(seconds > 0 && seconds <= MAX_WAIT_SECONDS)) exitUsage(`--timeout must be 1-${MAX_WAIT_SECONDS} seconds`);
	return seconds;
}

async function status(args: ParsedArgs, socketPath: string): Promise<void> {
	rejectUnknownFlags(args, ["json", "wait", "timeout", "help"]);
	if (args.positional.length > 1) exitUsage("Name one extension id, or none for all of them");
	const id = args.positional[0];
	const seconds = waitSeconds(args);
	const read = async (): Promise<ExtensionStatusReport> => {
		const response = await sendRequest(socketPath, "extension.status", {});
		if (!response.ok) exitError(response.error ?? "extension.status failed");
		const report = response.data as ExtensionStatusReport;
		return id ? { ...report, extensions: report.extensions.filter((entry) => entry.id === id) } : report;
	};
	const { report, timedOut } = seconds === null ? { report: await read(), timedOut: false } : await waitForVerdict(read, seconds * 1000);

	if (args.flags.json === "true") process.stdout.write(`${JSON.stringify({ ...report, ...(seconds === null ? {} : { timedOut }) }, null, 2)}\n`);
	else process.stdout.write(formatStatus(report, id, timedOut ? seconds : null));
	process.exit(statusExitCode(report, id, timedOut));
}

/** Reads until nothing is pending, then once more after the settle time; always returns by the deadline. */
export async function waitForVerdict(
	read: () => Promise<ExtensionStatusReport>,
	timeoutMs: number,
	clock: { now(): number; sleep(ms: number): Promise<void> } = { now: Date.now, sleep: (ms) => new Promise((done) => setTimeout(done, ms)) },
): Promise<{ report: ExtensionStatusReport; timedOut: boolean }> {
	const deadline = clock.now() + timeoutMs;
	let settledAt: number | null = null;
	let settledOn = "";
	for (;;) {
		const report = await read();
		const pending = report.extensions.some((entry) => entry.verdict === "pending");
		const now = clock.now();
		const reading = JSON.stringify(report.extensions.map((entry) => [entry.id, entry.codeHash, entry.verdict]));
		if (pending) settledAt = null;
		else if (settledAt === null || reading !== settledOn) {
			settledAt = now;
			settledOn = reading;
		}
		if (settledAt !== null && now - settledAt >= SETTLE_MS) return { report, timedOut: false };
		// A verdict reached just before the deadline is still a verdict; it only had less time to change its mind.
		if (now >= deadline) return { report, timedOut: pending };
		await clock.sleep(Math.min(POLL_MS, Math.max(1, deadline - now)));
	}
}

export function statusExitCode(report: ExtensionStatusReport, id: string | undefined, timedOut: boolean): number {
	if (id && report.extensions.length === 0) return CLI_EXIT_CODE_EXTENSION_PROBLEM;
	if (report.extensions.some((entry) => entry.verdict === "problem" || (id !== undefined && entry.verdict === "inactive"))) return CLI_EXIT_CODE_EXTENSION_PROBLEM;
	return timedOut ? CLI_EXIT_CODE_EXTENSION_WAIT_TIMEOUT : CLI_EXIT_CODE_SUCCESS;
}

function formatEntry(entry: ExtensionStatusEntry): string {
	const title = `${entry.id}${entry.version ? ` ${entry.version}` : ""}`;
	const frames = (entry.failure?.stack ?? "").split("\n").map((line) => line.trim()).filter((line) => /index\.js:\d+/.test(line)).slice(0, 5);
	return [`${title}  ${entry.state}`, `  ${describeExtensionState(entry)}`, ...frames.map((frame) => `    ${frame}`)].join("\n");
}

function formatStatus(report: ExtensionStatusReport, id: string | undefined, timedOutAfter: number | null): string {
	const lines = report.extensions.map(formatEntry);
	if (lines.length === 0) lines.push(id ? `No extension "${id}" is installed.` : "No extensions are installed.");
	if (!report.enabled) lines.push(report.lockedBy === "env" ? "Extensions are off: DEV3_EXTENSIONS=off." : "Extensions are off in Settings → Extensions.");
	if (timedOutAfter !== null) lines.push(`Timed out after ${timedOutAfter} s; still pending: ${report.extensions.filter((entry) => entry.verdict === "pending").map((entry) => entry.id).join(", ")}`);
	return `${lines.join("\n")}\n`;
}

// ── types ────────────────────────────────────────────────────────────────────

async function printTypes(args: ParsedArgs): Promise<void> {
	rejectUnknownFlags(args, ["help"]);
	if (args.positional.length > 0) exitUsage("`dev3 extension types` takes no arguments; redirect its output to a file");
	process.stdout.write(EXTENSION_TYPES);
}

// ── dev ──────────────────────────────────────────────────────────────────────

/** Re-runs this same CLI, whether it is `bun main.ts` or the compiled binary (whose argv[1] is a virtual path). */
export function selfExecArgs(argv: readonly string[], execPath: string, args: readonly string[]): string[] {
	const viaBun = /[\\/]bun(\.exe)?$/.test(execPath);
	return viaBun ? [argv[1], ...args] : [...args];
}

async function runDev(args: ParsedArgs): Promise<void> {
	rejectUnknownFlags(args, ["json", "conversation", "help"]);
	if (args.positional.length !== 1) exitUsage("Usage: dev3 extension dev <path> [--conversation <file.json>] [--json]");
	const source = resolve(args.positional[0]);
	if (!existsSync(source) || !statSync(source).isDirectory()) exitUsage(`${source} is not a folder`);
	if (!existsSync(join(source, EXTENSION_MANIFEST_FILE))) exitUsage(`${source} has no ${EXTENSION_MANIFEST_FILE}`);
	const conversation = args.flags.conversation === undefined ? null : resolve(args.flags.conversation);
	if (conversation && !(existsSync(conversation) && statSync(conversation).isFile())) exitUsage(`--conversation needs a JSON file of messages; ${conversation} is not a file`);

	const root = createExtensionDevRoot();
	prepareExtensionDevRoot(root);
	const child = spawn(process.execPath, selfExecArgs(process.argv, process.execPath, [EXTENSION_DEV_VERB, root, source, args.flags.json === "true" ? "json" : "text", ...(conversation ? [conversation] : [])]), {
		cwd: root,
		env: extensionDevEnv(root) as NodeJS.ProcessEnv,
		// The host exits when this pipe closes, so killing the command in any way leaves nothing behind.
		stdio: ["pipe", "inherit", "inherit"],
	});
	let stopping = false;
	const stop = () => {
		stopping = true;
		child.stdin?.end();
	};
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stop);
	const code = await new Promise<number>((done) => {
		child.on("error", (error) => {
			process.stderr.write(`error: could not start the extension dev host: ${error.message}\n`);
			done(CLI_EXIT_CODE_COMMAND_FAILED);
		});
		child.on("exit", (exitCode) => done(stopping ? CLI_EXIT_CODE_SUCCESS : (exitCode ?? CLI_EXIT_CODE_COMMAND_FAILED)));
	});
	removeExtensionDevRoot(root);
	process.exit(code);
}

/** The hidden verb the command above starts. Everything heavy is imported here, after the environment is in place. */
export async function runExtensionDevHostVerb(argv: readonly string[]): Promise<void> {
	const [root, source, format, conversation] = argv;
	const { assertExtensionDevScope } = await import("../../bun/extension-dev/scope");
	assertExtensionDevScope(root);
	const quit = (code: number) => {
		removeExtensionDevRoot(root);
		process.exit(code);
	};
	process.stdin.resume();
	process.stdin.on("end", () => quit(CLI_EXIT_CODE_SUCCESS));
	process.stdin.on("close", () => quit(CLI_EXIT_CODE_SUCCESS));
	// Ctrl-C reaches the whole foreground group; the parent answers it by closing the pipe.
	process.on("SIGINT", () => {});
	process.on("SIGTERM", () => quit(CLI_EXIT_CODE_SUCCESS));
	process.stdout.on("error", () => quit(CLI_EXIT_CODE_SUCCESS));
	// The server prints its own banner and log lines; stdout belongs to this command's events.
	for (const method of ["log", "info", "debug", "warn", "error"] as const) console[method] = () => {};
	try {
		const { runExtensionDevHost } = await import("../../bun/extension-dev/host");
		await runExtensionDevHost({ root, source, json: format === "json", conversation: conversation ?? null });
	} catch (error) {
		process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
		quit(CLI_EXIT_CODE_COMMAND_FAILED);
	}
}

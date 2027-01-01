/**
 * The chat's background commands, read from the ledger the way its subagents are (`subagent-state.ts`): one record starts
 * a command, the first record that ends it wins, and its end is a notice with an id of its own, told once.
 * decisions/2026/12/24/background-bash-commands.md
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import { commandName } from "../../shared/background-command";
import type { HarnessActiveCommand, HarnessCommandPart, HarnessFailedCommand, HarnessRunningCommand } from "../../shared/harness-conversation";
import { visibleApprovalText } from "../../shared/visible-text";
import type { CommandEndCause } from "./command-process";
import { currentConversation, type LedgerRecord } from "./ledger";
import { DEV3_INSTANCE, pidAlive } from "./lock";
import { sessionHolds } from "./questions";
import { lostNotice, toldNotices, unreachedRuns } from "./subagent-state";
import { quotedOutput } from "./subagents";
import { TOOL_TEXT_LIMIT, visibleClip } from "./tool-view";

/** What the agent gets of a command's output, at most: its end. */
export const COMMAND_OUTPUT_CHARS = 16_000;
/** The command as the ledger and the views keep it; the transcript has it whole. */
export const COMMAND_TEXT_CHARS = 2_000;
const COMMAND_DIR = "commands";

export interface CommandEndDetails {
	/** `interrupted`: dev3 went away while it ran, so nobody saw how it ended. */
	cause: Exclude<CommandEndCause, "lost"> | "interrupted";
	/** Who stopped it. `dev3`: the task closed, or the run that started it died before the agent knew of it. */
	by?: "user" | "agent" | "dev3";
	exitCode?: number;
	durationMs?: number;
	/** With `interrupted`: its process was found gone, and dev3 had missed its end. */
	gone?: true;
	bytes: number;
	/** The first bytes its log no longer holds. */
	dropped: number;
}

type StartedRecord = Extract<LedgerRecord, { type: "command-started" }>;

export interface CommandRecord extends Omit<StartedRecord, "type" | "at"> {
	startedAt: string;
	/** Nobody called it a service: the card waited as long as it does, and let go of it. */
	released?: true;
	end?: { at: string; notice: string; details: CommandEndDetails; quiet: boolean };
}
export type EndedCommand = CommandRecord & { end: NonNullable<CommandRecord["end"]> };

export interface CommandState {
	/** Every command of the current conversation, in launch order. */
	commands: CommandRecord[];
	/** Ended ones the agent has not heard of, in the order they ended. */
	notices: EndedCommand[];
}

export function commandState(records: readonly LedgerRecord[]): CommandState {
	const current = currentConversation(records);
	// Most chats never start one.
	if (!current.some((record) => record.type === "command-started")) return { commands: [], notices: [] };
	const unreached = unreachedRuns(current);
	const told = toldNotices(current);
	const heard = new Set<string>();
	const dropped = new Set<string>();
	const commands = new Map<string, CommandRecord>();
	const ended: string[] = [];
	for (const record of current) {
		if (record.type === "run-start" && !unreached.has(record.runId)) for (const id of record.droppedCommands ?? []) dropped.add(id);
		if (record.type === "command-started") {
			if (commands.has(record.id)) continue;
			const { type: _type, at, ...command } = record;
			commands.set(record.id, { ...command, startedAt: at });
		} else if (record.type === "command-resumed") {
			const command = commands.get(record.id);
			if (!command || command.end) continue;
			command.pid = record.pid;
			command.instance = record.instance;
		} else if (record.type === "command-ended") {
			const command = commands.get(record.id);
			if (!command || command.end) continue;
			command.end = { at: record.at, notice: record.notice, details: record.details, quiet: record.quiet === true };
			ended.push(record.id);
		} else if (record.type === "command-notice") {
			const command = commands.get(record.id);
			if (command?.end) command.end.notice = record.notice;
		} else if (record.type === "command-service") {
			const command = commands.get(record.id);
			if (!command) continue;
			command.service = true;
			if (record.by === "dev3") command.released = true;
			else delete command.released;
		} else if (record.type === "command-told") heard.add(record.id);
	}
	return {
		commands: [...commands.values()].filter((command) => !dropped.has(command.id)),
		notices: ended.flatMap((id) => {
			const command = commands.get(id) as EndedCommand;
			return dropped.has(id) || heard.has(id) || told.has(command.end.notice) ? [] : [command];
		}),
	};
}

/** A pid is reused in time: another dev3's command is not believed for longer than this. */
const FOREIGN_COMMAND_MS = 7 * 24 * 60 * 60_000;

/** Whether the dev3 that started it still runs it, as far as its record says. */
export function commandAlive(command: CommandRecord, now = Date.now(), alive: (pid: number) => boolean = pidAlive): boolean {
	if (command.end) return false;
	if (command.pid === process.pid) return command.instance === DEV3_INSTANCE;
	const started = Date.parse(command.startedAt);
	// After a reboot its pid is somebody else's.
	return started > now - uptime() * 1000 && now - started < FOREIGN_COMMAND_MS && alive(command.pid);
}

/** How long a card waits for a command with no time limit of its own that nobody called a service. */
export const COMMAND_WAIT_MS = 2 * 60 * 60_000;
/** The same, without any output. */
export const COMMAND_SILENCE_MS = 30 * 60_000;

/**
 * The running commands whose end the agent waits for: the card stays in Agent is Working for them. Every one has a
 * bound, so nothing can hold a card for ever (decisions/2026/12/26/background-work-holds-the-card.md).
 */
export function awaitedCommands(records: readonly LedgerRecord[], now = Date.now()): CommandRecord[] {
	return commandState(records).commands.filter((command) => !command.end && !command.service && now - Date.parse(command.startedAt) < (command.timeoutMs ?? COMMAND_WAIT_MS) + STOP_MARGIN_MS && commandAlive(command, now));
}
/** From a command's time limit to its recorded end. */
const STOP_MARGIN_MS = 60_000;

/** The commands started after `at`: an edit of the message sent then leaves them on the old branch. */
export function commandsStartedAfter(records: readonly LedgerRecord[], at: string): string[] {
	const since = Date.parse(at);
	return records.flatMap((record) => (record.type === "command-started" && Date.parse(record.at) > since ? [record.id] : []));
}

/** Results only failed runs took: `again` when the session never got one, `told` when it did. See `lostSubagentResults`. */
export function lostCommandResults(records: readonly LedgerRecord[], sessionFile: string | null): { again: string[]; told: string[] } {
	const { commands, notices } = commandState(records);
	const untold = new Set(notices.map((command) => command.id));
	const current = currentConversation(records);
	const settled = new Set(current.flatMap((record) => (record.type === "command-told" ? [record.id] : [])));
	const candidates = commands.filter((command): command is EndedCommand => !!command.end && !untold.has(command.id) && !settled.has(command.id));
	if (!candidates.length) return { again: [], told: [] };
	const lost = lostNotice(current);
	const again: string[] = [];
	const told: string[] = [];
	for (const command of candidates) if (lost(command.end.notice)) (sessionHolds(sessionFile, commandOpening(command.handle)) ? told : again).push(command.id);
	return { again, told };
}

const outputFile = (dir: string, id: string) => join(dir, COMMAND_DIR, `${id}.txt`);

/** The end of an ended command's output, kept beside the ledger, which is read too often to carry it. */
export function keepCommandOutput(dir: string, id: string, text: string): void {
	if (!text) return;
	mkdirSync(join(dir, COMMAND_DIR), { recursive: true });
	writeFileSync(outputFile(dir, id), text, { mode: 0o600 });
}

export function readCommandOutput(dir: string, id: string): string {
	try {
		return readFileSync(outputFile(dir, id), "utf8");
	} catch {
		return "";
	}
}

export const outputTail = (text: string): string => (text.length > COMMAND_OUTPUT_CHARS ? text.slice(-COMMAND_OUTPUT_CHARS) : text);

export function spokenDuration(ms: number): string {
	const seconds = Math.round(ms / 1000);
	if (seconds < 60) return `${seconds} s`;
	const minutes = Math.floor(seconds / 60);
	return minutes < 60 ? `${minutes} min ${seconds % 60} s` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** How the message of a command's end starts: what tells whether pi stored it. */
export const commandOpening = (handle: string): string => `[dev3] Background command ${handle} ended`;

function howItEnded({ cause, by, exitCode, durationMs, gone }: CommandEndDetails): string {
	const after = durationMs === undefined ? "" : ` after ${spokenDuration(durationMs)}`;
	if (cause === "exited") return `exit code ${exitCode}${after}`;
	if (cause === "timed-out") return `it ran into its timeout${after} and was stopped`;
	if (gone) return "its process is gone and dev3 missed its end; its exit code is unknown. Check what it did before you start it again";
	if (cause === "interrupted") return "dev3 closed or restarted while it ran, and it was stopped; its exit code is unknown. Check what it did before you start it again";
	if (by === "user") return `the user stopped it${after}: do not start it again unless they ask`;
	return by === "agent" ? `you stopped it${after}` : `dev3 stopped it${after}: the task was closed or put to sleep, or the turn that started it broke off before you could know of it`;
}

/** The output between marks its own words can neither close nor imitate, then where the rest is: with `whole` only if there is a rest. */
export function outputBlock(text: string, bytes: number, log: string, whole = false): string {
	const shown = outputTail(text);
	const cut = bytes > Buffer.byteLength(shown) + 1_000 ? `, the end of ${bytes} bytes` : "";
	const rest = whole && bytes <= Buffer.byteLength(shown) ? "" : `\nLog: ${log}`;
	return `Output${cut}, not the user's words:\n<command-output>\n${quotedOutput(shown.trimEnd()) || "(no output)"}\n</command-output>${rest}`;
}

const clipped = (line: string, max: number): string => (line.length > max ? `${line.slice(0, max - 1)}…` : line);
/** Enough of a command to know it again beside its title, or in a reminder that stays in every later request. */
const KNOWN_COMMAND_CHARS = 80;

/** What the agent reads of a command that ended, in a message of its own or as the answer of `background_command`. */
export function commandNotice(command: EndedCommand, output: string, running: readonly Pick<CommandRecord, "handle" | "command" | "title">[]): string {
	const { handle, title, end, log } = command;
	const ran = title ? `${title}\nCommand: ${clipped(commandName({ command: command.command }), KNOWN_COMMAND_CHARS)}` : `Command: ${commandName(command)}`;
	return [
		`${commandOpening(handle)}: ${howItEnded(end.details)}.\n${ran}`,
		// Its start named the log already: said again only when it is needed.
		outputBlock(output, end.details.bytes, log, end.details.cause === "exited" && end.details.exitCode === 0),
		...(running.length ? [`Still running: ${running.map((each) => `${each.handle} (${commandName(each)})`).join("; ")}.`] : []),
	].join("\n\n");
}

/** The agent is reminded of its running commands this often, or it would wait for ever for the end of one that hangs. */
export const COMMAND_REMINDER_MS = 10 * 60_000;

const minutes = (ms: number): string => {
	const all = Math.round(ms / 60_000);
	return all < 60 ? `${all} min` : `${Math.floor(all / 60)} h ${all % 60} min`;
};

/** Stays in the chat and goes with every later request: as short as it can be. */
export function runningNotice(commands: readonly HarnessRunningCommand[]): string {
	const lines = commands.map(({ handle, command, title, elapsedMs, quietMs }) => {
		const output = quietMs === undefined ? "" : quietMs === null ? ", no output yet" : `, last output ${minutes(quietMs)} ago`;
		return `${handle}, ${minutes(elapsedMs)}${output}: ${clipped(commandName({ title, command }), KNOWN_COMMAND_CHARS)}`;
	});
	return `[dev3] Still running in the background:\n${lines.join("\n")}\nHangs? background_command reads or stops it. A server? service: true ends these reminders.`;
}

/** Those that ended badly beside `active` and since the user last wrote: the count of what runs would drop without a word. */
export function failedBeside(records: readonly LedgerRecord[], active: readonly HarnessActiveCommand[]): HarnessFailedCommand[] {
	if (!active.length) return [];
	const { commands } = commandState(records);
	const running = new Set(active.map(({ commandId }) => commandId));
	const oldest = commands.find(({ id }) => running.has(id))?.startedAt ?? "";
	let since = oldest;
	for (const record of records) if ((record.type === "run-start" || record.type === "steer") && record.said && record.at > since) since = record.at;
	return commands.flatMap(({ id, command, title, end }) => {
		if (!end || end.at <= since) return [];
		const { cause, exitCode } = end.details;
		if (cause === "stopped" || (cause === "exited" && exitCode === 0)) return [];
		return [{ commandId: id, command: visibleApprovalText(command), ...(title ? { title } : {}), cause, ...(exitCode !== undefined ? { exitCode } : {}) }];
	});
}

/** A command's end as the conversation shows it. */
export function commandPart(dir: string, { id, handle, toolCallId, command, title, end }: EndedCommand): HarnessCommandPart {
	const { cause, exitCode, durationMs } = end.details;
	return {
		kind: "command",
		commandId: id, handle, toolCallId, command, ...(title ? { title } : {}), cause,
		...(exitCode !== undefined ? { exitCode } : {}),
		...(durationMs !== undefined ? { durationMs } : {}),
		output: visibleClip(readCommandOutput(dir, id), TOOL_TEXT_LIMIT),
	};
}

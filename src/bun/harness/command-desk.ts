/**
 * The host's side of the commands of a chat's `bash`: starts what the agent asks for, holds what runs, and records how
 * each background one ended. A command belongs to dev3, not to the worker or the turn that asked for it, so either may
 * go; one a call waits for is ended with its turn, unless it became a background command first.
 * decisions/2026/12/24/background-bash-commands.md, decisions/2026/12/26/long-commands-move-to-the-background.md,
 * decisions/2026/12/29/short-background-commands-cost-no-call.md
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commandName } from "../../shared/background-command";
import { AwakeTime, SAMPLE_MS } from "./awake-time";
import type { RestartChat, RestartCommand, RestartCommands } from "../../shared/restart-wait";
import type { HarnessActiveCommand, HarnessCommandOutput, HarnessRunningCommand } from "../../shared/harness-conversation";
import { visibleApprovalText } from "../../shared/visible-text";
import { createLogger } from "../logger";
import { windowsGit } from "../windows-git";
import { COMMAND_UPDATE_WAIT_MS, type Lease, type RestartCommandMode } from "../restart-gate";
import type { HarnessCommandCall, HarnessCommandReply } from "./background-bash";
import { type CommandEnd, type CommandShell, loggedOutput, NO_OUTPUT } from "./command-process";
import { COMMAND_REMINDER_MS, COMMAND_SILENCE_MS, COMMAND_TEXT_CHARS, COMMAND_WAIT_MS, commandAlive, type CommandEndDetails, commandNotice, type CommandRecord, commandState, type EndedCommand, keepCommandOutput, lostCommandResults, outputBlock, outputTail, readCommandOutput, spokenDuration } from "./command-state";
import { type CommandRunner, commandThread } from "./command-thread";
import { appendLedger, readLedger } from "./ledger";
import { DEV3_INSTANCE } from "./lock";
import { newFlag } from "./shared-flag";

const log = createLogger("harness-commands");

/** Commands of one chat that run at once: past it a start is refused, never queued, since a server would block a queue for good. */
export const MAX_RUNNING_COMMANDS = 8;
/** A call waits this long for its command, then the command goes on in the background. */
export const FOREGROUND_LIMIT_MS = 2 * 60_000;
/** The same while the user's message waits for the call. */
export const FOREGROUND_USER_WAIT_MS = 10_000;
/** A command the agent wants in the background is waited for this long first: most of the short ones end within their own call. */
export const BACKGROUND_HOLD_MS = 10_000;
/** The same for a service, which never ends by itself: only one that dies at once is caught. */
export const SERVICE_HOLD_MS = 1_500;
/** How much of the output so far the agent gets with a command that moved: it can ask for more, and the end comes. */
const MOVED_OUTPUT_CHARS = 2_000;
/** An answer to the agent that stops a command waits this long for its end. */
const STOP_ANSWER_MS = 8_000;
/** A reminder waits this long for the look at each command. */
const CHECK_ANSWER_MS = 10_000;
/** The end of a turn waits this long for the commands it held. */
const TURN_END_MS = 3_000;

export interface CommandChat {
	projectId: string;
	/** The chat's selection, not necessarily the account of the running turn. */
	accountId?: string;
	/** The conversation it belongs to, a subagent's too, as a restart names it. */
	owner: RestartChat;
	key: string;
	dir: string;
	/** Holds an app restart off; the desk lets go of it in time. */
	lease: () => Lease;
	/** The list changed: every view hears it. */
	changed: () => void;
	/** An end is recorded: it goes to the agent, or waits for a later turn. */
	ended: () => Promise<void>;
	/** The card waits for a running command no longer. */
	released?: () => void;
	/** A new reminder of what still runs (`reminder`) is due: the agent hears of it, in place of an older one it has not read. */
	remind?: () => void;
	/** The user's own message waits for the agent's next step. */
	userWaits?: () => boolean;
	/** A subagent's own: it is woken by nobody, and hears of an end as its turn ends (`next`). */
	subagent?: true;
}

export interface CommandDeskDeps {
	now: () => number;
	runner?: CommandRunner;
	running?: number;
	updateWaitMs?: number;
	foregroundLimitMs?: number;
	userWaitMs?: number;
	holdMs?: number;
	serviceHoldMs?: number;
	/** Without any output, the card waits for a command this long. */
	silenceMs?: number;
	reminderMs?: number;
}

interface CommandBinding {
	cwd: string;
	folder: string;
	shell: CommandShell;
	accountId: string;
}

interface LiveCommand {
	chat: CommandChat;
	id: string;
	runId: string;
	toolCallId: string;
	handle: string;
	command: string;
	title?: string;
	log: string;
	startedAt: string;
	lease: Lease | null;
	timeoutMs?: number;
	restartable?: true;
	replay?: { binding: CommandBinding; endedFlag: Int32Array };
	/** It never ends by itself: the card does not wait for it. */
	service?: true;
	/** Only dev3 called it a service: the agent is still reminded of it. */
	released?: true;
	/** Its end is being recorded. */
	ending?: true;
	/** Looks at it again when the card may have waited long enough. */
	patience?: ReturnType<typeof setTimeout>;
	/** Its result is with the agent, so the agent knows it runs. */
	known: boolean;
	/** An answer to the agent brings its end: no message does. */
	awaited?: boolean;
	stop?: { by: NonNullable<CommandEndDetails["by"]>; quiet: boolean };
	/** Set while a call waits for it: it is no background command, and on no record. */
	call?: { answer: (reply: HarnessCommandReply) => void; awake: AwakeTime; stays: boolean; /** The agent asked for the background: so long at most. */ holdMs?: number; timer?: ReturnType<typeof setTimeout>; moving?: true };
	done: Promise<void>;
	settle: () => void;
}

async function within(work: Promise<unknown>, ms: number): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([work, new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
	clearTimeout(timer);
}

const logFolder = () => join(tmpdir(), `dev3-commands-${process.getuid?.() ?? "user"}`);

/** A chat's one reminder of all its running commands. In memory only: a restart ends the commands with it. */
interface Reminder {
	timer?: ReturnType<typeof setTimeout>;
	/** When the last one was due. */
	last?: number;
	due?: { notice: string; commands: HarnessRunningCommand[] };
}

const accountMatches = ({ chat, replay }: LiveCommand): boolean => !replay || !chat.accountId || chat.accountId === replay.binding.accountId;
/** A service guessed from silence alone can still be important work. */
const skipsWait = (command: LiveCommand): boolean => (!!command.restartable && accountMatches(command)) || (!!command.service && !command.released);

function folderId(cwd: string): string | null {
	try {
		const stat = statSync(cwd, { bigint: true });
		return stat.isDirectory() ? `${stat.dev}:${stat.ino}` : null;
	} catch { return null; }
}

/** A ledger can live in a repository. Only the host's private, single-use ticket authorizes these exact bytes. */
function ticket(home: string, chat: CommandChat, command: LiveCommand | CommandRecord, instance: string): string {
	const key = [chat.projectId, chat.key, chat.dir, instance, command.id, command.runId, command.toolCallId, command.command, command.startedAt, command.timeoutMs];
	return join(home, "command-restarts", createHash("sha256").update(JSON.stringify(key)).digest("hex"));
}

export class CommandDesk {
	private readonly reminders = new Map<string, Reminder>();
	private readonly chats = new Map<string, LiveCommand[]>();
	/** Commands a call waits for, by id. */
	private readonly foreground = new Map<string, LiveCommand>();
	private restart: RestartCommandMode = "none";
	private cuts: (id: string) => boolean = () => false;
	private settling: "no" | "yes" | "again" = "no";
	private updateTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(private readonly deps: CommandDeskDeps) {}

	/** Include calls still in their foreground hold. Never change the binding that authorizes replay. */
	accountChanged(key: string, accountId: string): void {
		for (const { chat } of [...this.of(key), ...this.foreground.values()]) {
			if (chat.key === key) chat.accountId = accountId;
		}
		this.settleLeases();
	}

	/** An automatic update waits for each a limited time, a person's restart for each that is work and not agreed to be cut off. */
	private holdsRestart(command: LiveCommand): boolean {
		if (skipsWait(command)) return false;
		if (this.restart === "person") return !this.cuts(command.id);
		return this.restart === "none" || this.updateTimer !== null;
	}

	/** Each command holds the restart, or lets go of it, as the rules say now. A lease taken or given back calls in here again. */
	private settleLeases(): void {
		if (this.settling !== "no") {
			this.settling = "again";
			return;
		}
		do {
			this.settling = "yes";
			for (const command of [...this.chats.values()].flat()) {
				if (this.holdsRestart(command)) {
					if (!command.ending) command.lease ??= command.chat.lease();
				} else if (command.lease) {
					const { lease } = command;
					command.lease = null;
					lease.release();
				}
			}
		} while ((this.settling as string) === "again");
		this.settling = "no";
	}

	private get runner(): CommandRunner {
		return this.deps.runner ?? commandThread;
	}

	private of(key: string): LiveCommand[] {
		return this.chats.get(key) ?? [];
	}

	count(key: string): number {
		return this.of(key).length;
	}

	/** Those that are no service, so another end may follow soon. */
	finite(key: string): number {
		return this.of(key).filter((each) => !each.service).length;
	}

	private at(): string {
		return new Date(this.deps.now()).toISOString();
	}

	private fresh(chat: CommandChat, runId: string, id: string, call: { toolCallId: string; command: string; title?: string; timeoutMs?: number; service?: true }): LiveCommand {
		const handle = `cmd-${id.slice(0, 8)}`;
		const done = Promise.withResolvers<void>();
		return {
			chat, id, runId, toolCallId: call.toolCallId, handle, log: join(logFolder(), `${handle}.log`), startedAt: this.at(), known: false, lease: null,
			command: call.command.length > COMMAND_TEXT_CHARS ? `${call.command.slice(0, COMMAND_TEXT_CHARS)}…` : call.command,
			...(call.title ? { title: call.title } : {}),
			...(call.timeoutMs ? { timeoutMs: call.timeoutMs } : {}), ...(call.service ? { service: true } : {}),
			done: done.promise, settle: done.resolve,
		};
	}

	private record(live: LiveCommand): void {
		const { chat, startedAt: at, id, runId, toolCallId, handle, command, title, log, service, timeoutMs } = live;
		appendLedger(chat.dir, { type: "command-started", at, id, runId, toolCallId, handle, command, ...(title ? { title } : {}), log, pid: process.pid, instance: DEV3_INSTANCE, ...(service ? { service } : {}), ...(timeoutMs ? { timeoutMs } : {}) });
		this.watchPatience(live);
		this.planReminder(chat);
	}

	private reminded(key: string): LiveCommand[] {
		return this.of(key).filter((each) => !each.ending && (!each.service || each.released));
	}

	/** The next one comes a step after the oldest command's start, or after the last one. */
	private planReminder(chat: CommandChat): void {
		// A subagent has a time limit of its own.
		if (chat.subagent) return;
		const plan = this.reminders.get(chat.key) ?? {};
		clearTimeout(plan.timer);
		const [oldest] = this.reminded(chat.key).map((each) => Date.parse(each.startedAt)).sort((a, b) => a - b);
		if (oldest === undefined) {
			this.reminders.delete(chat.key);
			return;
		}
		const step = this.deps.reminderMs ?? COMMAND_REMINDER_MS;
		const at = Math.max(oldest, plan.last ?? 0) + step;
		plan.timer = setTimeout(() => {
			// A computer that slept missed some: they are not made up for.
			plan.last = at + Math.max(0, Math.floor((this.deps.now() - at) / step)) * step;
			this.planReminder(chat);
			void this.remind(chat, plan).catch((error) => log.warn("A reminder of running commands failed", { chat: chat.key.slice(0, 8), error: String(error) }));
		}, Math.max(0, at - this.deps.now()));
		plan.timer.unref?.();
		this.reminders.set(chat.key, plan);
	}

	private async remind(chat: CommandChat, plan: Reminder): Promise<void> {
		const looks = await Promise.all(this.reminded(chat.key).map(async (command) => {
			let pulse: Awaited<ReturnType<CommandRunner["check"]>> | undefined;
			await within(this.runner.check(command.id).then((found) => (pulse = found)), CHECK_ANSWER_MS);
			if (pulse === null) await this.missedEnd(command);
			return { command, pulse };
		}));
		const live = new Set(this.reminded(chat.key));
		const commands = looks.flatMap(({ command, pulse }) => (pulse === null || !live.has(command) ? [] : [{
			commandId: command.id, handle: command.handle, command: command.command, ...(command.title ? { title: command.title } : {}), elapsedMs: Math.max(0, this.deps.now() - Date.parse(command.startedAt)), ...(pulse ? pulse : {}),
		}]));
		if (!commands.length || this.reminders.get(chat.key) !== plan) return;
		plan.due = { notice: randomUUID(), commands };
		chat.remind?.();
	}

	/** Its runner knows it no more: its end is on the way here, or was lost. */
	private async missedEnd(command: LiveCommand): Promise<void> {
		await within(command.done, STOP_ANSWER_MS);
		if (!command.ending) await this.finish(command, { cause: "lost", gone: true, exitCode: null, durationMs: Math.max(0, this.deps.now() - Date.parse(command.startedAt)), output: NO_OUTPUT });
	}

	/** The newest reminder of a chat, with what of it still runs. Whether the agent has read it, its ledger says. */
	reminder(key: string): { notice: string; commands: HarnessRunningCommand[] } | null {
		const due = this.reminders.get(key)?.due;
		if (!due) return null;
		const live = new Set(this.reminded(key).map(({ id }) => id));
		const commands = due.commands.filter(({ commandId }) => live.has(commandId));
		return commands.length ? { notice: due.notice, commands } : null;
	}

	skipReminder(key: string): void {
		const plan = this.reminders.get(key);
		if (plan) plan.due = undefined;
	}

	/** One the agent never called a service, and which has no time limit, holds the card only so long: silent, or in all. */
	private watchPatience(command: LiveCommand): void {
		clearTimeout(command.patience);
		if (command.chat.subagent || command.service || command.timeoutMs) return;
		const started = Date.parse(command.startedAt);
		let wrote = started;
		try {
			wrote = Math.max(started, statSync(command.log).mtimeMs);
		} catch {
			// No log: no output that anybody could see.
		}
		const left = Math.min(started + COMMAND_WAIT_MS, wrote + (this.deps.silenceMs ?? COMMAND_SILENCE_MS)) - this.deps.now();
		if (left <= 0) return this.asService(command, "dev3");
		command.patience = setTimeout(() => this.watchPatience(command), left);
		command.patience.unref?.();
	}

	private asService(command: LiveCommand, by: "agent" | "dev3"): void {
		if (command.service && !(command.released && by === "agent")) return;
		clearTimeout(command.patience);
		try {
			appendLedger(command.chat.dir, { type: "command-service", at: this.at(), id: command.id, by });
		} catch (error) {
			// The card still lets go of it at the end of its longest wait (`awaitedCommands`).
			log.warn("A background command could not be marked as a service", { chat: command.chat.key.slice(0, 8), error: String(error) });
			return;
		}
		command.service = true;
		command.released = by === "dev3" ? true : undefined;
		this.settleLeases();
		this.planReminder(command.chat);
		command.chat.changed();
		command.chat.released?.();
	}

	/** Runs a command its call waits for: answered with its end, or once it has moved to the background. `stays`: it never does. */
	async run(chat: CommandChat, runId: string, call: Extract<HarnessCommandCall, { action: "run" }>, stays = false, replayAccount?: string): Promise<HarnessCommandReply> {
		const { id } = call;
		const git = windowsGit();
		const shell = call.shell ?? (git && { shell: git.bash, args: ["-c"] });
		if (!shell) return { ok: false, error: "No bash shell found. Choose a working Git in Settings or reinstall dev3." };
		const command = this.fresh(chat, runId, id, call);
		if (call.background && call.restartable && !chat.subagent) {
			command.restartable = true;
			const folder = folderId(call.cwd);
			// The ledger clips long commands. Never execute a prefix, or save a second, longer copy.
			if (replayAccount && folder && command.command === call.command) {
				const binding = { cwd: call.cwd, shell, folder, accountId: replayAccount };
				command.replay = { binding, endedFlag: newFlag() };
			}
		}
		const answer = Promise.withResolvers<HarnessCommandReply>();
		const { holdMs = BACKGROUND_HOLD_MS, serviceHoldMs = SERVICE_HOLD_MS } = this.deps;
		if (call.background) {
			const taken = [...this.of(chat.key), ...[...this.foreground.values()].filter((each) => each.chat.key === chat.key && each.call?.holdMs !== undefined)];
			if (taken.length >= (this.deps.running ?? MAX_RUNNING_COMMANDS)) return { ok: false, error: `not started: ${taken.length} background commands already run in this chat (${taken.map((each) => `${each.handle} ${commandName(each)}`).join("; ")}). Stop one you no longer need first` };
		}
		command.call = { answer: answer.resolve, awake: new AwakeTime(), stays, ...(call.background ? { holdMs: call.service ? serviceHoldMs : holdMs } : {}) };
		this.foreground.set(id, command);
		try {
			await this.runner.start({ id, command: call.command, cwd: call.cwd, env: call.env, shell, log: command.log, feed: call.feed, endedFlag: command.replay?.endedFlag, ...(call.background ? { own: true as const } : {}), ...(call.timeoutMs ? { timeoutMs: call.timeoutMs } : {}) }, (end) => {
				if (command.call) this.answerEnd(command, end);
				else void this.finish(command, end);
			});
		} catch (error) {
			this.foreground.delete(id);
			command.settle();
			return { ok: false, error: String((error as Error)?.message ?? error) };
		}
		// Stopped while it was starting: the thread did not know it yet.
		if (command.stop) this.runner.stop(id);
		else this.watch(command);
		return answer.promise;
	}

	private answerEnd(command: LiveCommand, { cause, exitCode, output }: CommandEnd): void {
		clearTimeout(command.call?.timer);
		this.foreground.delete(command.id);
		command.settle();
		command.call?.answer({ ok: true, text: "", end: { cause, exitCode, bytes: output.bytes } });
	}

	/** Looks at a waiting call again when its command may be due to move. */
	private watch(command: LiveCommand): void {
		const { call, chat } = command;
		if (!call || call.stays) return;
		clearTimeout(call.timer);
		const { foregroundLimitMs = FOREGROUND_LIMIT_MS, userWaitMs = FOREGROUND_USER_WAIT_MS } = this.deps;
		const { holdMs } = call;
		// One for the background keeps the user's message waiting for nothing.
		const limit = () => (holdMs !== undefined ? (chat.userWaits?.() ? 0 : holdMs) : chat.userWaits?.() ? Math.min(userWaitMs, foregroundLimitMs) : foregroundLimitMs);
		const left = limit() - call.awake.read();
		if (left <= 0) return this.move(command);
		call.timer = setTimeout(() => this.watch(command), Math.min(SAMPLE_MS, Math.ceil(left)));
		call.timer.unref?.();
	}

	/** The user's message arrived: a call that holds the chat's turn waits for its command no longer than this. */
	userSpoke(key: string): void {
		for (const command of this.foreground.values()) if (command.chat.key === key) this.watch(command);
	}

	/** The same process goes on as a background command. One that ended first is a call's ordinary end. */
	private move(command: LiveCommand): void {
		const { chat, id, call, handle } = command;
		// A restart that waits for no background command waits for the call: moving it now would kill it. One the agent
		// wants in the background may never end, so nothing waits for it.
		if (!call || call.moving || command.stop || (this.restart === "now" && call.holdMs === undefined)) return;
		call.moving = true;
		this.runner.detach(id, (output) => {
			command.call = undefined;
			this.foreground.delete(id);
			this.chats.set(chat.key, [...this.of(chat.key), command]);
			try {
				mkdirSync(chat.dir, { recursive: true });
				this.record(command);
			} catch (error) {
				// Nobody could ever be told of its end.
				this.runner.stop(id);
				this.drop(command);
				call.answer({ ok: false, error: `dev3 stopped it: its record could not be kept (${String((error as Error)?.message ?? error)})` });
				return;
			}
			this.settleLeases();
			chat.changed();
			if (call.holdMs !== undefined) {
				const card = command.service ? " As a service it does not keep your task in progress." : "";
				const sofar = output.bytes ? outputBlock(output.text.slice(-MOVED_OUTPUT_CHARS), output.bytes, command.log) : `No output yet.\nLog: ${command.log}`;
				call.answer({ ok: true, text: `Running in the background as ${handle}. Its exit code and output will come in a [dev3] message: go on with other work, or end your turn if none is left.${card}\n\n${sofar}` });
				return;
			}
			const after = chat.subagent
				? "or end your turn to wait for it: you then get its exit code and output and go on, and your answer is handed in only after that. Stop it if you no longer need it"
				: "or end your turn: its exit code and output come in a [dev3] message and wake you, and your task stays in progress until then. If it is a server or a watcher, tell dev3 with background_command and service: true";
			call.answer({
				ok: true,
				text: `Still running after ${spokenDuration(call.awake.read())}, so it goes on in the background as ${handle}. It has no result yet: do not count it as passed, and do not run it again. Go on with work that does not depend on it (editing files it reads can spoil its result), ${after}.\n\n${outputBlock(output.text.slice(-MOVED_OUTPUT_CHARS), output.bytes, command.log)}`,
			});
		});
	}

	/** The call's own signal: the user aborted it, or the turn ends. */
	abort(id: string): void {
		const command = this.foreground.get(id);
		if (!command) return;
		command.stop ??= { by: "user", quiet: true };
		this.runner.stop(id);
	}

	/** Ends what the chat's turn still waits for: the turn is over. */
	async endForeground(key: string): Promise<void> {
		const held = [...this.foreground.values()].filter((command) => command.chat.key === key);
		if (!held.length) return;
		for (const { id } of held) this.abort(id);
		await within(Promise.all(held.map(({ done }) => done)), TURN_END_MS);
	}

	/** A subagent's turn is about to end: the next end it has not heard of, or nothing once none of its commands runs. */
	async next(chat: CommandChat): Promise<HarnessCommandReply> {
		for (;;) {
			const { notices } = commandState(readLedger(chat.dir));
			if (notices.length) {
				const running = this.of(chat.key);
				for (const { id } of notices) appendLedger(chat.dir, { type: "command-told", at: this.at(), id });
				return { ok: true, text: notices.map((each) => commandNotice(each, readCommandOutput(chat.dir, each.id), each === notices[notices.length - 1] ? running : [])).join("\n\n") };
			}
			const live = this.of(chat.key);
			if (!live.length) return { ok: true, text: "" };
			await Promise.race(live.map(({ done }) => done));
		}
	}

	/** A subagent ended: nothing of it goes on, and nobody is told. */
	async endAll(key: string): Promise<void> {
		const ended = Promise.all([this.endForeground(key), this.settled(key)]);
		if (this.stop(key, "dev3", { quiet: true })) await within(ended, STOP_ANSWER_MS);
		else await ended;
	}

	private drop(command: LiveCommand): void {
		const { chat } = command;
		const left = this.of(chat.key).filter((each) => each !== command);
		if (left.length) this.chats.set(chat.key, left);
		else this.chats.delete(chat.key);
		clearTimeout(command.patience);
		this.planReminder(chat);
		command.settle();
	}

	private async finish(command: LiveCommand, { cause, exitCode, durationMs, output: seen, gone }: CommandEnd): Promise<void> {
		if (command.ending) return;
		command.ending = true;
		const { chat, id, stop } = command;
		const output = cause === "lost" ? loggedOutput(command.log) : seen;
		const details: CommandEndDetails = {
			cause: cause === "lost" ? "interrupted" : cause,
			...(gone ? { gone } : {}),
			...(cause === "stopped" && stop ? { by: stop.by } : {}),
			...(cause === "exited" && exitCode !== null ? { exitCode } : {}),
			durationMs, bytes: output.bytes, dropped: output.dropped,
		};
		try {
			keepCommandOutput(chat.dir, id, outputTail(output.text));
			appendLedger(chat.dir, { type: "command-ended", at: this.at(), id, notice: randomUUID(), details, ...(cause === "stopped" && stop?.quiet ? { quiet: true as const } : {}) });
			if (command.awaited) appendLedger(chat.dir, { type: "command-told", at: this.at(), id });
		} catch (error) {
			// Its start stays on record with nothing behind it: the next look at the chat after a restart ends it.
			log.error("A background command's end could not be stored", { chat: chat.key.slice(0, 8), error: String(error) });
		}
		this.drop(command);
		chat.changed();
		try {
			await chat.ended();
		} catch (error) {
			log.warn("A background command's end was not handed on; it goes with the next turn", { chat: chat.key.slice(0, 8), error: String(error) });
		} finally {
			command.lease?.release();
		}
	}

	/** The agent's `background_command`: what runs, how one goes, or its end. */
	async look(chat: CommandChat, call: Extract<HarnessCommandCall, { action: "look" }>): Promise<HarnessCommandReply> {
		const live = this.of(chat.key);
		if (!call.handle) return { ok: true, text: live.length ? live.map((each) => this.line(each)).join("\n") : "No background command is running." };
		const command = live.find((each) => each.handle === call.handle);
		if (!command) return this.past(chat, call.handle);
		if (call.stop) {
			command.stop ??= { by: "agent", quiet: false };
			command.awaited = true;
			this.runner.stop(command.id);
			await within(command.done, STOP_ANSWER_MS);
			command.awaited = false;
			return this.past(chat, call.handle);
		}
		if (call.service) {
			this.asService(command, "agent");
			return { ok: true, text: `${this.line(command)}\nYour task does not wait for its end. You still hear of it.` };
		}
		const output = await this.runner.read(command.id);
		// It ended while it was asked.
		if (!output) {
			command.awaited = true;
			await command.done;
			return this.past(chat, call.handle);
		}
		return { ok: true, text: `${this.line(command)}\nIts end comes by itself: do not poll for it.\n\n${outputBlock(output.text, output.bytes, command.log)}` };
	}

	private line({ handle, command, title, startedAt, stop, service }: LiveCommand): string {
		return `${handle} is ${stop ? "stopping" : "running"}, ${spokenDuration(this.deps.now() - Date.parse(startedAt))} so far${service ? ", a service" : ""}: ${commandName({ title, command })}`;
	}

	/** One that has ended, as its message would say it: the agent reads it here, so no message follows. */
	private past(chat: CommandChat, handle: string): HarnessCommandReply {
		const { commands, notices } = commandState(readLedger(chat.dir));
		const command = commands.find((each) => each.handle === handle);
		if (!command) return { ok: false, error: `no background command ${handle.slice(0, 40)} in this chat` };
		if (!command.end) return { ok: true, text: `${handle} has not stopped yet. Its end comes in a [dev3] message.` };
		if (notices.some((each) => each.id === command.id)) appendLedger(chat.dir, { type: "command-told", at: this.at(), id: command.id });
		chat.changed();
		return { ok: true, text: commandNotice(command as EndedCommand, readCommandOutput(chat.dir, command.id), []) };
	}

	/** The end of its output so far and how long it has been silent, for a view that shows it. */
	async output(key: string, id: string): Promise<HarnessCommandOutput> {
		if (!this.of(key).some((each) => each.id === id)) return { output: null };
		const read = await this.runner.read(id);
		return read ? { output: outputTail(read.text), ...(read.quietMs !== undefined ? { quietMs: read.quietMs } : {}) } : { output: null };
	}

	/**
	 * Stops one command, or several, or all. `quiet`: its end wakes nobody and goes with the next message. The first
	 * stop names who asked. One that ends by itself first keeps its own end. Returns how many it reached.
	 */
	stop(key: string, by: NonNullable<CommandEndDetails["by"]>, options: { id?: string; ids?: ReadonlySet<string>; quiet?: boolean } = {}): number {
		const { id, ids, quiet = false } = options;
		const wanted = this.of(key).filter((each) => (id === undefined || each.id === id) && (!ids || ids.has(each.id)));
		for (const command of wanted) {
			command.stop = { by: command.stop?.by ?? by, quiet: quiet || command.stop?.quiet === true };
			this.runner.stop(command.id);
		}
		wanted[0]?.chat.changed();
		return wanted.length;
	}

	stopAll(): void {
		for (const key of [...this.chats.keys()]) this.stop(key, "dev3", { quiet: true });
	}

	async settled(key: string, ids?: ReadonlySet<string>): Promise<void> {
		await Promise.all(this.of(key).flatMap((each) => (!ids || ids.has(each.id) ? [each.done] : [])));
	}

	/** The result of the call that started it reached the agent's session. */
	known(key: string, toolCallId: string): void {
		for (const each of this.of(key)) if (each.toolCallId === toolCallId) each.known = true;
	}

	/** Run `runId` broke off: what it started and never told the agent of is stopped, or a retry would start it a second time. */
	endUnknown(key: string, runId: string): void {
		const ids = new Set(this.of(key).flatMap((each) => (each.runId === runId && !each.known ? [each.id] : [])));
		if (ids.size) this.stop(key, "dev3", { ids });
	}

	/** `cuts`: the commands a person agreed to cut off. */
	restartChanged(mode: RestartCommandMode, cuts: (id: string) => boolean = () => false): void {
		this.cuts = cuts;
		if (mode !== this.restart) {
			const first = this.restart === "none";
			this.restart = mode;
			if (this.updateTimer) clearTimeout(this.updateTimer);
			this.updateTimer = null;
			// Once per update: a restart that lets the agents work on again does not wait for commands anew.
			if (mode === "waits" && first) {
				this.updateTimer = setTimeout(() => {
					this.updateTimer = null;
					this.settleLeases();
				}, this.deps.updateWaitMs ?? COMMAND_UPDATE_WAIT_MS);
				this.updateTimer.unref?.();
			}
			if (mode !== "now") for (const each of this.foreground.values()) this.watch(each);
		}
		this.settleLeases();
	}

	/** What ends with dev3 now, of every chat and its subagents; without what a waiting restart may already cut off. */
	restartCommands(): RestartCommands {
		const found: RestartCommands = { commands: [], services: [] };
		for (const command of [...this.chats.values()].flat()) {
			if (command.ending || command.stop || skipsWait(command) || this.cuts(command.id)) continue;
			found.commands.push(this.named(command));
		}
		found.commands.sort((a, b) => b.elapsedMs - a.elapsedMs);
		return found;
	}

	private named(command: LiveCommand): RestartCommand {
		const elapsedMs = Math.max(0, this.deps.now() - Date.parse(command.startedAt));
		let silentMs = elapsedMs;
		try {
			if (command.released) silentMs = Math.min(elapsedMs, Math.max(0, this.deps.now() - statSync(command.log).mtimeMs));
		} catch {
			// No log: it never wrote anything.
		}
		return {
			...command.chat.owner, id: command.id, name: visibleApprovalText(commandName(command)), elapsedMs,
			...(command.timeoutMs ? { leftMs: Math.max(0, command.timeoutMs - elapsedMs) } : {}),
			...(command.released ? { maybeServer: { silentMs } } : {}),
		};
	}

	/** What runs, in launch order: this dev3's own, then another's, which only that one can stop. */
	active(key: string, dir: string, records = readLedger(dir)): HarnessActiveCommand[] {
		const own = this.of(key);
		const ids = new Set(own.map((each) => each.id));
		const shown = ({ id, handle, toolCallId, command, title, startedAt, service, released }: LiveCommand | CommandRecord, state: HarnessActiveCommand["state"]): HarnessActiveCommand => ({
			commandId: id, handle, toolCallId, command: visibleApprovalText(command), ...(title ? { title } : {}), state, elapsedMs: Math.max(0, this.deps.now() - Date.parse(startedAt)), ...(released ? { stuck: true as const } : {}), ...(service && !released ? { service: true as const } : {}),
		});
		const elsewhere = commandState(records).commands.filter((each) => !ids.has(each.id) && each.pid !== process.pid && commandAlive(each));
		return [...own.map((each) => shown(each, each.stop ? "stopping" : "running")), ...elsewhere.map((each) => ({ ...shown(each, "running"), elsewhere: true as const }))];
	}

	/** Only at committed shutdown, never when the gate first seals (an update can fail). */
	parkForQuit(home: string): void {
		for (const command of [...this.chats.values()].flat()) {
			const { replay, chat, id } = command;
			if (!replay || !accountMatches(command) || !command.known || command.stop || command.ending || (command.service && !command.released) || Atomics.load(replay.endedFlag, 0)) continue;
			try {
				const path = ticket(home, chat, command, DEV3_INSTANCE);
				mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
				writeFileSync(path, JSON.stringify(replay.binding), { mode: 0o600, flag: "wx" });
			} catch {
				log.warn("Could not hand a command to the next dev3", { id });
			}
		}
	}

	hasHandoff(home: string, chat: CommandChat, dead: CommandRecord[]): boolean {
		return dead.some((past) => existsSync(ticket(home, chat, past, past.instance)));
	}

	/** Under the chat run lock. Consume even on refusal; never retry an uncertain spawn. */
	resume(home: string, chat: CommandChat, allowed?: { cwd: string; accountId: string; env: Record<string, string> }): void {
		for (const past of this.dead(chat)) {
			const { id, startedAt, timeoutMs } = past;
			const path = ticket(home, chat, past, past.instance);
			let parked: CommandBinding;
			try {
				const text = readFileSync(path, "utf8");
				unlinkSync(path);
				parked = JSON.parse(text);
			} catch { continue; }
			if (!allowed || !parked || parked.accountId !== allowed.accountId || parked.cwd !== allowed.cwd ||
				parked.folder !== folderId(allowed.cwd) || (past.service && !past.released)) continue;
			const { cwd, env } = allowed;
			const command = this.fresh(chat, past.runId, id, past);
			if (command.handle !== past.handle || command.log !== past.log || !/^cmd-[a-f0-9]{8}$/.test(command.handle)) continue;
			const elapsed = this.deps.now() - Date.parse(startedAt);
			if (!Number.isFinite(elapsed) || elapsed < 0) continue;
			const remaining = timeoutMs === undefined ? undefined : timeoutMs - elapsed;
			if (remaining !== undefined && remaining <= 0) {
				this.interrupt(chat, past, "timed-out");
				continue;
			}
			appendLedger(chat.dir, { type: "command-resumed", at: this.at(), id, pid: process.pid, instance: DEV3_INSTANCE });
			command.startedAt = startedAt;
			command.known = true;
			command.released = past.released;
			command.restartable = true;
			command.replay = { binding: parked, endedFlag: newFlag() };
			this.chats.set(chat.key, [...this.of(chat.key), command]);
			const finish = (end: CommandEnd) => void this.finish(command, { ...end, durationMs: elapsed + end.durationMs });
			void this.runner.start({ id, cwd, env, shell: parked.shell, command: past.command, log: command.log, resume: true, endedFlag: command.replay.endedFlag, timeoutMs: remaining }, finish).then(() => {
				if (command.stop) this.runner.stop(id);
			}, () => finish({ cause: "lost", exitCode: null, durationMs: 0, output: NO_OUTPUT }));
			this.watchPatience(command);
			this.planReminder(chat);
			chat.changed();
		}
	}

	/** Commands on record whose dev3 is gone. */
	dead(chat: Pick<CommandChat, "key" | "dir">): CommandRecord[] {
		const own = new Set(this.of(chat.key).map((each) => each.id));
		return commandState(readLedger(chat.dir)).commands.filter((each) => !each.end && !own.has(each.id) && !commandAlive(each));
	}

	/** Ends those: they went with their dev3, and nobody knows how. Safe from any dev3, as the first record that ends one wins. */
	reconcile(chat: CommandChat): void {
		const dead = this.dead(chat);
		for (const command of dead) this.interrupt(chat, command, "interrupted");
		if (dead.length) chat.changed();
	}

	private interrupt(chat: CommandChat, { id, log }: CommandRecord, cause: "interrupted" | "timed-out"): void {
		const { text, bytes, dropped } = loggedOutput(log);
		keepCommandOutput(chat.dir, id, outputTail(text));
		appendLedger(chat.dir, { type: "command-ended", at: this.at(), id, notice: randomUUID(), details: { cause, bytes, dropped } });
	}

	/** Sends again, once, what a failed turn took and pi never stored. Only under the chat's lock, or with no turn anywhere. */
	returnLost(dir: string, sessionFile: string | null): boolean {
		const { again, told } = lostCommandResults(readLedger(dir), sessionFile);
		for (const id of told) appendLedger(dir, { type: "command-told", at: this.at(), id });
		for (const id of again) appendLedger(dir, { type: "command-notice", at: this.at(), id, notice: randomUUID() });
		return again.length + told.length > 0;
	}
}

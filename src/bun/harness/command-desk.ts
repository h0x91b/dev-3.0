/**
 * The host's side of a chat's background commands: starts what the agent's `bash` asks for, holds what runs, and records
 * how each one ended. A command belongs to dev3, not to the worker or the turn that asked for it, so either may go.
 * decisions/2026/12/24/background-bash-commands.md
 */
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HarnessActiveCommand } from "../../shared/harness-conversation";
import { visibleApprovalText } from "../../shared/visible-text";
import { createLogger } from "../logger";
import type { Lease } from "../restart-gate";
import type { HarnessCommandCall, HarnessCommandReply } from "./background-bash";
import type { CommandEnd } from "./command-process";
import { COMMAND_TEXT_CHARS, commandAlive, type CommandEndDetails, commandNotice, type CommandRecord, commandState, type EndedCommand, keepCommandOutput, lostCommandResults, outputBlock, outputTail, readCommandOutput, shortCommand, spokenDuration } from "./command-state";
import { type CommandRunner, commandThread } from "./command-thread";
import { appendLedger, readLedger } from "./ledger";
import { DEV3_INSTANCE } from "./lock";

const log = createLogger("harness-commands");

/** Commands of one chat that run at once: past it a start is refused, never queued, since a server would block a queue for good. */
export const MAX_RUNNING_COMMANDS = 8;
/**
 * How long an app update nobody asked for waits for running commands. Nothing tells a server from a build, so the wait
 * is a short one: enough for a test run about to end. A restart a person asked for does not wait for them at all.
 */
export const COMMAND_UPDATE_WAIT_MS = 2 * 60_000;
/** An answer to the agent that stops a command waits this long for its end. */
const STOP_ANSWER_MS = 8_000;

export interface CommandChat {
	projectId: string;
	key: string;
	dir: string;
	/** Holds an app restart off; the desk lets go of it in time. */
	lease: () => Lease;
	/** The list changed: every view hears it. */
	changed: () => void;
	/** An end is recorded: it goes to the agent, or waits for a later turn. */
	ended: () => Promise<void>;
}

export interface CommandDeskDeps {
	now: () => number;
	runner?: CommandRunner;
	running?: number;
	updateWaitMs?: number;
}

interface LiveCommand {
	chat: CommandChat;
	id: string;
	runId: string;
	toolCallId: string;
	handle: string;
	command: string;
	log: string;
	startedAt: string;
	lease: Lease | null;
	/** Its result is with the agent, so the agent knows it runs. */
	known: boolean;
	/** An answer to the agent brings its end: no message does. */
	awaited?: boolean;
	stop?: { by: NonNullable<CommandEndDetails["by"]>; quiet: boolean };
	/** Its start is on record: an end that came first waits for this. */
	recorded: Promise<void>;
	done: Promise<void>;
	settle: () => void;
}

const logFolder = () => join(tmpdir(), `dev3-commands-${process.getuid?.() ?? "user"}`);

export class CommandDesk {
	private readonly chats = new Map<string, LiveCommand[]>();
	private restart: "none" | "waits" | "now" = "none";
	private updateTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(private readonly deps: CommandDeskDeps) {}

	private get runner(): CommandRunner {
		return this.deps.runner ?? commandThread;
	}

	private of(key: string): LiveCommand[] {
		return this.chats.get(key) ?? [];
	}

	count(key: string): number {
		return this.of(key).length;
	}

	private at(): string {
		return new Date(this.deps.now()).toISOString();
	}

	async start(chat: CommandChat, runId: string, call: Extract<HarnessCommandCall, { action: "start" }>): Promise<HarnessCommandReply> {
		const live = this.of(chat.key);
		const most = this.deps.running ?? MAX_RUNNING_COMMANDS;
		if (live.length >= most) return { ok: false, error: `not started: ${live.length} background commands already run in this chat (${live.map((each) => `${each.handle} ${shortCommand(each.command)}`).join("; ")}). Stop one you no longer need first` };
		const id = randomUUID();
		const handle = `cmd-${id.slice(0, 8)}`;
		const done = Promise.withResolvers<void>();
		const recorded = Promise.withResolvers<void>();
		const command: LiveCommand = {
			chat, id, runId, toolCallId: call.toolCallId, handle, log: join(logFolder(), `${handle}.log`), startedAt: this.at(), known: false, lease: null,
			command: call.command.length > COMMAND_TEXT_CHARS ? `${call.command.slice(0, COMMAND_TEXT_CHARS)}…` : call.command,
			recorded: recorded.promise, done: done.promise, settle: done.resolve,
		};
		// Before the first await: two calls of one batch must not both take the last place.
		this.chats.set(chat.key, [...live, command]);
		try {
			await this.runner.start({ id, command: call.command, cwd: call.cwd, env: call.env, shell: call.shell, log: command.log, ...(call.timeoutMs ? { timeoutMs: call.timeoutMs } : {}) }, (end) => void command.recorded.then(() => this.finish(command, end)));
			appendLedger(chat.dir, { type: "command-started", at: command.startedAt, id, runId, toolCallId: call.toolCallId, handle, command: command.command, log: command.log, pid: process.pid, instance: DEV3_INSTANCE });
		} catch (error) {
			// Started, but not on record: nobody could ever be told of it.
			this.runner.stop(id);
			this.drop(command);
			return { ok: false, error: `not started: ${String((error as Error)?.message ?? error)}` };
		}
		if (this.restart === "none") command.lease = chat.lease();
		recorded.resolve();
		// Stopped while it was starting: the thread did not know it yet.
		if (command.stop) this.runner.stop(id);
		chat.changed();
		return { ok: true, text: `Running in the background as ${handle}. Its exit code and output will come in a [dev3] message: go on with other work, or end your turn if none is left.\nLog: ${command.log}` };
	}

	private drop(command: LiveCommand): void {
		const { chat } = command;
		const left = this.of(chat.key).filter((each) => each !== command);
		if (left.length) this.chats.set(chat.key, left);
		else this.chats.delete(chat.key);
		command.settle();
	}

	private async finish(command: LiveCommand, { cause, exitCode, durationMs, output }: CommandEnd): Promise<void> {
		const { chat, id, stop } = command;
		const details: CommandEndDetails = {
			cause: cause === "lost" ? "interrupted" : cause,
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
			let timer: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([command.done, new Promise((resolve) => (timer = setTimeout(resolve, STOP_ANSWER_MS)))]);
			clearTimeout(timer);
			command.awaited = false;
			return this.past(chat, call.handle);
		}
		const output = await this.runner.read(command.id);
		// It ended while it was asked.
		if (!output) {
			command.awaited = true;
			await command.done;
			return this.past(chat, call.handle);
		}
		return { ok: true, text: `${this.line(command)}\nIts end comes by itself: do not poll for it.\n\n${outputBlock(command.handle, output.text, output.bytes, command.log)}` };
	}

	private line({ handle, command, startedAt, stop }: LiveCommand): string {
		return `${handle} is ${stop ? "stopping" : "running"}, ${spokenDuration(this.deps.now() - Date.parse(startedAt))} so far: ${shortCommand(command)}`;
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

	/** The end of its output so far, for a view that shows it. */
	async output(key: string, id: string): Promise<string | null> {
		if (!this.of(key).some((each) => each.id === id)) return null;
		const output = await this.runner.read(id);
		return output && outputTail(output.text);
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

	/** `waits`: an update nobody clicked for. `now`: a person asked, or it runs already. */
	restartChanged(state: "none" | "waits" | "now"): void {
		if (state === this.restart) return;
		this.restart = state;
		if (this.updateTimer) clearTimeout(this.updateTimer);
		this.updateTimer = null;
		const all = [...this.chats.values()].flat();
		if (state === "none") for (const each of all) each.lease ??= each.chat.lease();
		else if (state === "now") this.letGo(all);
		else {
			this.updateTimer = setTimeout(() => this.letGo([...this.chats.values()].flat()), this.deps.updateWaitMs ?? COMMAND_UPDATE_WAIT_MS);
			this.updateTimer.unref?.();
		}
	}

	private letGo(commands: readonly LiveCommand[]): void {
		const leases = commands.flatMap(({ lease }) => lease ?? []);
		for (const command of commands) command.lease = null;
		for (const lease of leases) lease.release();
	}

	/** What runs, in launch order: this dev3's own, then another's, which only that one can stop. */
	active(key: string, dir: string, records = readLedger(dir)): HarnessActiveCommand[] {
		const own = this.of(key);
		const ids = new Set(own.map((each) => each.id));
		const shown = ({ id, handle, toolCallId, command, startedAt }: LiveCommand | CommandRecord, state: HarnessActiveCommand["state"]): HarnessActiveCommand => ({
			commandId: id, handle, toolCallId, command: visibleApprovalText(command), state, elapsedMs: Math.max(0, this.deps.now() - Date.parse(startedAt)),
		});
		const elsewhere = commandState(records).commands.filter((each) => !ids.has(each.id) && each.pid !== process.pid && commandAlive(each));
		return [...own.map((each) => shown(each, each.stop ? "stopping" : "running")), ...elsewhere.map((each) => ({ ...shown(each, "running"), elsewhere: true as const }))];
	}

	/** Commands on record whose dev3 is gone. */
	dead(chat: Pick<CommandChat, "key" | "dir">): CommandRecord[] {
		const own = new Set(this.of(chat.key).map((each) => each.id));
		return commandState(readLedger(chat.dir)).commands.filter((each) => !each.end && !own.has(each.id) && !commandAlive(each));
	}

	/** Ends those: they went with their dev3, and nobody knows how. Safe from any dev3, as the first record that ends one wins. */
	reconcile(chat: CommandChat): void {
		const dead = this.dead(chat);
		for (const { id } of dead) appendLedger(chat.dir, { type: "command-ended", at: this.at(), id, notice: randomUUID(), details: { cause: "interrupted", bytes: 0, dropped: 0 } });
		if (dead.length) chat.changed();
	}

	/** Sends again, once, what a failed turn took and pi never stored. Only under the chat's lock, or with no turn anywhere. */
	returnLost(dir: string, sessionFile: string | null): boolean {
		const { again, told } = lostCommandResults(readLedger(dir), sessionFile);
		for (const id of told) appendLedger(dir, { type: "command-told", at: this.at(), id });
		for (const id of again) appendLedger(dir, { type: "command-notice", at: this.at(), id, notice: randomUUID() });
		return again.length + told.length > 0;
	}
}

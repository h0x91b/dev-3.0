/**
 * Runs the commands of a chat's `bash`, in the background or with a call waiting for them: starts each one, reads its output into a bounded tail and a bounded log, and stops
 * it with everything it started. Lives in a thread of its own (`workers/background-commands-worker.ts`), so a command's
 * output never reaches dev3's main thread. decisions/2026/12/24/background-bash-commands.md
 */
import { randomBytes } from "node:crypto";
import { closeSync, fstatSync, ftruncateSync, mkdirSync, openSync, readSync, rmSync, writeSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { constants } from "node:os";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { FileSink } from "bun";
import { ENV_UNSET } from "../../shared/agent-accounts";
import { killProcessTree } from "../process-reaper";
import { spawn, spawnSync } from "../spawn";

export interface CommandShell {
	shell: string;
	args: string[];
	/** `stdin`: the old WSL launcher takes the command there, not as an argument. */
	commandTransport?: string;
}

export interface CommandSpec {
	id: string;
	command: string;
	cwd: string;
	/** The whole environment: nothing of dev3's own is added. */
	env: Record<string, string>;
	shell: CommandShell;
	log: string;
	/** Shared with the host: an exit beats a planned quit even while the thread still drains output. */
	endedFlag?: Int32Array;
	resume?: true;
	timeoutMs?: number;
	/** A call waits for it and reads its output here, until `detach` makes it a background command. */
	feed?: CommandFeed;
	/** The agent asked for the background: what it leaves running goes with it, also while its call still waits. */
	own?: true;
}

/** The output of a command a call waits for, straight from this thread to the call's own: a channel, and the bytes on it not yet read. */
export interface CommandFeed {
	channel: string;
	unread: Int32Array;
}

export interface CommandOutput {
	/** The end of it, readable: no colour codes, and only the last state of a progress line. */
	text: string;
	bytes: number;
	/** How many of the first bytes the log no longer holds. */
	dropped: number;
}

/** `lost`: nobody saw how it ended, as the thread that watched it died or missed its exit (`gone`). */
export type CommandEndCause = "exited" | "stopped" | "timed-out" | "lost";

export interface CommandEnd {
	cause: CommandEndCause;
	exitCode: number | null;
	durationMs: number;
	output: CommandOutput;
	gone?: true;
}

/** A look at a running command: how long ago it last printed, null when it never did. */
export interface CommandPulse {
	quietMs: number | null;
}

export interface CommandEngineLimits {
	/** How much of the output is kept in memory. */
	tailBytes: number;
	/** The log's largest size: past it, its first half goes. */
	logBytes: number;
	/** All finished logs together: past it the oldest go. */
	folderBytes: number;
	/** From the polite end of a stopped command to the forced one. */
	stopGraceMs: number;
	/** How long the output of what an ended command left running is still waited for. */
	drainMs: number;
	/** A flood slows down to half a log per this long, instead of wearing the disk and filling memory. */
	floodPauseMs: number;
}

export const DEFAULT_ENGINE_LIMITS: CommandEngineLimits = { tailBytes: 64 * 1024, logBytes: 8 * 1024 * 1024, folderBytes: 256 * 1024 * 1024, stopGraceMs: 3_000, drainMs: 3_000, floodPauseMs: 50 };

/**
 * Leads the command's process group and leaves a watchdog in it, waiting on dev3's end of a pipe, which closes when dev3
 * dies in any way and when the command ends. Then the whole group goes: politely, then for good. Only what a command
 * left running that a call waited for stays, as it does with pi's own bash: `own` on the pipe says it is a background
 * one. The watchdog also keeps the group's id from being reused while anyone may still signal it.
 * The command's text comes in a variable, never as an argument here: the watchdog keeps these arguments, and a
 * `while pgrep -f name` in the command would find it for ever.
 */
const POSIX_LAUNCHER = `exec 3<&0 </dev/null 2>&1
( { trap '' TERM INT HUP; read -r word <&3 && read -r _ <&3; [ "$word" = own ] || kill -0 $$ || exit; kill -TERM -$$; sleep 2; kill -KILL -$$; } >/dev/null 2>&1 & )
exec 3<&-
set -- "$@" "$DEV3_COMMAND_TEXT"
unset DEV3_COMMAND_TEXT
exec "$@"`;

/** Output is quiet this long after a command a call waited for: what it left running may hold the pipe, and need not end. As pi's own bash. */
const LEFT_QUIET_MS = 100;
/** A call's thread this far behind slows the command down, instead of filling memory. */
const FEED_UNREAD_BYTES = 16 * 1024 * 1024;

const pause = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export const NO_OUTPUT: CommandOutput = { text: "", bytes: 0, dropped: 0 };

/** What a person would see on the terminal: a line redrawn with \\r shows its last state. */
export function readableOutput(bytes: Uint8Array): string {
	let start = 0;
	while (start < 4 && start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++;
	return stripVTControlCharacters(new TextDecoder().decode(bytes.subarray(start)))
		.replace(/\r+\n/g, "\n")
		.replace(/[^\n]*\r(?=[^\n])/g, "")
		.replace(/[\x00-\x08\x0b-\x1f\ufff9-\ufffb]/g, "");
}

/** What its log still holds of a command nobody watched to its end. A log that is gone says nothing. */
export function loggedOutput(path: string): CommandOutput {
	let file: number | undefined;
	try {
		file = openSync(path, "r");
		const { size } = fstatSync(file);
		const tail = Buffer.alloc(Math.min(size, DEFAULT_ENGINE_LIMITS.tailBytes));
		const read = readSync(file, tail, 0, tail.length, size - tail.length);
		return { text: readableOutput(tail.subarray(0, read)), bytes: size, dropped: 0 };
	} catch {
		return NO_OUTPUT;
	} finally {
		if (file !== undefined) closeSync(file);
	}
}

/**
 * The command's output as its log and its tail hold it. Synchronous on purpose: Bun reads a child's pipe without
 * waiting for whoever takes the chunks, so only a busy thread slows a flood down. This thread does nothing else.
 */
class OutputLog {
	/** Twice the tail, so it moves back to the start only once per tail written: a flood makes no garbage. */
	private readonly recent: Buffer;
	private recentEnd = 0;
	private half: Buffer | null = null;
	/** Undefined until there is a reason for a file. */
	private file: number | null | undefined;
	private size = 0;
	private bytes = 0;
	private dropped = 0;
	private droppedAt = 0;

	get total(): number {
		return this.bytes;
	}

	constructor(private readonly path: string, private readonly limits: CommandEngineLimits) {
		this.recent = Buffer.alloc(limits.tailBytes * 2);
	}

	resume(): void {
		try {
			this.file = openSync(this.path, "r+");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			this.open();
		}
		if (typeof this.file === "number") {
			try {
				this.bytes = this.size = fstatSync(this.file).size;
				const tail = Math.min(this.size, this.limits.tailBytes);
				this.recentEnd = readSync(this.file, this.recent, 0, tail, this.size - tail);
			} catch (error) {
				this.close();
				throw error;
			}
		}
		this.append(Buffer.from("\n[dev3] Restarted this command from the beginning.\n"));
	}

	/** Writes the file from here on, with all output so far: until then the tail holds it whole. */
	open(): void {
		if (this.file !== undefined) return;
		mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
		this.file = openSync(this.path, "w+", 0o600);
		this.size = writeSync(this.file, this.recent, 0, this.recentEnd, 0);
	}

	append(chunk: Uint8Array): void {
		if (this.file === undefined && this.recentEnd + chunk.length > this.limits.tailBytes) {
			try {
				this.open();
			} catch {
				this.file = null;
			}
		}
		this.bytes += chunk.length;
		this.keepTail(chunk);
		if (typeof this.file !== "number") return;
		try {
			writeSync(this.file, chunk, 0, chunk.length, this.size);
			this.size += chunk.length;
			if (this.size > this.limits.logBytes) this.dropFirstHalf(this.file);
		} catch {
			// A full disk, say: the command goes on, and its tail stays.
			this.close();
		}
	}

	private keepTail(chunk: Uint8Array): void {
		const { tailBytes } = this.limits;
		const last = chunk.subarray(Math.max(0, chunk.length - tailBytes));
		if (this.recentEnd + last.length > this.recent.length) {
			const kept = Math.min(this.recentEnd, tailBytes);
			this.recent.copyWithin(0, this.recentEnd - kept, this.recentEnd);
			this.recentEnd = kept;
		}
		this.recent.set(last, this.recentEnd);
		this.recentEnd += last.length;
	}

	private dropFirstHalf(file: number): void {
		const kept = (this.half ??= Buffer.alloc(Math.floor(this.limits.logBytes / 2)));
		readSync(file, kept, 0, kept.length, this.size - kept.length);
		this.dropped = this.bytes - kept.length;
		const note = Buffer.from(`[dev3: the first ${this.dropped} bytes of this output were dropped]\n`);
		ftruncateSync(file, 0);
		writeSync(file, note, 0, note.length, 0);
		writeSync(file, kept, 0, kept.length, note.length);
		this.size = note.length + kept.length;
		const early = this.droppedAt + this.limits.floodPauseMs - performance.now();
		if (early > 0) pause(early);
		this.droppedAt = performance.now();
	}

	read(): CommandOutput {
		return { text: readableOutput(this.recent.subarray(Math.max(0, this.recentEnd - this.limits.tailBytes), this.recentEnd)), bytes: this.bytes, dropped: this.dropped };
	}

	close(): void {
		const { file } = this;
		this.file = null;
		this.half = null;
		if (typeof file === "number") closeSync(file);
	}

	/** Nobody will look for it. */
	discard(): void {
		const written = typeof this.file === "number";
		this.close();
		if (written) rmSync(this.path, { force: true });
	}
}

class Feed {
	private readonly channel: BroadcastChannel;

	constructor(private readonly feed: CommandFeed) {
		this.channel = new BroadcastChannel(feed.channel);
	}

	send(chunk: Uint8Array): void {
		const unread = Atomics.add(this.feed.unread, 0, chunk.length) + chunk.length;
		// A view is cloned with the whole buffer behind it.
		this.channel.postMessage(chunk.byteLength === chunk.buffer.byteLength ? chunk : chunk.slice());
		if (unread > FEED_UNREAD_BYTES) pause(50);
	}

	close(): void {
		this.channel.close();
	}
}

interface Running {
	pid: number;
	log: OutputLog;
	path: string;
	/** A call waits for it. */
	feed?: Feed;
	/** The last output, on this thread's clock. */
	wroteAt: number;
	/** Ends the wait for the output of what an ended command left running. */
	drained?: () => void;
	/** Set once someone, or its time limit, ended it before it exited. */
	cause?: "stopped" | "timed-out";
	exited: boolean;
	own: () => void;
	end: () => void;
	kill: () => void;
	/** Its process is gone, and no exit was heard. */
	missed: () => void;
	timers: ReturnType<typeof setTimeout>[];
}

/**
 * The child, a way to end it with all it started, politely (`end`) and for good (`kill`), what makes it a background
 * command (`own`), and what to do once it has exited: only an own one takes what it left running along.
 */
async function launch(spec: CommandSpec, platform: NodeJS.Platform) {
	const { shell, args, commandTransport } = spec.shell;
	// `spawn` adds dev3's own environment: each variable the command must not see is taken out by name.
	const unset = Object.fromEntries(Object.keys(process.env).filter((name) => !(name in spec.env)).map((name) => [name, ENV_UNSET]));
	const env = { ...unset, ...spec.env };
	if (platform !== "win32") {
		const child = spawn(["/bin/sh", "-c", POSIX_LAUNCHER, "dev3-command", shell, ...args], { cwd: spec.cwd, env: { ...env, DEV3_COMMAND_TEXT: spec.command }, detached: true, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
		const signal = (name: NodeJS.Signals) => {
			try {
				process.kill(-child.pid, name);
			} catch {
				// Already gone.
			}
		};
		const guard = child.stdin as unknown as FileSink;
		let owned = false;
		const own = () => {
			// A second line would tell the watchdog that it is over.
			if (owned) return;
			owned = true;
			guard.write("own\n");
			void guard.flush?.();
		};
		return { child, end: () => signal("SIGTERM"), kill: () => signal("SIGKILL"), own, ended: () => void guard.end() };
	}
	// Loaded first: what the command starts before it is in the job escapes it.
	const { createWindowsJobFor } = await import("../native-terminal-registry/windows-job");
	// The Git Bash launcher may inherit MSYSTEM from the worker and skip its PATH setup. Scope MSYS utilities
	// to this command: adding them to dev3 itself would replace Windows find.exe and sort.exe.
	if (/[\\/]bin[\\/]bash\.exe$/i.test(shell)) {
		const root = dirname(dirname(shell));
		const path = spec.env.PATH ?? spec.env.Path ?? "";
		for (const key of Object.keys(env)) if (key.toLowerCase() === "path" && key !== "PATH") env[key] = ENV_UNSET;
		env.PATH = [join(root, "cmd"), join(root, "usr/bin"), path].filter(Boolean).join(";");
	}
	const viaStdin = commandTransport === "stdin";
	const child = spawn([shell, ...args, ...(viaStdin ? [] : [spec.command])], { cwd: spec.cwd, env, stdin: viaStdin ? "pipe" : "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
	if (viaStdin) {
		const input = child.stdin as unknown as FileSink;
		input.write(spec.command);
		void input.end();
	}
	// Closing the job's only handle, as the end of dev3's process does too, ends everything in it.
	const job = await createWindowsJobFor(randomBytes(24).toString("hex"), child.pid).catch(() => null);
	const kill = () => {
		if (!job?.closeForTreeTermination()) void killProcessTree(child.pid);
	};
	let owned = false;
	return { child, end: kill, kill, own: () => void (owned = true), ended: () => void (owned ? job?.closeForTreeTermination() : job?.release()) };
}

const MISSED_EXIT_MS = 2_000;

/** Whether the process has ended, also when nobody has collected its exit yet: such a one still takes signals. */
export function processGone(pid: number, platform: NodeJS.Platform = process.platform): boolean {
	try {
		process.kill(pid, 0);
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ESRCH";
	}
	if (platform === "win32") return false;
	try {
		return spawnSync(["ps", "-o", "stat=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore", timeout: 2_000 }).stdout.toString().trim().startsWith("Z");
	} catch {
		return false;
	}
}

export class CommandEngine {
	private readonly running = new Map<string, Running>();
	private readonly limits: CommandEngineLimits;

	constructor(private readonly onEnd: (id: string, end: CommandEnd) => void, limits: Partial<CommandEngineLimits> = {}, private readonly platform: NodeJS.Platform = process.platform) {
		this.limits = { ...DEFAULT_ENGINE_LIMITS, ...limits };
	}

	/** Resolves once its process exists; throws when it cannot start. */
	async start(spec: CommandSpec): Promise<{ pid: number }> {
		if (!(await stat(spec.cwd).catch(() => null))?.isDirectory()) throw new Error(`Working directory does not exist: ${spec.cwd}`);
		const log = new OutputLog(spec.log, this.limits);
		if (spec.resume) log.resume();
		else if (!spec.feed) log.open();
		const began = performance.now();
		const { child, end, kill, own, ended } = await launch(spec, this.platform).catch((error) => {
			log.close();
			throw error;
		});
		const command: Running = { pid: child.pid, log, path: spec.log, ...(spec.feed ? { feed: new Feed(spec.feed) } : {}), wroteAt: began, exited: false, end, kill, own, missed: () => void over(null), timers: [] };
		if (!spec.feed || spec.own) own();
		this.running.set(spec.id, command);
		const readers = [child.stdout, child.stderr].flatMap((stream) => (stream instanceof ReadableStream ? [stream.getReader()] : []));
		const pumps = readers.map(async (reader) => {
			for (let next = await reader.read(); !next.done; next = await reader.read()) {
				command.wroteAt = performance.now();
				log.append(next.value);
				command.feed?.send(next.value);
			}
		});
		if (spec.timeoutMs) command.timers.push(setTimeout(() => this.endEarly(command, "timed-out"), spec.timeoutMs));
		const over = async (code: number | null) => {
			if (command.exited) return;
			command.exited = true;
			if (spec.endedFlag) Atomics.store(spec.endedFlag, 0, 1);
			const durationMs = Math.round(performance.now() - began);
			for (const timer of command.timers) clearTimeout(timer);
			const { feed } = command;
			// What a background command left behind goes with it, and with that the last holders of its output.
			ended();
			let timer: ReturnType<typeof setTimeout> | undefined;
			const drained = new Promise<void>((resolve) => {
				command.drained = resolve;
				if (!feed) timer = setTimeout(resolve, this.limits.drainMs);
				else timer = setInterval(() => performance.now() - Math.max(command.wroteAt, began + durationMs) >= LEFT_QUIET_MS && resolve(), LEFT_QUIET_MS / 4);
			});
			await Promise.race([Promise.allSettled(pumps), drained]);
			clearTimeout(timer);
			for (const reader of readers) void reader.cancel().catch(() => {});
			// The call that waited has read the output already.
			const output = feed ? { ...NO_OUTPUT, bytes: log.total } : log.read();
			if (feed) {
				log.discard();
				feed.close();
			} else log.close();
			this.running.delete(spec.id);
			const signal = child.signalCode ? (constants.signals[child.signalCode as NodeJS.Signals] ?? 0) : null;
			const gone = code === null && !command.cause;
			this.onEnd(spec.id, { cause: gone ? "lost" : (command.cause ?? "exited"), exitCode: command.cause || gone ? null : signal === null ? code : 128 + signal, durationMs, output, ...(gone ? { gone } : {}) });
			if (!feed) await this.prune(dirname(spec.log));
		};
		void child.exited.then(over);
		return { pid: child.pid };
	}

	private endEarly(command: Running, cause: "stopped" | "timed-out"): void {
		if (command.exited || command.cause) return;
		command.cause = cause;
		// The agent's turn stands still for it.
		if (command.feed) return command.kill();
		command.end();
		command.timers.push(setTimeout(() => !command.exited && command.kill(), this.limits.stopGraceMs));
	}

	/** Asks it to end. One that has exited already keeps its own end. */
	stop(id: string): void {
		const command = this.running.get(id);
		if (command) this.endEarly(command, "stopped");
	}

	/** Nobody waits for it any more: from here on it is a background command, the same process. Null when it is over already, and its end comes. */
	detach(id: string): CommandOutput | null {
		const command = this.running.get(id);
		if (!command?.feed) return null;
		if (command.exited || command.cause) {
			// Only what it left running still writes.
			command.drained?.();
			return null;
		}
		try {
			command.log.open();
		} catch {
			// A full disk, say: it goes on, and its tail stays.
		}
		command.feed.close();
		command.feed = undefined;
		command.own();
		return command.log.read();
	}

	read(id: string): (CommandOutput & CommandPulse) | null {
		const command = this.running.get(id);
		return command ? { ...command.log.read(), ...this.pulse(command) } : null;
	}

	private pulse({ log, wroteAt }: Running): CommandPulse {
		return { quietMs: log.total ? Math.round(performance.now() - wroteAt) : null };
	}

	/** Null once it is over, also when its process is gone and its exit was missed: then its end comes now. */
	async check(id: string): Promise<CommandPulse | null> {
		const command = this.running.get(id);
		if (!command) return null;
		if (!command.exited && processGone(command.pid, this.platform)) {
			// An exit this fresh is still on its way.
			await new Promise((resolve) => setTimeout(resolve, MISSED_EXIT_MS));
			command.missed();
			return null;
		}
		return this.pulse(command);
	}

	/** Finished logs past the folder's size, the oldest first. */
	private async prune(folder: string): Promise<void> {
		const live = new Set([...this.running.values()].map(({ path }) => path));
		const names = await readdir(folder).catch(() => [] as string[]);
		const logs = await Promise.all(names.filter((name) => name.endsWith(".log")).map(async (name) => {
			const path = join(folder, name);
			const facts = await stat(path).catch(() => null);
			return facts && !live.has(path) ? [{ path, size: facts.size, at: facts.mtimeMs }] : [];
		}));
		let total = 0;
		for (const { path, size } of logs.flat().sort((a, b) => b.at - a.at)) {
			total += size;
			if (total > this.limits.folderBytes) await rm(path, { force: true }).catch(() => {});
		}
	}
}

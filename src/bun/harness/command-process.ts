/**
 * Runs a chat's background commands: starts each one, reads its output into a bounded tail and a bounded log, and stops
 * it with everything it started. Lives in a thread of its own (`workers/background-commands-worker.ts`), so a command's
 * output never reaches dev3's main thread. decisions/2026/12/24/background-bash-commands.md
 */
import { randomBytes } from "node:crypto";
import { closeSync, ftruncateSync, mkdirSync, openSync, readSync, writeSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { constants } from "node:os";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { FileSink } from "bun";
import { ENV_UNSET } from "../../shared/agent-accounts";
import { killProcessTree } from "../process-reaper";
import { spawn } from "../spawn";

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
	timeoutMs?: number;
}

export interface CommandOutput {
	/** The end of it, readable: no colour codes, and only the last state of a progress line. */
	text: string;
	bytes: number;
	/** How many of the first bytes the log no longer holds. */
	dropped: number;
}

/** `lost`: the thread that watched it died, so nobody saw how it ended. */
export type CommandEndCause = "exited" | "stopped" | "timed-out" | "lost";

export interface CommandEnd {
	cause: CommandEndCause;
	exitCode: number | null;
	durationMs: number;
	output: CommandOutput;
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
 * Leads the command's process group and leaves a watchdog in it, waiting on dev3's end of a pipe. When dev3 dies in any
 * way, or closes the pipe because the command ended, the whole group goes: politely, then for good. The watchdog also
 * keeps the group's id from being reused while anyone may still signal it.
 */
const POSIX_LAUNCHER = `exec 3<&0 </dev/null 2>&1
( { trap '' TERM INT HUP; read -r _ <&3; kill -TERM -$$; sleep 2; kill -KILL -$$; } >/dev/null 2>&1 & )
exec 3<&-
exec "$@"`;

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

/**
 * The command's output as its log and its tail hold it. Synchronous on purpose: Bun reads a child's pipe without
 * waiting for whoever takes the chunks, so only a busy thread slows a flood down. This thread does nothing else.
 */
class OutputLog {
	/** Twice the tail, so it moves back to the start only once per tail written: a flood makes no garbage. */
	private readonly recent: Buffer;
	private recentEnd = 0;
	private half: Buffer | null = null;
	private file: number | null;
	private size = 0;
	private bytes = 0;
	private dropped = 0;
	private droppedAt = 0;

	constructor(path: string, private readonly limits: CommandEngineLimits) {
		this.recent = Buffer.alloc(limits.tailBytes * 2);
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		this.file = openSync(path, "w+", 0o600);
	}

	append(chunk: Uint8Array): void {
		this.bytes += chunk.length;
		this.keepTail(chunk);
		if (this.file === null) return;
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
		if (early > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, early);
		this.droppedAt = performance.now();
	}

	read(): CommandOutput {
		return { text: readableOutput(this.recent.subarray(Math.max(0, this.recentEnd - this.limits.tailBytes), this.recentEnd)), bytes: this.bytes, dropped: this.dropped };
	}

	close(): void {
		const { file } = this;
		this.file = null;
		this.half = null;
		if (file !== null) closeSync(file);
	}
}

interface Running {
	pid: number;
	log: OutputLog;
	path: string;
	/** Set once someone, or its time limit, ended it before it exited. */
	cause?: "stopped" | "timed-out";
	exited: boolean;
	end: () => void;
	kill: () => void;
	timers: ReturnType<typeof setTimeout>[];
}

/** The child, a way to end it with all it started, politely (`end`) and for good (`kill`), and what to do once it has exited. */
async function launch(spec: CommandSpec, platform: NodeJS.Platform) {
	const { shell, args, commandTransport } = spec.shell;
	// `spawn` adds dev3's own environment: each variable the command must not see is taken out by name.
	const unset = Object.fromEntries(Object.keys(process.env).filter((name) => !(name in spec.env)).map((name) => [name, ENV_UNSET]));
	const env = { ...unset, ...spec.env };
	if (platform !== "win32") {
		const child = spawn(["/bin/sh", "-c", POSIX_LAUNCHER, "dev3-command", shell, ...args, spec.command], { cwd: spec.cwd, env, detached: true, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
		const signal = (name: NodeJS.Signals) => {
			try {
				process.kill(-child.pid, name);
			} catch {
				// Already gone.
			}
		};
		const guard = child.stdin as unknown as FileSink;
		return { child, end: () => signal("SIGTERM"), kill: () => signal("SIGKILL"), ended: () => void guard.end() };
	}
	// Loaded first: what the command starts before it is in the job escapes it.
	const { createWindowsJobFor } = await import("../native-terminal-registry/windows-job");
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
	return { child, end: kill, kill, ended: () => void job?.closeForTreeTermination() };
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
		const began = performance.now();
		const { child, end, kill, ended } = await launch(spec, this.platform).catch((error) => {
			log.close();
			throw error;
		});
		const command: Running = { pid: child.pid, log, path: spec.log, exited: false, end, kill, timers: [] };
		this.running.set(spec.id, command);
		const readers = [child.stdout, child.stderr].flatMap((stream) => (stream instanceof ReadableStream ? [stream.getReader()] : []));
		const pumps = readers.map(async (reader) => {
			for (let next = await reader.read(); !next.done; next = await reader.read()) log.append(next.value);
		});
		if (spec.timeoutMs) command.timers.push(setTimeout(() => this.endEarly(command, "timed-out"), spec.timeoutMs));
		void child.exited.then(async (code) => {
			command.exited = true;
			const durationMs = Math.round(performance.now() - began);
			for (const timer of command.timers) clearTimeout(timer);
			// What it left behind goes with it, and with that the last holders of its output.
			ended();
			let timer: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([Promise.allSettled(pumps), new Promise((resolve) => (timer = setTimeout(resolve, this.limits.drainMs)))]);
			clearTimeout(timer);
			for (const reader of readers) void reader.cancel().catch(() => {});
			const output = log.read();
			log.close();
			this.running.delete(spec.id);
			const signal = child.signalCode ? (constants.signals[child.signalCode as NodeJS.Signals] ?? 0) : null;
			this.onEnd(spec.id, { cause: command.cause ?? "exited", exitCode: command.cause ? null : signal === null ? code : 128 + signal, durationMs, output });
			await this.prune(dirname(spec.log));
		});
		return { pid: child.pid };
	}

	private endEarly(command: Running, cause: "stopped" | "timed-out"): void {
		if (command.exited || command.cause) return;
		command.cause = cause;
		command.end();
		command.timers.push(setTimeout(() => !command.exited && command.kill(), this.limits.stopGraceMs));
	}

	/** Asks it to end. One that has exited already keeps its own end. */
	stop(id: string): void {
		const command = this.running.get(id);
		if (command) this.endEarly(command, "stopped");
	}

	read(id: string): CommandOutput | null {
		return this.running.get(id)?.log.read() ?? null;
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

import {
	closeSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, unlinkSync, writeFileSync, writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createLogger, getLogPath } from "./logger";
import { spawnSync } from "./spawn";
import {
	buildCrashSummary, CLOCK_SLACK_MS, containsBunPanic, extractStderrTail, hostLogBase, parseHostFileName, parseHostHeaderBun, parseIps,
	pickIpsForPid, processBelongsToRun, selectHostFilesToPrune, STDERR_TAIL_CHARS, type BunRuntimeInfo, type HostFileName, type ParsedIps,
} from "./host-crash-report";

const log = createLogger("host-crash");

const IPS_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const IPS_MAX_FILES = 30;
const IPS_MAX_BYTES = 5 * 1024 * 1024;
// ReportCrash writes the .ips about 30 s after the crash.
const REPORT_DELAY_MS = 2 * 60 * 1000;
const RECENT_RUN_MS = 10 * 60 * 1000;

function crashDir(): string {
	return join(getLogPath(), "crash");
}

function processStartMs(pid: number): number | null {
	try {
		const result = spawnSync(["ps", "-p", String(pid), "-o", "lstart="], { stdout: "pipe", stderr: "ignore", env: { LC_ALL: "C" } });
		const ms = Date.parse(result.stdout.toString().trim().replace(/\s+/g, " "));
		return result.exitCode === 0 && Number.isFinite(ms) ? ms : null;
	} catch {
		return null;
	}
}

/** A pid reused by an unrelated process after a reboot is not the run; an unreadable start time counts as alive. */
function isHostRunAlive(pid: number, createdAtMs: number): boolean {
	try {
		process.kill(pid, 0);
	} catch {
		// EPERM means another user's process reused the pid; every dev3 host runs as this user.
		return false;
	}
	return processBelongsToRun(processStartMs(pid), createdAtMs);
}

function isStderrDevNull(): boolean {
	try {
		const err = fstatSync(2);
		const devNull = statSync("/dev/null");
		return err.dev === devNull.dev && err.ino === devNull.ino;
	} catch {
		return false;
	}
}

export type Dup2 = (oldFd: number, newFd: number) => number;

async function loadDup2(platform: NodeJS.Platform): Promise<Dup2> {
	const { dlopen, FFIType } = await import("bun:ffi");
	const lib = dlopen(platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
		dup2: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
	});
	return lib.symbols.dup2 as Dup2;
}

function pruneHostCrashFiles(dir: string): void {
	for (const name of selectHostFilesToPrune(readdirSync(dir), isHostRunAlive)) {
		try {
			unlinkSync(join(dir, name));
		} catch {
			// Best effort: a file another process holds is left for the next prune.
		}
	}
}

export interface RedirectOptions {
	appBuild?: string;
	platform?: NodeJS.Platform;
	stderrIsDevNull?: boolean;
	dir?: string;
	now?: Date;
	pid?: number;
	dup2?: Dup2;
}

/**
 * The packaged app has stdio on /dev/null, so Bun's panic line is lost. Point fd 2 at a per-launch file,
 * only when it is /dev/null: a terminal or pipe is left alone. Returns the file path, or null when skipped or failed.
 */
export async function redirectHostStderr(options: RedirectOptions = {}): Promise<string | null> {
	const platform = options.platform ?? process.platform;
	if (platform !== "darwin" && platform !== "linux") return null;
	if (!(options.stderrIsDevNull ?? isStderrDevNull())) return null;
	try {
		const dir = options.dir ?? crashDir();
		const pid = options.pid ?? process.pid;
		const now = options.now ?? new Date();
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const path = join(dir, `${hostLogBase(now, pid)}.stderr.log`);
		const fd = openSync(path, "a", 0o600);
		try {
			try {
				const dup2 = options.dup2 ?? (await loadDup2(platform));
				if (dup2(fd, 2) !== 2) throw new Error("dup2 did not return fd 2");
			} catch (err) {
				rmSync(path, { force: true });
				throw err;
			}
			const bun = (globalThis as { Bun?: { version?: string; revision?: string } }).Bun;
			writeSync(fd, `${now.toISOString()} pid=${pid} app=${options.appBuild ?? "unknown"} bun=${bun?.version ?? "?"} revision=${bun?.revision ?? "?"}\n`);
		} finally {
			closeSync(fd);
		}
		pruneHostCrashFiles(dir);
		return path;
	} catch (err) {
		log.warn("Could not redirect host stderr to a file", { error: String(err) });
		return null;
	}
}

function readFileHead(path: string, maxBytes: number): string {
	const fd = openSync(path, "r");
	try {
		const buffer = Buffer.alloc(maxBytes);
		return buffer.toString("utf8", 0, readSync(fd, buffer, 0, maxBytes, 0));
	} finally {
		closeSync(fd);
	}
}

function readFileTail(path: string, maxBytes: number): string {
	const fd = openSync(path, "r");
	try {
		const size = fstatSync(fd).size;
		const length = Math.min(size, maxBytes);
		const buffer = Buffer.alloc(length);
		readSync(fd, buffer, 0, length, size - length);
		return buffer.toString("utf8");
	} finally {
		closeSync(fd);
	}
}

interface IpsCandidate {
	mtimeMs: number;
	ips: ParsedIps;
}

function scanCrashReports(dir: string, nowMs: number): IpsCandidate[] {
	let names: string[];
	try {
		names = readdirSync(dir).filter((n) => n.startsWith("bun-") && n.endsWith(".ips"));
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn("Could not read DiagnosticReports", { error: String(err) });
		return [];
	}
	const found: Array<{ path: string; mtimeMs: number }> = [];
	for (const name of names) {
		try {
			const path = join(dir, name);
			const st = statSync(path);
			if (st.isFile() && nowMs - st.mtimeMs <= IPS_MAX_AGE_MS && st.size <= IPS_MAX_BYTES) found.push({ path, mtimeMs: st.mtimeMs });
		} catch {
			// Vanished between listing and stat.
		}
	}
	found.sort((a, b) => b.mtimeMs - a.mtimeMs);
	const out: IpsCandidate[] = [];
	for (const { path, mtimeMs } of found.slice(0, IPS_MAX_FILES)) {
		try {
			const ips = parseIps(readFileSync(path, "utf8"));
			if (ips) out.push({ mtimeMs, ips });
		} catch {
			// Unreadable report: skip it.
		}
	}
	return out;
}

export interface ReportOptions {
	dir?: string;
	reportsDir?: string;
	platform?: NodeJS.Platform;
	pid?: number;
	nowMs?: number;
	isAlive?: (pid: number, createdAtMs: number) => boolean;
	bun?: BunRuntimeInfo;
}

/** Log the crash of each earlier host run that left a stderr file but no sidecar yet; returns how many were reported. */
export function reportPreviousHostCrashes(options: ReportOptions = {}): number {
	const dir = options.dir ?? crashDir();
	const platform = options.platform ?? process.platform;
	const currentPid = options.pid ?? process.pid;
	const isAlive = options.isAlive ?? isHostRunAlive;
	const nowMs = options.nowMs ?? Date.now();
	const bunGlobal = (globalThis as { Bun?: { version?: string; revision?: string } }).Bun;
	const bun: BunRuntimeInfo = options.bun ?? {
		version: bunGlobal?.version ?? "", revision: bunGlobal?.revision ?? "", platform, arch: process.arch,
	};
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return 0;
	}
	const existing = new Set(names);
	let reports: IpsCandidate[] | null = null;
	let reported = 0;
	for (const name of names) {
		const parsed = parseHostFileName(name);
		if (!parsed || parsed.kind !== "stderr" || parsed.pid === currentPid || existing.has(`${parsed.base}.crash.json`)) continue;
		if (isAlive(parsed.pid, parsed.createdAtMs)) continue;
		try {
			if (platform === "darwin") {
				reports ??= scanCrashReports(options.reportsDir ?? join(homedir(), "Library", "Logs", "DiagnosticReports"), nowMs);
			}
			if (reportRun({ dir, name, parsed, platform, nowMs, bun, reports: reports ?? [] })) reported += 1;
		} catch (err) {
			log.warn("Could not inspect a previous host run", { error: String(err) });
		}
	}
	return reported;
}

interface RunToReport {
	dir: string;
	name: string;
	parsed: HostFileName;
	platform: NodeJS.Platform;
	nowMs: number;
	bun: BunRuntimeInfo;
	reports: IpsCandidate[];
}

/** Inspects one finished run and writes its sidecar; returns true when a crash was logged. */
function reportRun({ dir, name, parsed, platform, nowMs, bun, reports }: RunToReport): boolean {
	const since = parsed.createdAtMs - CLOCK_SLACK_MS;
	const ips = pickIpsForPid(reports.filter((r) => r.mtimeMs >= since).map((r) => r.ips), parsed.pid);
	const tail = extractStderrTail(readFileTail(join(dir, name), STDERR_TAIL_CHARS * 2));
	// The link must come from the Bun that crashed, not the one running now.
	const crashedBun = { ...bun, ...parseHostHeaderBun(readFileHead(join(dir, name), 512)) };
	const sidecar = join(dir, `${parsed.base}.crash.json`);
	if (ips === null && !containsBunPanic(tail)) {
		// macOS writes the .ips well after the crash: a recent run is left for the next launch instead of closed as clean.
		if (platform === "darwin" && nowMs - statSync(join(dir, name)).mtimeMs < RECENT_RUN_MS) return false;
		writeFileSync(sidecar, JSON.stringify({ crash: null }), { mode: 0o600 });
		return false;
	}
	const summary = buildCrashSummary(parsed.pid, ips, tail, crashedBun);
	log.error("Previous dev3 run crashed", { ...summary });
	writeFileSync(sidecar, JSON.stringify(summary), { mode: 0o600 });
	return true;
}

/** Deferred so it never delays startup. */
export function scheduleReportPreviousHostCrashes(): void {
	setTimeout(() => {
		try {
			reportPreviousHostCrashes();
		} catch (err) {
			log.warn("Previous host crash report failed", { error: String(err) });
		}
	}, REPORT_DELAY_MS).unref();
}

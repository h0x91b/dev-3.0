/** Pure helpers for the host crash capture: bun.report links, .ips parsing, log-file bookkeeping. */

export const HOST_STDERR_KEEP = 10;
export const STDERR_TAIL_LINES = 40;
export const STDERR_TAIL_BYTES = 8 * 1024;
export const TOP_FRAME_COUNT = 12;

const VLQ_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Source-map style base64 VLQ with a sign bit. Plain arithmetic keeps values up to 2^31 safe. */
export function vlq(n: number): string {
	let v = n < 0 ? -n * 2 + 1 : n * 2;
	let out = "";
	do {
		let digit = v % 32;
		v = Math.floor(v / 32);
		if (v > 0) digit += 32;
		out += VLQ_ALPHABET[digit];
	} while (v > 0);
	return out;
}

export function bunReportPlatformChar(platform: string, arch: string): string | null {
	if (platform === "darwin") return arch === "arm64" ? "M" : arch === "x64" ? "m" : null;
	if (platform === "linux") return arch === "arm64" ? "L" : arch === "x64" ? "l" : null;
	return null;
}

const REASON_BY_SIGNAL: Record<string, string> = { SIGSEGV: "2", SIGILL: "3", SIGBUS: "4", SIGFPE: "5" };

export interface IpsFrame {
	imageOffset: number;
	imageIndex: number;
	symbol?: string;
}

export interface BunReportInput {
	version: string;
	revision: string;
	platform: string;
	arch: string;
	signal: string | null;
	frames: IpsFrame[];
}

/**
 * Port of Bun's own crash-trace encoder (crash_handler.zig, Bun 1.3.14); the decoder is bun.report's
 * lib/parser.ts. Built locally, never fetched.
 */
export function buildBunReportTrace(input: BunReportInput): string | null {
	const platformChar = bunReportPlatformChar(input.platform, input.arch);
	if (!platformChar) return null;
	let out = `${input.version}/${platformChar}_1${input.revision.slice(0, 7)}${vlq(0)}${vlq(0)}`;
	for (const frame of input.frames) out += frame.imageIndex === 0 ? vlq(frame.imageOffset - 1) : "_";
	out += vlq(0);
	const reason = input.signal ? REASON_BY_SIGNAL[input.signal] : undefined;
	out += reason ? `${reason}${vlq(0)}${vlq(0)}` : "1";
	return out;
}

export const BUN_REPORT_ORIGIN = "https://bun.report/";

export interface IpsImage {
	name: string;
	uuid: string | null;
}

export interface IpsThread {
	name: string | null;
	frames: IpsFrame[];
}

export interface ParsedIps {
	pid: number;
	procName: string | null;
	procLaunch: string | null;
	captureTime: string | null;
	exceptionType: string | null;
	signal: string | null;
	faultingThread: number | null;
	threads: IpsThread[];
	images: IpsImage[];
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

function parseFrame(raw: unknown): IpsFrame | null {
	const f = raw as { imageOffset?: unknown; imageIndex?: unknown; symbol?: unknown } | null;
	if (!f || typeof f.imageOffset !== "number" || typeof f.imageIndex !== "number") return null;
	return { imageOffset: f.imageOffset, imageIndex: f.imageIndex, ...(typeof f.symbol === "string" ? { symbol: f.symbol } : {}) };
}

/** An .ips file is a JSON header line followed by one JSON body. */
export function parseIps(text: string): ParsedIps | null {
	const newline = text.indexOf("\n");
	if (newline < 0) return null;
	let body: Record<string, any>;
	try {
		body = JSON.parse(text.slice(newline + 1));
	} catch {
		return null;
	}
	if (!body || typeof body.pid !== "number") return null;
	const threads: IpsThread[] = Array.isArray(body.threads)
		? body.threads.map((t: any) => ({
			name: str(t?.name),
			frames: Array.isArray(t?.frames) ? t.frames.map(parseFrame).filter((f: IpsFrame | null): f is IpsFrame => f !== null) : [],
		}))
		: [];
	const images: IpsImage[] = Array.isArray(body.usedImages)
		? body.usedImages.map((i: any) => ({ name: str(i?.name) ?? "?", uuid: str(i?.uuid) }))
		: [];
	return {
		pid: body.pid,
		procName: str(body.procName),
		procLaunch: str(body.procLaunch),
		captureTime: str(body.captureTime),
		exceptionType: str(body.exception?.type),
		signal: str(body.exception?.signal),
		faultingThread: typeof body.faultingThread === "number" ? body.faultingThread : null,
		threads,
		images,
	};
}

export function pickIpsForPid(candidates: ParsedIps[], pid: number): ParsedIps | null {
	let best: ParsedIps | null = null;
	for (const c of candidates) {
		if (c.pid !== pid) continue;
		if (!best || (c.captureTime ?? "") >= (best.captureTime ?? "")) best = c;
	}
	return best;
}

export function faultingThreadOf(ips: ParsedIps): IpsThread | null {
	return ips.faultingThread === null ? null : (ips.threads[ips.faultingThread] ?? null);
}

export function frameLabel(ips: ParsedIps, frame: IpsFrame): string {
	return `${ips.images[frame.imageIndex]?.name ?? "?"}+0x${frame.imageOffset.toString(16)}`;
}

export function extractStderrTail(text: string, maxLines = STDERR_TAIL_LINES, maxBytes = STDERR_TAIL_BYTES): string {
	const lines = text.split("\n");
	while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
	const tail = lines.slice(-maxLines).join("\n");
	return tail.length > maxBytes ? tail.slice(-maxBytes) : tail;
}

export function containsBunPanic(text: string): boolean {
	return /panic\(|oh no:|bun\.report/.test(text);
}

export interface CrashSummary {
	pid: number;
	procLaunch: string | null;
	captureTime: string | null;
	exceptionType: string | null;
	signal: string | null;
	faultingThread: number | null;
	faultingThreadName: string | null;
	frames: string[];
	bunReportUrl: string | null;
	binaryUuid: string | null;
	stderrTail: string;
}

export interface BunRuntimeInfo {
	version: string;
	revision: string;
	platform: string;
	arch: string;
}

/** `ips` is null when only the stderr tail showed a panic. */
export function buildCrashSummary(pid: number, ips: ParsedIps | null, stderrTail: string, bun: BunRuntimeInfo): CrashSummary {
	const thread = ips ? faultingThreadOf(ips) : null;
	// A version change between the crash and this restart can make the link point at the wrong Bun.
	const trace = ips && thread ? buildBunReportTrace({ ...bun, signal: ips.signal, frames: thread.frames }) : null;
	return {
		pid,
		procLaunch: ips?.procLaunch ?? null,
		captureTime: ips?.captureTime ?? null,
		exceptionType: ips?.exceptionType ?? null,
		signal: ips?.signal ?? null,
		faultingThread: ips?.faultingThread ?? null,
		faultingThreadName: thread?.name ?? null,
		frames: ips && thread ? thread.frames.slice(0, TOP_FRAME_COUNT).map((f) => frameLabel(ips, f)) : [],
		bunReportUrl: trace ? BUN_REPORT_ORIGIN + trace : null,
		binaryUuid: ips?.images[0]?.uuid ?? null,
		stderrTail,
	};
}

// ── Host stderr log files ──

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

export function hostLogBase(now: Date, pid: number): string {
	const d = now;
	const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
	return `host-${stamp}-${pid}`;
}

const HOST_FILE_RE = /^(host-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d+))\.(stderr\.log|crash\.json)$/;

export interface HostFileName {
	base: string;
	pid: number;
	createdAtMs: number;
	kind: "stderr" | "sidecar";
}

export function parseHostFileName(name: string): HostFileName | null {
	const m = HOST_FILE_RE.exec(name);
	if (!m) return null;
	const [, base, y, mo, d, h, mi, s, pid, ext] = m;
	return {
		base,
		pid: Number(pid),
		createdAtMs: Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)),
		kind: ext === "stderr.log" ? "stderr" : "sidecar",
	};
}

/** Files to delete: everything of a run older than the newest `keep` runs, unless that run's process is alive. */
export function selectHostFilesToPrune(names: string[], isAlive: (pid: number) => boolean, keep = HOST_STDERR_KEEP): string[] {
	const runs = new Map<string, { pid: number; files: string[] }>();
	for (const name of names) {
		const parsed = parseHostFileName(name);
		if (!parsed) continue;
		const run = runs.get(parsed.base) ?? { pid: parsed.pid, files: [] };
		run.files.push(name);
		runs.set(parsed.base, run);
	}
	const bases = [...runs.keys()].sort().reverse();
	return bases.slice(keep).flatMap((base) => {
		const run = runs.get(base)!;
		return isAlive(run.pid) ? [] : run.files;
	});
}

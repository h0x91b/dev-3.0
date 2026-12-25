import { closeSync, fstatSync, openSync, readSync } from "node:fs";

const CHUNK = 256 * 1024;
/** A turn that wrote more than this since it began is not searched further. */
const MAX_TAIL = 32 * 1024 * 1024;

type Line = { type?: unknown; payload?: Record<string, unknown> };

function parsed(line: string): Line | null {
	try {
		return JSON.parse(line) as Line;
	} catch {
		return null;
	}
}

function read(fd: number, from: number, length: number): Buffer {
	const buffer = Buffer.alloc(length);
	return buffer.subarray(0, readSync(fd, buffer, 0, length, from));
}

function firstLine(fd: number, size: number): Line | null {
	let head = Buffer.alloc(0);
	while (head.length < Math.min(size, MAX_TAIL)) {
		const chunk = read(fd, head.length, CHUNK);
		if (chunk.length === 0) break;
		head = Buffer.concat([head, chunk]);
		const end = head.indexOf(0x0a);
		if (end >= 0) return parsed(head.subarray(0, end).toString("utf8"));
	}
	return null;
}

function lastTurnContext(fd: number, size: number): Record<string, unknown> | null {
	let tail = Buffer.alloc(0);
	for (let from = size; from > 0 && tail.length < MAX_TAIL; ) {
		const length = Math.min(CHUNK, from);
		from -= length;
		tail = Buffer.concat([read(fd, from, length), tail]);
		// The first line of the piece may be cut; it is whole once the piece before it is read.
		const whole = from === 0 ? 0 : tail.indexOf(0x0a) + 1;
		if (from > 0 && whole === 0) continue;
		const lines = tail.subarray(whole).toString("utf8").split("\n");
		for (let index = lines.length - 1; index >= 0; index--) {
			if (!lines[index].includes('"turn_context"')) continue;
			const line = parsed(lines[index]);
			if (line?.type === "turn_context" && line.payload) return line.payload;
		}
		tail = tail.subarray(0, whole);
	}
	return null;
}

/**
 * Whether this session's approvals go to the user in Codex's own terminal. `codex exec` has nobody to ask and would hang,
 * and an automatic reviewer runs only after the hooks. False when the rollout does not say: then nothing waits.
 */
export function codexAsksTheUser(rolloutPath: string): boolean {
	let fd: number;
	try {
		fd = openSync(rolloutPath, "r");
	} catch {
		return false;
	}
	try {
		const { size } = fstatSync(fd);
		const meta = firstLine(fd, size);
		return meta?.type === "session_meta" && meta.payload?.originator === "codex-tui" && lastTurnContext(fd, size)?.approvals_reviewer === "user";
	} catch {
		return false;
	} finally {
		closeSync(fd);
	}
}

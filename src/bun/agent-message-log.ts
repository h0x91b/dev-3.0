/**
 * Append-only, per-project log of every message delivered into a task's agent.
 *
 * Layout: `<project data dir>/messages/YYYY-MM-DD.jsonl` — a NEW
 * directory beside the existing `tasks.json`, which is the only shape the on-disk
 * invariants in AGENTS.md allow. Nothing existing is renamed, nothing is migrated,
 * and an older app version simply never opens this directory.
 *
 * Why one file per day rather than the single `messages.jsonl` the request named:
 * retention has to be real, and the only way to trim a single append-only file is
 * to rewrite it — which stops being append-only and loses rows when two app
 * instances (the installed app plus a dev build) do it at the same moment.
 * Deleting a whole expired day-file needs no rewrite and no rename.
 *
 * Concurrency: one row is one `appendFileSync` on a file opened `O_APPEND`, so the
 * kernel serialises the seek-and-write and two processes can never overwrite each
 * other's bytes. Rows are capped at `AGENT_MESSAGE_LOG_MAX_ROW_BYTES` so a single
 * `write()` always carries the whole line — a buffer big enough to be split could
 * tear one row across another. A reader that meets a torn line skips it.
 *
 * Privacy: bodies land unencrypted, exactly as the agents wrote them, including
 * paths and anything pasted by mistake. The file is `0600`, same as the terminal
 * stream taps, and nothing is filtered — a redacted traffic log would not answer
 * the question it exists for.
 */

import { liveProjectDataDir } from "./project-storage-live";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import type { Project } from "../shared/types";
import {
	type AgentFirstContactMap,
	type AgentMessageLogInput,
	type AgentMessageLogPage,
	type AgentMessageLogReceipt,
	type AgentMessageLogRow,
	foldFirstContact,
	parseAgentMessageLogReceipt,
	parseAgentMessageLogRow,
	serializeAgentMessageLogReceipt,
	serializeAgentMessageLogRow,
} from "../shared/agent-message-log";
import { retentionCutoff } from "../shared/log-retention";
import { parseDay } from "./log-day-files";
import { createLogger } from "./logger";
import { configuredLogRetentionDays, pruneRetentionDays } from "./log-retention-setting";
import { getPushMessage } from "./rpc-handlers/shared-pure";
import { noteLocalMessageLogAppend } from "./agent-message-log-watch";

const log = createLogger("agent-message-log");

/** Local-day stamp, matching the diagnostic log's convention. */
function dayStamp(at: Date): string {
	return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
}

/** The per-project directory holding the day-files. */
export function messageLogDir(project: Project): string {
	return `${liveProjectDataDir(project)}/messages`;
}

function dayFile(project: Project, at: Date): string {
	return `${messageLogDir(project)}/${dayStamp(at)}.jsonl`;
}

const FIRST_CONTACTS_FILE = "message-first-contacts.json";

function firstContactsPath(project: Project): string {
	return `${liveProjectDataDir(project)}/${FIRST_CONTACTS_FILE}`;
}

function parseFirstContacts(raw: string): AgentFirstContactMap | null {
	try {
		const parsed = JSON.parse(raw) as { v?: unknown; contacts?: unknown };
		if (!parsed || typeof parsed !== "object" || parsed.v !== 1 || !parsed.contacts || typeof parsed.contacts !== "object") {
			return null;
		}
		const contacts: AgentFirstContactMap = {};
		for (const [toId, senders] of Object.entries(parsed.contacts as Record<string, unknown>)) {
			if (!senders || typeof senders !== "object") continue;
			const clean: Record<string, number> = {};
			for (const [fromId, at] of Object.entries(senders as Record<string, unknown>)) {
				if (typeof at === "number" && Number.isFinite(at)) clean[fromId] = at;
			}
			if (Object.keys(clean).length > 0) contacts[toId] = clean;
		}
		return contacts;
	} catch {
		return null;
	}
}

function writeFirstContacts(project: Project, contacts: AgentFirstContactMap): void {
	const file = firstContactsPath(project);
	const tmp = `${file}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
	try {
		mkdirSync(liveProjectDataDir(project), { recursive: true });
		writeFileSync(tmp, JSON.stringify({ v: 1, contacts }), { mode: 0o600 });
		renameSync(tmp, file);
	} catch (err) {
		try { unlinkSync(tmp); } catch { /* best-effort cleanup */ }
		log.warn("Failed to persist first-contact index", { projectId: project.id, error: String(err) });
	}
}

function backfillFirstContacts(dir: string, days: string[]): AgentFirstContactMap {
	const contacts: AgentFirstContactMap = {};
	for (const name of days) {
		let content: string;
		try {
			content = readFileSync(`${dir}/${name}`, "utf8");
		} catch {
			continue;
		}
		for (const line of content.split("\n")) {
			const row = parseAgentMessageLogRow(line);
			if (row) foldFirstContact(contacts, row);
		}
	}
	return contacts;
}

function loadOrBackfillFirstContacts(project: Project, dir: string, days: string[]): { contacts: AgentFirstContactMap; backfilled: boolean } {
	try {
		const parsed = parseFirstContacts(readFileSync(firstContactsPath(project), "utf8"));
		if (parsed) return { contacts: parsed, backfilled: false };
	} catch {
		// Absent or unreadable — backfill from existing day files.
	}
	const contacts = backfillFirstContacts(dir, days);
	return { contacts, backfilled: true };
}

function recordFirstContact(project: Project, input: AgentMessageLogInput): void {
	if (!input.fromTaskId || input.fromTaskId === input.toTaskId) return;
	if (input.fromProjectId && input.fromProjectId !== input.toProjectId) return;
	const dir = messageLogDir(project);
	let days: string[] = [];
	try {
		days = readdirSync(dir).filter((name) => parseDay(name) !== null).sort();
	} catch {
		// Directory just created by appendLogLine.
	}
	const { contacts, backfilled } = loadOrBackfillFirstContacts(project, dir, days);
	const changed = foldFirstContact(contacts, input);
	if (changed || backfilled) writeFirstContacts(project, contacts);
}

/**
 * Delete day-files outside the retention window; `null` keeps everything.
 * Best-effort and silent: a concurrent writer or a permission change must never
 * break message delivery. Returns how many files went.
 */
export function pruneAgentMessageLog(project: Project, retentionDays: number | null, now: Date = new Date()): number {
	if (retentionDays === null) return 0;
	const dir = messageLogDir(project);
	const cutoff = retentionCutoff(now, retentionDays);
	if (!Number.isFinite(cutoff)) return 0; // A window beyond the Date range keeps everything.
	let removed = 0;
	try {
		for (const name of readdirSync(dir)) {
			const day = parseDay(name);
			if (day === null || day >= cutoff) continue;
			try {
				unlinkSync(`${dir}/${name}`);
				removed += 1;
			} catch {
				// Another instance may have removed it already.
			}
		}
	} catch {
		// No directory yet, or unreadable — nothing to prune.
	}
	return removed;
}

let lastPrunedDay = new Map<string, string>();

function pruneIfNeeded(project: Project, now: Date): void {
	const today = dayStamp(now);
	if (lastPrunedDay.get(project.id) === today) return;
	lastPrunedDay.set(project.id, today); // An unusable setting skips the whole day, not every append.
	const retention = pruneRetentionDays(now);
	if (!retention) return;
	pruneAgentMessageLog(project, retention.days, now);
}

/** Test seam: forget which projects were pruned today. */
export function resetAgentMessageLogPruneState(): void {
	lastPrunedDay = new Map();
}

/**
 * Append one row. Never throws: a message that was delivered must not be reported
 * as failed because a log write lost a race with a disk error.
 */
export function appendAgentMessageLog(project: Project, input: AgentMessageLogInput, now: Date = new Date()): void {
	appendLogLine(project, serializeAgentMessageLogRow(input), now);
	recordFirstContact(project, input);
}

/** Append a delivery receipt, which the reader folds into the row of the message it confirms. Never throws. */
export function appendAgentMessageLogReceipt(project: Project, input: Omit<AgentMessageLogReceipt, "v">, now: Date = new Date()): void {
	appendLogLine(project, serializeAgentMessageLogReceipt(input), now);
}

function appendLogLine(project: Project, line: string, now: Date): void {
	const file = dayFile(project, now);
	try {
		mkdirSync(messageLogDir(project), { recursive: true });
		appendFileSync(file, line, { mode: 0o600 });
	} catch (err) {
		log.warn("Failed to append to the message log", { projectId: project.id, error: String(err) });
		return;
	}
	pruneIfNeeded(project, now);
	noteLocalMessageLogAppend(messageLogDir(project));
	try {
		getPushMessage()?.("agentMessageLogChanged", { projectId: project.id });
	} catch (err) {
		log.warn("Failed to announce the persisted message", { projectId: project.id, error: String(err) });
	}
}

/** The message's row with its delivery receipt applied, when one was written. */
function withReceipt(row: AgentMessageLogRow, receipts: ReadonlyMap<string, AgentMessageLogReceipt>): AgentMessageLogRow {
	const receipt = row.messageId ? receipts.get(row.messageId) : undefined;
	if (!receipt) return row;
	const { detail: _waiting, reason: _why, ...settled } = row;
	const kept = receipt.deliveredVia === "hook" ? row : settled;
	return { ...kept, status: receipt.status, deliveredVia: receipt.deliveredVia, deliveredAt: receipt.at, ...(receipt.detail ? { detail: receipt.detail } : {}) };
}

/**
 * Read recent history, newest first. Torn and unparseable lines are skipped:
 * losing one row beats losing the day it lives in. A receipt is folded into the row
 * of the message it confirms and is not returned on its own.
 */
export function readAgentMessageLog(project: Project, limit = 500): AgentMessageLogPage {
	const dir = messageLogDir(project);
	let days: string[];
	try {
		days = readdirSync(dir).filter((name) => parseDay(name) !== null).sort();
	} catch {
		let persisted: AgentFirstContactMap | null = null;
		try {
			persisted = parseFirstContacts(readFileSync(firstContactsPath(project), "utf8"));
		} catch {
			// No history and no index yet.
		}
		const hasPersisted = persisted !== null && Object.keys(persisted).length > 0;
		return {
			rows: [],
			oldestDay: null,
			retentionDays: configuredLogRetentionDays(),
			hasMore: false,
			...(hasPersisted ? { firstContacts: persisted! } : {}),
		};
	}
	const oldestDay = days[0] ? days[0].slice(0, -".jsonl".length) : null;
	const rows: AgentMessageLogRow[] = [];
	// A receipt is written the same day as its message or later, so collecting each
	// day's receipts before its rows sees every one, whatever order the lines landed in.
	const receipts = new Map<string, AgentMessageLogReceipt>();
	let hasMore = false;
	for (const name of [...days].reverse()) {
		if (rows.length >= limit) {
			hasMore = true;
			break;
		}
		let content: string;
		try {
			content = readFileSync(`${dir}/${name}`, "utf8");
		} catch {
			continue;
		}
		const dayRows: Array<AgentMessageLogRow | AgentMessageLogReceipt> = [];
		for (const line of content.split("\n")) {
			const row = parseAgentMessageLogRow(line) ?? (line.includes('"receiptFor"') ? parseAgentMessageLogReceipt(line) : null);
			if (row) dayRows.push(row);
		}
		dayRows.reverse();
		for (const row of dayRows) if ("receiptFor" in row) receipts.set(row.receiptFor, row);
		for (const row of dayRows) {
			if ("receiptFor" in row) continue;
			if (rows.length >= limit) {
				hasMore = true;
				break;
			}
			rows.push(withReceipt(row, receipts));
		}
	}
	const { contacts, backfilled } = loadOrBackfillFirstContacts(project, dir, days);
	let dirty = backfilled;
	for (const row of rows) {
		if (foldFirstContact(contacts, row)) dirty = true;
	}
	const hasContacts = Object.keys(contacts).length > 0;
	if (dirty && hasContacts) writeFirstContacts(project, contacts);
	return {
		rows,
		oldestDay,
		retentionDays: configuredLogRetentionDays(),
		hasMore,
		...(hasContacts ? { firstContacts: contacts } : {}),
	};
}

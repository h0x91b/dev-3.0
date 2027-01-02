import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, appendFileSync } from "node:fs";

// A real filesystem, redirected: the point of these cases is that appends land as
// bytes and that pruning deletes files, neither of which a mocked fs can prove.
const home = vi.hoisted(() => require("node:fs").mkdtempSync(`${require("node:os").tmpdir()}/dev3-msglog-`) as string);
vi.mock("../paths", () => ({ DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const push = vi.hoisted(() => vi.fn());
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: () => push }));

import type { Project } from "../../shared/types";
import { serializeAgentMessageLogRow, type AgentMessageLogInput } from "../../shared/agent-message-log";
import { DEFAULT_LOG_RETENTION_DAYS } from "../../shared/log-retention";
import {
	appendAgentMessageLog,
	appendAgentMessageLogReceipt,
	messageLogDir,
	pruneAgentMessageLog,
	readAgentMessageLog,
	resetAgentMessageLogPruneState,
} from "../agent-message-log";

const project = { id: "proj-1", name: "Proj", path: "/Users/x/repo" } as unknown as Project;

function makeRow(overrides: Partial<AgentMessageLogInput> = {}): AgentMessageLogInput {
	return {
		at: "2026-08-23T10:00:00.000Z",
		fromTaskId: "sender-task",
		fromSeq: 1141,
		fromTitle: "Coordinator",
		toTaskId: "recipient-task",
		toSeq: 1650,
		toTitle: "Worker",
		toProjectId: "proj-1",
		kind: "immediate",
		body: "check CI and continue",
		bodyKind: "text",
		status: "delivered",
		...overrides,
	};
}

beforeEach(() => {
	resetAgentMessageLogPruneState();
	push.mockReset();
	rmSync(`${home}/data`, { recursive: true, force: true });
});

afterEach(() => {
	vi.useRealTimers();
});

describe("append and read", () => {
	it("appends into a day-file beside tasks.json and reads it back newest-first, across days", () => {
		expect(readAgentMessageLog(project), "never sent a message").toEqual({ rows: [], oldestDay: null, retentionDays: DEFAULT_LOG_RETENTION_DAYS, hasMore: false });
		const day = new Date(2026, 7, 23, 12, 0, 0);
		appendAgentMessageLog(project, makeRow({ body: "first" }), day);
		appendAgentMessageLog(project, makeRow({ body: "second" }), day);

		expect(messageLogDir(project)).toBe(`${home}/data/Users-x-repo/messages`);
		const raw = readFileSync(`${messageLogDir(project)}/2026-08-23.jsonl`, "utf8");
		expect(raw.split("\n").filter(Boolean)).toHaveLength(2);

		const page = readAgentMessageLog(project);
		expect(page.rows.map((r) => r.body)).toEqual(["second", "first"]);
		expect(page.oldestDay).toBe("2026-08-23");
		expect(page.retentionDays).toBe(DEFAULT_LOG_RETENTION_DAYS);
		expect(page.hasMore).toBe(false);

		appendAgentMessageLog(project, makeRow({ body: "older" }), new Date(2026, 7, 21, 9, 0, 0));
		const acrossDays = readAgentMessageLog(project);
		expect(acrossDays.rows.map((r) => r.body)).toEqual(["second", "first", "older"]);
		expect(acrossDays.oldestDay).toBe("2026-08-21");
	});

	it("skips a truncated trailing line and keeps every complete row", () => {
		const day = new Date(2026, 7, 23, 12, 0, 0);
		appendAgentMessageLog(project, makeRow({ body: "first" }), day);
		appendAgentMessageLog(project, makeRow({ body: "second" }), day);
		// A file cut short — the last line lost its tail and its newline.
		appendFileSync(`${messageLogDir(project)}/2026-08-23.jsonl`, '{"v":1,"at":"2026-08-2');
		const page = readAgentMessageLog(project);
		expect(page.rows.map((r) => r.body)).toEqual(["second", "first"]);
	});
});

describe("hook delivery receipts", () => {
	const receipt = (receiptFor: string, at: string) => ({ at, receiptFor, status: "delivered" as const, deliveredVia: "hook" as const });

	it("folds a receipt into its message's row, even one written before the row, and leaves an unreceipted message as written", () => {
		const day = new Date(2026, 7, 23, 12, 0, 0);
		appendAgentMessageLog(project, makeRow({ messageId: "m-1", status: "held", body: "report" }), day);
		appendAgentMessageLogReceipt(project, receipt("m-1", "2026-08-23T12:00:09.000Z"), day);
		// The hook can claim while the row is still being logged.
		appendAgentMessageLogReceipt(project, receipt("m-3", "2026-08-23T12:00:10.000Z"), day);
		appendAgentMessageLog(project, makeRow({ messageId: "m-3", status: "held", body: "raced" }), day);
		appendAgentMessageLog(project, makeRow({ messageId: "m-2", status: "held", body: "typed" }), day);
		appendAgentMessageLogReceipt(project, receipt("other", "2026-08-23T12:00:11.000Z"), day);

		const rows = readAgentMessageLog(project).rows;
		expect(rows.map((r) => r.messageId)).toEqual(["m-2", "m-3", "m-1"]);
		expect(rows[2], "receipt after row").toMatchObject({ messageId: "m-1", body: "report", status: "delivered", deliveredVia: "hook", deliveredAt: "2026-08-23T12:00:09.000Z" });
		expect(rows[1], "receipt before row").toMatchObject({ messageId: "m-3", status: "delivered", deliveredVia: "hook" });
		expect(rows[0]?.status, "no receipt").toBe("held");
		expect(rows[0]).not.toHaveProperty("deliveredVia");
	});
});

describe("retention", () => {
	it("deletes day-files past the window and keeps the boundary day", () => {
		const now = new Date(2026, 7, 23, 12, 0, 0);
		const dayMs = 24 * 60 * 60 * 1000;
		const boundary = new Date(now.getTime() - (DEFAULT_LOG_RETENTION_DAYS - 1) * dayMs);
		const expired = new Date(now.getTime() - DEFAULT_LOG_RETENTION_DAYS * dayMs);
		// Written directly, so the write path's own prune cannot pre-empt the case.
		mkdirSync(messageLogDir(project), { recursive: true });
		for (const [day, body] of [[expired, "expired"], [boundary, "boundary"], [now, "today"]] as const) {
			const stamp = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
			writeFileSync(`${messageLogDir(project)}/${stamp}.jsonl`, serializeAgentMessageLogRow(makeRow({ body })));
		}

		expect(pruneAgentMessageLog(project, DEFAULT_LOG_RETENTION_DAYS, now)).toBe(1);
		const bodies = readAgentMessageLog(project).rows.map((r) => r.body);
		expect(bodies).toEqual(["today", "boundary"]);
	});

	it("deletes nothing for a window beyond the Date range, or when the history is kept forever", () => {
		mkdirSync(messageLogDir(project), { recursive: true });
		writeFileSync(`${messageLogDir(project)}/2001-01-01.jsonl`, serializeAgentMessageLogRow(makeRow()));
		for (const [name, retention] of [["beyond the Date range", 1e9], ["forever", null]] as const) {
			expect(pruneAgentMessageLog(project, retention, new Date(2026, 7, 23)), name).toBe(0);
			expect(readdirSync(messageLogDir(project)), name).toEqual(["2001-01-01.jsonl"]);
		}
	});

	it("skips the whole day's prune while settings.json is unreadable and prunes on the next day once it is fixed", () => {
		const now = new Date(2026, 7, 23, 12, 0, 0);
		mkdirSync(messageLogDir(project), { recursive: true });
		writeFileSync(`${messageLogDir(project)}/2001-01-01.jsonl`, serializeAgentMessageLogRow(makeRow({ body: "ancient" })));
		try {
			for (const broken of ["{ not json", JSON.stringify({ logRetentionDays: "abc" })]) {
				writeFileSync(`${home}/settings.json`, broken);
				appendAgentMessageLog(project, makeRow({ body: "first" }), now);
				expect(readdirSync(messageLogDir(project))).toContain("2001-01-01.jsonl");
			}

			writeFileSync(`${home}/settings.json`, JSON.stringify({}));
			appendAgentMessageLog(project, makeRow({ body: "second" }), now);
			expect(readdirSync(messageLogDir(project))).toContain("2001-01-01.jsonl");
			appendAgentMessageLog(project, makeRow({ body: "third" }), new Date(2026, 7, 24, 12, 0, 0));
			expect(readdirSync(messageLogDir(project))).not.toContain("2001-01-01.jsonl");
		} finally {
			rmSync(`${home}/settings.json`, { force: true });
		}
	});
});

describe("first-contact index", () => {
	it("backfills from pre-existing day files and stays stable across page eviction and expansion", () => {
		const day1 = new Date("2026-08-20T10:00:00.000Z");
		const day2 = new Date("2026-08-21T10:00:00.000Z");
		mkdirSync(messageLogDir(project), { recursive: true });
		// Pre-existing day files written before the index existed: alpha wrote to worker first.
		writeFileSync(
			`${messageLogDir(project)}/2026-08-20.jsonl`,
			[
				serializeAgentMessageLogRow(makeRow({ at: "2026-08-20T10:00:00.000Z", fromTaskId: "alpha", toTaskId: "worker" })),
				serializeAgentMessageLogRow(makeRow({ at: "2026-08-20T10:01:00.000Z", fromTaskId: "beta", toTaskId: "worker" })),
			].join(""),
		);
		writeFileSync(
			`${messageLogDir(project)}/2026-08-21.jsonl`,
			[
				serializeAgentMessageLogRow(makeRow({ at: "2026-08-21T10:00:00.000Z", fromTaskId: "alpha", toTaskId: "api" })),
				serializeAgentMessageLogRow(makeRow({ at: "2026-08-21T10:01:00.000Z", fromTaskId: "alpha", toTaskId: "api" })),
			].join(""),
		);

		// Reading only the latest 2 rows (evicting both worker rows) still backfills alpha -> worker.
		const evicted = readAgentMessageLog(project, 2);
		expect(evicted.hasMore).toBe(true);
		expect(evicted.firstContacts?.worker?.alpha).toBe(Date.parse("2026-08-20T10:00:00.000Z"));
		expect(evicted.firstContacts?.worker?.beta).toBe(Date.parse("2026-08-20T10:01:00.000Z"));
		// Sidecar lives beside `messages/`, leaving day-files untouched.
		expect(readdirSync(messageLogDir(project)).sort()).toEqual(["2026-08-20.jsonl", "2026-08-21.jsonl"]);

		// Appending a newer message shifts the 2-row page again; expanding to 10 rows keeps the exact same first contacts.
		appendAgentMessageLog(project, makeRow({ at: "2026-08-21T10:02:00.000Z", fromTaskId: "beta", toTaskId: "worker" }), day2);
		const afterEvict = readAgentMessageLog(project, 2);
		const afterExpand = readAgentMessageLog(project, 10);
		expect(afterEvict.firstContacts?.worker?.alpha).toBe(Date.parse(day1.toISOString()));
		expect(afterExpand.firstContacts?.worker?.alpha).toBe(Date.parse(day1.toISOString()));
	});
});


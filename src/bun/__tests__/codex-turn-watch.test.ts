import { afterEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexTurnWatches, codexTurnEnd, type CodexTurnFailure } from "../codex-turn-watch";

const ERROR = "unexpected status 403 Forbidden: This reasoning level isn't available for the selected model in your workspace.";
const record = (payload: object) => `${JSON.stringify({ timestamp: "t", type: "event_msg", payload })}\n`;
const failed = record({ type: "task_complete", turn_id: "t1", last_agent_message: null, error: { message: ERROR } });
const finished = record({ type: "task_complete", turn_id: "t1", last_agent_message: "done" });

const roots: string[] = [];
const watchers: CodexTurnWatches[] = [];
afterEach(() => {
	for (const watcher of watchers.splice(0)) watcher.close();
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(existing = "") {
	const directory = mkdtempSync(join(tmpdir(), "codex-turn-"));
	roots.push(directory);
	const transcriptPath = join(directory, "rollout.jsonl");
	writeFileSync(transcriptPath, existing);
	const onFailure = vi.fn(async (_failure: CodexTurnFailure) => {});
	const watcher = new CodexTurnWatches();
	watchers.push(watcher);
	const input = { projectId: "project", taskId: "task", sessionId: "session", transcriptPath };
	watcher.observe(input, onFailure);
	const check = () => watcher.check("task", "session");
	return { transcriptPath, onFailure, watcher, check };
}

describe("codexTurnEnd", () => {
	it("tells an errored, a finished, an interrupted and a replaced turn from everything else", () => {
		expect(codexTurnEnd(failed)).toEqual({ kind: "failed", message: ERROR });
		expect(codexTurnEnd(finished)).toEqual({ kind: "finished" });
		expect(codexTurnEnd(record({ type: "turn_aborted", reason: "interrupted" }))).toEqual({ kind: "interrupted" });
		expect(codexTurnEnd(record({ type: "turn_aborted", reason: "replaced" }))).toEqual({ kind: "replaced" });
		expect(codexTurnEnd(record({ type: "token_count" }))).toBeNull();
		expect(codexTurnEnd("{not json")).toBeNull();
	});
});

describe("Codex turn rollout watch", () => {
	it("reports a turn that ended on an API error, once", async () => {
		const { transcriptPath, onFailure, check } = fixture();
		appendFileSync(transcriptPath, record({ type: "task_started" }) + failed);
		await check();
		appendFileSync(transcriptPath, failed);
		await check();
		expect(onFailure).toHaveBeenCalledTimes(1);
		expect(onFailure.mock.calls[0]![0]).toMatchObject({ taskId: "task", sessionId: "session", message: ERROR });
	});

	it("reports nothing for errors before the turn started, after a clean turn end, or after the Stop hook", async () => {
		const before = fixture(failed);
		appendFileSync(before.transcriptPath, record({ type: "token_count" }));
		await before.check();
		expect(before.onFailure, "error written before the turn started").not.toHaveBeenCalled();

		const clean = fixture();
		appendFileSync(clean.transcriptPath, finished);
		await clean.check();
		appendFileSync(clean.transcriptPath, failed);
		await clean.check();
		expect(clean.onFailure, "error after a clean turn end").not.toHaveBeenCalled();

		const stopped = fixture();
		stopped.watcher.endTurn("task", "session");
		appendFileSync(stopped.transcriptPath, failed);
		await stopped.check();
		expect(stopped.onFailure, "error after the Stop hook ended the turn").not.toHaveBeenCalled();
	});

	it("joins a record split across two writes", async () => {
		const { transcriptPath, onFailure, check } = fixture();
		appendFileSync(transcriptPath, failed.slice(0, 40));
		await check();
		appendFileSync(transcriptPath, failed.slice(40));
		await check();
		expect(onFailure).toHaveBeenCalledTimes(1);
	});

	it("watches a rollout Codex has not created yet from its start", async () => {
		const { transcriptPath, onFailure, watcher } = fixture();
		const missing = `${transcriptPath}.new`;
		watcher.observe({ projectId: "project", taskId: "task", sessionId: "fresh", transcriptPath: missing }, onFailure);
		await watcher.check("task", "fresh");
		writeFileSync(missing, failed);
		await watcher.check("task", "fresh");
		expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "fresh", message: ERROR }));
	});
});

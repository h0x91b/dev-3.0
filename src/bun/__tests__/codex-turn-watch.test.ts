import { afterEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexTurnWatches, type CodexTurnFailure } from "../codex-turn-watch";

const ERROR = "unexpected status 403 Forbidden: This reasoning level isn't available for the selected model in your workspace.";
const record = (payload: object) => `${JSON.stringify({ timestamp: "t", type: "event_msg", payload })}\n`;
const failed = record({ type: "task_complete", turn_id: "t1", last_agent_message: null, error: { message: ERROR } });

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
});

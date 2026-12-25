import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditHarnessManifest } from "../harness-audit";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "harness-audit-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function file(name: string, entries: unknown[]) {
	writeFileSync(join(dir, name), entries.map((entry) => JSON.stringify(entry)).join("\n"));
	return name;
}
function context(model: string) { return { type: "turn_context", payload: { model } }; }
function native(id: string, input = 1_000_000, cached = 0, writes = 0, output = 0) {
	return { type: "token_usage_record", payload: { response_id: id, usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: writes, output_tokens: output } } };
}
function legacy(input: number, cumulative: number) {
	return { type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: input, output_tokens: 0 }, total_token_usage: { input_tokens: cumulative, output_tokens: 0 } } } };
}
function task(path: string, source: "codex" | "claude" = "codex", completed = true, id = "private-task-id") {
	return { id, completed, transcripts: [{ path, source, role: "parent" as const }] };
}

describe("auditHarnessManifest", () => {
	it("splits inclusive native input into normal input, reads, writes, and output without counting both streams", () => {
		const duplicate = legacy(1_000_000, 1_000_000);
		Object.assign(duplicate.payload.info.total_token_usage, { cached_input_tokens: 500_000, cache_write_input_tokens: 100_000, output_tokens: 1_000_000 });
		const path = file("native.jsonl", [context("gpt-6-astra"), duplicate, native("response-secret", 1_000_000, 500_000, 100_000, 1_000_000)]);
		const report = auditHarnessManifest({ tasks: [task(path)] }, dir);
		expect(report).toMatchObject({ suppliedUsageAccounted: true, usageRecords: 1, cacheTokenShare: 0.5, requestCacheHitShare: 1,
			knownCostUsd: { input: 4, cacheRead: 0.5, cacheWrite5m: 1.25, output: 50, total: 55.75 },
			tasks: [{ requests: [{ tokens: { input: 400_000, cacheRead: 500_000, cacheWrite5m: 100_000, output: 1_000_000 } }], transcripts: [{ ignoredLegacyRecords: 1 }] }],
		});
	});

	it("does not treat unpriced and incomplete usage as free", () => {
		const path = file("incomplete.jsonl", [context("mystery-model"), native("one"), context("gpt-6-astra"), { type: "token_usage_record", payload: { response_id: "two", usage: { input_tokens: 1_000_000 } } }]);
		expect(auditHarnessManifest({ tasks: [task(path)] }, dir)).toMatchObject({ suppliedUsageAccounted: false, unpricedRecords: 1, incompleteRecords: 2, knownCostUsd: { total: 10 }, totalCostUsd: null, tasks: [{ requests: [{ costUsd: null }, { gaps: ["Missing or invalid output_tokens."] }] }] });
	});

	it("counts tool activity without leaking content, paths, native ids, or task ids", () => {
		const path = file("sensitive-name.jsonl", [context("gpt-6-astra"), native("secret-response-id"),
			{ type: "response_item", payload: { type: "function_call", name: "exec_command", call_id: "secret-call-id", arguments: '{"cmd":"private command"}' } },
			{ type: "response_item", payload: { type: "function_call_output", call_id: "secret-call-id", output: "private output" } },
		]);
		const report = auditHarnessManifest({ tasks: [task(path)] }, dir);
		expect(report.tasks[0].transcripts[0].tools).toMatchObject({ toolCalls: 1, toolResults: 1, toolOutputCharacters: 14, toolOutputBytes: 14 });
		expect(JSON.stringify(report)).not.toMatch(/sensitive-name|secret-response-id|secret-call-id|private command|private output|private-task-id|harness-audit-/);
	});
});

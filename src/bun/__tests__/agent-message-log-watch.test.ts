import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const push = vi.hoisted(() => vi.fn());
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessageLocal: () => push }));
import { stopAgentMessageLogWatches, watchAgentMessageLog } from "../agent-message-log-watch";

let root: string;
let directory: string;
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dev3-log-watch-"));
	directory = join(root, "messages");
	push.mockClear();
});
afterEach(() => { stopAgentMessageLogWatches(); rmSync(root, { recursive: true, force: true }); });

describe("external message log appends", () => {
	it("pushes a debounced invalidation for a real external append", async () => {
		mkdirSync(directory);
		const file = join(directory, "2026-09-05.jsonl");
		writeFileSync(file, "first\n");
		watchAgentMessageLog("project", directory);
		await delay(200);
		appendFileSync(file, "second\n");
		appendFileSync(file, "third\n");
		await vi.waitFor(() => expect(push).toHaveBeenCalledWith("agentMessageLogChanged", { projectId: "project" }), { timeout: 4000 });
		await delay(150);
		expect(push).toHaveBeenCalledTimes(1);
	});
});


/**
 * `dev3 pane` CLI (seq 1538) — argument handling and the one thing only the CLI
 * knows: which pane the CALLING agent is sitting in, read from the environment
 * variable its own backend exported, never inferred from the platform.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handlePane } from "../commands/pane";
import type { CliContext } from "../context";
import type { ParsedArgs } from "../args";
import type { CliResponse } from "../../shared/types";
import { type PaneRunListing } from "../../shared/pane-runs";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));

import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

let stdoutOutput = "";
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

const SOCKET = "/tmp/test.sock";
const TASK_ID = "aaaaaaaa-1111-2222-3333-444444444444";
const CTX: CliContext = { projectId: "proj-001", taskId: TASK_ID, socketPath: SOCKET };

function args(flags: Record<string, string> = {}, positional: string[] = []): ParsedArgs {
	return { positional, flags };
}

function okResp(data: unknown): CliResponse {
	return { id: "test-id", ok: true, data };
}

function listing(): PaneRunListing {
	return {
		backend: "native",
		screenReadable: false,
		screenReadableDetail: "no screen snapshot",
		selfPaneId: "pane-1",
		panes: [{ paneId: "pane-1", index: 1, label: "pwsh", active: true, self: true, alive: true, runId: null }],
		runs: [],
	};
}

beforeEach(() => {
	stdoutOutput = "";
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
		stdoutOutput += String(chunk);
		return true;
	});
	stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	exitSpy = vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
		throw new Error(`EXIT_${code ?? 0}`);
	}) as ReturnType<typeof vi.spyOn>;
	mockSend.mockReset();
	delete process.env.DEV3_PANE_ID;
	delete process.env.TMUX_PANE;
});

afterEach(() => {
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
	delete process.env.DEV3_PANE_ID;
	delete process.env.TMUX_PANE;
});

describe("dev3 pane list", () => {
	it("names its own pane: DEV3_PANE_ID on native, TMUX_PANE on tmux, native first, nothing when neither", async () => {
		const cases: Array<[string | undefined, string | undefined, string | undefined]> = [
			["pane-3", undefined, "pane-3"],
			[undefined, "%17", "%17"],
			["pane-3", "%17", "pane-3"],
			[undefined, undefined, undefined],
		];
		for (const [native, tmux, expected] of cases) {
			if (native === undefined) delete process.env.DEV3_PANE_ID;
			else process.env.DEV3_PANE_ID = native;
			if (tmux === undefined) delete process.env.TMUX_PANE;
			else process.env.TMUX_PANE = tmux;
			mockSend.mockClear();
			mockSend.mockResolvedValue(okResp(listing()));
			await handlePane("list", args(), SOCKET, CTX);
			expect(mockSend, `${native}/${tmux}`).toHaveBeenCalledWith(SOCKET, "pane.list", { taskId: TASK_ID, projectId: "proj-001", selfPaneId: expected });
		}
	});
});

describe("dev3 pane run", () => {
	it("sends the command, passes --below/--label, and tells the agent how to read it back", async () => {
		mockSend.mockResolvedValue(
			okResp({ runId: "run-0123456789ab", paneId: "pane-2", backend: "native", logPath: "/tmp/x.log" }),
		);
		await handlePane("run", args({}, ["bun run build"]), SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "pane.run", {
			taskId: TASK_ID,
			projectId: "proj-001",
			command: "bun run build",
			placement: "auto",
			selfPaneId: undefined,
			label: undefined,
		});
		expect(stdoutOutput).toContain("dev3 pane logs run-0123456789ab");

		mockSend.mockResolvedValue(okResp({ runId: "run-0123456789ab", paneId: "%2", backend: "tmux", logPath: "/tmp/x" }));
		await handlePane("run", args({ below: "true", label: "Build" }, ["bun run build"]), SOCKET, CTX);
		expect(mockSend).toHaveBeenLastCalledWith(SOCKET, "pane.run", expect.objectContaining({ placement: "below", label: "Build" }));
	});
});


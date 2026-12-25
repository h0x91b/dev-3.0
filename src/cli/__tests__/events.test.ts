import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleEvents } from "../commands/events";
import type { CliContext } from "../context";
import type { ParsedArgs } from "../args";
import type { CliResponse } from "../../shared/types";
import type { BoardEvent, EventSelection } from "../../shared/board-events";
import { CLI_EXIT_CODE_EVENT_CURSOR_INVALID } from "../../shared/cli-exit-codes";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));

import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

const SOCKET = "/tmp/test.sock";
const CTX: CliContext = {
	projectId: "proj-001",
	taskId: "aaaaaaaa-1111-2222-3333-444444444444",
	socketPath: SOCKET,
};

function event(overrides?: Partial<BoardEvent>): BoardEvent {
	return {
		kind: "note",
		at: "2026-08-29T10:12:03.114Z",
		id: "86b9b644-1111-2222-3333-444444444444",
		projectId: "proj-001",
		projectName: "dev-3.0",
		taskId: "cccccccc-1111-2222-3333-444444444444",
		seq: 1738,
		taskTitle: "Add dev3 events",
		taskStatus: "completed",
		source: "ai",
		text: "Notes live as Task.notes[] inside tasks.json",
		...overrides,
	};
}

function selection(overrides?: Partial<EventSelection>): EventSelection {
	const events = overrides?.events ?? [event()];
	return {
		events,
		droppedNewer: 0,
		olderThanWindow: 0,
		matched: events.length,
		cursor: events.length ? "2026-08-29T10:12:03.114" : null,
		...overrides,
	};
}

function okResp(data: unknown): CliResponse {
	return { id: "test-id", ok: true, data };
}

function args(flags: Record<string, string> = {}, positional: string[] = []): ParsedArgs {
	return { positional, flags };
}

let stdoutOutput: string;
let stderrOutput: string;
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	stdoutOutput = "";
	stderrOutput = "";
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
		stdoutOutput += String(chunk);
		return true;
	});
	stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
		stderrOutput += String(chunk);
		return true;
	});
	exitSpy = vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
		throw new Error(`EXIT_${code ?? 0}`);
	}) as ReturnType<typeof vi.spyOn>;
	mockSend.mockReset();
});

afterEach(() => {
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
});

describe("dev3 events — the cursor is never guessed", () => {
	it("exits 19 and reads nothing when --from cannot be parsed", async () => {
		await expect(handleEvents(args({ from: "yesterday" }), SOCKET, CTX)).rejects.toThrow(
			`EXIT_${CLI_EXIT_CODE_EVENT_CURSOR_INVALID}`,
		);
		expect(mockSend).not.toHaveBeenCalled();
		expect(stderrOutput).toContain("Unparseable --from value: yesterday");
		expect(stderrOutput).toContain("Four shapes are accepted");
	});

	it("sends a parsed instant as cursor, and an id prefix as cursorId for the app to resolve", async () => {
		mockSend.mockResolvedValue(okResp(selection({ from: "2026-08-29T09:00:00.000" })));

		await handleEvents(args({ from: "8eb2da3d" }), SOCKET, CTX);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "events.list", {
			limit: 100,
			cursor: null,
			cursorId: "8eb2da3d",
			projectId: "proj-001",
		});

		// A quiet sweep started from an id keeps the position.
		mockSend.mockResolvedValue(okResp(selection({
			events: [], cursor: null, matched: 0, from: "2026-08-29T09:00:00.000",
		})));
		await handleEvents(args({ from: "8eb2da3d" }), SOCKET, CTX);
		expect(stdoutOutput).toContain("Cursor: 2026-08-29T09:00:00.000");
		expect(stdoutOutput).not.toContain("none yet");
		mockSend.mockResolvedValue(okResp(selection()));

		await handleEvents(args({ from: "2026-08-29T09:00:00.000" }), SOCKET, CTX);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "events.list", {
			limit: 100,
			cursor: "2026-08-29T09:00:00.000Z",
			projectId: "proj-001",
		});
	});
});

describe("dev3 events — the footer never lies about what was cut", () => {
	it("reports the cap as a number and says the oldest were kept", async () => {
		mockSend.mockResolvedValue(okResp(selection({ droppedNewer: 43, matched: 143 })));

		await handleEvents(args({ limit: "100" }), SOCKET, CTX);

		expect(stdoutOutput).toContain("Capped at --limit 100: 43 NEWER events not shown.");
		expect(stdoutOutput).toContain("leaves no hole");
	});
});


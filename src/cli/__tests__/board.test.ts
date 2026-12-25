import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleBoard } from "../commands/board";
import type { ParsedArgs } from "../args";
import type { CliContext } from "../context";

vi.mock("../socket-client", () => ({
	sendRequest: vi.fn(),
}));

import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

const SOCKET = "/tmp/test.sock";
const CTX: CliContext = { projectId: "proj-001", taskId: null as unknown as string, socketPath: SOCKET };

let stdout: string;

function args(positional: string[] = [], flags: Record<string, string> = {}): ParsedArgs {
	return { positional, flags };
}

beforeEach(() => {
	stdout = "";
	vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
		stdout += String(chunk);
		return true;
	});
	vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
		throw new Error(`EXIT_${code ?? 0}`);
	}) as ReturnType<typeof vi.spyOn>;
	mockSend.mockReset();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("dev3 board export", () => {
	it("asks the app to export the context project and reports what changed", async () => {
		mockSend.mockResolvedValue({ id: "1", ok: true, data: { dir: "/repo/.dev3/board", taskCount: 3, written: 2, removed: 1 } });
		await handleBoard("export", args(), SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "board.export", { projectId: "proj-001" });
		expect(stdout).toBe("Board copy written to /repo/.dev3/board: 3 task(s), 2 file(s) written, 1 removed\n");
	});
});

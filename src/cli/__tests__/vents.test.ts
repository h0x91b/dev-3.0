import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleVents } from "../commands/vents";
import type { ParsedArgs } from "../args";
import type { CliResponse } from "../../shared/types";

vi.mock("../socket-client", () => ({
	sendRequest: vi.fn(),
}));

import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

let stdoutOutput: string;
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

const SOCKET = "/tmp/test.sock";

function okResp(data: unknown): CliResponse {
	return { id: "test-id", ok: true, data };
}

function args(positional: string[] = [], flags: Record<string, string> = {}): ParsedArgs {
	return { positional, flags };
}

beforeEach(() => {
	stdoutOutput = "";
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
		stdoutOutput += String(chunk);
		return true;
	});
	stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	exitSpy = vi.spyOn(process, "exit").mockImplementation((_code?: string | number | null) => {
		throw new Error(`EXIT_${_code ?? 0}`);
	}) as ReturnType<typeof vi.spyOn>;
	mockSend.mockReset();
	for (const key of ["DEV3_AGENT_PROOF", "DEV3_CHAT_PROOF"]) vi.stubEnv(key, "");
});

afterEach(() => {
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
	vi.unstubAllEnvs();
});

describe("dev3 vents", () => {
	it("sends name + content from positionals", async () => {
		mockSend.mockResolvedValue(okResp({ fileName: "2026-06-15_14-30_cli-confusing.md" }));

		await handleVents(args(["cli confusing", "The `dev3 vents` flags are unclear."]), SOCKET);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "vent.add", {
			name: "cli confusing",
			content: "The `dev3 vents` flags are unclear.",
			agent: "terminal",
		});
		expect(stdoutOutput).toContain("Vent recorded");
		expect(stdoutOutput).toContain("2026-06-15_14-30_cli-confusing.md");
	});

	it.each(["DEV3_AGENT_PROOF", "DEV3_CHAT_PROOF"])("says dev3 Agent when %s is set, without sending the proof", async (key) => {
		vi.stubEnv(key, "secret-proof");
		mockSend.mockResolvedValue(okResp({ fileName: "x.md" }));
		await handleVents(args(["n", "b"]), SOCKET);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "vent.add", { name: "n", content: "b", agent: "dev3 Agent" });
	});
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseArgs } from "../args";
import { handleSettings } from "../commands/settings";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

const SOCKET = "/tmp/test.sock";
const TASK_CTX = { projectId: "p", taskId: "task-aaaa", socketPath: SOCKET };
const run = (argv: string[], context: Parameters<typeof handleSettings>[3] = null) =>
	handleSettings(argv[0], parseArgs(argv.slice(1)), SOCKET, context);
const answer = (data: unknown) => mockSend.mockResolvedValue({ id: "x", ok: true, data });

let out: string;
let err: string;
beforeEach(() => {
	out = "";
	err = "";
	mockSend.mockReset();
	vi.spyOn(process.stdout, "write").mockImplementation((c) => { out += String(c); return true; });
	vi.spyOn(process.stderr, "write").mockImplementation((c) => { err += String(c); return true; });
	vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`EXIT_${code ?? 0}`); });
});
afterEach(() => vi.restoreAllMocks());

describe("dev3 settings", () => {
	it("sends a typed value and prints the change", async () => {
		answer({ key: "statusLineHideUsage", previous: false, value: true });
		await run(["set", "statusLineHideUsage", "on"]);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "settings.set", { key: "statusLineHideUsage", value: true });
		expect(out).toBe("statusLineHideUsage: off -> on\n");
	});

	it("names the calling task and exits 62 when the app refuses it", async () => {
		mockSend.mockResolvedValue({ id: "x", ok: false, error: "global-setting-forbidden: Only the user or a coordinator task can change it." });
		await expect(run(["set", "statusLineHideUsage", "on"], TASK_CTX)).rejects.toThrow("EXIT_62");
		expect(mockSend.mock.calls[0]![2]).toMatchObject({ sourceTaskId: TASK_CTX.taskId });
		expect(err).toContain("Only the user or a coordinator");
		expect(err).not.toContain("global-setting-forbidden");
	});
});

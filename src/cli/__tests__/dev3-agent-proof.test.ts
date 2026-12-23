import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleMessage } from "../commands/message";
import { handleEpic } from "../commands/epic";
import { handleProjects } from "../commands/projects";
import { handleSettings } from "../commands/settings";
import type { CliContext } from "../context";
import type { ParsedArgs } from "../args";
import type { CliResponse } from "../../shared/types";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

// A dev3 coordinator's own agent runs its commands with DEV3_AGENT_PROOF in the env and no pane.
const SOCKET = "/tmp/test.sock";
const CTX: CliContext = { projectId: "proj-001", taskId: "aaaaaaaa-1111-2222-3333-444444444444", socketPath: SOCKET };
const PROOF = "c0ffee".repeat(10) + "abcd";
const args = (positional: string[], flags: Record<string, string> = {}): ParsedArgs => ({ positional, flags });

const COMMANDS: Array<[string, () => Promise<void>]> = [
	["message.send", () => handleMessage(args(["merge it"], { subject: "go", task: "seq:9" }), SOCKET, CTX)],
	["message.schedule", () => handleMessage(args(["later"], { subject: "go", task: "seq:9", in: "30m" }), SOCKET, CTX)],
	["epic.create", () => handleEpic("create", args([], { name: "Payments" }), SOCKET, CTX)],
	["projects.settings.set", () => handleProjects("set", args(["gitWorkflow", "off"]), SOCKET, CTX)],
	["settings.set", () => handleSettings("set", args(["statusLineHideUsage", "on"]), SOCKET, CTX)],
];

let output: string;
beforeEach(() => {
	output = "";
	const capture = (c: string | Uint8Array) => { output += String(c); return true; };
	vi.spyOn(process.stdout, "write").mockImplementation(capture);
	vi.spyOn(process.stderr, "write").mockImplementation(capture);
	vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { output += a.join(" "); });
	vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { output += a.join(" "); });
	vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
		throw new Error(`EXIT_${code ?? 0}`);
	}) as ReturnType<typeof vi.spyOn>;
	mockSend.mockReset();
	vi.stubEnv("TMUX_PANE", "");
	vi.stubEnv("DEV3_PANE_ID", "");
	vi.stubEnv("DEV3_CHAT_ID", "");
	vi.stubEnv("DEV3_CHAT_PROOF", "");
	vi.stubEnv("DEV3_AGENT_PROOF", PROOF);
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

const paramsOf = (method: string) => mockSend.mock.calls.find((call) => call[1] === method)?.[2];

describe("a dev3 coordinator's own agent hands its proof to every privileged command", () => {
	it.each(COMMANDS)("%s carries the proof from its own task and prints it nowhere", async (method, run) => {
		vi.stubEnv("DEV3_TASK_ID", CTX.taskId!);
		mockSend.mockResolvedValue({ id: "x", ok: true, data: { taskId: CTX.taskId, pending: 1, status: "delivered", id: "e1", name: "Payments", key: "gitWorkflow", value: false, previous: true } } as CliResponse);
		await run().catch(() => undefined);
		expect(paramsOf(method)).toMatchObject({ sourceTaskId: CTX.taskId, sourceDev3Proof: PROOF });
		expect(paramsOf(method)).not.toHaveProperty("sourcePaneId");
		expect(output).not.toContain(PROOF);
	});

	it.each(COMMANDS)("%s drops the proof when the env belongs to another task", async (method, run) => {
		vi.stubEnv("DEV3_TASK_ID", "bbbbbbbb-1111-2222-3333-444444444444");
		mockSend.mockResolvedValue({ id: "x", ok: true, data: {} } as CliResponse);
		await run().catch(() => undefined);
		expect(paramsOf(method)).not.toHaveProperty("sourceDev3Proof");
	});

	it.each(COMMANDS)("%s keeps the proof out of a refusal it prints", async (method, run) => {
		vi.stubEnv("DEV3_TASK_ID", CTX.taskId!);
		mockSend.mockResolvedValue({ id: "x", ok: false, error: "forbidden: not the primary agent" } as CliResponse);
		await expect(run()).rejects.toThrow(/EXIT_/);
		expect(paramsOf(method)).toMatchObject({ sourceDev3Proof: PROOF });
		expect(output).not.toContain(PROOF);
	});
});

import { afterEach, describe, expect, it, vi } from "vitest";
import type { CliRequest } from "../../shared/types";
import { createBoard, type Board, type RecordedPush } from "./board-operations-harness";

// GUI (RPC handler) and CLI (socket handler) doors driven side by side against one
// real temp board. Only the native platform and the unrelated barrel the CLI door
// imports are stubbed — data.ts, the file lock and the production push port
// (`getPushMessage` → every client + peer broadcast) are real.

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("bun:ffi", () => ({ dlopen: () => ({ symbols: {} }), FFIType: {}, ptr: () => 0, CString: class {} }));
vi.mock("../rpc-handlers", () => ({
	getPushMessage: () => null,
	getPushMessageLocal: () => null,
	clearMergeNotification: vi.fn(),
}));
vi.mock("../rpc-handlers/tmux-pty", () => ({
	getDevServerStatus: vi.fn(), runDevServer: vi.fn(), stopDevServer: vi.fn(), restartDevServer: vi.fn(),
}));

const originalHome = process.env.HOME;
let board: Board | null = null;

afterEach(() => {
	board?.cleanup();
	board = null;
	process.env.HOME = originalHome;
});

/** Everything the production push port receives, via the same hook index.ts installs. */
async function recordProductionPushes(): Promise<RecordedPush[]> {
	const pushes: RecordedPush[] = [];
	const { setPushMessage } = await import("../rpc-handlers/shared-pure");
	setPushMessage((name, payload) => { pushes.push({ name, payload }); });
	return pushes;
}

async function doors() {
	const { notesLabelsHandlers: gui } = await import("../rpc-handlers/notes-labels");
	const { handleRequest } = await import("../cli-socket-server");
	const cli = async (method: string, params: Record<string, unknown>) => {
		const req: CliRequest = { id: "req-1", method, params };
		return handleRequest(req);
	};
	return { gui, cli };
}

describe("board operations — GUI and CLI doors agree on task metadata", () => {
	it("a user-edited title survives an agent's CLI rename; the GUI rename sets the guard", async () => {
		board = await createBoard();
		await recordProductionPushes();
		const { cli } = await doors();
		const { taskLifecycleHandlers } = await import("../rpc-handlers/task-lifecycle");

		const renamed = await taskLifecycleHandlers.renameTask({ taskId: "task-1", projectId: "proj-1", customTitle: "Mine" });
		const agent = await cli("task.update", { taskId: "task-1", projectId: "proj-1", title: "Agent's" });

		expect(renamed.titleEditedByUser).toBe(true);
		expect(agent.data).toMatchObject({ titlePreserved: true, task: { customTitle: "Mine" } });
	});
});


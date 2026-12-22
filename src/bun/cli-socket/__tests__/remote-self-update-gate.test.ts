import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../self-update", () => ({ runSelfUpdate: vi.fn(), buildPlan: vi.fn() }));
vi.mock("../../settings", () => ({ loadSettings: vi.fn(async () => ({ updateChannel: "stable" })) }));
// The rest of the socket's system commands, which this file never calls, kept off the Electrobun runtime.
vi.mock("../../data", () => ({}));
vi.mock("../../spaces-data", () => ({ loadSpacesFile: vi.fn() }));
vi.mock("../../rpc-handlers", () => ({ getPushMessage: () => null, getPushMessageLocal: () => null }));
vi.mock("../../rpc-handlers/tmux-pty", () => ({}));
vi.mock("../../agent-prompt-native", () => ({ NATIVE_PROMPT_DELIVERY_METHOD: "x.prompt", deliverNativePromptAsOwner: vi.fn() }));
vi.mock("../../pane-input-native", () => ({ NATIVE_PANE_INPUT_METHOD: "x.pane", runNativePaneInputAsOwner: vi.fn() }));
vi.mock("../../launch-handoff", () => ({ LAUNCH_ACTIVATE_METHOD: "x.launch", handleLaunchActivate: vi.fn() }));

import { runSelfUpdate } from "../../self-update";
import { restartGate } from "../../restart-gate";
import { deferredUpdateMessage, systemHandlers } from "../system-commands";

const run = vi.mocked(runSelfUpdate);
const selfUpdate = (params: Record<string, unknown> = {}) => systemHandlers["remote.selfUpdate"](params, {} as never);

beforeEach(() => {
	vi.clearAllMocks();
	restartGate.resetForTests();
	run.mockResolvedValue({ ok: true, restarting: true, message: "Restarting into 1.68.0" });
});

describe("dev3 update against a running headless server", () => {
	it("restarts at once when no dev3 Agent works", async () => {
		expect(await selfUpdate()).toMatchObject({ ok: true, restarting: true });
		expect(run).toHaveBeenCalledWith({ channel: "stable", restart: true });
	});

	it("answers at once that it waits, then updates and restarts once by itself after the last turn", async () => {
		const turn = restartGate.admit("harness:p1:t1")!;
		expect(await selfUpdate()).toEqual({ ok: true, restarting: false, waiting: 1, message: deferredUpdateMessage({ waiting: 1, drafts: 0, typing: false, underWay: false }) });
		expect(await selfUpdate()).toMatchObject({ waiting: 1 });
		expect(run).not.toHaveBeenCalled();
		turn.release();
		await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
	});

	it("a dry run never waits and never restarts", async () => {
		const { buildPlan } = await import("../../self-update");
		vi.mocked(buildPlan).mockResolvedValue({ install: "tarball", plan: { kind: "up-to-date" }, runningVersion: "1.0.0", summary: "Up to date" } as never);
		const turn = restartGate.admit("harness:p1:t1")!;
		expect(await selfUpdate({ dryRun: true })).toMatchObject({ restarting: false, kind: "up-to-date" });
		expect(restartGate.state().phase).toBe("idle");
		turn.release();
	});

	it("words the wait for the CLI", () => {
		const idle = { waiting: 0, drafts: 0, typing: false, underWay: false };
		expect(deferredUpdateMessage({ ...idle, waiting: 1 })).toMatch(/^1 dev3 Agent conversation is still working/);
		expect(deferredUpdateMessage({ ...idle, waiting: 3 })).toMatch(/^3 dev3 Agent conversations are still working/);
		expect(deferredUpdateMessage({ ...idle, underWay: true })).toBe("A restart of this server is already under way.");
		expect(deferredUpdateMessage({ ...idle, drafts: 2 })).toMatch(/^A dev3 Agent chat in 2 windows or tabs holds unsent text/);
		expect(deferredUpdateMessage({ ...idle, typing: true })).toMatch(/^Someone is typing in the app/);
	});
});

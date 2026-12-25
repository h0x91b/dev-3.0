import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The tmux adapter against a mocked TmuxClient. One stage is ONE guarded command, so
// these cases are about what that guard's answer means, not about argv shape — the
// command itself is covered by the client's own tests and a live tmux regression.
vi.mock("../tmux", () => ({
	tmux: { sendKeysGuarded: vi.fn() },
	isTmuxSpawnError: (err: unknown) => (err as { spawnFailure?: boolean })?.spawnFailure === true,
	isTmuxTimeoutError: (err: unknown) => (err as { timedOut?: boolean })?.timedOut === true,
}));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { tmux } from "../tmux";
import { executeTmuxPaneInput } from "../pane-input-tmux";
import { PANE_INPUT_LIMITS, type PaneIncarnation, type PaneInputProgram, type PaneInputStage } from "../../shared/pane-input";
import type { PaneInputExecution } from "../pane-input-ledger";

const TASK_ID = "ef0ea197-8cac-4134-99dc-1566191ccca7";
const SESSION = "dev3-task-ef0ea197";
const PANE = "%3";
const SERVER_TOKEN = "srv-token-1";
const SOCKET = "dev3";

const INCARNATION: PaneIncarnation = {
	backend: "tmux",
	taskId: TASK_ID,
	paneId: PANE,
	sessionName: SESSION,
	serverToken: SERVER_TOKEN,
};

function program(stages: PaneInputStage[], overrides: Partial<PaneInputProgram> = {}): PaneInputProgram {
	return { deliveryId: "d1", attempt: 1, incarnation: INCARNATION, stages, ...overrides };
}

/** An admitted execution with a generous budget, unless a case wants a tight one. */
function execution(budgetMs = 60_000, progress: (n: number) => void = () => undefined): PaneInputExecution {
	return {
		progress,
		deadlineAtMs: Number(process.hrtime.bigint() / 1_000_000n) + budgetMs,
		signal: new AbortController().signal,
	};
}

/** An execution whose deadline already fired and whose signal is aborted. */
function abortedExecution(): PaneInputExecution {
	const controller = new AbortController();
	controller.abort();
	return { progress: () => undefined, deadlineAtMs: Number(process.hrtime.bigint() / 1_000_000n) + 60_000, signal: controller.signal };
}

/** tmux ran and exited non-zero — most often "can't find pane". */
function exitFailure(message = "can't find pane: %3"): Error {
	return new Error(message);
}


const TEXT: PaneInputStage[] = [{ steps: [{ kind: "text", text: "hello" }] }];

/** "Type this, wait, submit" as two stages — the shape callers build by hand. */
function submitStages(text: string, submitDelayMs: number): PaneInputStage[] {
	return [
		{ steps: [{ kind: "text", text }] },
		{ delayBeforeMs: submitDelayMs, steps: [{ kind: "key", key: "enter" }] },
	];
}

beforeEach(() => {
	vi.mocked(tmux.sendKeysGuarded).mockResolvedValue({ sent: true, inMode: false });
});

afterEach(() => vi.clearAllMocks());

describe("one stage is one guarded command", () => {
	it("sends one command per stage and reports progress as each is accepted", async () => {
		const seen: number[] = [];
		const outcome = await executeTmuxPaneInput(
			program(submitStages("deploy", 1)),
			SOCKET,
			execution(60_000, (n) => seen.push(n)),
		);
		expect(tmux.sendKeysGuarded).toHaveBeenCalledTimes(2);
		expect(vi.mocked(tmux.sendKeysGuarded).mock.calls[1]?.[0].chunks).toEqual([{ keys: ["Enter"] }]);
		expect(seen).toEqual([1, 2]);
		expect(outcome).toMatchObject({ status: "delivered", acceptedThrough: 2 });
	});
});

describe("a false guard means nothing was sent", () => {
	it("reports pane-in-mode, retryable, when copy mode alone refused; keeps the accepted prefix on a later false guard", async () => {
		vi.mocked(tmux.sendKeysGuarded).mockResolvedValue({ sent: false, inMode: true });
		expect(await executeTmuxPaneInput(program(TEXT), SOCKET, execution())).toMatchObject({
			status: "not-started",
			reason: "pane-in-mode",
			retryableAsNewDelivery: true,
		});

		vi.mocked(tmux.sendKeysGuarded)
			.mockReset()
			.mockResolvedValueOnce({ sent: true, inMode: false })
			.mockResolvedValueOnce({ sent: false, inMode: false });
		const outcome = await executeTmuxPaneInput(program(submitStages("hi", 1)), SOCKET, execution());
		expect(outcome).toMatchObject({
			status: "partial",
			acceptedThrough: 1,
			uncertainStep: null,
			reason: "incarnation-changed",
		});
	});
});

describe("a failure's verdict follows its dispatch phase", () => {
	/**
	 * A stage can be several nested send-keys, so a non-zero exit AFTER the command was
	 * spawned may already have applied a prefix. Only an explicit false guard proves
	 * nothing was sent.
	 */
	it("treats any post-spawn non-zero exit as indeterminate, bounded by the whole current stage", async () => {
		vi.mocked(tmux.sendKeysGuarded).mockRejectedValue(exitFailure());
		expect(await executeTmuxPaneInput(program(TEXT), SOCKET, execution())).toMatchObject({
			status: "indeterminate",
			possiblyAcceptedThrough: 1,
			reason: "backend-failure",
		});

		const multi = program([
			{
				steps: [
					{ kind: "text", text: "a" },
					{ kind: "key", key: "left" },
					{ kind: "text", text: "b" },
				],
			},
		]);
		expect(await executeTmuxPaneInput(multi, SOCKET, execution())).toMatchObject({
			status: "indeterminate",
			possiblyAcceptedThrough: 3,
		});

		// Mid-program: the accepted prefix counts into the bound.
		vi.mocked(tmux.sendKeysGuarded).mockReset();
		vi.mocked(tmux.sendKeysGuarded).mockResolvedValueOnce({ sent: true, inMode: false }).mockRejectedValueOnce(exitFailure());
		expect(await executeTmuxPaneInput(program(submitStages("hi", 1)), SOCKET, execution())).toMatchObject({
			status: "indeterminate",
			possiblyAcceptedThrough: 2,
			reason: "backend-failure",
		});
	});
});

// The constant and the wire format are coupled: raising maxStageBytes without redoing this
// arithmetic makes every Linux send die E2BIG, or blows the native host frame — both of
// which a limit-relative size test would happily pass.
describe("one stage still fits what each backend can physically carry", () => {
	/**
	 * tmux's own ceiling, and the one that actually binds: a whole command line rides one
	 * imsg frame. Measured against tmux 3.6a — 16 344 bytes accepted, 16 345 answered
	 * `command too long`. Argv arithmetic alone passed happily while every large message
	 * died at the server.
	 */
	const TMUX_COMMAND_BYTES = 16_344;

	/** `paste-buffer -d -p -r -b dev3-paste-<uuid> -t %999`, the widest a literal chunk gets. */
	const PASTE_COMMAND = `paste-buffer -d -p -r -b dev3-paste-${"x".repeat(36)} -t %999`.length;

	it("keeps the worst-case guarded tmux command inside tmux's own command-length ceiling", () => {
		const guard = "if-shell -t %999 -F ".length + 160;
		const worstCaseCommand =
			PANE_INPUT_LIMITS.maxSteps * PASTE_COMMAND +
			PANE_INPUT_LIMITS.maxSteps * " ; ".length +
			"display-message -p dev3-pane-input-sent".length +
			guard;
		expect(worstCaseCommand).toBeLessThan(TMUX_COMMAND_BYTES);
	});
});

describe("the deadline is a real budget, and it comes from admission", () => {
	it("sends nothing once aborted or with a spent budget, and stops before a delay it cannot afford", async () => {
		expect(await executeTmuxPaneInput(program(TEXT), SOCKET, abortedExecution())).toMatchObject({
			status: "not-started",
			reason: "deadline-exceeded",
		});
		expect(await executeTmuxPaneInput(program(TEXT), SOCKET, execution(-1))).toMatchObject({
			status: "not-started",
			reason: "deadline-exceeded",
		});
		expect(tmux.sendKeysGuarded).not.toHaveBeenCalled();

		// A delay the budget cannot cover ends the run, keeping the accepted prefix.
		const outcome = await executeTmuxPaneInput(program(submitStages("hi", 5_000)), SOCKET, execution(20));
		expect(tmux.sendKeysGuarded).toHaveBeenCalledTimes(1);
		expect(outcome).toMatchObject({ status: "partial", acceptedThrough: 1, reason: "deadline-exceeded" });
	});
});

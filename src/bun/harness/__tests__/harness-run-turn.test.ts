import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { harnessTaskDataDir } from "../../../shared/project-storage";
import { setOwnHarnessEnabled } from "../../harness-visibility";
import type { HarnessAccountWorker } from "../account-worker";
import { LEDGER_FILE, readLedger } from "../ledger";
import { LOCK_FILE, LOCK_TOUCH_MS, markDev3HostThread } from "../lock";

markDev3HostThread();
import type { HarnessTurnRequest, HarnessTurnResult } from "../protocol";
import { recordHarnessShutdown, runHarnessTaskTurn } from "../run-turn";

const settled = (request: HarnessTurnRequest): HarnessTurnResult =>
	({ runId: request.runId, outcome: "settled", piVersion: "1.7.0" }) as HarnessTurnResult;

function fakeWorker(during: (request: HarnessTurnRequest, aborted: Promise<string>) => Promise<HarnessTurnResult>) {
	let onAbort: (runId: string) => void = () => {};
	const aborted = new Promise<string>((resolve) => {
		onAbort = resolve;
	});
	const abort = vi.fn((runId: string) => onAbort(runId));
	const worker = { piVersion: "1.7.0", abort, runTurn: (request: HarnessTurnRequest) => during(request, aborted) };
	return { worker: worker as unknown as HarnessAccountWorker, abort };
}

function setup(worker: HarnessAccountWorker) {
	const dev3Home = mkdtempSync(join(tmpdir(), "harness-run-turn-"));
	const project = { path: join(dev3Home, "project") };
	const task = { id: "t1", worktreePath: join(dev3Home, "wt") };
	return { dir: harnessTaskDataDir(dev3Home, project, task.id), turn: { dev3Home, project, task, worker, prompt: "hi" } };
}

afterEach(() => {
	setOwnHarnessEnabled(false);
	vi.useRealTimers();
});

describe("runHarnessTaskTurn", () => {
	it("records an intentional shutdown before the worker returns and drops the reservation afterwards", async () => {
		setOwnHarnessEnabled(true);
		const { worker } = fakeWorker(async (request) => {
			recordHarnessShutdown();
			return settled(request);
		});
		const { dir, turn } = setup(worker);
		const { runId } = await runHarnessTaskTurn(turn);
		recordHarnessShutdown();
		expect(readLedger(dir)).toMatchObject([
			{ type: "run-start", runId },
			{ type: "recovery", runId, state: "shutdown" },
			{ type: "run-end", runId },
		]);
	});

	it("refuses while the own harness is off and writes nothing", async () => {
		const { worker } = fakeWorker(async (request) => settled(request));
		const { dir, turn } = setup(worker);
		await expect(runHarnessTaskTurn(turn)).rejects.toMatchObject({ name: "HarnessUnavailableError", reason: "disabled" });
		expect(existsSync(dir)).toBe(false);
	});

	it("aborts its turn when another dev3 has taken the run lock over", async () => {
		setOwnHarnessEnabled(true);
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		const { worker, abort } = fakeWorker(async (request, aborted) => {
			writeFileSync(join(dir, LOCK_FILE), JSON.stringify({ pid: 1, instance: "other", runId: "theirs", startedAt: "x" }));
			vi.advanceTimersByTime(LOCK_TOUCH_MS);
			await aborted;
			return { ...settled(request), outcome: "interrupted" } as HarnessTurnResult;
		});
		const { dir, turn } = setup(worker);
		const result = await runHarnessTaskTurn(turn);
		expect(abort).toHaveBeenCalledTimes(1);
		expect(result.error).toBe("another dev3 took over this task's run lock");
		// Theirs now: releasing must not delete it.
		expect(existsSync(join(dir, LOCK_FILE))).toBe(true);
	});

	it("still returns the turn when its run-end cannot be written", async () => {
		setOwnHarnessEnabled(true);
		const { worker } = fakeWorker(async (request) => {
			rmSync(join(dir, LEDGER_FILE));
			mkdirSync(join(dir, LEDGER_FILE));
			return settled(request);
		});
		const { dir, turn } = setup(worker);
		const result = await runHarnessTaskTurn(turn);
		expect(result.outcome).toBe("settled");
		expect(result.error).toMatch(/^the run ledger could not be written/);
		expect(existsSync(join(dir, LOCK_FILE))).toBe(false);
	});
});

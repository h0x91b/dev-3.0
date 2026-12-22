import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionDevEvent, ExtensionDevOutcome } from "../../../shared/extension-dev";

const DEV3_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/extension-dev-session`);
vi.mock("../../paths", () => ({ DEV3_HOME, OPS_DIR: `${DEV3_HOME}/ops` }));
vi.mock("../../file-lock", () => ({ withFileLock: async <T>(_path: string, fn: () => Promise<T>): Promise<T> => fn() }));

import { recordExtensionFailureReport, resetExtensionFailuresForTests } from "../../extension-failures";
import { recordExtensionLoaded, recordExtensionRendered, resetExtensionRunsForTests } from "../../extension-runs";
import { ExtensionDevSession } from "../session";

const SOURCE = `${DEV3_HOME}-source`;
let events: ExtensionDevEvent[] = [];
let windows = 1;
let now = 0;
const reload = vi.fn();

const outcomes = () => events.filter((event): event is ExtensionDevOutcome => event.event === "outcome");
const summary = () => outcomes().map(({ revision, result }) => `${revision} ${result}`);

function write(bundle: string, manifest: Record<string, unknown> = {}): void {
	mkdirSync(SOURCE, { recursive: true });
	writeFileSync(`${SOURCE}/dev3-extension.json`, JSON.stringify({ id: "demo", name: "Demo", version: "1.0.0", publisher: "P", engines: { dev3: "^1.0.0" }, main: "index.js", contributes: { boardViews: [{ id: "main", label: "Demo" }] }, ...manifest }));
	writeFileSync(`${SOURCE}/index.js`, bundle);
}

async function ticks(session: ExtensionDevSession, count: number): Promise<void> {
	for (let i = 0; i < count; i++) {
		now += 250;
		await session.tick();
	}
}

/** What a window does with the version on disk: runs it and draws its view. */
async function windowRuns(session: ExtensionDevSession): Promise<string> {
	const [{ codeHash }] = (await session.status()).extensions;
	recordExtensionLoaded("demo", codeHash, false);
	recordExtensionRendered("demo", codeHash, "demo:main");
	return codeHash!;
}

async function started(): Promise<ExtensionDevSession> {
	const session = new ExtensionDevSession({ source: SOURCE, emit: (event) => void events.push(event), windows: () => windows, reload, locateSyntaxError: () => "index.js:2:1: nope", now: () => now });
	await session.start();
	return session;
}

beforeEach(() => {
	for (const dir of [DEV3_HOME, SOURCE]) rmSync(dir, { recursive: true, force: true });
	mkdirSync(DEV3_HOME, { recursive: true });
	resetExtensionRunsForTests();
	resetExtensionFailuresForTests();
	events = [];
	windows = 1;
	now = 0;
	reload.mockClear();
});

describe("dev3 extension dev: success, failure, edit and recovery", () => {
	it("gives each version one outcome", async () => {
		write("export default 1;");
		const session = await started();
		expect(session.targetViewId).toBe("demo:main");
		await windowRuns(session);
		await ticks(session, 6);

		write("export default 2;");
		await ticks(session, 2);
		const { codeHash } = (await session.status()).extensions[0];
		recordExtensionFailureReport({ extensionId: "demo", kind: "load", message: "Unexpected token", codeHash: codeHash!, unloaded: true });
		await ticks(session, 6);
		expect((await session.status()).extensions[0]).toMatchObject({ verdict: "problem" });

		write("export default 3;");
		await ticks(session, 2);
		await windowRuns(session);
		await ticks(session, 6);

		expect(summary()).toEqual(["1 ok", "2 failed", "3 ok"]);
		expect(outcomes()[1].failure?.message).toBe("Unexpected token (index.js:2:1: nope)");
		expect(reload).toHaveBeenCalledTimes(3);
	});

	it("names a version that was replaced before it could be judged", async () => {
		write("export default 1;");
		const session = await started();
		write("export default 2;");
		await ticks(session, 2);
		await windowRuns(session);
		await ticks(session, 6);
		expect(summary()).toEqual(["1 superseded", "2 ok"]);
	});

	it("never reads as running between a save and its outcome", async () => {
		write("export default 1;");
		const session = await started();
		await windowRuns(session);
		await ticks(session, 6);
		expect((await session.status()).extensions[0].verdict).toBe("ok");
		write("export default 2;");
		expect((await session.status()).extensions[0].verdict).toBe("pending");
	});

	it("refuses a broken manifest and recovers once it is fixed", async () => {
		write("export default 1;");
		const session = await started();
		await windowRuns(session);
		await ticks(session, 6);
		writeFileSync(`${SOURCE}/dev3-extension.json`, "{");
		await ticks(session, 3);
		expect((await session.status()).extensions[0]).toMatchObject({ state: "invalid", verdict: "problem" });
		write("export default 2;");
		await ticks(session, 2);
		await windowRuns(session);
		await ticks(session, 6);
		expect(summary()).toEqual(["1 ok", "2 invalid", "3 ok"]);
	});

	it("says once that no window is open, and gives no outcome without one", async () => {
		windows = 0;
		write("export default 1;");
		const session = await started();
		await ticks(session, 200);
		expect(events).toEqual([expect.objectContaining({ event: "waiting" })]);
	});

	it("says an agent-only extension is not run here", async () => {
		write("", { main: undefined, agent: "agent.js", engines: { dev3: "^1.4.0" }, contributes: {} });
		writeFileSync(`${SOURCE}/agent.js`, "export default () => {};");
		await started();
		expect(outcomes()).toEqual([expect.objectContaining({ result: "unsupported", agentNotRun: true })]);
	});
});

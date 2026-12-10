import { beforeEach, describe, expect, it, vi } from "vitest";

// Uninstall must never touch a real extensions folder from a test.
vi.mock("../extensions", async (importOriginal) => ({ ...(await importOriginal<typeof import("../extensions")>()), removeExtension: vi.fn(async () => {}) }));
import { EXTENSION_FAILURE_HISTORY_LIMIT, EXTENSION_FAILURE_RECORD_LIMIT, normalizeExtensionFailureReport } from "../../shared/extension-failures";
import { getExtensionFailures, markExtensionLoaded, recordExtensionFailureReport, resetExtensionFailuresForTests } from "../extension-failures";
import { extensionsHandlers } from "../rpc-handlers/extensions";
import { setPushMessage } from "../rpc-handlers/shared-pure";
import { runAsRemoteRpc } from "../rpc-origin";

const push = vi.fn();

beforeEach(() => {
	resetExtensionFailuresForTests();
	push.mockReset();
	setPushMessage(push);
});

const render = { extensionId: "focus-list", kind: "render", message: "boom", slot: "boardViews", itemId: "focus-list:focus", stack: "Error: boom\n    at View" } as const;

describe("extension failure state", () => {
	it("keeps the current failure and a history per extension", () => {
		recordExtensionFailureReport({ extensionId: "focus-list", kind: "load", message: "syntax error" }, new Date("2026-12-09T10:00:00Z"));
		recordExtensionFailureReport(render, new Date("2026-12-09T10:01:00Z"));
		const record = getExtensionFailures()["focus-list"];
		expect(record.current).toMatchObject({ kind: "render", message: "boom", slot: "boardViews", itemId: "focus-list:focus", stack: expect.stringContaining("at View"), count: 1, at: "2026-12-09T10:01:00.000Z" });
		expect(record.history.map((event) => event.kind)).toEqual(["load", "render"]);
	});

	it("collapses a repeat of the latest failure into a count instead of filling the history", () => {
		recordExtensionFailureReport(render, new Date("2026-12-09T10:00:00Z"));
		recordExtensionFailureReport(render, new Date("2026-12-09T10:05:00Z"));
		const record = getExtensionFailures()["focus-list"];
		expect(record.history).toHaveLength(1);
		expect(record.current).toMatchObject({ count: 2, at: "2026-12-09T10:00:00.000Z", lastAt: "2026-12-09T10:05:00.000Z" });
	});

	it("bounds the history and the number of extensions it remembers", () => {
		for (let i = 0; i < EXTENSION_FAILURE_HISTORY_LIMIT + 5; i++) recordExtensionFailureReport({ ...render, message: `boom ${i}` });
		const history = getExtensionFailures()["focus-list"].history;
		expect(history).toHaveLength(EXTENSION_FAILURE_HISTORY_LIMIT);
		expect(history[history.length - 1]?.message).toBe(`boom ${EXTENSION_FAILURE_HISTORY_LIMIT + 4}`);

		for (let i = 0; i < EXTENSION_FAILURE_RECORD_LIMIT; i++) recordExtensionFailureReport({ ...render, extensionId: `ext-${i}` });
		const failures = getExtensionFailures();
		expect(Object.keys(failures)).toHaveLength(EXTENSION_FAILURE_RECORD_LIMIT);
		expect(failures["focus-list"]).toBeUndefined();
	});

	it("a clean load ends the current failure and keeps the history", () => {
		recordExtensionFailureReport(render);
		expect(markExtensionLoaded("focus-list")).toBe(true);
		const record = getExtensionFailures()["focus-list"];
		expect(record.current).toBeNull();
		expect(record.history).toHaveLength(1);
		expect(markExtensionLoaded("focus-list")).toBe(false);
	});

	it("drops a malformed report and clips oversized text", () => {
		expect(normalizeExtensionFailureReport({ ...render, extensionId: "builtin" })).toBeNull();
		expect(normalizeExtensionFailureReport({ ...render, extensionId: "../etc" })).toBeNull();
		expect(normalizeExtensionFailureReport({ ...render, kind: "nonsense" })).toBeNull();
		expect(normalizeExtensionFailureReport(null)).toBeNull();
		const clipped = normalizeExtensionFailureReport({ ...render, message: "x".repeat(10_000), stack: 42 });
		expect(clipped?.message.length).toBeLessThan(2_100);
		expect(clipped).not.toHaveProperty("stack");
	});
});

describe("extension failure RPC", () => {
	it("records a report, pushes only that extension's record to every window, and serves it back", async () => {
		recordExtensionFailureReport({ ...render, extensionId: "other" });
		await extensionsHandlers.reportExtensionFailure(render);
		expect(push).toHaveBeenCalledWith("extensionFailuresChanged", { extensionId: "focus-list", record: expect.objectContaining({ current: expect.objectContaining({ kind: "render" }) }) });
		expect((await extensionsHandlers.getExtensionFailures())["focus-list"].current?.message).toBe("boom");

		push.mockReset();
		await extensionsHandlers.reportExtensionLoaded({ id: "focus-list" });
		expect(push).toHaveBeenCalledTimes(1);
		expect((await extensionsHandlers.getExtensionFailures())["focus-list"].current).toBeNull();
	});

	it("pushes nothing for a malformed report or a load that ends no failure", async () => {
		await extensionsHandlers.reportExtensionFailure({ kind: "render" });
		await extensionsHandlers.reportExtensionLoaded({ id: "focus-list" });
		expect(push).not.toHaveBeenCalled();
	});

	it("forgets an extension's failures when it is removed, and tells every window", async () => {
		await extensionsHandlers.reportExtensionFailure(render);
		push.mockReset();
		await extensionsHandlers.uninstallExtension({ id: "focus-list" });
		expect(getExtensionFailures()["focus-list"]).toBeUndefined();
		expect(push).toHaveBeenCalledWith("extensionFailuresChanged", { extensionId: "focus-list", record: null });
	});

	it("accepts reports from a remote browser, which runs trusted extensions too", async () => {
		await runAsRemoteRpc(() => extensionsHandlers.reportExtensionFailure(render));
		expect(getExtensionFailures()["focus-list"]).toBeDefined();
	});
});

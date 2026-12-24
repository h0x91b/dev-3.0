// The "agent-to-agent message popups" setting gates only the popup push; other
// notifications, queued or live, are unaffected. Driven through the real save handler.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GlobalSettings } from "../../../shared/types";

// A dev3 home of this file's own inside the run root: other suites share the run's HOME.
const { home } = await vi.hoisted(async () => {
	const { requireTestSandbox } = await import("../../../../test-isolation");
	const { mkdtempSync } = await import("node:fs");
	const { join } = await import("node:path");
	const home = mkdtempSync(join(requireTestSandbox(), "agent-message-toasts-"));
	process.env.DEV3_HOME = home;
	return { home };
});

vi.mock("electrobun/bun", () => ({
	PATHS: { VIEWS_FOLDER: "/fake-bundle/Resources/app/views/" },
	Utils: { showNotification: vi.fn(), quit: vi.fn() },
	Updater: {},
}));

// shared.ts imports bun:ffi at top level (objc helpers) — stub it for Node.
vi.mock("bun:ffi", () => ({
	dlopen: vi.fn(() => ({ symbols: {} })),
	FFIType: { ptr: "ptr", function: "function", i32: "i32", void: "void" },
	JSCallback: class {
		ptr = 1;
		close() {}
	},
	CString: class {},
}));

const {
	pushAgentMessage,
	pushCliToast,
	pushCliAttention,
	setPushMessage,
	setStreamerPrivacy,
	setTerminalFocus,
	_resetWatchedNotificationState,
} = await import("../shared");
const { settingsConfigHandlers } = await import("../settings-config");
const { loadSettings } = await import("../../settings");

const settingsPath = join(home, "settings.json");
const push = vi.fn();

/** Save as the Settings screen does: the whole snapshot, with `undefined` keys lost on the wire. */
async function save(change: Partial<GlobalSettings>): Promise<void> {
	const snapshot = { ...(await loadSettings()), experimentalOwnHarness: false, ...change };
	await settingsConfigHandlers.saveGlobalSettings(JSON.parse(JSON.stringify(snapshot)));
}

/** Everything pushed to the windows, minus the settings echo of each save. */
function popups() {
	return push.mock.calls.filter(([name]) => name !== "globalSettingsUpdated");
}

function message(preview: string) {
	return { taskId: "task-1", projectId: "proj-1", toSeq: 2, toTitle: "To", fromSeq: 1, preview };
}

const toast = { taskId: "task-1", projectId: "proj-1", message: "note", level: "info" as const };
const attention = { taskId: "task-1", projectId: "proj-1", reason: "look" };

beforeEach(() => {
	vi.spyOn(Bun, "write").mockImplementation(async (target, data) => {
		writeFileSync(String(target), String(data));
		return 0;
	});
	writeFileSync(settingsPath, "{}");
	push.mockClear();
	_resetWatchedNotificationState();
	setPushMessage(push);
	setStreamerPrivacy({ streamerMode: false, sensitiveProjectIds: [] });
});

describe("agent-to-agent message popups setting", () => {
	it.each([undefined, true])("delivers the popup when the setting is %s", async (agentMessageToasts) => {
		await save({ agentMessageToasts });

		pushAgentMessage(message("hello"));

		expect(popups()).toEqual([["agentMessage", message("hello")]]);
	});

	it("drops a burst while off", async () => {
		await save({ agentMessageToasts: false });

		for (const preview of ["one", "two", "three"]) pushAgentMessage(message(preview));

		expect(popups()).toEqual([]);
	});

	it("never replays a message dropped during Focus Mode", async () => {
		await save({ focusMode: true });
		await save({ agentMessageToasts: false });
		pushAgentMessage(message("hidden"));

		await save({ agentMessageToasts: undefined });
		await save({ focusMode: false });

		expect(popups()).toEqual([]);
	});

	it("drops a message queued while on and keeps the rest of the queue", async () => {
		await save({ focusMode: true });
		pushAgentMessage(message("queued"));
		pushCliToast(toast);

		await save({ agentMessageToasts: false });
		await save({ focusMode: false });

		expect(popups()).toEqual([["cliToast", toast]]);
	});

	it("does not bring a queued message back when turned off and on during Focus Mode", async () => {
		await save({ focusMode: true });
		pushAgentMessage(message("queued"));
		pushCliToast(toast);

		await save({ agentMessageToasts: false });
		await save({ agentMessageToasts: undefined });
		await save({ focusMode: false });

		expect(popups()).toEqual([["cliToast", toast]]);
	});

	it("drops the queued message when one save turns popups off and ends Focus Mode", async () => {
		await save({ focusMode: true });
		pushAgentMessage(message("queued"));
		pushCliToast(toast);

		await save({ agentMessageToasts: false, focusMode: false });

		expect(popups()).toEqual([["cliToast", toast]]);
	});

	it("drops a message queued while the off save is still writing", async () => {
		setTerminalFocus(true);
		let reached!: () => void;
		let release!: () => void;
		const writing = new Promise<void>((resolve) => { reached = resolve; });
		const released = new Promise<void>((resolve) => { release = resolve; });
		vi.spyOn(Bun, "write").mockImplementationOnce(async (target, data) => {
			reached();
			await released;
			writeFileSync(String(target), String(data));
			return 0;
		});

		const off = save({ agentMessageToasts: false });
		await writing;
		pushAgentMessage(message("late"));
		pushCliToast(toast);
		release();
		await off;
		setTerminalFocus(false);

		expect(popups()).toEqual([["cliToast", toast]]);
	});

	it("removes the stored key once turned back on", async () => {
		await save({ agentMessageToasts: false });

		await save({ agentMessageToasts: undefined });

		expect(JSON.parse(readFileSync(settingsPath, "utf-8"))).not.toHaveProperty("agentMessageToasts");
	});

	it("leaves toasts and attention untouched while off", async () => {
		await save({ agentMessageToasts: false });

		pushCliToast(toast);
		pushCliAttention(attention);

		expect(popups()).toEqual([["cliToast", toast], ["cliAttention", attention]]);
	});

	it("shows only new messages once turned back on", async () => {
		await save({ agentMessageToasts: false });
		pushAgentMessage(message("old"));

		await save({ agentMessageToasts: undefined });
		pushAgentMessage(message("new"));

		expect(popups()).toEqual([["agentMessage", message("new")]]);
	});
});

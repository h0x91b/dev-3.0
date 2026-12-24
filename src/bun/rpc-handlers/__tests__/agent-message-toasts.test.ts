// The "agent-to-agent message popups" setting gates only the popup push; other
// notifications, queued or live, are unaffected.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ settings: {} as { agentMessageToasts?: boolean } }));

vi.mock("../../settings", () => ({ loadSettingsSync: vi.fn(() => mocks.settings) }));

vi.mock("electrobun/bun", () => ({
	PATHS: { VIEWS_FOLDER: "/fake-bundle/Resources/app/views/" },
	Utils: { showNotification: vi.fn() },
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

vi.mock("../../native-notifications", () => ({
	postNativeTaskNotification: vi.fn(() => false),
}));

const {
	pushAgentMessage,
	pushCliToast,
	pushCliAttention,
	setPushMessage,
	setFocusMode,
	setStreamerPrivacy,
	_resetWatchedNotificationState,
} = await import("../shared");

const push = vi.fn();

function message(preview: string) {
	return { taskId: "task-1", projectId: "proj-1", toSeq: 2, toTitle: "To", fromSeq: 1, preview };
}

const toast = { taskId: "task-1", projectId: "proj-1", message: "note", level: "info" as const };
const attention = { taskId: "task-1", projectId: "proj-1", reason: "look" };

beforeEach(() => {
	mocks.settings = {};
	push.mockClear();
	_resetWatchedNotificationState();
	setPushMessage(push);
	setStreamerPrivacy({ streamerMode: false, sensitiveProjectIds: [] });
});

describe("agent-to-agent message popups setting", () => {
	it.each([undefined, true])("delivers the popup when the setting is %s", (agentMessageToasts) => {
		mocks.settings = { agentMessageToasts };

		pushAgentMessage(message("hello"));

		expect(push).toHaveBeenCalledWith("agentMessage", message("hello"));
	});

	it("drops a burst while off", () => {
		mocks.settings = { agentMessageToasts: false };

		for (const preview of ["one", "two", "three"]) pushAgentMessage(message(preview));

		expect(push).not.toHaveBeenCalled();
	});

	it("never replays a message dropped during Focus Mode", () => {
		setFocusMode(true);
		mocks.settings = { agentMessageToasts: false };
		pushAgentMessage(message("hidden"));

		mocks.settings = {};
		setFocusMode(false);

		expect(push).not.toHaveBeenCalled();
	});

	it("drops a message queued while on and keeps the rest of the queue", () => {
		setFocusMode(true);
		pushAgentMessage(message("queued"));
		pushCliToast(toast);

		mocks.settings = { agentMessageToasts: false };
		setFocusMode(false);

		expect(push.mock.calls).toEqual([["cliToast", toast]]);
	});

	it("leaves toasts and attention untouched while off", () => {
		mocks.settings = { agentMessageToasts: false };

		pushCliToast(toast);
		pushCliAttention(attention);

		expect(push.mock.calls).toEqual([["cliToast", toast], ["cliAttention", attention]]);
	});

	it("shows only new messages once turned back on", () => {
		mocks.settings = { agentMessageToasts: false };
		pushAgentMessage(message("old"));

		mocks.settings = {};
		pushAgentMessage(message("new"));

		expect(push.mock.calls).toEqual([["agentMessage", message("new")]]);
	});
});

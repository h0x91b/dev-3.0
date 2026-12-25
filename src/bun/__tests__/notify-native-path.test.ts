// Verifies that task notifications prefer the native shim: when it accepts the
// notification, the legacy Electrobun path must NOT fire. Neither path may ever
// push task navigation — an OS notification click only foregrounds the app.
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Task } from "../../shared/types";

vi.mock("electrobun/bun", () => ({
	PATHS: {
		VIEWS_FOLDER: "/fake-bundle/Resources/app/views/",
	},
	Utils: {
		showNotification: vi.fn(),
	},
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

vi.mock("../native-notifications", () => ({
	postNativeTaskNotification: vi.fn(() => false),
	encodeTaskNotificationIdentifier: vi.fn(),
	decodeTaskNotificationIdentifier: vi.fn(),
	initNativeNotifications: vi.fn(() => false),
	_resetNativeNotificationsForTests: vi.fn(),
}));

const { Utils } = await import("electrobun/bun");
const { postNativeTaskNotification } = await import("../native-notifications");
const {
	notifyWatchedTaskStatusChange,
	notifyFromCliDesktop,
	_resetWatchedNotificationState,
	setPushMessage,
	setTerminalFocus,
	setFocusMode,
	queueTerminalFocusToast,
	pushCliToast,
	pushAgentClosedTask,
	pushCliAttention,
	pushCliShowImage,
	pushCliShowArtifact,
	setStreamerPrivacy,
} = await import("../rpc-handlers/shared");

function makeTask(overrides?: Partial<Task>): Task {
	return {
		id: "task-1",
		projectId: "proj-1",
		seq: 42,
		description: "desc",
		customTitle: "Fix bug",
		status: "in-progress",
		createdAt: 0,
		updatedAt: 0,
		watched: true,
		...overrides,
	} as Task;
}

beforeEach(() => {
	vi.mocked(Utils.showNotification).mockClear();
	vi.mocked(postNativeTaskNotification).mockReset();
	_resetWatchedNotificationState();
	setPushMessage(() => {});
	setStreamerPrivacy({ streamerMode: false, sensitiveProjectIds: [] });
});

describe("native notification channel routing", () => {
	it("skips the legacy path and never pushes task navigation when the shim posts", () => {
		vi.mocked(postNativeTaskNotification).mockReturnValue(true);
		const push = vi.fn();
		setPushMessage(push);

		notifyWatchedTaskStatusChange(makeTask(), "in-progress", "review-by-user", "MyProject");

		expect(postNativeTaskNotification).toHaveBeenCalledWith({
			taskId: "task-1",
			projectId: "proj-1",
			title: "#42 Fix bug",
			subtitle: "MyProject",
			body: "In Progress → Review By User",
			silent: true,
		});
		expect(Utils.showNotification).not.toHaveBeenCalled();
		expect(push.mock.calls.map(([name]) => name)).toEqual(["webNotification"]);
	});

	it("writes a quoted reference as its chip reads: nothing in a notification is a link", () => {
		vi.mocked(postNativeTaskNotification).mockReturnValue(true);
		const push = vi.fn();
		setPushMessage(push);

		notifyFromCliDesktop({ task: makeTask(), body: "The agent asks: merge <pr:7> of <seq:3>?", projectName: "MyProject" });

		const body = "The agent asks: merge pr:7 of seq:3?";
		expect(postNativeTaskNotification).toHaveBeenCalledWith(expect.objectContaining({ body }));
		expect(push).toHaveBeenCalledWith("webNotification", expect.objectContaining({ body }));
	});

	it("still mirrors a web notification to remote clients when the shim posts", () => {
		vi.mocked(postNativeTaskNotification).mockReturnValue(true);
		const push = vi.fn();
		setPushMessage(push);

		notifyFromCliDesktop({ task: makeTask(), body: "done", projectName: "MyProject" });

		expect(push).toHaveBeenCalledWith("webNotification", expect.objectContaining({ taskId: "task-1", body: "done" }));
	});

	it("falls back to the legacy path without any click navigation when the shim declines", () => {
		vi.mocked(postNativeTaskNotification).mockReturnValue(false);
		const push = vi.fn();
		setPushMessage(push);

		notifyWatchedTaskStatusChange(makeTask(), "in-progress", "review-by-user", "MyProject");

		expect(Utils.showNotification).toHaveBeenCalledWith({
			title: "#42 Fix bug",
			body: "In Progress → Review By User",
			subtitle: "MyProject",
			silent: true,
		});
		expect(push.mock.calls.map(([name]) => name)).toEqual(["webNotification"]);
	});

	it("queues native and web notifications until terminal focus or persistent Focus Mode ends", () => {
		for (const [name, suppress] of [["terminal focus", setTerminalFocus], ["Focus Mode", setFocusMode]] as const) {
			const push = vi.fn();
			setPushMessage(push);
			vi.mocked(postNativeTaskNotification).mockReset().mockReturnValue(true);
			suppress(true);

			notifyFromCliDesktop({ task: makeTask(), body: "done", projectName: "MyProject" });

			expect(postNativeTaskNotification, name).not.toHaveBeenCalled();
			expect(push, name).not.toHaveBeenCalled();

			suppress(false);

			expect(postNativeTaskNotification, name).toHaveBeenCalledWith(expect.objectContaining({ body: "done" }));
			expect(push, name).toHaveBeenCalledWith("webNotification", expect.objectContaining({ body: "done" }));
		}
	});

	it("flushes queued CLI toasts after terminal focus ends", () => {
		const push = vi.fn();
		setPushMessage(push);
		setTerminalFocus(true);
		const payload = {
			taskId: "task-1",
			projectId: "proj-1",
			message: "build done",
			level: "success" as const,
			taskSeq: 42,
			taskTitle: "Fix bug",
			projectName: "MyProject",
		};

		queueTerminalFocusToast(payload);
		expect(push).not.toHaveBeenCalled();

		setTerminalFocus(false);

		expect(push).toHaveBeenCalledWith("cliToast", payload);
	});

	it("flushes mixed notification types in arrival order with their task targets", () => {
		const push = vi.fn();
		setPushMessage(push);
		setFocusMode(true);

		pushCliToast({ taskId: "task-1", projectId: "proj-1", message: "toast", level: "info" });
		pushCliShowImage({ taskId: "task-1", projectId: "proj-1", images: [], newCount: 1 });
		pushCliAttention({ taskId: "task-2", projectId: "project-1", reason: "attention" });
		pushCliShowArtifact({ taskId: "task-2", projectId: "proj-1", artifacts: [], newCount: 1, dev3Agent: false });

		expect(push).not.toHaveBeenCalled();
		setFocusMode(false);

		expect(push.mock.calls.map(([name]) => name)).toEqual([
			"cliToast",
			"cliShowImage",
			"cliAttention",
			"cliShowArtifact",
		]);
		expect(push).toHaveBeenCalledWith("cliShowImage", expect.objectContaining({ taskId: "task-1" }));
		expect(push).toHaveBeenCalledWith("cliAttention", { taskId: "task-2", projectId: "project-1", reason: "attention" });
	});

	it("keeps queued notifications hidden until every suppression source ends", () => {
		const push = vi.fn();
		setPushMessage(push);
		setTerminalFocus(true);
		setFocusMode(true);

		pushCliAttention({ taskId: "task-1", projectId: "project-1", reason: "still busy" });
		setTerminalFocus(false);
		expect(push).not.toHaveBeenCalled();

		setFocusMode(false);
		expect(push).toHaveBeenCalledWith("cliAttention", { taskId: "task-1", projectId: "project-1", reason: "still busy" });
	});
});

// A project the user flagged `sensitive` goes silent while streamer mode is on:
// the event is DROPPED, not queued, so it cannot resurface once the mode goes off.
describe("sensitive projects are silenced while streamer mode is on", () => {
	it("drops the OS notification and its web mirror", () => {
		vi.mocked(postNativeTaskNotification).mockReturnValue(true);
		const push = vi.fn();
		setPushMessage(push);
		setStreamerPrivacy({ streamerMode: true, sensitiveProjectIds: ["proj-1"] });

		notifyWatchedTaskStatusChange(makeTask(), "in-progress", "review-by-user", "MyProject");

		expect(postNativeTaskNotification).not.toHaveBeenCalled();
		expect(Utils.showNotification).not.toHaveBeenCalled();
		expect(push).not.toHaveBeenCalled();
	});

	it("drops CLI toasts, attention badges, images and artifacts of that project", () => {
		const push = vi.fn();
		setPushMessage(push);
		setStreamerPrivacy({ streamerMode: true, sensitiveProjectIds: ["proj-1"] });

		pushCliToast({ taskId: "task-1", projectId: "proj-1", message: "hi", level: "info" });
		pushCliAttention({ taskId: "task-1", projectId: "proj-1", reason: "look" });
		pushCliShowImage({ taskId: "task-1", projectId: "proj-1", images: [], newCount: 1 });
		pushCliShowArtifact({ taskId: "task-1", projectId: "proj-1", artifacts: [], newCount: 1, dev3Agent: false });

		expect(push).not.toHaveBeenCalled();
	});

	it("leaves other projects alone, and does nothing when the flag is set but streamer mode is off", () => {
		const push = vi.fn();
		setPushMessage(push);
		setStreamerPrivacy({ streamerMode: true, sensitiveProjectIds: ["proj-other"] });
		pushCliToast({ taskId: "task-1", projectId: "proj-1", message: "hi", level: "info" });
		expect(push).toHaveBeenCalledWith("cliToast", expect.objectContaining({ projectId: "proj-1" }));

		vi.mocked(postNativeTaskNotification).mockReturnValue(true);
		setStreamerPrivacy({ streamerMode: false, sensitiveProjectIds: ["proj-1"] });
		notifyWatchedTaskStatusChange(makeTask(), "in-progress", "review-by-user", "MyProject");
		expect(postNativeTaskNotification).toHaveBeenCalled();
	});

	it("drops the notification instead of queueing it behind focus mode", () => {
		const push = vi.fn();
		setPushMessage(push);
		setStreamerPrivacy({ streamerMode: true, sensitiveProjectIds: ["proj-1"] });
		setFocusMode(true);

		pushCliAttention({ taskId: "task-1", projectId: "proj-1", reason: "look" });
		setFocusMode(false);

		expect(push).not.toHaveBeenCalled();
	});
});

describe("a task closed without an approval dialog", () => {
	const closed = {
		taskId: "task-1", projectId: "proj-1", seq: 42, title: "Fix bug", status: "completed" as const,
		by: { kind: "task" as const, taskId: "task-9", projectId: "proj-2", seq: 9, title: "Coordinate" },
	};

	it("is pushed at once, held while Focus Mode is on, and released when it ends", () => {
		const push = vi.fn();
		setPushMessage(push);
		pushAgentClosedTask(closed);
		expect(push).toHaveBeenCalledWith("agentClosedTask", closed);

		push.mockClear();
		setFocusMode(true);
		pushAgentClosedTask(closed);
		expect(push).not.toHaveBeenCalled();
		setFocusMode(false);
		expect(push).toHaveBeenCalledWith("agentClosedTask", closed);
	});

	it("is dropped when either the closed task's or the closer's project is sensitive on camera", () => {
		const push = vi.fn();
		setPushMessage(push);
		for (const sensitive of ["proj-1", "proj-2"]) {
			setStreamerPrivacy({ streamerMode: true, sensitiveProjectIds: [sensitive] });
			pushAgentClosedTask(closed);
		}
		expect(push).not.toHaveBeenCalled();
	});
});

describe("harness tasks hidden by the own-harness setting", () => {
	it("post no notification and push no event while the setting is off", async () => {
		const { setOwnHarnessEnabled, _resetHarnessVisibility } = await import("../harness-visibility");
		_resetHarnessVisibility();
		vi.mocked(postNativeTaskNotification).mockReturnValue(true);
		const push = vi.fn();
		setPushMessage(push);
		const { getPushMessage } = await import("../rpc-handlers/shared");
		const hidden = makeTask({ agentId: "builtin-dev3" });

		notifyFromCliDesktop({ task: hidden, body: "done" });
		getPushMessage()?.("taskUpdated", { projectId: hidden.projectId, task: hidden });
		expect(postNativeTaskNotification).not.toHaveBeenCalled();
		expect(Utils.showNotification).not.toHaveBeenCalled();
		expect(push).not.toHaveBeenCalled();

		setOwnHarnessEnabled(true);
		notifyFromCliDesktop({ task: hidden, body: "done" });
		getPushMessage()?.("taskUpdated", { projectId: hidden.projectId, task: hidden });
		expect(postNativeTaskNotification).toHaveBeenCalledTimes(1);
		expect(push).toHaveBeenCalledWith("taskUpdated", expect.anything());
		_resetHarnessVisibility();
	});
});

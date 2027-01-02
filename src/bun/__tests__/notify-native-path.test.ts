// Verifies that task notifications prefer the native shim: when it accepts the
// notification, the legacy Electrobun path must NOT fire. Neither path may ever
// push task navigation — an OS notification click only foregrounds the app.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { approvalReason, questionReason } from "../../shared/attention-reasons";
import type { Task, TaskStatus } from "../../shared/types";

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
	pushAgentClosedTask,
	pushBranchMerged,
	dropQueuedBranchMerged,
	pushCliAttention,
	setAttentionWords,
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
	it("says dev3's own reasons in the window's language, and never touches what an agent wrote", () => {
		vi.mocked(postNativeTaskNotification).mockReturnValue(true);
		setAttentionWords({ words: { question: "Агент спрашивает: {question}", approval: "Разрешите: {call}", file: "Сохранить {file}?", statuses: { "in-progress": "Агент работает", "review-by-user": "Ваше ревью" } as Record<TaskStatus, string> } });
		notifyWatchedTaskStatusChange(makeTask(), "in-progress", "review-by-user", "P");
		for (const body of [questionReason("Price in $& or {file}?"), approvalReason("write: a.csv"), approvalReason("bash: ls"), "Build done → ship it"]) notifyFromCliDesktop({ task: makeTask(), body });
		expect(vi.mocked(postNativeTaskNotification).mock.calls.map(([sent]) => sent.body)).toEqual([
			"Агент работает → Ваше ревью", "Агент спрашивает: Price in $& or {file}?", "Сохранить a.csv?", "Разрешите: bash: ls", "Build done → ship it",
		]);
	});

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

describe("branchMerged notifications under Focus Mode, immersive fullscreen and silencing", () => {
	const merged = {
		taskId: "task-1",
		projectId: "proj-1",
		taskTitle: "Fix bug",
		branchName: "fix/bug",
		fingerprint: "v1:fix/bug:abc123",
		subject: { seqLabel: "1", projectName: "MyProject", priority: "P3" as const, labels: [], overview: null },
		shouldPrompt: false,
		shouldNotify: true,
	};

	it("pushes immediately when unsuppressed, and holds until Focus Mode or terminal focus ends", () => {
		const push = vi.fn();
		setPushMessage(push);

		pushBranchMerged(merged);
		expect(push).toHaveBeenCalledTimes(1);
		expect(push).toHaveBeenCalledWith("branchMerged", merged);

		for (const [name, suppress] of [["terminal focus", setTerminalFocus], ["Focus Mode", setFocusMode]] as const) {
			push.mockClear();
			suppress(true);

			pushBranchMerged(merged);
			expect(push, name).not.toHaveBeenCalled();

			suppress(false);
			expect(push, name).toHaveBeenCalledTimes(1);
			expect(push, name).toHaveBeenCalledWith("branchMerged", merged);
		}
	});

	it("stays silent for a sensitive project both at enqueue and at flush", () => {
		const push = vi.fn();
		setPushMessage(push);

		setStreamerPrivacy({ streamerMode: true, sensitiveProjectIds: ["proj-1"] });
		setFocusMode(true);
		pushBranchMerged(merged);
		setStreamerPrivacy({ streamerMode: false, sensitiveProjectIds: ["proj-1"] });
		setFocusMode(false);
		expect(push).not.toHaveBeenCalled();

		setFocusMode(true);
		pushBranchMerged(merged);
		setStreamerPrivacy({ streamerMode: true, sensitiveProjectIds: ["proj-1"] });
		setFocusMode(false);
		expect(push).not.toHaveBeenCalled();
	});

	it("drops a held notice when dropQueuedBranchMerged runs before flush", () => {
		const push = vi.fn();
		setPushMessage(push);
		setFocusMode(true);

		pushBranchMerged(merged);
		dropQueuedBranchMerged(merged.taskId);
		setFocusMode(false);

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

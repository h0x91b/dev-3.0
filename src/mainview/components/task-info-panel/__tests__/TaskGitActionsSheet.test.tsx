import { render, screen } from "@testing-library/react";
import TaskGitActionsSheet from "../TaskGitActionsSheet";
import type { TaskBranchStatusController } from "../useTaskBranchStatus";
import { I18nProvider } from "../../../i18n";
import type { Project, Task } from "../../../../shared/types";
import { ACTIVE_STATUSES } from "../../../../shared/types";
import { applyBuiltinPlugins, resetPluginsForTests } from "../../../plugins/runtime";
import { BUILTIN_TASK_HEADER_PLUGIN } from "../../../task-header/builtins";
import type { TaskSessionController } from "../../../task-header/useTaskSession";
import { TaskHeaderProvider } from "../../../task-header/scope";

beforeEach(() => {
	resetPluginsForTests();
	applyBuiltinPlugins([], [BUILTIN_TASK_HEADER_PLUGIN]);
});

const project: Project = {
	id: "p1", name: "Test", path: "/tmp/test", setupScript: "", devScript: "", cleanupScript: "",
	defaultBaseBranch: "main", createdAt: "2025-01-01T00:00:00Z",
};

const reviewed = { number: 2067, url: "https://github.com/h0x91b/dev-3.0/pull/2067" };

function reviewTask(overrides?: Partial<Task>): Task {
	return {
		id: "t1", seq: 1, projectId: "p1", title: "Review", description: "Review", status: "review-by-user",
		baseBranch: "main", worktreePath: "/tmp/wt", branchName: "dev3/task-t1", groupId: null, variantIndex: null,
		agentId: null, configId: null, createdAt: "2025-01-01T00:00:00Z", updatedAt: "2025-01-01T00:00:00Z",
		taskType: "pr-review", foreignCode: true, existingBranch: "mcaldas/fix/x", reviewedPr: reviewed,
		...overrides,
	};
}

const git = {
	baseBranch: "main", branchStatus: null, compareRef: "", displayRef: "", mergeRoute: null,
	handleCommit: vi.fn(), handleCreatePR: vi.fn(), handleMerge: vi.fn(), handleOpenPR: vi.fn(),
	handlePush: vi.fn(), handleRebase: vi.fn(), handleRefreshStatus: vi.fn(), refreshStatusQuietly: vi.fn(),
	refreshingStatus: false, statusError: null, statusLoading: false,
} as unknown as TaskBranchStatusController;

function renderSheet(task: Task, onAction = vi.fn(), sheetProject: Project = project, onOpenInlineDiff?: () => void) {
	render(
		<I18nProvider>
			<TaskHeaderProvider
				value={{
					scope: { task, project: sheetProject, dispatch: vi.fn(), navigate: vi.fn() },
					layout: { compact: false, tight: false, collapsed: true, narrow: true },
					isTaskActive: ACTIVE_STATUSES.includes(task.status), resolvedProject: project,
					git,
					session: {} as TaskSessionController,
					onOpenInlineDiff,
					closeSheet: vi.fn(),
					variants: [],
				}}
			>
				<TaskGitActionsSheet rowClassName="row" onAction={onAction} />
			</TaskHeaderProvider>
		</I18nProvider>,
	);
	return onAction;
}

describe("TaskGitActionsSheet refresh on open", () => {
	it("refreshes git status quietly once per open, never through the toasting button path", () => {
		vi.mocked(git.refreshStatusQuietly).mockClear();
		vi.mocked(git.handleRefreshStatus).mockClear();

		renderSheet(reviewTask());

		expect(git.refreshStatusQuietly).toHaveBeenCalledTimes(1);
		expect(git.handleRefreshStatus).not.toHaveBeenCalled();
	});
});

describe("TaskGitActionsSheet on an Operations task", () => {
	const ops: Project = { ...project, kind: "virtual" };

	it("with an attached repo offers Show diff and no write action", () => {
		renderSheet(reviewTask({ attachedRepo: "/Users/me/repo", reviewedPr: null }), vi.fn(), ops, vi.fn());

		expect(screen.getByRole("button", { name: /Show Diff/ })).toBeInTheDocument();
		expect(screen.getAllByRole("button")).toHaveLength(1);
	});
});

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task, UnsavedWork } from "../../../../shared/types";
import { I18nProvider } from "../../../i18n";

vi.mock("../../../rpc", () => ({ api: { request: { getUnsavedWork: vi.fn(), taskPaneAction: vi.fn() } } }));
vi.mock("../../../toast", () => ({ toast: { error: vi.fn() } }));

import { api } from "../../../rpc";
import { _resetCompletionOffersForTests, offerCompletion, setCompletionOfferStyle, type CompletionOfferAnswer } from "../../../completion-offers";
import TaskCompletionStrip, { COMPLETION_STRIP_ARM_MS, CompletionViewCoveredContext } from "../TaskCompletionStrip";

const project = { id: "p1", name: "Alpha", path: "/a" } as Project;
const worktreeTask = { id: "t1", projectId: "p1", worktreePath: "/wt/t1", branchName: "feat/x", status: "review-by-user" } as Task;
const clean: UnsavedWork = { insertions: 0, deletions: 0, unpushed: 0, ahead: 0 } as UnsavedWork;

function renderStrip(task: Task = worktreeTask) {
	return render(<I18nProvider><TaskCompletionStrip task={task} project={project} variant="chat" /></I18nProvider>);
}

async function offer(kind: "merge" | "agent"): Promise<{ answer: Promise<CompletionOfferAnswer | null> }> {
	let answer!: Promise<CompletionOfferAnswer | null>;
	await act(async () => { answer = offerCompletion({ taskId: "t1", projectId: "p1", kind, branchName: "feat/x" }); });
	return { answer };
}

async function arm() {
	await act(async () => { vi.advanceTimersByTime(COMPLETION_STRIP_ARM_MS + 1); });
}

beforeEach(() => {
	vi.useFakeTimers();
	setCompletionOfferStyle("inline");
	vi.mocked(api.request.getUnsavedWork).mockResolvedValue(clean);
});
afterEach(() => {
	_resetCompletionOffersForTests();
	vi.useRealTimers();
	vi.clearAllMocks();
});

describe("TaskCompletionStrip", () => {
	it("ignores a click that lands before the strip arms", async () => {
		renderStrip();
		const { answer } = await offer("merge");
		await act(async () => {});
		fireEvent.click(screen.getByTestId("task-completion-strip-complete"));
		expect(screen.getByTestId("task-completion-strip")).toBeInTheDocument();
		await arm();
		fireEvent.click(screen.getByTestId("task-completion-strip-complete"));
		await expect(answer).resolves.toBe(true);
	});

	it("gates Complete until the unsaved-work check settles, then shows what would be lost", async () => {
		let release!: (w: UnsavedWork) => void;
		vi.mocked(api.request.getUnsavedWork).mockReturnValue(new Promise((r) => { release = r; }) as never);
		renderStrip();
		await offer("agent");
		await arm();
		const complete = screen.getByTestId("task-completion-strip-complete");
		expect(complete).toHaveAttribute("aria-disabled", "true");
		fireEvent.click(complete);
		await act(async () => release({ ...clean, insertions: 3, deletions: 1 }));
		expect(complete).toHaveAttribute("aria-disabled", "false");
		expect(screen.getByTestId("task-completion-strip")).toBeInTheDocument();
		expect(screen.getByTestId("task-completion-strip-warning")).toHaveTextContent("3");
	});

	describe("an attached repo inside an Operations task's own folder", () => {
		const REPO_A = "/ops/t1/work/wt-a";
		const opsProject = { ...project, kind: "virtual" } as Project;
		const inFolderTask = { ...worktreeTask, worktreePath: "/ops/t1", attachedRepo: REPO_A } as Task;
		const askWithCheck = async (onChecked: (repo: string | null) => void, repo: string | null = REPO_A) => {
			await act(async () => {
				void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", attachedWorktree: { repo, onChecked } });
			});
		};

		it("checks the repo the agent's request saw, says it goes, and reports it checked", async () => {
			const onChecked = vi.fn();
			render(<I18nProvider><TaskCompletionStrip task={inFolderTask} project={opsProject} variant="chat" /></I18nProvider>);
			await askWithCheck(onChecked);
			await act(async () => {});
			expect(api.request.getUnsavedWork).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", expectedAttachedRepo: REPO_A });
			expect(onChecked).toHaveBeenCalledWith(REPO_A);
			expect(screen.getByTestId("task-completion-strip-note").textContent).toContain("If the attached repository is a git worktree, it is removed; its branch is kept.");
		});
	});

	it("holds the first Complete click when the check failed", async () => {
		vi.mocked(api.request.getUnsavedWork).mockRejectedValue(new Error("git gone"));
		renderStrip();
		const { answer } = await offer("merge");
		await arm();
		const complete = screen.getByTestId("task-completion-strip-complete");
		await act(async () => { fireEvent.click(complete); });
		expect(complete).toHaveTextContent("Complete anyway");
		await act(async () => { fireEvent.click(complete); });
		await expect(answer).resolves.toBe(true);
	});

	it("re-checks on Complete and holds when new unsaved work appeared", async () => {
		renderStrip();
		const { answer } = await offer("merge");
		await arm();
		vi.mocked(api.request.getUnsavedWork).mockResolvedValue({ ...clean, insertions: 2, deletions: 0 });
		await act(async () => { fireEvent.click(screen.getByTestId("task-completion-strip-complete")); });
		expect(screen.getByTestId("task-completion-strip-warning")).toHaveTextContent("2");
		expect(screen.getByTestId("task-completion-strip")).toBeInTheDocument();
		await act(async () => { fireEvent.click(screen.getByTestId("task-completion-strip-complete")); });
		await expect(answer).resolves.toBe(true);
	});

	it("opens the warning on the first Complete click when work would be lost, and completes on the second", async () => {
		vi.mocked(api.request.getUnsavedWork).mockResolvedValue({ ...clean, insertions: 3, deletions: 1 });
		render(<I18nProvider><TaskCompletionStrip task={worktreeTask} project={project} variant="overlay" /></I18nProvider>);
		const { answer } = await offer("merge");
		await arm();
		const details = screen.getByTestId("task-completion-strip-details");
		expect(details).toContainElement(screen.getByTestId("task-completion-strip-warning"));
		// At rest it stays one line, so the input row stays visible; the line carries the mark.
		expect(details.className).toContain("hidden");
		expect(screen.getByTestId("task-completion-strip-alert")).toHaveTextContent(/3/);
		await act(async () => { fireEvent.click(screen.getByTestId("task-completion-strip-complete")); });
		expect(screen.getByTestId("task-completion-strip")).toBeInTheDocument();
		expect(details.className).not.toContain("hidden");
		expect(screen.getByTestId("task-completion-strip-alert")).not.toHaveTextContent(/3/);
		expect(screen.getByTestId("task-completion-strip-complete")).toHaveTextContent("Complete anyway");
		await act(async () => { fireEvent.click(screen.getByTestId("task-completion-strip-complete")); });
		await expect(answer).resolves.toBe(true);
	});

	// Two on screen would be two Complete buttons, one of them where nobody looks.
	it("asks in one place: the chat, or the fallback once something covers the chat", async () => {
		const both = (covered: boolean) => (
			<I18nProvider>
				<CompletionViewCoveredContext.Provider value={covered}><TaskCompletionStrip task={worktreeTask} project={project} variant="chat" /></CompletionViewCoveredContext.Provider>
				<TaskCompletionStrip task={worktreeTask} project={project} variant="fallback" />
			</I18nProvider>
		);
		const { rerender } = render(both(false));
		const { answer } = await offer("agent");
		expect(screen.getByTestId("task-completion-strip-pane")).toHaveAttribute("data-variant", "chat");
		rerender(both(true));
		expect(screen.getByTestId("task-completion-strip-pane")).toHaveAttribute("data-variant", "fallback");
		await arm();
		await act(async () => { fireEvent.click(screen.getByTestId("task-completion-strip-complete")); });
		await expect(answer).resolves.toBe(true);
	});

	it("answers an agent request with Keep open as a decline", async () => {
		renderStrip();
		const { answer } = await offer("agent");
		await arm();
		expect(screen.queryByRole("button", { name: "I’ll complete it myself" })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Keep open" }));
		await expect(answer).resolves.toBe(false);
	});

	// Otherwise the merge bar takes the agent bar's place under the pointer with
	// the same two buttons, and the click reads as lost. The agent's ask took the
	// merge offer over when it arrived, so one Keep open is the only answer.
	it("keeps the merge bar on screen when the agent asks, and one Keep open answers both", async () => {
		renderStrip();
		const merge = await offer("merge");
		const bar = screen.getByTestId("task-completion-strip");
		const agent = await offer("agent");
		expect(screen.getByTestId("task-completion-strip")).toBe(bar);
		await arm();
		fireEvent.click(screen.getByRole("button", { name: "Keep open" }));
		await expect(agent.answer).resolves.toBe(false);
		await expect(merge.answer).resolves.toBe(false);
		expect(screen.queryByTestId("task-completion-strip")).not.toBeInTheDocument();
	});
});


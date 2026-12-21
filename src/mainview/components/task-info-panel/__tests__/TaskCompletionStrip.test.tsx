import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task, UnsavedWork } from "../../../../shared/types";
import { I18nProvider } from "../../../i18n";

vi.mock("../../../rpc", () => ({ api: { request: { getUnsavedWork: vi.fn(), taskPaneAction: vi.fn() } } }));
vi.mock("../../../toast", () => ({ toast: { error: vi.fn() } }));

import { api } from "../../../rpc";
import { _resetCompletionOffersForTests, HAND_OFF_FOCUS_MS, isCompletionStripMounted, offerCompletion, setCompletionOfferStyle, startCompletionHandOff, type CompletionOfferAnswer } from "../../../completion-offers";
import TaskCompletionStrip, { COMPLETION_BAR_HOVER_OPEN_MS, COMPLETION_STRIP_ARM_MS, agentPanePlacement } from "../TaskCompletionStrip";
import type { TaskPaneInfo, TaskPaneState } from "../../../../shared/task-panes";
import { clearanceNodes } from "../../../toast-clearance";
import { PANE_STATE_EVENT } from "../../../pane-state-bus";
import { toast } from "../../../toast";

const project = { id: "p1", name: "Alpha", path: "/a" } as Project;
const worktreeTask = { id: "t1", projectId: "p1", worktreePath: "/wt/t1", branchName: "feat/x", status: "review-by-user" } as Task;
const folderTask = { ...worktreeTask, worktreePath: null } as unknown as Task;
const clean: UnsavedWork = { insertions: 0, deletions: 0, unpushed: 0, ahead: 0 } as UnsavedWork;

function renderStrip(task: Task = worktreeTask) {
	return render(<I18nProvider><TaskCompletionStrip task={task} project={project} /></I18nProvider>);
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
	it("renders nothing without an offer", () => {
		const { container } = renderStrip();
		expect(container).toBeEmptyDOMElement();
	});

	it("is inline, not a dialog, and never takes focus", async () => {
		renderStrip();
		const before = document.activeElement;
		await offer("agent");
		expect(screen.getByTestId("task-completion-strip")).toBeInTheDocument();
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(document.activeElement).toBe(before);
	});

	it("shows the agent's --reason as plain text", async () => {
		renderStrip();
		await act(async () => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", reason: { text: "<b>PR merged</b>" } }); });
		expect(screen.getByTestId("approval-reason")).toHaveTextContent("<b>PR merged</b>");
	});

	it("links the asking task where its title and reason name it, leaving the ask on this task", async () => {
		renderStrip();
		await act(async () => {
			void offerCompletion({
				taskId: "t1", projectId: "p1", kind: "agent",
				requester: { taskId: "t7", seq: 7, title: "Coordinate", sameBoard: true },
				reason: { text: "merged", from: { seq: 7, title: "Coordinate" } },
			});
		});
		const strip = screen.getByTestId("task-completion-strip");
		expect(strip).toHaveAccessibleName("Task #7 reports this task is done");
		expect(within(strip).getAllByRole("button", { name: "Open task #7" })).toHaveLength(2);
	});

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

	it("skips the git check for a task without a worktree and says the session ends", async () => {
		renderStrip(folderTask);
		await offer("agent");
		expect(api.request.getUnsavedWork).not.toHaveBeenCalled();
		expect(screen.getByText("Completing ends the terminal session.")).toBeInTheDocument();
		expect(screen.getByTestId("task-completion-strip-complete")).toBeEnabled();
	});

	it("says the folder is kept when the project's git workflow is off", async () => {
		render(<I18nProvider><TaskCompletionStrip task={worktreeTask} project={{ ...project, gitWorkflow: false } as Project} /></I18nProvider>);
		await offer("agent");
		expect(screen.getByText("Completing ends the terminal session. The working folder and its files are kept.")).toBeInTheDocument();
		expect(screen.queryByText("Completing removes the worktree and ends the terminal session.")).toBeNull();
	});

	it("says the worktree goes for an own-worktree task in a workflow-off project", async () => {
		render(<I18nProvider><TaskCompletionStrip task={{ ...worktreeTask, ownWorktree: true } as Task} project={{ ...project, gitWorkflow: false } as Project} /></I18nProvider>);
		await offer("agent");
		expect(screen.getByText("Completing removes the worktree and ends the terminal session.")).toBeInTheDocument();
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
			render(<I18nProvider><TaskCompletionStrip task={inFolderTask} project={opsProject} /></I18nProvider>);
			await askWithCheck(onChecked);
			await act(async () => {});
			expect(api.request.getUnsavedWork).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", expectedAttachedRepo: REPO_A });
			expect(onChecked).toHaveBeenCalledWith(REPO_A);
			expect(screen.getByTestId("task-completion-strip-note").textContent).toContain("If the attached repository is a git worktree, it is removed; its branch is kept.");
		});

		it("reports nothing checked when the check is refused (the repo was re-attached)", async () => {
			vi.mocked(api.request.getUnsavedWork).mockRejectedValue(new Error("The attached repository changed since this dialog opened"));
			const onChecked = vi.fn();
			render(<I18nProvider><TaskCompletionStrip task={inFolderTask} project={opsProject} /></I18nProvider>);
			await askWithCheck(onChecked);
			await act(async () => {});
			expect(onChecked).not.toHaveBeenCalled();
		});
	});

	it("lets Complete through when the check fails, with a warning", async () => {
		vi.mocked(api.request.getUnsavedWork).mockRejectedValue(new Error("git gone"));
		renderStrip();
		await offer("merge");
		await act(async () => {});
		expect(screen.getByText("Could not check the branch for unsaved work.")).toBeInTheDocument();
		expect(screen.getByTestId("task-completion-strip-complete")).toBeEnabled();
	});

	it("offers the manual opt-out and the settings link for merges only", async () => {
		const spy = vi.fn();
		window.addEventListener("dev3:openSettingsSection", spy);
		renderStrip();
		const { answer } = await offer("merge");
		await arm();
		fireEvent.click(screen.getByRole("button", { name: "Settings for completion offers after a merge" }));
		expect((spy.mock.calls[0][0] as CustomEvent).detail).toEqual({ section: "tasks", anchor: "suggest-completing-after-merge" });
		window.removeEventListener("dev3:openSettingsSection", spy);
		fireEvent.click(screen.getByRole("button", { name: "I’ll complete it myself" }));
		await expect(answer).resolves.toBe("manual");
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

	it("registers itself so callers know the offer is on screen", async () => {
		const { unmount } = renderStrip();
		expect(isCompletionStripMounted("t1")).toBe(true);
		unmount();
		expect(isCompletionStripMounted("t1")).toBe(false);
	});

	it("floats over a live terminal and the inline row stands down, so nothing resizes", async () => {
		render(
			<I18nProvider>
				<TaskCompletionStrip task={worktreeTask} project={project} />
				<div data-testid="viewport"><TaskCompletionStrip task={worktreeTask} project={project} variant="overlay" /></div>
			</I18nProvider>,
		);
		await offer("merge");
		const strips = screen.getAllByTestId("task-completion-strip");
		expect(strips).toHaveLength(1);
		expect(screen.getByTestId("viewport")).toContainElement(strips[0]!);
		expect(strips[0]!.className).toContain("absolute");
	});

	it("sits at the terminal's bottom-right as a one-line bar, next to the agent's prompt", async () => {
		render(
			<I18nProvider>
				<TaskCompletionStrip task={worktreeTask} project={project} variant="overlay" />
			</I18nProvider>,
		);
		await offer("agent");
		const strip = screen.getByTestId("task-completion-strip");
		expect(strip.className).toContain("bottom-1");
		expect(strip.className).not.toContain("top-2");
		// On a wide terminal it stays near the prompt instead of the far corner.
		expect(strip.className).toContain("right-[max(0.75rem,calc(100%-72rem))]");
		// Opening the note grows the bar upward; its buttons stay on the bottom line.
		expect(strip.className).toContain("flex-col");
		// The note opens on hover or focus, so the bar covers only the bottom rows.
		expect(screen.getByTestId("task-completion-strip-details").className).toContain("hidden");
		expect(screen.getByTestId("task-completion-strip-details")).toContainElement(screen.getByTestId("task-completion-strip-note"));
		// A bottom bar never collides with the toast stack at the top.
		expect(clearanceNodes.has(strip)).toBe(false);
	});

	it("titles a merge bar with what happened, keeping the question in its label", async () => {
		render(<I18nProvider><TaskCompletionStrip task={worktreeTask} project={project} variant="overlay" /></I18nProvider>);
		await offer("merge");
		const strip = screen.getByRole("region", { name: "Branch merged. Is this task done?" });
		expect(strip).toHaveTextContent("Branch merged");
		expect(screen.getByTitle("Branch merged. Is this task done?")).toHaveTextContent(/^Branch merged$/);
		// The opt-out and the settings link open with the note; the answers stay on the line.
		const details = screen.getByTestId("task-completion-strip-details");
		expect(details).toContainElement(screen.getByRole("button", { name: "I’ll complete it myself" }));
		expect(details).toContainElement(screen.getByRole("button", { name: "Settings for completion offers after a merge" }));
		expect(details).not.toContainElement(screen.getByTestId("task-completion-strip-complete"));
		expect(details).not.toContainElement(screen.getByRole("button", { name: "Keep open" }));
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
		expect(screen.queryByTestId("task-completion-strip-more")).toBeNull();
		expect(screen.getByTestId("task-completion-strip-alert")).not.toHaveTextContent(/3/);
		expect(screen.getByTestId("task-completion-strip-complete")).toHaveTextContent("Complete anyway");
		await act(async () => { fireEvent.click(screen.getByTestId("task-completion-strip-complete")); });
		await expect(answer).resolves.toBe(true);
	});

	it("keeps keyboard focus on Complete through the re-check, so the next Enter reaches Complete anyway", async () => {
		vi.mocked(api.request.getUnsavedWork).mockResolvedValue({ ...clean, insertions: 3, deletions: 1 });
		render(<I18nProvider><TaskCompletionStrip task={worktreeTask} project={project} variant="overlay" /></I18nProvider>);
		const { answer } = await offer("agent");
		await arm();
		const complete = screen.getByTestId("task-completion-strip-complete");
		complete.focus();
		let release!: (w: UnsavedWork) => void;
		vi.mocked(api.request.getUnsavedWork).mockReturnValueOnce(new Promise((r) => { release = r; }) as never);
		await act(async () => { fireEvent.click(complete); });
		expect(complete).toHaveAttribute("aria-disabled", "true");
		expect(document.activeElement).toBe(complete);
		await act(async () => release({ ...clean, insertions: 3, deletions: 1 }));
		expect(document.activeElement).toBe(complete);
		expect(complete).toHaveTextContent("Complete anyway");
		await act(async () => { fireEvent.click(complete); });
		await expect(answer).resolves.toBe(true);
	});

	it("opens the could-not-check note on the first Complete click when the check fails, and completes on the second", async () => {
		vi.mocked(api.request.getUnsavedWork).mockRejectedValue(new Error("git gone"));
		render(<I18nProvider><TaskCompletionStrip task={worktreeTask} project={project} variant="overlay" /></I18nProvider>);
		const { answer } = await offer("merge");
		await arm();
		const details = screen.getByTestId("task-completion-strip-details");
		expect(within(details).getByText("Could not check the branch for unsaved work.")).toBeInTheDocument();
		expect(details.className).toContain("hidden");
		let settled = false;
		void answer.then(() => { settled = true; });
		await act(async () => { fireEvent.click(screen.getByTestId("task-completion-strip-complete")); });
		expect(settled).toBe(false);
		expect(screen.getByTestId("task-completion-strip")).toBeInTheDocument();
		expect(details.className).not.toContain("hidden");
		expect(screen.getByTestId("task-completion-strip-complete")).toHaveTextContent("Complete anyway");
		await act(async () => { fireEvent.click(screen.getByTestId("task-completion-strip-complete")); });
		await expect(answer).resolves.toBe(true);
	});

	it("opens the bar's panel only after the pointer rests on it, so a passing pointer never covers the input row", async () => {
		render(<I18nProvider><TaskCompletionStrip task={worktreeTask} project={project} variant="overlay" /></I18nProvider>);
		await offer("merge");
		const strip = screen.getByTestId("task-completion-strip");
		const details = screen.getByTestId("task-completion-strip-details");
		fireEvent.mouseEnter(strip);
		await act(async () => { vi.advanceTimersByTime(COMPLETION_BAR_HOVER_OPEN_MS - 50); });
		fireEvent.mouseLeave(strip);
		await act(async () => { vi.advanceTimersByTime(COMPLETION_BAR_HOVER_OPEN_MS); });
		expect(details.className).toContain("hidden");
		fireEvent.mouseEnter(strip);
		await act(async () => { vi.advanceTimersByTime(COMPLETION_BAR_HOVER_OPEN_MS - 1); });
		expect(details.className).toContain("hidden");
		await act(async () => { vi.advanceTimersByTime(1); });
		expect(details.className).not.toContain("hidden");
		expect(screen.queryByTestId("task-completion-strip-more")).toBeNull();
		fireEvent.mouseLeave(strip);
		expect(details.className).toContain("hidden");
	});

	it("completes a clean task from the bar in one click and cues the hover panel", async () => {
		render(<I18nProvider><TaskCompletionStrip task={worktreeTask} project={project} variant="overlay" /></I18nProvider>);
		const { answer } = await offer("merge");
		await arm();
		expect(screen.getByTestId("task-completion-strip-details").className).toContain("[@media(hover:none)]:flex");
		expect(screen.getByTestId("task-completion-strip-more")).toBeInTheDocument();
		await act(async () => { fireEvent.click(screen.getByTestId("task-completion-strip-complete")); });
		await expect(answer).resolves.toBe(true);
	});

	it("marks a merge with the merge icon, never the quick-complete ✓", async () => {
		render(<I18nProvider><TaskCompletionStrip task={worktreeTask} project={project} variant="overlay" /></I18nProvider>);
		await offer("merge");
		const strip = screen.getByTestId("task-completion-strip");
		expect(strip).not.toHaveTextContent("✓");
		expect(strip.querySelector("svg circle")).not.toBeNull();
	});

	it("keeps the same pane wrapper with one pane, so a split never remounts the bar", async () => {
		render(<I18nProvider><TaskCompletionStrip task={worktreeTask} project={project} variant="overlay" /></I18nProvider>);
		await offer("agent");
		expect(screen.getByTestId("task-completion-strip-pane")).toContainElement(screen.getByTestId("task-completion-strip"));
	});

	it("shows nothing while the dialog style asks for merge and agent offers", async () => {
		setCompletionOfferStyle("dialog");
		render(
			<I18nProvider>
				<TaskCompletionStrip task={worktreeTask} project={project} variant="overlay" />
			</I18nProvider>,
		);
		await offer("agent");
		expect(screen.queryByTestId("task-completion-strip")).not.toBeInTheDocument();
		act(() => setCompletionOfferStyle("inline"));
		expect(screen.getByTestId("task-completion-strip")).toBeInTheDocument();
	});

	it("keeps toasts below it, so a toast never covers its buttons", async () => {
		renderStrip();
		await offer("merge");
		expect(clearanceNodes.has(screen.getByTestId("task-completion-strip"))).toBe(true);
	});

	it("falls back to the inline row when no terminal hosts the overlay", async () => {
		renderStrip();
		await offer("merge");
		expect(screen.getByTestId("task-completion-strip").className).not.toContain("absolute");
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

	describe("after the user opened the task from the dialog", () => {
		const keepOpen = () => screen.getByRole("button", { name: "Keep open" });
		const frames = async (n = 10) => { await act(async () => { vi.advanceTimersByTime(n * 20); }); };

		it("moves focus to Keep open and rings the bar once", async () => {
			renderStrip();
			startCompletionHandOff("t1", null);
			await offer("agent");
			expect(screen.getByTestId("task-completion-strip").className).toContain("animate-[dev3-handoff-ring");
			await frames();
			expect(document.activeElement).toBe(keepOpen());
			fireEvent.animationEnd(screen.getByTestId("task-completion-strip"));
			expect(screen.getByTestId("task-completion-strip").className).not.toContain("dev3-handoff-ring");
		});

		it("waits for the closing dialog, then takes focus back from its restore", async () => {
			const modal = document.createElement("div");
			modal.setAttribute("aria-modal", "true");
			document.body.appendChild(modal);
			const typing = document.createElement("textarea");
			document.body.appendChild(typing);
			renderStrip();
			startCompletionHandOff("t1", null);
			await offer("agent");
			await frames();
			expect(document.activeElement).not.toBe(keepOpen());
			modal.remove();
			typing.focus();
			await frames();
			expect(document.activeElement).toBe(keepOpen());
			typing.remove();
		});

		it("takes focus back from the terminal opening behind it, until the user acts", async () => {
			const terminal = document.createElement("div");
			terminal.tabIndex = 0;
			terminal.dataset.terminal = "true";
			document.body.appendChild(terminal);
			renderStrip();
			startCompletionHandOff("t1", null);
			await offer("agent");
			await frames();
			terminal.focus();
			await frames();
			expect(document.activeElement).toBe(keepOpen());
			fireEvent.pointerDown(window);
			terminal.focus();
			await frames();
			expect(document.activeElement).toBe(terminal);
			terminal.remove();
		});

		it("takes focus once: a later mount of the bar leaves it alone", async () => {
			const first = renderStrip();
			startCompletionHandOff("t1", null);
			await offer("agent");
			await act(async () => { vi.advanceTimersByTime(HAND_OFF_FOCUS_MS); });
			first.unmount();
			(document.activeElement as HTMLElement | null)?.blur();
			renderStrip();
			await frames();
			expect(document.activeElement).toBe(document.body);
			expect(screen.getByTestId("task-completion-strip").className).not.toContain("dev3-handoff-ring");
		});

		it("never takes focus for a hand-off to another task, or one that is too old", async () => {
			renderStrip();
			startCompletionHandOff("t2", null);
			await offer("agent");
			await frames();
			expect(document.activeElement).toBe(document.body);
			_resetCompletionOffersForTests();
			setCompletionOfferStyle("inline");
			startCompletionHandOff("t1", null);
			await act(async () => { vi.advanceTimersByTime(HAND_OFF_FOCUS_MS + 1); });
			await offer("merge");
			await frames();
			expect(document.activeElement).toBe(document.body);
		});
	});

	it("announces the offer to a screen reader once it is on screen", async () => {
		renderStrip();
		await offer("agent");
		expect(screen.getByTestId("task-completion-strip-announcement")).toBeEmptyDOMElement();
		await arm();
		expect(screen.getByTestId("task-completion-strip-announcement")).toHaveTextContent("The agent reports this task is done");
		expect(screen.getByTestId("task-completion-strip-announcement")).toHaveAttribute("role", "status");
	});

});

describe("agentPanePlacement", () => {
	const pane = (index: number, x: number, width: number): TaskPaneInfo =>
		({ paneId: `%${index}`, index, label: "", active: false, zoomed: false, rect: { x, y: 0, width, height: 1 } });
	const state = (panes: TaskPaneInfo[], agentPaneId: string | null, zoomedPaneId: string | null = null) =>
		({ backend: "tmux", panes, activePaneId: null, zoomedPaneId, agentPaneId, layout: null, layoutPreset: null, capabilities: [] }) as TaskPaneState;
	const panes = [pane(1, 0, 0.5), pane(2, 0.5, 0.5)];
	const publish = (next: TaskPaneState) => act(() => {
		window.dispatchEvent(new CustomEvent(PANE_STATE_EVENT, { detail: { taskId: "t1", state: next } }));
	});

	it("frames the agent's pane wherever it sits in a split task", () => {
		expect(agentPanePlacement(state([pane(1, 0, 0.6), pane(2, 0.6, 0.4)], "%2"))).toEqual({ left: "60%", right: "0%", top: "0%", bottom: "0%" });
		expect(agentPanePlacement(state([pane(1, 0, 0.6), pane(2, 0.6, 0.4)], "%1"))).toEqual({ left: "0%", right: "40%", top: "0%", bottom: "0%" });
	});

	it("uses the whole terminal for one pane, the agent zoomed, a gone or unknown agent pane, or no state yet", () => {
		expect(agentPanePlacement(null)).toBe("terminal");
		expect(agentPanePlacement(state([pane(1, 0, 1)], "%1"))).toBe("terminal");
		expect(agentPanePlacement(state(panes, "%2", "%2"))).toBe("terminal");
		expect(agentPanePlacement(state(panes, null))).toBe("terminal");
	});

	it("frames the first pane when the backend reports no agentPaneId", () => {
		const legacy = (zoomedPaneId: string | null = null) => ({ ...state([pane(2, 0.6, 0.4), pane(1, 0, 0.6)], null, zoomedPaneId), agentPaneId: undefined });
		expect(agentPanePlacement(legacy())).toEqual({ left: "0%", right: "40%", top: "0%", bottom: "0%" });
		expect(agentPanePlacement(legacy("%1"))).toBe("terminal");
	});

	it("is hidden while another pane is zoomed over the agent, or the agent sits in another window", () => {
		expect(agentPanePlacement(state(panes, "%1", "%2"))).toBe("hidden");
		expect(agentPanePlacement(state(panes, "%9"))).toBe("hidden");
	});

	it("keeps the bar over the terminal while the agent is out of view, and one Show agent click reveals its pane once", async () => {
		vi.mocked(api.request.taskPaneAction).mockResolvedValue(state(panes, "%1"));
		render(
			<I18nProvider>
				<div data-testid="inspector"><TaskCompletionStrip task={worktreeTask} project={project} /></div>
				<div data-testid="viewport"><TaskCompletionStrip task={worktreeTask} project={project} variant="overlay" /></div>
			</I18nProvider>,
		);
		await offer("agent");
		publish(state(panes, "%1", "%2"));
		// Zooming never moves the offer into the inspector, so nothing shifts and the terminal keeps its size.
		expect(screen.getByTestId("inspector")).toBeEmptyDOMElement();
		const bar = screen.getByTestId("task-completion-strip");
		expect(screen.getByTestId("viewport")).toContainElement(bar);
		expect(screen.getByTestId("task-completion-strip-pane")).toHaveStyle({ inset: "0" });
		await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Show agent" })); });
		expect(api.request.taskPaneAction).toHaveBeenCalledTimes(1);
		expect(api.request.taskPaneAction).toHaveBeenCalledWith({ taskId: "t1", action: { kind: "reveal", paneId: "%1" } });
		publish(state(panes, "%1"));
		expect(screen.getByTestId("task-completion-strip")).toBe(bar);
		expect(screen.getByTestId("task-completion-strip-pane")).toHaveStyle({ left: "0%", right: "50%" });
		expect(screen.queryByRole("button", { name: "Show agent" })).not.toBeInTheDocument();
	});

	it("offers Show agent while the agent's pane sits in another tmux window", async () => {
		render(<I18nProvider><TaskCompletionStrip task={worktreeTask} project={project} variant="overlay" /></I18nProvider>);
		await offer("agent");
		publish(state(panes, "%7"));
		expect(screen.getByTestId("task-completion-strip-pane")).toHaveStyle({ inset: "0" });
		expect(screen.getByRole("button", { name: "Show agent" })).toBeInTheDocument();
	});

	it("says so in a toast when Show agent fails", async () => {
		vi.mocked(api.request.taskPaneAction).mockRejectedValue(new Error("pane %1 not found"));
		render(<I18nProvider><TaskCompletionStrip task={worktreeTask} project={project} variant="overlay" /></I18nProvider>);
		await offer("agent");
		publish(state(panes, "%1", "%2"));
		await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Show agent" })); });
		expect(toast.error).toHaveBeenCalledWith("Could not show the agent: pane %1 not found", { taskId: "t1" });
	});

	it("offers no Show agent on a merge offer or while the agent is in view", async () => {
		render(<I18nProvider><TaskCompletionStrip task={worktreeTask} project={project} variant="overlay" /></I18nProvider>);
		await offer("merge");
		publish(state(panes, "%1", "%2"));
		expect(screen.queryByRole("button", { name: "Show agent" })).not.toBeInTheDocument();
	});
});

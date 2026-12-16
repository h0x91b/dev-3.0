import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider, type TFunction } from "../../i18n";

vi.mock("../../rpc", () => ({ api: { request: { resolveTaskPrRef: vi.fn(), previewTaskPrRef: vi.fn() } }, isElectrobun: true }));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

import { api } from "../../rpc";
import { toast } from "../../toast";
import { plainTaskLinks, renderTaskLinks, TaskSeqLink, taskLinkSlot, taskTitleSlot } from "../TaskSeqLink";
import OpenDependenciesNote from "../OpenDependenciesNote";
import ApprovalReasonNote from "../ApprovalReasonNote";
import TaskDialogSubjectCard from "../TaskDialogSubjectCard";
import { ConfirmHost, confirm } from "../../confirm";
import { messageNamingTask, taskIdentityInfo } from "../../utils/taskDialogInfo";
import type { Task } from "../../../shared/types";

function captureDeepLinks() {
	const seen: unknown[] = [];
	const listener = (event: Event) => seen.push((event as CustomEvent).detail);
	window.addEventListener("rpc:openDeepLink", listener);
	return { seen, stop: () => window.removeEventListener("rpc:openDeepLink", listener) };
}

afterEach(() => vi.clearAllMocks());

describe("renderTaskLinks", () => {
	it("folds the copy's own # into the link and keeps the rest as text", () => {
		const text = `Task #${taskLinkSlot("from", "7-2")} asks about #${taskLinkSlot("target", "12")}.`;
		render(<I18nProvider><p>{renderTaskLinks(text, { from: { seq: 7, projectId: "p1" } })}</p></I18nProvider>);
		expect(screen.getByText(/asks about/).textContent).toBe("Task #7-2 asks about #12.");
		expect(screen.getByRole("button", { name: "Open task #7-2" })).toHaveTextContent("#7-2");
		// No spec for the target: it stays its number, never a placeholder.
		expect(screen.queryByRole("button", { name: "Open task #12" })).not.toBeInTheDocument();
	});

	it("reads back as the plain sentence", () => {
		expect(plainTaskLinks(`Task #${taskLinkSlot("from", "1")} on ${taskLinkSlot("x", "9")}`)).toBe("Task #1 on 9");
	});

	it("never turns delimiters inside free text, such as a task title, into a link", () => {
		const forged = "\uE000from:999\uE001";
		const text = `Task #${taskLinkSlot("from", "7")} "${forged}" asks`;
		render(<I18nProvider><p>{renderTaskLinks(text, { from: { seq: 7, projectId: "p1" } })}</p></I18nProvider>);
		expect(screen.getAllByRole("button")).toHaveLength(1);
		expect(screen.getByRole("button", { name: "Open task #7" })).toBeInTheDocument();
	});
});

describe("taskTitleSlot", () => {
	it("makes the title open the same task as the seq of its slot", async () => {
		const onOpen = vi.fn();
		const text = `The request comes from task #${taskLinkSlot("from", "7")} "${taskTitleSlot("from", "Coordinate the board")}".`;
		render(<I18nProvider><p>{renderTaskLinks(text, { from: { seq: 7, projectId: "p1", onOpen, hint: "Opens behind" } })}</p></I18nProvider>);
		expect(screen.getByText(/The request comes from/).textContent).toBe('The request comes from task #7 "Coordinate the board".');
		const title = screen.getByRole("button", { name: "Open task Coordinate the board" });
		expect(title).toHaveAttribute("title", "Opens behind");
		expect(title).toHaveAttribute("data-task-title-link");
		await userEvent.click(title);
		expect(onOpen).toHaveBeenCalledTimes(1);
	});

	it("stays plain text when its slot has no link, and reads back as the title", () => {
		const text = `Asked by task #${taskLinkSlot("from", "7")} — ${taskTitleSlot("from", "Coordinate")}`;
		render(<I18nProvider><p>{renderTaskLinks(text, { from: null })}</p></I18nProvider>);
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
		expect(screen.getByText(/Asked by/).textContent).toBe("Asked by task #7 — Coordinate");
		expect(plainTaskLinks(text)).toBe("Asked by task #7 — Coordinate");
	});

	it("cannot be split by delimiters inside the title", () => {
		const text = `#${taskLinkSlot("from", "7")} ${taskTitleSlot("from", "a\uE001b\uE000c")}`;
		render(<I18nProvider><p>{renderTaskLinks(text, { from: { seq: 7, projectId: "p1" } })}</p></I18nProvider>);
		expect(screen.getAllByRole("button")).toHaveLength(2);
		expect(screen.getByRole("button", { name: "Open task abc" })).toBeInTheDocument();
	});

	it("links the asking task's title in the reason note", () => {
		render(<I18nProvider><ApprovalReasonNote reason={{ text: "Done here", from: { seq: 4, title: "Coordinator" } }} fromLink={{ seq: 4, projectId: "p1" }} /></I18nProvider>);
		expect(screen.getByRole("button", { name: "Open task #4" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Open task Coordinator" })).toBeInTheDocument();
	});
});

describe("TaskDialogSubjectCard title", () => {
	it("opens the exact task behind the dialog when the dialog gives no open of its own", async () => {
		vi.mocked(api.request.resolveTaskPrRef).mockResolvedValue({ kind: "task", taskId: "t2766", projectId: "p1", projectName: "dev-3.0", seq: 2766, title: "Cancel me", status: "in-progress" });
		const links = captureDeepLinks();
		render(<I18nProvider><TaskDialogSubjectCard title="Cancel me" seqLabel="2766" projectId="p1" taskId="t2766" /></I18nProvider>);
		const title = screen.getByRole("button", { name: "Open task: Cancel me" });
		expect(title).toHaveAttribute("title", "Opens the task behind this dialog, which stays open.");
		await userEvent.click(title);
		expect(api.request.resolveTaskPrRef).toHaveBeenCalledWith({ ref: "seq:2766", contextProjectId: "p1", taskId: "t2766" });
		await waitFor(() => expect(links.seen).toHaveLength(1));
		expect(links.seen[0]).toMatchObject({ taskId: "t2766", projectId: "p1" });
		links.stop();
	});

	it("runs the dialog's own open for both the title and the seq", async () => {
		const onTitleClick = vi.fn();
		render(<I18nProvider><TaskDialogSubjectCard title="Park me" seqLabel="9" projectId="p1" onTitleClick={onTitleClick} titleHint="Waits on the bar" /></I18nProvider>);
		await userEvent.click(screen.getByRole("button", { name: "Open task: Park me" }));
		await userEvent.click(screen.getByRole("button", { name: "Open task #9" }));
		expect(onTitleClick).toHaveBeenCalledTimes(2);
		expect(api.request.resolveTaskPrRef).not.toHaveBeenCalled();
	});

	it("stays plain text when nothing can locate the task", () => {
		render(<I18nProvider><TaskDialogSubjectCard title="Old push" projectId="p1" /></I18nProvider>);
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
		expect(screen.getByText("Old push")).toBeInTheDocument();
	});

	it("leaves a cancel ask open and unanswered when its subject title is followed", async () => {
		vi.mocked(api.request.resolveTaskPrRef).mockResolvedValue({ kind: "task", taskId: "t2766", projectId: "p1", projectName: "dev-3.0", seq: 2766, title: "Cancel me", status: "in-progress" });
		const links = captureDeepLinks();
		render(<I18nProvider><ConfirmHost /></I18nProvider>);
		let result!: Promise<boolean>;
		act(() => {
			result = confirm({
				title: `Task #${taskLinkSlot("from", "1801")} asks to cancel task #${taskLinkSlot("target", "2766")} on dev-3.0`,
				message: `The request comes from task #${taskLinkSlot("from", "1801")} "${taskTitleSlot("from", "Coordinate")}" on the same board.`,
				confirmLabel: "Cancel task",
				danger: true,
				tone: "danger",
				info: { title: "Cancel me", seqLabel: "2766", projectId: "p1", taskId: "t2766" },
				taskLinks: { from: { seq: 1801, projectId: "p1" }, target: { seq: 2766, projectId: "p1", taskId: "t2766" } },
			});
		});
		await userEvent.click(await screen.findByRole("button", { name: "Open task: Cancel me" }));
		await waitFor(() => expect(links.seen).toHaveLength(1));
		expect(screen.getByRole("button", { name: "Open task Coordinate" })).toBeInTheDocument();
		const settled = await Promise.race([result.then(() => "settled"), new Promise((r) => setTimeout(() => r("pending"), 20))]);
		expect(settled).toBe("pending");
		expect(screen.getByRole("heading")).toBeInTheDocument();
		links.stop();
	});
});

describe("a task named only by its title", () => {
	const task = { id: "t5", seq: 5, variantIndex: null, projectId: "p1", title: "Old importer" } as unknown as Task;

	it("opens from the keyboard too, and wraps with its sentence as inline text", async () => {
		const onOpen = vi.fn();
		render(<I18nProvider><p>{renderTaskLinks(`Delete task "${taskTitleSlot("s", "Old importer")}"?`, { s: { seq: 5, projectId: "p1", onOpen } })}</p></I18nProvider>);
		const title = screen.getByRole("button", { name: "Open task Old importer" });
		expect(title.tagName).toBe("SPAN");
		title.focus();
		await userEvent.keyboard("{Enter}");
		await userEvent.keyboard(" ");
		expect(onOpen).toHaveBeenCalledTimes(2);
	});

	it("leaves a key alone when a dialog's keyboard guard has already cancelled it", () => {
		const onOpen = vi.fn();
		render(<I18nProvider><p>{renderTaskLinks(taskTitleSlot("s", "Old importer"), { s: { seq: 5, projectId: "p1", onOpen } })}</p></I18nProvider>);
		const title = screen.getByRole("button", { name: "Open task Old importer" });
		const guard = (event: Event) => event.preventDefault();
		window.addEventListener("keydown", guard, { capture: true });
		try {
			fireEvent.keyDown(title, { key: " " });
			fireEvent.keyDown(title, { key: "Enter" });
		} finally {
			window.removeEventListener("keydown", guard, { capture: true });
		}
		expect(onOpen).not.toHaveBeenCalled();
	});

	it("links the title inside a delete confirm's message, which stays unanswered", async () => {
		render(<I18nProvider><ConfirmHost /></I18nProvider>);
		let result!: Promise<boolean>;
		act(() => {
			result = confirm({ title: "Delete task", confirmLabel: "Delete", danger: true, ...messageNamingTask(task, "Old importer", ((key: string) => key) as unknown as TFunction, (title) => `Delete task "${title}"?`) });
		});
		const title = await screen.findByRole("button", { name: "Open task Old importer" });
		expect(title.closest("p")).toHaveTextContent('Delete task "Old importer"?');
		await userEvent.click(title);
		expect(api.request.resolveTaskPrRef).toHaveBeenCalledWith({ ref: "seq:5", contextProjectId: "p1", taskId: "t5" });
		const settled = await Promise.race([result.then(() => "settled"), new Promise((r) => setTimeout(() => r("pending"), 20))]);
		expect(settled).toBe("pending");
	});

	it("gives a session prompt's slim card a #seq, so its title opens the task", () => {
		expect(taskIdentityInfo(task)).toEqual({ title: "Old importer", projectId: "p1", taskId: "t5", seqLabel: "5" });
	});
});

describe("TaskSeqLink", () => {
	it("opens the exact variant on its board, with that variant's own status", async () => {
		// The group's first member is completed; the running variant must open as a live task, not an archived one.
		vi.mocked(api.request.resolveTaskPrRef).mockResolvedValue({ kind: "task", taskId: "t43-1", projectId: "p2", projectName: "auto-merchant", seq: 43, title: "Review", status: "in-progress" });
		const links = captureDeepLinks();
		const row = vi.fn();
		render(<I18nProvider><div onClick={row}><TaskSeqLink seq={43} projectId="p2" taskId="t43-1" label="#43-1" /></div></I18nProvider>);
		await userEvent.click(screen.getByRole("button", { name: "Open task #43-1" }));
		expect(api.request.resolveTaskPrRef).toHaveBeenCalledWith({ ref: "seq:43", contextProjectId: "p2", taskId: "t43-1" });
		await waitFor(() => expect(links.seen).toHaveLength(1));
		expect(links.seen[0]).toMatchObject({ kind: "task", taskId: "t43-1", projectId: "p2" });
		expect(links.seen[0]).not.toHaveProperty("archived", true);
		// The surrounding row or card does not also handle the click.
		expect(row).not.toHaveBeenCalled();
		links.stop();
	});

	it("says so when the task is gone", async () => {
		vi.mocked(api.request.resolveTaskPrRef).mockResolvedValue(null);
		render(<I18nProvider><TaskSeqLink seq={5} projectId="p1" /></I18nProvider>);
		await userEvent.click(screen.getByRole("button", { name: "Open task #5" }));
		await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("#5"), expect.anything()));
	});

	it("runs the caller's open instead, for a dialog that parks its ask first", async () => {
		const onOpen = vi.fn();
		render(<I18nProvider><TaskSeqLink seq={1} projectId="p1" onOpen={onOpen} hint="Waits on the bar" /></I18nProvider>);
		const link = screen.getByRole("button", { name: "Open task #1" });
		expect(link).toHaveAttribute("title", "Waits on the bar");
		await userEvent.click(link);
		expect(onOpen).toHaveBeenCalledTimes(1);
		expect(api.request.resolveTaskPrRef).not.toHaveBeenCalled();
	});
});

describe("OpenDependenciesNote", () => {
	it("links every open dependency on the dialog's board", () => {
		render(<I18nProvider><OpenDependenciesNote seqs={[3, 8]} projectId="p1" /></I18nProvider>);
		expect(screen.getByTestId("open-dependencies-note").textContent).toContain("#3, #8");
		expect(screen.getByRole("button", { name: "Open task #3" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Open task #8" })).toBeInTheDocument();
	});
});

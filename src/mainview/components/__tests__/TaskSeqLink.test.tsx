import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider, type TFunction } from "../../i18n";

vi.mock("../../rpc", () => ({ api: { request: { resolveTaskPrRef: vi.fn(), previewTaskPrRef: vi.fn() } }, isElectrobun: true }));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

import { api } from "../../rpc";
import { renderTaskLinks, TaskSeqLink, taskLinkSlot, taskTitleSlot } from "../TaskSeqLink";
import { ConfirmHost, confirm } from "../../confirm";
import { messageNamingTask } from "../../utils/taskDialogInfo";
import type { Task } from "../../../shared/types";

function captureDeepLinks() {
	const seen: unknown[] = [];
	const listener = (event: Event) => seen.push((event as CustomEvent).detail);
	window.addEventListener("rpc:openDeepLink", listener);
	return { seen, stop: () => window.removeEventListener("rpc:openDeepLink", listener) };
}

afterEach(() => vi.clearAllMocks());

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
});

describe("a task named only by its title", () => {
	const task = { id: "t5", seq: 5, variantIndex: null, projectId: "p1", title: "Old importer" } as unknown as Task;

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
});


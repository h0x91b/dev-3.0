import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import TaskDialogSubjectCard from "../TaskDialogSubjectCard";

describe("TaskDialogSubjectCard", () => {
	it("names a clickable title as opening the task, and underlines it at rest", () => {
		render(<I18nProvider><TaskDialogSubjectCard title="Refactor login flow" onTitleClick={vi.fn()} /></I18nProvider>);
		const button = screen.getByRole("button", { name: "Open task: Refactor login flow" });
		expect(button).toHaveTextContent("Refactor login flow");
		expect(button.className.split(" ")).toContain("underline");
	});

	it("keeps a plain title when nothing opens the task", () => {
		render(<I18nProvider><TaskDialogSubjectCard title="Refactor login flow" /></I18nProvider>);
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
		expect(screen.getByText("Refactor login flow")).toBeInTheDocument();
	});
});

import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { GlobalSettings } from "../../../../shared/types";
import WorkspaceSettingsSection from "../WorkspaceSettingsSection";

vi.mock("../SettingsEntry", () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../SettingsSection", () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

const t = ((key: string) => key) as never;

function renderWith(macAppName: string) {
	const settings = { externalApps: [{ id: "a1", name: "Fork", macAppName }] } as GlobalSettings;
	render(
		<WorkspaceSettingsSection
			t={t}
			globalSettings={settings}
			onAddExternalApp={vi.fn()}
			onDeleteExternalApp={vi.fn()}
			onPickCloneBaseDirectory={vi.fn()}
			onUpdateExternalApp={vi.fn()}
		/>,
	);
	return screen.getByPlaceholderText("settings.externalAppMacName");
}

// bun drops an app whose name is a path or an option, so the row must say why before it silently vanishes on reload.
describe("WorkspaceSettingsSection external apps", () => {
	it.each(["/Applications/Fork.app", "-n"])("says how to fix an app name bun will not save: %s", (macAppName) => {
		const field = renderWith(macAppName);
		expect(screen.getByTestId("external-app-name-problem")).toHaveTextContent("settings.externalAppMacNameInvalid");
		expect(field).toHaveAttribute("aria-invalid", "true");
		expect(field).toHaveAttribute("aria-describedby", "external-app-name-problem-a1");
	});

	it.each(["Fork", "", "Visual Stu"])("stays quiet for a plain or unfinished name: %j", (macAppName) => {
		const field = renderWith(macAppName);
		expect(screen.queryByTestId("external-app-name-problem")).not.toBeInTheDocument();
		expect(field).not.toHaveAttribute("aria-invalid");
	});
});

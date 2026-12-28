import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShellAvailability } from "../../../../shared/types";
import { I18nProvider, useT, type TFunction } from "../../../i18n";
import TerminalSettingsSection from "../TerminalSettingsSection";
import { bootstrapTerminalFont, BUNDLED_TERMINAL_FONTS, DEFAULT_TERMINAL_FONT_SIZE, getTerminalFontFamily, getTerminalFontSize } from "../../../terminal-font";

vi.mock("../TerminalBackendSetting", () => ({ default: () => null }));
vi.mock("../ShellPromptGallery", () => ({ default: () => null }));

const MAC: ShellAvailability = {
	resolved: { path: "/bin/zsh", flavor: "zsh", requested: "auto", fellBack: false },
	installed: { zsh: "/bin/zsh", bash: "/bin/bash", sh: "/bin/sh" },
};

function Harness(props: {
	availability: ShellAvailability | null;
	terminalShell?: "zsh" | "bash" | "sh";
	onTerminalShellChange: (shell: "zsh" | "bash" | "sh" | undefined) => void;
}) {
	const t = useT();
	return (
		<TerminalSettingsSection
			t={t}
			scrollSpeed={1}
			terminalFontFamily=""
			terminalFontSize={DEFAULT_TERMINAL_FONT_SIZE}
			newTaskTerminalBackend={undefined}
			nativeTerminalAvailability={null}
			terminalPathOpenMode={undefined}
			terminalShell={props.terminalShell}
			shellAvailability={props.availability}
			codexFullScreen={undefined}
			dimInactivePanes={undefined}
			onNewTaskTerminalBackendChange={vi.fn()}
			onTerminalPathOpenModeChange={vi.fn()}
			onTerminalShellChange={props.onTerminalShellChange}
			onCodexFullScreenToggle={vi.fn()}
			onDimInactivePanesToggle={vi.fn()}
			terminalFullWidth={undefined}
			onTerminalLineLimitToggle={vi.fn()}
			paneTitles={undefined}
			confirmClosePane={undefined}
			onPaneTitlesToggle={vi.fn()}
			onConfirmClosePaneToggle={vi.fn()}
			shellPrompt={undefined}
			shellPromptCustom={undefined}
			onShellPromptChange={vi.fn()}
			onShellPromptCustomSave={vi.fn()}
		/>
	);
}

function renderSection(availability: ShellAvailability | null, terminalShell?: "zsh" | "bash" | "sh") {
	const onTerminalShellChange = vi.fn();
	render(
		<I18nProvider>
			<Harness
				availability={availability}
				terminalShell={terminalShell}
				onTerminalShellChange={onTerminalShellChange}
			/>
		</I18nProvider>,
	);
	return { onTerminalShellChange };
}

describe("TerminalSettingsSection — shell picker", () => {
	it("stores the chosen flavor", async () => {
		const { onTerminalShellChange } = renderSection(MAC);
		await userEvent.click(screen.getByRole("button", { name: "sh" }));
		expect(onTerminalShellChange).toHaveBeenCalledWith("sh");
	});
});

/** The count is plural, so the fake `t` renders `<key>|<count>` — see below. */
const COMPARE = `settings.terminalFontCompare|${BUNDLED_TERMINAL_FONTS.length}`;

const t = Object.assign((key: string) => key, {
	plural: (key: string, count: number) => `${key}|${count}`,
}) as unknown as TFunction;

function renderFontSection(family = "", size = DEFAULT_TERMINAL_FONT_SIZE) {
	render(
		<I18nProvider>
			<TerminalSettingsSection
				t={t}
				scrollSpeed={2}
				terminalFontFamily={family}
				terminalFontSize={size}
				newTaskTerminalBackend="tmux"
				nativeTerminalAvailability={null}
				terminalPathOpenMode="preview"
				terminalShell={undefined}
				shellAvailability={MAC}
				codexFullScreen={undefined}
				dimInactivePanes={undefined}
				onNewTaskTerminalBackendChange={vi.fn()}
				onTerminalPathOpenModeChange={vi.fn()}
				onTerminalShellChange={vi.fn()}
				onCodexFullScreenToggle={vi.fn()}
				onDimInactivePanesToggle={vi.fn()}
				terminalFullWidth={undefined}
				onTerminalLineLimitToggle={vi.fn()}
				paneTitles={undefined}
				confirmClosePane={undefined}
				onPaneTitlesToggle={vi.fn()}
				onConfirmClosePaneToggle={vi.fn()}
				shellPrompt={undefined}
				shellPromptCustom={undefined}
				onShellPromptChange={vi.fn()}
				onShellPromptCustomSave={vi.fn()}
			/>
		</I18nProvider>,
	);
}

beforeEach(() => {
	localStorage.clear();
	bootstrapTerminalFont();
});

afterEach(() => vi.restoreAllMocks());

describe("terminal font controls", () => {
	it("the size slider writes through to the preference", () => {
		renderFontSection();
		const slider = screen.getByLabelText("settings.terminalFontSize") as HTMLInputElement;
		expect(slider.value).toBe(String(DEFAULT_TERMINAL_FONT_SIZE));

		fireEvent.change(slider, { target: { value: "22" } });

		expect(getTerminalFontSize()).toBe(22);
	});

	it("picking a font in the gallery commits it", async () => {
		renderFontSection();
		const user = userEvent.setup();
		await user.click(screen.getByText(COMPARE));

		// Read the label out of the registry rather than spelling it: the labels are
		// wording, and this test is about the row committing its family.
		const target = BUNDLED_TERMINAL_FONTS.find((f) => f.family === "IosevkaTerm Nerd Font Mono")!;
		await user.click(screen.getByText(target.label));

		expect(getTerminalFontFamily()).toBe("IosevkaTerm Nerd Font Mono");
	});
});

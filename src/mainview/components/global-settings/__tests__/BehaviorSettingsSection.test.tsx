import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { GlobalSettings } from "../../../../shared/types";
import { DEFAULT_PR_REVIEW_PROMPT } from "../../../../shared/types";
import { I18nProvider, type TFunction } from "../../../i18n";
import BehaviorSettingsSection from "../BehaviorSettingsSection";

vi.mock("../../../rpc", () => ({
	api: { request: { prepareCustomArtifactTemplate: vi.fn().mockResolvedValue({ path: "/home/.dev3.0/artifact-template-custom", exists: true, seeded: false }), openFolder: vi.fn() } },
}));

// Stub translator: keys straight through. The built-in review prompt is no longer
// a translation — one English constant serves both the create flow and the CLI —
// so "reset to default" has to restore exactly that constant.
const BUILTIN_PROMPT = DEFAULT_PR_REVIEW_PROMPT;
// Identity stub, plus the `plural` member the auto-approve options call — a bare
// arrow function has no properties, and the section renders through it.
const t = Object.assign((key: string) => key, {
	plural: (key: string, count: number) => `${key}|${count}`,
}) as unknown as TFunction;

function renderSection(
	settings: Partial<GlobalSettings> = {},
	{ prOriginTaskLinkSupported = true }: { prOriginTaskLinkSupported?: boolean } = {},
) {
	const onReviewModePromptChange = vi.fn();
	const onPrOriginTaskLinkToggle = vi.fn();
	const onConfirmExtraAgentCloseToggle = vi.fn();
	const onReturnToBoardOnActiveTaskClickToggle = vi.fn();
	const onOpenArtifactsInPopupToggle = vi.fn();
	const onArtifactTemplateChange = vi.fn();
	const onAutoHibernateChange = vi.fn();
	const onAutoHibernateConfirmChange = vi.fn();
	render(
		<I18nProvider>
			<BehaviorSettingsSection
				t={t}
				globalSettings={{ taskSortOrder: "oldest-first", ...settings } as GlobalSettings}
				tipsResetDone={false}
				onDefaultDiffViewModeChange={vi.fn()}
				onOpenArtifactsInPopupToggle={onOpenArtifactsInPopupToggle}
				onArtifactTemplateChange={onArtifactTemplateChange}
				onArtifactTemplatePathChange={vi.fn()}
				onSuggestCompletingTasksAfterMergeToggle={vi.fn()}
				onCompletionOfferStyleChange={vi.fn()}
				onPrOriginTaskLinkToggle={onPrOriginTaskLinkToggle}
				onAgentLaunchAutoApproveChange={vi.fn()}
				onConfirmExtraAgentCloseToggle={onConfirmExtraAgentCloseToggle}
				onAutoHibernateChange={onAutoHibernateChange}
				onAutoHibernateConfirmChange={onAutoHibernateConfirmChange}
				prOriginTaskLinkSupported={prOriginTaskLinkSupported}
				onTaskSortOrderChange={vi.fn()}
				onTaskOpenModeChange={vi.fn()}
				onReturnToBoardOnActiveTaskClickToggle={onReturnToBoardOnActiveTaskClickToggle}
				onTipsDisabledToggle={vi.fn()}
				onTipsReset={vi.fn()}
				onReviewModePromptChange={onReviewModePromptChange}
				onCoordinatorPromptChange={vi.fn()}
			/>
		</I18nProvider>,
	);
	const textarea = screen.getByLabelText("settings.reviewModePrompt") as HTMLTextAreaElement;
	const reset = screen.getByRole("button", { name: "settings.reviewModePromptReset" });
	return { textarea, reset, onReviewModePromptChange, onPrOriginTaskLinkToggle, onConfirmExtraAgentCloseToggle, onReturnToBoardOnActiveTaskClickToggle, onOpenArtifactsInPopupToggle, onArtifactTemplateChange, onAutoHibernateChange, onAutoHibernateConfirmChange };
}

describe("automatic hibernation policy", () => {
	it("is on by default with a 24-hour threshold and 30-minute confirmation", async () => {
		const { onAutoHibernateChange } = renderSection();
		const toggle = screen.getByRole("switch", { name: "settings.autoHibernate" });
		expect(toggle).toHaveAttribute("aria-checked", "true");
		expect(screen.getByRole("spinbutton", { name: "settings.autoHibernateAfter" })).toHaveValue(1440);
		expect(screen.getByRole("spinbutton", { name: "settings.autoHibernateConfirmAfter" })).toHaveValue(30);
		await userEvent.click(toggle);
		expect(onAutoHibernateChange).toHaveBeenCalledWith(0);
	});

	it("enables an explicitly disabled policy with the default threshold", async () => {
		const { onAutoHibernateChange } = renderSection({ autoHibernateMinutes: 0 });
		expect(screen.queryByRole("spinbutton", { name: "settings.autoHibernateAfter" })).not.toBeInTheDocument();
		await userEvent.click(screen.getByRole("switch", { name: "settings.autoHibernate" }));
		expect(onAutoHibernateChange).toHaveBeenCalledWith(1440);
	});

	it("saves a custom confirmation delay separately from the threshold", async () => {
		const { onAutoHibernateConfirmChange, onAutoHibernateChange } = renderSection();
		const input = screen.getByRole("spinbutton", { name: "settings.autoHibernateConfirmAfter" });
		await userEvent.clear(input);
		await userEvent.type(input, "10");
		await userEvent.tab();
		expect(onAutoHibernateConfirmChange).toHaveBeenCalledWith(10);
		expect(onAutoHibernateChange).not.toHaveBeenCalled();
	});

	it("persists a custom duration on blur, rejects zero, and switches off explicitly", async () => {
		const { onAutoHibernateChange } = renderSection({ autoHibernateMinutes: 60 });
		const input = screen.getByRole("spinbutton", { name: "settings.autoHibernateAfter" });
		await userEvent.clear(input);
		await userEvent.type(input, "15");
		expect(onAutoHibernateChange).not.toHaveBeenCalled();
		await userEvent.tab();
		expect(onAutoHibernateChange).toHaveBeenLastCalledWith(15);
		onAutoHibernateChange.mockClear();
		await userEvent.clear(input);
		await userEvent.type(input, "0");
		await userEvent.tab();
		expect(onAutoHibernateChange).not.toHaveBeenCalled();
		await userEvent.click(screen.getByRole("switch", { name: "settings.autoHibernate" }));
		expect(onAutoHibernateChange).toHaveBeenCalledWith(0);
	});
});

describe("BehaviorSettingsSection — review prompt", () => {
	it("prefills the built-in prompt and keeps reset disabled while untouched", () => {
		const { textarea, reset } = renderSection();
		expect(textarea.value).toBe(BUILTIN_PROMPT);
		expect(reset).toBeDisabled();
		expect(screen.queryByText("settings.reviewModePromptCustom")).not.toBeInTheDocument();
	});

	it("shows a stored custom prompt", () => {
		const { textarea, reset } = renderSection({ reviewModePrompt: "Only blockers." });
		expect(textarea.value).toBe("Only blockers.");
		expect(reset).toBeEnabled();
		expect(screen.getByText("settings.reviewModePromptCustom")).toBeInTheDocument();
	});

	it("persists an edit on blur", async () => {
		const { textarea, onReviewModePromptChange } = renderSection();
		await userEvent.clear(textarea);
		await userEvent.type(textarea, "Only blockers.");
		expect(onReviewModePromptChange).not.toHaveBeenCalled();
		await userEvent.tab();
		expect(onReviewModePromptChange).toHaveBeenCalledWith("Only blockers.");
	});

	// Pasted, not typed: the built-in prompt is 649 characters and `type()` renders
	// the whole section once per keystroke — 649 act() cycles for an assertion that
	// only cares about the value at blur. The sibling test above still types
	// character by character, so per-keystroke behaviour stays covered.
	it("stores nothing when the field is left equal to the built-in prompt", async () => {
		const { textarea, onReviewModePromptChange } = renderSection({ reviewModePrompt: "Only blockers." });
		await userEvent.clear(textarea);
		await userEvent.paste(BUILTIN_PROMPT);
		expect(textarea.value).toBe(BUILTIN_PROMPT);
		await userEvent.tab();
		expect(onReviewModePromptChange).toHaveBeenCalledWith("");
	});

	it("restores the built-in prompt and clears the stored value on reset", async () => {
		const { textarea, reset, onReviewModePromptChange } = renderSection({ reviewModePrompt: "Only blockers." });
		await userEvent.click(reset);
		expect(textarea.value).toBe(BUILTIN_PROMPT);
		expect(onReviewModePromptChange).toHaveBeenCalledWith("");
	});
});

describe("BehaviorSettingsSection — PR origin-task link toggle", () => {
	function prSwitch() {
		return screen.getByRole("switch", { name: "settings.prOriginTaskLink" });
	}

	it("is on by default and turning it off reports false", async () => {
		const { onPrOriginTaskLinkToggle } = renderSection();
		expect(prSwitch()).toHaveAttribute("aria-checked", "true");
		await userEvent.click(prSwitch());
		expect(onPrOriginTaskLinkToggle).toHaveBeenCalledWith(false);
	});

	it("reflects a stored opt-out and turning it on reports true", async () => {
		const { onPrOriginTaskLinkToggle } = renderSection({ prOriginTaskLink: false });
		expect(prSwitch()).toHaveAttribute("aria-checked", "false");
		await userEvent.click(prSwitch());
		expect(onPrOriginTaskLinkToggle).toHaveBeenCalledWith(true);
	});

	// Windows: the host registers no dev3:// handler, so the control reads Off and
	// inert — while the stored `true` on disk stays exactly as the user left it.
	it("reads off, inert and explained when the host cannot open dev3:// links", async () => {
		const { onPrOriginTaskLinkToggle } = renderSection(
			{ prOriginTaskLink: true },
			{ prOriginTaskLinkSupported: false },
		);
		expect(prSwitch()).toHaveAttribute("aria-checked", "false");
		expect(screen.getByTestId("pr-origin-task-link-unsupported")).toHaveTextContent(
			"settings.prOriginTaskLinkUnsupported",
		);
		await userEvent.click(prSwitch());
		expect(onPrOriginTaskLinkToggle).not.toHaveBeenCalled();
	});
});

describe("BehaviorSettingsSection — confirm closing extra agents toggle", () => {
	function closeSwitch() {
		return screen.getByRole("switch", { name: "settings.confirmExtraAgentClose" });
	}

	it("is on by default and turning it off reports false", async () => {
		const { onConfirmExtraAgentCloseToggle } = renderSection();
		expect(closeSwitch()).toHaveAttribute("aria-checked", "true");
		await userEvent.click(closeSwitch());
		expect(onConfirmExtraAgentCloseToggle).toHaveBeenCalledWith(false);
	});

	it("reflects a stored opt-out and turning it on reports true", async () => {
		const { onConfirmExtraAgentCloseToggle } = renderSection({ confirmExtraAgentClose: false });
		expect(closeSwitch()).toHaveAttribute("aria-checked", "false");
		await userEvent.click(closeSwitch());
		expect(onConfirmExtraAgentCloseToggle).toHaveBeenCalledWith(true);
	});
});

describe("BehaviorSettingsSection — return to board", () => {
	it.each([undefined, true, false])("reflects and toggles the stored value %s", async (stored) => {
		const { onReturnToBoardOnActiveTaskClickToggle } = renderSection({ returnToBoardOnActiveTaskClick: stored });
		const toggle = screen.getByRole("switch", { name: "settings.returnToBoardOnActiveTaskClick" });
		expect(toggle).toHaveAttribute("aria-checked", String(stored ?? true));
		await userEvent.click(toggle);
		expect(onReturnToBoardOnActiveTaskClickToggle).toHaveBeenCalledWith(!(stored ?? true));
	});
});

describe("BehaviorSettingsSection — artifact popup toggle", () => {
	function popupSwitch() {
		return screen.getByRole("switch", { name: "settings.artifactPopup" });
	}

	it("is off by default, so an artifact opens in the docked panel", async () => {
		const { onOpenArtifactsInPopupToggle } = renderSection();
		expect(popupSwitch()).toHaveAttribute("aria-checked", "false");
		await userEvent.click(popupSwitch());
		expect(onOpenArtifactsInPopupToggle).toHaveBeenCalledWith(true);
	});

	it("reflects a stored opt-in and turning it off reports false", async () => {
		const { onOpenArtifactsInPopupToggle } = renderSection({ openArtifactsInPopup: true });
		expect(popupSwitch()).toHaveAttribute("aria-checked", "true");
		await userEvent.click(popupSwitch());
		expect(onOpenArtifactsInPopupToggle).toHaveBeenCalledWith(false);
	});

	// An explicit `false` is the user choosing the panel, not the absence of a
	// choice — it must read Off exactly like an untouched install.
	it("reads off for a stored explicit false", () => {
		renderSection({ openArtifactsInPopup: false });
		expect(popupSwitch()).toHaveAttribute("aria-checked", "false");
	});
});

describe("BehaviorSettingsSection — artifact template mode", () => {
	function mode(label: string) {
		return screen.getByRole("radio", { name: label });
	}

	it("selects the dev3 template by default and hides the folder", async () => {
		const { onArtifactTemplateChange } = renderSection();
		expect(mode("settings.artifactTemplateOn")).toHaveAttribute("aria-checked", "true");
		expect(screen.queryByLabelText("Template folder")).not.toBeInTheDocument();
		await userEvent.click(mode("settings.artifactTemplateCustom"));
		expect(onArtifactTemplateChange).toHaveBeenCalledWith("custom");
	});

	it("shows the folder field only for My template", () => {
		renderSection({ artifactTemplate: "custom", artifactTemplatePath: "/tmp/my-template" });
		expect(mode("settings.artifactTemplateCustom")).toHaveAttribute("aria-checked", "true");
		expect(screen.getByLabelText("Template folder")).toHaveValue("/tmp/my-template");
	});

	it("reads a stored free-form choice", () => {
		renderSection({ artifactTemplate: "off" });
		expect(mode("settings.artifactTemplateOff")).toHaveAttribute("aria-checked", "true");
	});

	it("turns dev3 artifacts off from the same control and explains only the mode in effect", async () => {
		const { onArtifactTemplateChange } = renderSection({ artifactTemplate: "disabled" });
		expect(mode("settings.artifactTemplateDisabled")).toHaveAttribute("aria-checked", "true");
		expect(screen.getByRole("radiogroup", { name: "settings.artifactTemplate" })).toHaveAccessibleDescription("settings.artifactTemplateDisabledHint");
		expect(screen.queryByText("settings.artifactTemplateOnHint")).not.toBeInTheDocument();
		await userEvent.click(mode("settings.artifactTemplateOn"));
		expect(onArtifactTemplateChange).toHaveBeenCalledWith("on");
	});
});

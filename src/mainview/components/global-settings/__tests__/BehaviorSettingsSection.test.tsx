import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { GlobalSettings } from "../../../../shared/types";
import { I18nProvider, type TFunction } from "../../../i18n";
import BehaviorSettingsSection from "../BehaviorSettingsSection";

vi.mock("../../../rpc", () => ({
	api: { request: { prepareCustomArtifactTemplate: vi.fn().mockResolvedValue({ path: "/home/.dev3.0/artifact-template-custom", exists: true, seeded: false }), openFolder: vi.fn() } },
}));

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
				onAgentLaunchLimitChange={vi.fn()}
				onStartJobsAtOnceToggle={vi.fn()}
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
				onResumeAgentsOnPrReviewThreadsToggle={vi.fn()}
			/>
		</I18nProvider>,
	);
	const textarea = screen.getByLabelText("settings.reviewModePrompt") as HTMLTextAreaElement;
	const reset = screen.getByRole("button", { name: "settings.reviewModePromptReset" });
	return { textarea, reset, onReviewModePromptChange, onPrOriginTaskLinkToggle, onConfirmExtraAgentCloseToggle, onReturnToBoardOnActiveTaskClickToggle, onOpenArtifactsInPopupToggle, onArtifactTemplateChange, onAutoHibernateChange, onAutoHibernateConfirmChange };
}

describe("automatic hibernation policy", () => {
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
	it("persists an edit on blur", async () => {
		const { textarea, onReviewModePromptChange } = renderSection();
		await userEvent.clear(textarea);
		await userEvent.type(textarea, "Only blockers.");
		expect(onReviewModePromptChange).not.toHaveBeenCalled();
		await userEvent.tab();
		expect(onReviewModePromptChange).toHaveBeenCalledWith("Only blockers.");
	});
});


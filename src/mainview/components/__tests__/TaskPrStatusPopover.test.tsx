import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TaskPRBadgeInfo, TaskPullRequestRecord } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import type { PRDisplayState } from "../../utils/prStateTone";
import TaskPrStatusPopover from "../TaskPrStatusPopover";

vi.mock("../../rpc", () => ({
	api: { request: { refreshTaskPrStatus: vi.fn() } },
}));

function makePrInfo(overrides: Partial<TaskPRBadgeInfo> = {}): TaskPRBadgeInfo {
	return {
		number: 42,
		url: "https://github.com/acme/widget/pull/42",
		ciStatus: null,
		reviewState: null,
		unresolvedCount: 3,
		...overrides,
	};
}

function renderPopover(props: { onShowUnresolved?: () => void; prInfo?: TaskPRBadgeInfo; earlierPullRequests?: TaskPullRequestRecord[]; displayState?: PRDisplayState } = {}) {
	render(
		<I18nProvider>
			<TaskPrStatusPopover
				prInfo={props.prInfo ?? makePrInfo()}
				projectId="p1"
				taskId="t1"
				onShowUnresolved={props.onShowUnresolved}
				earlierPullRequests={props.earlierPullRequests}
				displayState={props.displayState}
			>
				<button type="button">PR #42</button>
			</TaskPrStatusPopover>
		</I18nProvider>,
	);
}

describe("TaskPrStatusPopover — lifecycle vs mergeability", () => {
	const unknown = (state: string) => ({ mergeable: "UNKNOWN", status: "UNKNOWN", state });

	async function openPopover(props: Parameters<typeof renderPopover>[0]) {
		renderPopover(props);
		await userEvent.hover(screen.getByRole("button", { name: "PR #42" }));
		return screen.findByTestId("pr-status-popover");
	}

	it("merged + UNKNOWN reads as merged, with no Unknown auto-merge or mergeability rows", async () => {
		const popover = await openPopover({ prInfo: makePrInfo({ mergeState: unknown("MERGED"), autoMergeEnabled: null, checks: [] }) });
		expect(within(popover).getByText("PR status").nextElementSibling).toHaveTextContent("Merged");
		expect(within(popover).getByTestId("pr-popover-finished-note")).toHaveTextContent("Merged — auto-merge and mergeability no longer apply.");
		expect(within(popover).queryByText("Auto-merge")).not.toBeInTheDocument();
		expect(within(popover).queryByText("Mergeable")).not.toBeInTheDocument();
		expect(within(popover).queryByText("Unknown")).not.toBeInTheDocument();
		expect(within(popover).getByText("No checks reported")).toBeInTheDocument();
	});
});

describe("githubProfileUrl", () => {
	it("keeps the PR's own host, so GitHub Enterprise authors link to their server", async () => {
		const { githubProfileUrl } = await import("../PrByline");
		expect(githubProfileUrl("octo", "https://ghe.example.com/org/repo/pull/7")).toBe("https://ghe.example.com/octo");
		expect(githubProfileUrl("octo", "not a url")).toBe("https://github.com/octo");
		expect(githubProfileUrl("octo")).toBe("https://github.com/octo");
	});
});

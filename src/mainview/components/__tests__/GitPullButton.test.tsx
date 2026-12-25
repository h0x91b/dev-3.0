import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import GitPullButton from "../GitPullButton";
import { I18nProvider } from "../../i18n";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getProjectCurrentBranch: vi.fn(),
			pullProjectMain: vi.fn(),
		},
	},
}));

import { api } from "../../rpc";

/** The button only renders when there is something to pull, so `behindOrigin` defaults to a hit. */
function mockBranch(branch: string | null, behindOrigin = 2) {
	(api.request.getProjectCurrentBranch as any).mockResolvedValue({
		branch,
		isBaseBranch: branch === "main",
		isDirty: false,
		behindOrigin,
	});
}

async function renderButton() {
	let result: ReturnType<typeof render>;
	await act(async () => {
		result = render(
			<I18nProvider>
				<GitPullButton projectId="p1" />
			</I18nProvider>,
		);
	});
	return result!;
}

describe("GitPullButton", () => {
	let alertMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.clearAllMocks();
		alertMock = vi.fn();
		// happy-dom does not provide window.alert — install our own
		(window as any).alert = alertMock;
	});

	// ── Visibility: nothing to pull → nothing on screen ───────────────────────

	// ── Pull outcomes ─────────────────────────────────────────────────────────

	it("flashes 'Pulled' on the button and does NOT alert when commits were pulled", async () => {
		mockBranch("main");
		(api.request.pullProjectMain as any).mockResolvedValue({
			ok: true,
			branch: "main",
			output: "Updating abc..def\nFast-forward\n src/x.ts | 2 ++\n",
			error: "",
		});
		await renderButton();
		const btn = await screen.findByTestId("git-pull-button");
		await userEvent.click(btn);
		await waitFor(() => expect(btn.getAttribute("data-pull-flash")).toBe("pulled"));
		expect(btn.textContent || "").toMatch(/Pulled/);
		expect(alertMock).not.toHaveBeenCalled();
	});

	it("flashes 'Failed' and opens the error modal with the error text when pullProjectMain reports ok=false", async () => {
		mockBranch("main");
		(api.request.pullProjectMain as any).mockResolvedValue({
			ok: false,
			branch: "main",
			output: "",
			error: "fatal: unable to access origin",
		});
		await renderButton();
		const btn = await screen.findByTestId("git-pull-button");
		await userEvent.click(btn);
		await waitFor(() => expect(btn.getAttribute("data-pull-flash")).toBe("failed"));
		expect(btn.textContent || "").toMatch(/Failed/);
		// New behaviour: a modal opens instead of alert()
		const errorText = await screen.findByTestId("git-pull-error-text");
		expect(errorText.textContent || "").toMatch(/fatal: unable to access origin/);
		expect(alertMock).not.toHaveBeenCalled();
	});

	// ── Behind-origin hint ────────────────────────────────────────────────────

	it("does not send another branch poll while the previous one is still unanswered", async () => {
		vi.useFakeTimers();
		try {
			(api.request.getProjectCurrentBranch as any).mockReturnValue(new Promise(() => {}));
			await renderButton();
			await act(async () => {
				await vi.advanceTimersByTimeAsync(5 * 60_000);
			});
			expect(api.request.getProjectCurrentBranch).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});

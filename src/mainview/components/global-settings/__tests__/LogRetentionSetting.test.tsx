import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { GlobalSettings } from "../../../../shared/types";
import type { LogRetentionChoice } from "../../../../shared/log-retention";
import { I18nProvider, useT } from "../../../i18n";
import LogRetentionSetting from "../LogRetentionSetting";

const mocks = vi.hoisted(() => ({
	getLogRetentionUsage: vi.fn(),
	confirm: vi.fn(),
}));

vi.mock("../../../rpc", () => ({
	api: { request: { getLogRetentionUsage: mocks.getLogRetentionUsage } },
}));
vi.mock("../../../confirm", () => ({ confirm: mocks.confirm }));

const DAYS = [
	{ day: "2026-11-01", bytes: 1024 * 1024 * 2 },
	{ day: "2026-08-01", bytes: 1024 * 1024 },
	{ day: "2026-04-01", bytes: 1024 * 512 },
];

/** The host answers `beyond` for the retention that was asked about. */
function hostAnswer(beyondByRetention: Record<number, { days: number; bytes: number }>) {
	mocks.getLogRetentionUsage.mockImplementation(async (params: { retentionDays?: number } = {}) => ({
		days: DAYS,
		...(params.retentionDays === undefined
			? {}
			: { beyond: beyondByRetention[params.retentionDays] ?? { days: 0, bytes: 0 } }),
	}));
}

type OnChange = (choice: LogRetentionChoice, expectedCurrent: LogRetentionChoice) => Promise<void>;

function Harness({ settings, loaded, onChange }: { settings: Partial<GlobalSettings>; loaded: boolean; onChange: OnChange }) {
	const t = useT();
	return <LogRetentionSetting t={t} globalSettings={{ updateChannel: "stable", ...settings } as GlobalSettings} loaded={loaded} onChange={onChange} />;
}

function renderSetting(settings: Partial<GlobalSettings> = {}, onChange: Mock<OnChange> = vi.fn<OnChange>(async () => {}), loaded = true) {
	render(
		<I18nProvider>
			<Harness settings={settings} loaded={loaded} onChange={onChange} />
		</I18nProvider>,
	);
	return { onChange, select: () => screen.getByTestId("log-retention") as HTMLSelectElement };
}

beforeEach(() => {
	mocks.getLogRetentionUsage.mockReset();
	mocks.confirm.mockReset();
	hostAnswer({ 90: { days: 2, bytes: 1024 * 1024 * 1.5 } });
	mocks.confirm.mockResolvedValue(true);
});

describe("LogRetentionSetting", () => {
	it("asks before lowering with what the host says would go, then saves", async () => {
		const { select, onChange } = renderSetting({ logRetentionDays: 365 });
		await userEvent.selectOptions(select(), "90");
		await waitFor(() => expect(onChange).toHaveBeenCalledWith(90, 365));
		expect(mocks.getLogRetentionUsage).toHaveBeenCalledWith({ retentionDays: 90 });
		expect(mocks.confirm).toHaveBeenCalledWith({
			title: "Delete older history?",
			message: "History older than 90 days will be deleted: 2 days, 1.5 MB. This can't be undone.",
			confirmLabel: "Delete",
			danger: true,
		});
	});

	it("keeps the old value and saves nothing when the confirmation is cancelled", async () => {
		mocks.confirm.mockResolvedValue(false);
		const { select, onChange } = renderSetting({ logRetentionDays: 365 });
		await userEvent.selectOptions(select(), "90");
		await waitFor(() => expect(mocks.confirm).toHaveBeenCalled());
		expect(onChange).not.toHaveBeenCalled();
		await waitFor(() => expect(select()).not.toBeDisabled());
		expect(select().value).toBe("365");
	});

	it("treats going from forever to a number as lowering", async () => {
		const { select, onChange } = renderSetting({ logRetentionDays: "forever" });
		await userEvent.selectOptions(select(), "90");
		await waitFor(() => expect(onChange).toHaveBeenCalledWith(90, "forever"));
		expect(mocks.confirm).toHaveBeenCalledTimes(1);
	});

	it("disables the select from the change until it is saved, so changes cannot overlap", async () => {
		let finishSave: () => void = () => {};
		const onChange = vi.fn<OnChange>(() => new Promise<void>((resolve) => { finishSave = resolve; }));
		const { select } = renderSetting({ logRetentionDays: 90 }, onChange);
		await userEvent.selectOptions(select(), "365");
		await waitFor(() => expect(select()).toBeDisabled());
		await act(async () => finishSave());
		await waitFor(() => expect(select()).not.toBeDisabled());
	});
});

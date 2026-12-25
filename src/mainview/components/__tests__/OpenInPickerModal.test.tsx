import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import OpenInPickerModal from "../OpenInPickerModal";
import { invalidateAvailableApps } from "../../hooks/useAvailableApps";
import { I18nProvider } from "../../i18n";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getAvailableApps: vi.fn().mockResolvedValue([
				{ id: "finder", name: "Finder", macAppName: "Finder" },
				{ id: "vscode", name: "VS Code", macAppName: "Visual Studio Code" },
				{ id: "cursor", name: "Cursor", macAppName: "Cursor" },
			]),
			openInApp: vi.fn().mockResolvedValue(undefined),
		},
	},
}));

import { api } from "../../rpc";
import { installOpenInTargetBuiltins } from "../../open-in-targets/__tests__/install-builtins";
import { resetPluginsForTests } from "../../plugins/runtime";
const mockedApi = vi.mocked(api, true);

function renderModal(path = "/tmp/worktree", onClose = vi.fn()) {
	return {
		onClose,
		...render(
			<I18nProvider>
				<OpenInPickerModal path={path} onClose={onClose} />
			</I18nProvider>,
		),
	};
}

describe("OpenInPickerModal", () => {
	beforeEach(async () => {
		vi.clearAllMocks();
		invalidateAvailableApps();
		resetPluginsForTests();
		await installOpenInTargetBuiltins();
	});

	it("opens the clicked app for the given path and closes", async () => {
		const onClose = vi.fn();
		renderModal("/tmp/worktree", onClose);

		await waitFor(() => {
			expect(screen.getByText("VS Code")).toBeInTheDocument();
		});

		await userEvent.click(screen.getByText("VS Code"));

		expect(onClose).toHaveBeenCalled();
		await waitFor(() => {
			expect(mockedApi.request.openInApp).toHaveBeenCalledWith({
				appId: "vscode",
				path: "/tmp/worktree",
			});
		});
	});
});

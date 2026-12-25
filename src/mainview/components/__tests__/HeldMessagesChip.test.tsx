import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import HeldMessagesChip from "../HeldMessagesChip";
import { I18nProvider } from "../../i18n";
import { _resetHeldAgentMessageCounts } from "../../held-agent-messages";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getHeldAgentMessageCounts: vi.fn().mockResolvedValue({ t1: 2 }),
			sendHeldAgentMessagesNow: vi.fn().mockResolvedValue({ released: 2 }),
		},
	},
}));

import { api } from "../../rpc";

const mockedApi = api as unknown as {
	request: { getHeldAgentMessageCounts: ReturnType<typeof vi.fn>; sendHeldAgentMessagesNow: ReturnType<typeof vi.fn> };
};

function renderChip(taskId = "t1") {
	return render(
		<I18nProvider>
			<HeldMessagesChip taskId={taskId} />
		</I18nProvider>,
	);
}

describe("HeldMessagesChip", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		_resetHeldAgentMessageCounts();
	});

	it("sends the task's waiting messages from its popover", async () => {
		renderChip();
		await userEvent.click(await screen.findByTestId("task-held-messages-chip"));
		await userEvent.click(screen.getByTestId("task-held-messages-send-now"));
		expect(mockedApi.request.sendHeldAgentMessagesNow).toHaveBeenCalledWith({ taskId: "t1" });
		expect(screen.queryByTestId("task-held-messages-send-now")).toBeNull();
	});
});

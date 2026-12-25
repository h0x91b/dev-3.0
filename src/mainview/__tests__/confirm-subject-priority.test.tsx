import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmHost, confirm } from "../confirm";
import { I18nProvider } from "../i18n";

vi.mock("../rpc", () => ({
	api: { request: { setTaskPriority: vi.fn() } },
}));

import { api } from "../rpc";

const setTaskPriority = vi.mocked(api.request.setTaskPriority);

function renderHost() {
	return render(
		<I18nProvider>
			<ConfirmHost />
		</I18nProvider>,
	);
}

async function agentCompletionAsk(info: Record<string, unknown> = { taskId: "t43", projectId: "p1" }) {
	let result!: Promise<boolean>;
	act(() => {
		result = confirm({
			title: "Agent requests completion",
			message: "M",
			confirmLabel: "Complete",
			cancelLabel: "Not now",
			danger: true,
			info: { title: "Ship it", seqLabel: "43", projectName: "auto-merchant", priority: "P3", ...info },
		});
	});
	await screen.findByText("Agent requests completion");
	let settled: boolean | null = null;
	void result.then((v) => { settled = v; });
	return { result, get settled() { return settled; } };
}

const badge = (level: string) => screen.getByRole("button", { name: new RegExp(`Priority ${level}`) });

beforeEach(() => {
	setTaskPriority.mockReset();
	setTaskPriority.mockResolvedValue([]);
});

describe("confirm subject card — priority picker", () => {
	it("re-prioritises the subject task without answering the dialog", async () => {
		const user = userEvent.setup();
		renderHost();
		const ask = await agentCompletionAsk();

		await user.click(badge("P3"));
		await user.click(screen.getByRole("menuitemradio", { name: /P1/ }));

		expect(setTaskPriority).toHaveBeenCalledWith({ taskId: "t43", projectId: "p1", priority: "P1" });
		expect(badge("P1")).toBeInTheDocument();
		expect(screen.getByText("Agent requests completion")).toBeInTheDocument();
		expect(ask.settled).toBeNull();
	});

	it("Escape closes the open picker first, then declines the dialog", async () => {
		const user = userEvent.setup();
		renderHost();
		const ask = await agentCompletionAsk();

		await user.click(badge("P3"));
		expect(screen.getByRole("menu")).toBeInTheDocument();
		await user.keyboard("{Escape}");
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		expect(ask.settled).toBeNull();

		await user.keyboard("{Escape}");
		await expect(ask.result).resolves.toBe(false);
	});
});

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmHost, confirm } from "../confirm";
import { I18nProvider } from "../i18n";
import { registerOverlayLayer } from "../utils/overlay-layers";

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

	it("Space picks a level in the picker, as Enter does, without answering the dialog", async () => {
		const user = userEvent.setup();
		renderHost();
		const ask = await agentCompletionAsk();

		await user.click(badge("P3"));
		await user.keyboard("{ArrowDown}");
		await user.keyboard(" ");

		expect(setTaskPriority).toHaveBeenCalledWith({ taskId: "t43", projectId: "p1", priority: "P4" });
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

	it("a panel opened before the dialog does not take its Escape", async () => {
		const user = userEvent.setup();
		const behind = document.createElement("div");
		document.body.appendChild(behind);
		const onDismiss = vi.fn();
		const release = registerOverlayLayer(behind, onDismiss);
		try {
			renderHost();
			const ask = await agentCompletionAsk();
			await user.keyboard("{Escape}");
			await expect(ask.result).resolves.toBe(false);
			expect(onDismiss).not.toHaveBeenCalled();
		} finally {
			release();
			behind.remove();
		}
	});

	it("rolls the badge back when the write fails", async () => {
		setTaskPriority.mockRejectedValueOnce(new Error("boom"));
		const user = userEvent.setup();
		renderHost();
		await agentCompletionAsk();

		await user.click(badge("P3"));
		await user.click(screen.getByRole("menuitemradio", { name: /P0/ }));

		await waitFor(() => expect(badge("P3")).toBeInTheDocument());
	});

	it("follows a priority change pushed while the dialog is open", async () => {
		renderHost();
		await agentCompletionAsk();

		act(() => {
			window.dispatchEvent(new CustomEvent("rpc:taskUpdated", { detail: { projectId: "p1", task: { id: "t43", priority: "P2" } } }));
		});

		expect(badge("P2")).toBeInTheDocument();
	});

	it("stays read-only when the dialog does not name the task", async () => {
		renderHost();
		await agentCompletionAsk({ taskId: undefined });

		expect(screen.getByText("P3")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /Priority P3/ })).not.toBeInTheDocument();
	});
});

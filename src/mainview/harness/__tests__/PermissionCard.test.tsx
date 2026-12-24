import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PermissionItemView, PermissionState } from "../../../shared/permission-requests";
import { NEVER_RENDERED_TOOLS } from "../../harness-slots/public";
import { ToolCardChain } from "../../harness-slots/tool-renderers";
import { I18nProvider } from "../../i18n";

const request = vi.hoisted(() => ({ getPermissionCard: vi.fn(), answerPermission: vi.fn(), releasePermission: vi.fn(), showNextPermission: vi.fn(), resolveTaskPrRef: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));
const openTask = vi.hoisted(() => vi.fn());
vi.mock("../../task-ref-open", async (original) => ({ ...(await original<object>()), openTaskBySeq: openTask }));

const OPEN: PermissionState = { kind: "open", screen: "Bash command\nwhich is a sensitive file." };
const item = (over: Partial<PermissionItemView> = {}): PermissionItemView => ({
	id: "r1", task: { projectId: "p2", projectName: "Shop", taskId: "t2", seq: 7, variantIndex: null, title: "Trim the output" },
	agent: "Claude Code", subagent: false, denyStops: true, since: new Date(Date.now() - 4 * 60_000).toISOString(), ask: "command", body: "tail big.txt", reason: "Read it", state: OPEN, ...over,
});
const card = (...items: PermissionItemView[]) => ({ id: "c1", items });
const ui = () => (
	<I18nProvider>
		<ToolCardChain id="x" name="show_permission_requests" args={{ tasks: ["seq:7"], text: "what the model wrote" }} result={{ text: "ok", isError: false, offerId: "c1" }} state="done" projectId="p1" taskId="t1" />
	</I18nProvider>
);
let now = 0;
const shown = async () => {
	const buttons = await screen.findAllByTestId("permission-allow");
	now += 1_000;
	return buttons;
};
const ids = { projectId: "p1", taskId: "t1", cardId: "c1", itemId: "r1" };

beforeEach(() => {
	now = 0;
	vi.spyOn(performance, "now").mockImplementation(() => now);
	for (const mock of Object.values(request)) mock.mockReset();
	openTask.mockReset();
	request.getPermissionCard.mockResolvedValue(card(item()));
	request.answerPermission.mockResolvedValue(card(item({ state: { kind: "allowed" } })));
	request.releasePermission.mockResolvedValue(card(item({ state: { kind: "moved", reason: "opened" } })));
});
afterEach(() => vi.restoreAllMocks());

describe("PermissionCard", () => {
	it("shows the request, its reason and the terminal's own text, and answers nothing by itself", async () => {
		render(ui());
		const [allow] = await shown();
		expect(screen.getByTestId("permission-task").textContent).toBe("#7Trim the outputShop · Claude Code · waiting 4 min");
		expect(screen.getByRole("group", { name: "Wants to run a command" }).textContent).toBe("tail big.txt");
		expect(screen.getByRole("group", { name: "Copied from the terminal" }).textContent).toContain("sensitive file");
		expect(allow).toHaveAccessibleDescription(/Trim the output.*Wants to run a command.*tail big.txt/s);
		expect(allow).not.toHaveFocus();
		expect(allow.className).not.toMatch(/\bprimary\b/);
		expect(screen.queryByText("what the model wrote")).toBeNull();
		expect(request.answerPermission).not.toHaveBeenCalled();
		expect(NEVER_RENDERED_TOOLS.has("show_permission_requests")).toBe(true);
	});

	it.each([["permission-allow", "allow"], ["permission-deny", "deny"]])("sends one answer for a double click on %s", async (button, decision) => {
		render(ui());
		await shown();
		const target = screen.getByTestId(button);
		fireEvent.click(target);
		fireEvent.click(target);
		await screen.findByText("You allowed this once.");
		expect(request.answerPermission).toHaveBeenCalledExactlyOnceWith({ ...ids, decision });
		expect(screen.queryByTestId("permission-allow")).toBeNull();
	});

	it("ignores a click that lands as the request appears", async () => {
		render(ui());
		fireEvent.click(await screen.findByTestId("permission-allow"));
		expect(request.answerPermission).not.toHaveBeenCalled();
	});

	it("releases the request before it opens the terminal", async () => {
		render(ui());
		await shown();
		openTask.mockImplementation(() => expect(request.releasePermission).toHaveBeenCalledWith(ids));
		fireEvent.click(screen.getByTestId("permission-open"));
		await waitFor(() => expect(openTask).toHaveBeenCalledWith({ seq: 7, projectId: "p2", taskId: "t2" }, expect.anything()));
		expect(screen.queryByTestId("permission-allow")).toBeNull();
	});

	it("says when the terminal's text cannot be read, and when a hidden request moves there", async () => {
		request.getPermissionCard.mockResolvedValue(card(item({ subagent: true, state: { kind: "open", screen: null, until: new Date().toISOString() } })));
		render(ui());
		await shown();
		expect(screen.getByTestId("permission-unread")).toBeInTheDocument();
		expect(screen.getByText(/Without an answer within 10 minutes/)).toBeInTheDocument();
	});

	it.each([
		[{ kind: "answered-elsewhere" }, /Already answered in the terminal/, false],
		[{ kind: "moved", reason: "timeout" }, /No answer for 10 minutes/, true],
		[{ kind: "lost" }, /dev3 was closed/, true],
		[{ kind: "gone" }, /This request is closed/, false],
		[{ kind: "reconnecting" }, /reconnecting/, false],
	] as [PermissionState, RegExp, boolean][])("offers no answer in %o", async (state, text, terminal) => {
		request.getPermissionCard.mockResolvedValue(card(item({ state })));
		render(ui());
		expect(await screen.findByText(text)).toBeInTheDocument();
		expect(screen.queryByTestId("permission-allow")).toBeNull();
		expect(!!screen.queryByTestId("permission-open")).toBe(terminal);
	});

	it("does not promise a stop where the agent works on after a denial", async () => {
		request.getPermissionCard.mockResolvedValue(card(item({ denyStops: false }), item({ id: "r2", denyStops: false, state: { kind: "denied" } })));
		render(ui());
		await shown();
		expect(screen.getByTestId("permission-deny").textContent).toBe("Deny");
		expect(screen.getByText(/goes on without it/)).toBeInTheDocument();
	});

	it("keeps several apart, each with its own buttons, and counts the ones that wait", async () => {
		request.getPermissionCard.mockResolvedValue(card(item({ state: { kind: "denied" }, hasNext: true }), item({ id: "r2" })));
		request.showNextPermission.mockResolvedValue(card(item({ id: "r3" }), item({ id: "r2" })));
		render(ui());
		expect(await shown()).toHaveLength(1);
		expect(screen.getByText("1 of 2 permission requests still wait")).toBeInTheDocument();
		fireEvent.click(screen.getByTestId("permission-next"));
		await waitFor(() => expect(request.showNextPermission).toHaveBeenCalledWith(ids));
	});

	it("reads the card again when the host says it changed", async () => {
		render(ui());
		await shown();
		request.getPermissionCard.mockResolvedValue(card(item({ state: { kind: "gone" } })));
		act(() => void window.dispatchEvent(new CustomEvent("rpc:permissionCardChanged", { detail: { cardId: "c1" } })));
		expect(await screen.findByText(/This request is closed/)).toBeInTheDocument();
	});
});

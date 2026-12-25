import { render, screen } from "@testing-library/react";
import { Context } from "cordis";
import { SlotHost, type ReplaceSlotItem } from "../SlotHost";
import { resetPluginsForTests } from "../runtime";
import type { SlotEntry } from "../slot-registry";
import { __resetDiagnosticsForTests, getDiagnostics } from "../../diagnostics";

const logRendererError = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../../rpc", () => ({ api: { request: { logRendererError } } }));

const root = new Context();
const Fallback = () => <div>built-in</div>;
const Chosen = () => <div>chosen</div>;
const Boom = () => {
	throw new Error("boom");
};

function entry(id: string, component: ReplaceSlotItem["component"]): SlotEntry<ReplaceSlotItem> {
	return { def: { id, component }, ctx: root };
}

function host(props: { requestedId: string; active?: SlotEntry<ReplaceSlotItem>; ready?: boolean; onManage?: () => void; fill?: boolean }) {
	return (
		<SlotHost
			slot="testSlot"
			requestedId={props.requestedId}
			active={props.active}
			fallback={<Fallback />}
			ready={props.ready}
			crashedMessage="crashed"
			builtinCrashedMessage="built-in crashed"
			failedMessage={(name) => `${name} failed`}
			manageAction={props.onManage && { label: "Manage", onClick: props.onManage }}
			fill={props.fill}
		/>
	);
}

beforeEach(() => resetPluginsForTests());

describe("SlotHost", () => {
	it("shows the fallback under a notice when the item crashes, and retries on another pick", () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const { rerender } = render(host({ requestedId: "ext:boom", active: entry("ext:boom", Boom) }));
		expect(screen.getByRole("alert").textContent).toBe("crashed");
		expect(screen.getByText("built-in")).toBeTruthy();
		rerender(host({ requestedId: "builtin:x", active: entry("builtin:x", Chosen) }));
		expect(screen.getByText("chosen")).toBeTruthy();
		expect(screen.queryByRole("alert")).toBeNull();
		errors.mockRestore();
	});

	describe("when the built-in itself crashes", () => {
		function builtinHost(active: SlotEntry<ReplaceSlotItem> | undefined, requestedId = "builtin:x") {
			return (
				<SlotHost
					slot="testSlot"
					requestedId={requestedId}
					active={active}
					fallback={<Boom />}
					crashedMessage="crashed"
					builtinCrashedMessage="built-in crashed"
					failedMessage={(name) => `${name} failed`}
				/>
			);
		}
		const notices = () => screen.queryAllByRole("alert").map((alert) => alert.textContent);

		beforeEach(() => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			__resetDiagnosticsForTests();
			logRendererError.mockClear();
		});
		afterEach(() => vi.mocked(console.error).mockRestore());

		it("stops at the slot with a single notice", () => {
			render(builtinHost(entry("builtin:x", Boom)));
			expect(notices()).toEqual(["built-in crashed"]);
		});

		it("reports the crash to diagnostics and the backend log", () => {
			render(builtinHost(entry("builtin:x", Boom)));
			expect(getDiagnostics()).toEqual([expect.objectContaining({ kind: "react", message: "boom" })]);
			expect(logRendererError).toHaveBeenCalledWith(
				expect.objectContaining({ source: "error", description: expect.stringContaining("testSlot") }),
			);
		});
	});
});

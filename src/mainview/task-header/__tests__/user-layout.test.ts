import { applyBuiltinPlugins, resetPluginsForTests } from "../../plugins/runtime";
import { BUILTIN_TASK_HEADER_PLUGIN } from "../builtins";
import { regionLayout, sendToMore, showInBar } from "../layout";

vi.mock("../../rpc", () => ({ api: { request: {} } }));

beforeEach(() => {
	resetPluginsForTests();
	applyBuiltinPlugins([], [BUILTIN_TASK_HEADER_PLUGIN]);
});

describe("layout edits", () => {

	it("sends to More and back; an extension item needs a pin to leave More", () => {
		const inMore = sendToMore({ pinned: ["ext:x"] }, "ext:x");
		expect(inMore).toEqual({ overflow: ["ext:x"], pinned: undefined });
		expect(showInBar(inMore, "ext:x")).toEqual({ overflow: undefined, pinned: ["ext:x"] });
		expect(showInBar(sendToMore({}, "builtin:a"), "builtin:a")).toEqual({ overflow: undefined, pinned: undefined });
	});
});

describe("items that are never hidden (open-in, dev server, ports)", () => {
	((key: string) => key);

	it("stay in the bar even when stored as hidden or in More", () => {
		const layout = regionLayout({ overflow: ["builtin:runtime.ports", "builtin:runtime.scripts"] }, "runtime", new Set(["builtin:runtime.dev-server", "builtin:runtime.images"]));
		expect(layout.overflow).toEqual(["builtin:runtime.scripts"]);
		expect(layout.hidden).toEqual(["builtin:runtime.images"]);
	});
});

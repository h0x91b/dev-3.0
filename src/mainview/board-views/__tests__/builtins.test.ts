import { KANBAN_VIEW_ID } from "../../../shared/board-view-state";
import { BUILTIN_BOARD_VIEWS } from "../builtins";

vi.mock("../../rpc", () => ({ api: { request: {} } }));

describe("BUILTIN_BOARD_VIEWS", () => {
	it("marks Kanban, the fallback view, as required so it always runs (D16)", () => {
		expect(BUILTIN_BOARD_VIEWS.find((view) => view.id === KANBAN_VIEW_ID)?.required).toBe(true);
	});
});

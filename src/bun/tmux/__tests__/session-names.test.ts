import { describe, it, expect } from "vitest";
import { parseDev3SessionName } from "../session-names";

describe("parseDev3SessionName", () => {
	it("returns null for non-dev3 sessions and a bare prefix with no id fragment", () => {
		expect(parseDev3SessionName("main")).toBeNull();
		expect(parseDev3SessionName("mydev3-abc")).toBeNull();
		expect(parseDev3SessionName("")).toBeNull();
		expect(parseDev3SessionName("dev3-")).toBeNull();
		expect(parseDev3SessionName("dev3-pt-")).toBeNull();
		expect(parseDev3SessionName("dev3-dev-")).toBeNull();
		expect(parseDev3SessionName("dev3-cl-")).toBeNull();
	});
});

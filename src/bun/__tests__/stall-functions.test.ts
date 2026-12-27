import { expect, it } from "vitest";
import { stallFunctionsOn } from "../stall-functions";

it("samples stacks in Canary and dev builds alone, and never where it was switched off", () => {
	for (const channel of ["stable", "prod", ""]) expect(stallFunctionsOn(channel, undefined)).toBe(false);
	expect(stallFunctionsOn("canary", undefined)).toBe(true);
	expect(stallFunctionsOn("canary", "0")).toBe(false);
});

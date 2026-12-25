import { interpolate, getPluralForm } from "../interpolate";

describe("interpolate", () => {
	it("replaces single variable", () => {
		expect(interpolate("Hello {name}", { name: "World" })).toBe(
			"Hello World",
		);
	});

	it("leaves unknown placeholders intact", () => {
		expect(interpolate("{known} {unknown}", { known: "yes" })).toBe(
			"yes {unknown}",
		);
	});
});

describe("getPluralForm", () => {
	describe("Russian", () => {
		// The few/many boundary is where the hand-rolled mod-10/mod-100 branch
		// this function replaced used to live. Same answers, from CLDR now.
		it.each([
			[101, "one"],
			[102, "few"],
			[111, "many"],
			[1001, "one"],
		])("returns '%s' → %s", (count, form) => {
			expect(getPluralForm(count as number, "ru")).toBe(form);
		});
	});
});

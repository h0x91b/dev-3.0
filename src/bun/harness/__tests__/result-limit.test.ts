import { expect, it } from "vitest";
import { limitedContent } from "../result-limit";

it("leaves a result alone up to the limit, and cuts what is over it with its start and end kept", () => {
	const image = { type: "image" };
	expect(limitedContent([{ type: "text", text: "x".repeat(60) }, image, { type: "text", text: "y".repeat(40) }], 100)).toBeNull();
	const cut = limitedContent([{ type: "text", text: `start${"x".repeat(1_000)}end` }, image, { type: "text", text: "more" }], 100)!;
	expect(cut[0].text).toMatch(/^start[^]* 908 characters not shown [^]*end$/);
	expect(cut[1]).toBe(image);
	expect(cut[2].text).toContain("4 characters not shown");
	expect(cut[3].text).toContain("1012 characters long and was cut to 100");
});

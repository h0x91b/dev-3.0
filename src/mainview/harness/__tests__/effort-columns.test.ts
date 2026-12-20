import { describe, expect, it } from "vitest";
import { effortColumns } from "../effort-columns";

describe("effortColumns: the effort buttons' grid (review 2719 W1)", () => {
	const roomy = () => true;

	it("keeps up to four on one row, then two balanced rows of at most four", () => {
		expect([2, 3, 4, 5, 6, 7, 8].map((count) => effortColumns(count, roomy))).toEqual([2, 3, 4, 3, 3, 4, 4]);
	});

	it("takes fewer columns when the longest label does not fit, rather than squeezing it", () => {
		// ru "По умолчанию" needs about 99px; a 360px panel's cell is 81px at four columns and 110px at three.
		const upToThree = (columns: number) => columns <= 3;
		expect(effortColumns(4, upToThree)).toBe(2);
		expect(effortColumns(6, upToThree)).toBe(3);
		expect(effortColumns(7, upToThree)).toBe(3);
		expect(effortColumns(5, (columns) => columns <= 2)).toBe(2);
		expect(effortColumns(3, () => false)).toBe(1);
	});
});

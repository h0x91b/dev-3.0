import { describe, it, expect } from "vitest";
import { projectCountBucket, taskCountBucket } from "../../shared/telemetry-profile";

describe("projectCountBucket", () => {
	it("walks the whole ladder", () => {
		expect(projectCountBucket(0)).toBe("0");
		expect(projectCountBucket(5)).toBe("2-5");
		expect(projectCountBucket(6)).toBe("6-15");
		expect(projectCountBucket(15)).toBe("6-15");
		expect(projectCountBucket(16)).toBe("16-30");
		expect(projectCountBucket(30)).toBe("16-30");
		expect(projectCountBucket(31)).toBe("31+");
		expect(projectCountBucket(4000)).toBe("31+");
	});
});

describe("taskCountBucket", () => {
	it("walks the whole ladder", () => {
		expect(taskCountBucket(0)).toBe("0");
		expect(taskCountBucket(1)).toBe("1-10");
		expect(taskCountBucket(10)).toBe("1-10");
		expect(taskCountBucket(11)).toBe("11-50");
		expect(taskCountBucket(50)).toBe("11-50");
		expect(taskCountBucket(51)).toBe("51-200");
		expect(taskCountBucket(200)).toBe("51-200");
		expect(taskCountBucket(201)).toBe("201-1000");
		expect(taskCountBucket(1000)).toBe("201-1000");
		expect(taskCountBucket(1001)).toBe("1001+");
	});
});


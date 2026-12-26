import { describe, it, expect } from "vitest";
import { isTestFile } from "../../shared/test-files";

describe("isTestFile", () => {
	it("flags hyphen and underscore test folders by their whole name", () => {
		expect(isTestFile("unit_tests/order.cpp")).toBe(true);
		expect(isTestFile("src/engine/Unit-Tests/order.h")).toBe(true);
		expect(isTestFile("src/my_unit_tests_data/order.cpp")).toBe(false);
	});

	it("flags JS/TS test files by suffix", () => {
		expect(isTestFile("src/utils.test.ts")).toBe(true);
		expect(isTestFile("src/utils.spec.tsx")).toBe(true);
		expect(isTestFile("src/utils.test.bun.ts")).toBe(true);
		expect(isTestFile("src/utils.spec.mjs")).toBe(true);
		expect(isTestFile("src/utils.test.cts")).toBe(true);
		expect(isTestFile("src/login.e2e.ts")).toBe(true);
		expect(isTestFile("src/login.e2e-spec.ts")).toBe(true);
		expect(isTestFile("src/login.cy.tsx")).toBe(true);
		expect(isTestFile("src/perf.bench.ts")).toBe(true);
		expect(isTestFile("src/perf.benchmark.ts")).toBe(true);
	});

	it("does not false-positive on production code", () => {
		expect(isTestFile("src/components/Button.tsx")).toBe(false);
		expect(isTestFile("src/utils/format.ts")).toBe(false);
		expect(isTestFile("backend/app/main.py")).toBe(false);
		expect(isTestFile("README.md")).toBe(false);
		expect(isTestFile("src/testing.ts")).toBe(false); // "testing" is not "test"
		expect(isTestFile("src/atest.ts")).toBe(false);
		expect(isTestFile("com/foo/latest.java")).toBe(false); // "latest" lowercase, not PascalCase
		expect(isTestFile("com/foo/digest.cs")).toBe(false);
		expect(isTestFile("src/contest.swift")).toBe(false);
	});
});

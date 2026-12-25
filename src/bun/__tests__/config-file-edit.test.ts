import { describe, it, expect } from "vitest";
import { editJsonMember } from "../../shared/config-file-edit";

function edit(text: string, key: string, value: unknown): string {
	const obj = JSON.parse(text) as Record<string, unknown>;
	const expected: Record<string, unknown> = { ...obj };
	if (value === undefined) delete expected[key];
	else expected[key] = value;
	const out = editJsonMember(text, key, value, expected);
	expect(JSON.parse(out)).toEqual(expected);
	return out;
}

describe("editJsonMember", () => {
	const TABS = '{\n\t"setupScript": "npm i",\n\t"clonePaths": ["node_modules", ".env"],\n\t"portCount": 1\n}\n';

	it("replaces one value and leaves every other byte alone", () => {
		expect(edit(TABS, "portCount", 3)).toBe(TABS.replace('"portCount": 1', '"portCount": 3'));
		// An inline array on another key stays inline.
		expect(edit(TABS, "setupScript", "bun install")).toContain('"clonePaths": ["node_modules", ".env"]');
	});

	it("handles strings holding braces, quotes and escapes", () => {
		const text = '{\n  "s": "a \\"}\\" b {",\n  "n": 1\n}\n';
		expect(edit(text, "n", 2)).toBe('{\n  "s": "a \\"}\\" b {",\n  "n": 2\n}\n');
	});
});


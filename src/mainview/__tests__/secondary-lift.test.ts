import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "..");
const read = (file: string) => readFileSync(join(root, file), "utf8");
const components = (readdirSync(root, { recursive: true }) as string[])
	.filter((file) => file.endsWith(".tsx") && !file.includes("__tests__"));

describe("secondary buttons on a panel, dialog or diff", () => {
	it("never paints an enabled button with the page colour", () => {
		const dark = components.flatMap((file) =>
			read(file).split("\n")
				.filter((line) => /border-edge bg-base(\/\d+)? .*hover:bg-elevated-hover/.test(line) && !line.includes("secondary-lift"))
				.map((line) => `${file}: ${line.trim()}`));
		expect(dark).toEqual([]);
	});

	it("leaves the disabled look to the button itself", () => {
		const rules = read("index.css").match(/^\.secondary-lift[^{]*\{/gm) ?? [];
		expect(rules).toHaveLength(3);
		for (const rule of rules) expect(rule).toMatch(/:not\([^)]*:disabled\)/);
	});

	it("keeps the diff comment styles from painting over an enabled button", () => {
		const css = read("components/TaskDiffViewer.css");
		const painted = [...css.matchAll(/([^{}]*__button--secondary[^{}]*)\{([^}]*)\}/g)].filter(([, , body]) => body.includes("background"));
		expect(painted).toHaveLength(1);
		for (const selector of painted[0][1].replace(/\/\*[\s\S]*?\*\//g, "").split(",\n")) {
			expect(selector.trim()).toMatch(/:not\(\.secondary-lift\)$|:disabled$/);
		}
	});
});

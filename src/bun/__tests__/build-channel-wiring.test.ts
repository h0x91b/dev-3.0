import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf-8");
const channelsIn = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((match) => match[1].trim());

/** The channel baked into our code decides defaults; Electrobun's decides updates. One build must never hold two. */
describe("the baked channel is the one Electrobun builds for", () => {
	it.each(["linux", "macos", "windows"])("in release-build-%s.yml", (os) => {
		const workflow = read(`.github/workflows/release-build-${os}.yml`);
		expect(channelsIn(workflow, /generate-build-info\.ts(.*)/g)).toEqual(["--channel=${{ inputs.channel }}"]);
		expect(channelsIn(workflow, /electrobun\.ts build --env=(\$\{\{.*?\}\})/g)).toEqual(["${{ inputs.channel }}"]);
	});

	it("in package:win-archive, and nowhere else in package.json", () => {
		const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
		const baked = Object.entries(scripts).filter(([, command]) => command.includes("--channel=canary"));
		expect(baked.map(([name]) => name)).toEqual(["package:win-archive"]);
		expect(baked[0][1]).toContain("build --env=canary");
	});
});

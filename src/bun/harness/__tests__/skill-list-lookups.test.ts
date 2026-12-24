import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type CatalogSkill, skillLifecycle } from "../skill-lifecycle";

vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	return { ...fs, realpathSync: vi.fn(fs.realpathSync) };
});

let root = "";
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dev3-skill-lookups-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const parse = (content: string) => ({ frontmatter: {}, body: content });
function skill(name: string): CatalogSkill {
	const baseDir = join(root, name);
	mkdirSync(baseDir);
	const filePath = join(baseDir, "SKILL.md");
	writeFileSync(filePath, `${name}\n${"A rule to follow every time.\n".repeat(40)}`);
	return { name, filePath, baseDir };
}

it("looks each path up once, however many reads and skills a long chat has", () => {
	const catalog = Array.from({ length: 20 }, (_, index) => skill(`skill-${index}`));
	symlinkSync(catalog[7].filePath, join(root, "linked.md"));
	const paths = [...Array.from({ length: 50 }, (_, index) => join(root, `note-${index}.md`)), join(root, "linked.md")];
	for (const path of paths.slice(0, -1)) writeFileSync(path, "note");
	const branch = paths.flatMap((path, index) => [
		{ id: `a${index}`, type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: `c${index}`, name: "read", arguments: { path } }] } },
		{ id: `r${index}`, type: "message", message: { role: "toolResult", toolCallId: `c${index}`, toolName: "read", content: [{ type: "text", text: "text" }] } },
	]);
	const entries = branch.map((entry) => ({ sourceEntry: entry, messages: [entry.message] }));
	const { list } = skillLifecycle({ catalog: () => catalog, parse, cwd: root });
	vi.mocked(realpathSync).mockClear();

	const listed = list({ sessionManager: { getBranch: () => branch, buildSessionProjection: () => ({ entries }) } } as never);

	expect(vi.mocked(realpathSync).mock.calls.length).toBeLessThanOrEqual(paths.length + catalog.length);
	// The one read through a link still counts as a read of its skill.
	expect(listed.filter((each) => each.state.text !== "none").map((each) => each.name)).toEqual(["skill-7"]);
});

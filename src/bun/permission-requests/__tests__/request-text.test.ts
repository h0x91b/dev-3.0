import { describe, expect, it } from "vitest";
import { describePermission } from "../describe";
import { readPromptScreen } from "../screen";

describe("what the card says a request runs", () => {
	it("shows the whole command and the agent's reason apart from it", () => {
		expect(describePermission("Bash", { command: "ls\nrm -r x", description: "List" })).toEqual({ ask: "command", body: "ls\nrm -r x", reason: "List" });
	});
	it("hides no other field that changes what runs", () => {
		expect(describePermission("Bash", { command: "ls", dangerouslyDisableSandbox: true }).body).toBe("ls\n\ndangerouslyDisableSandbox: true");
	});
	it("shows both sides of an edit, and a new file whole", () => {
		expect(describePermission("Edit", { file_path: "/a", old_string: "x", new_string: "y\nz" }).body).toBe("/a\n\n- x\n+ y\n+ z");
		expect(describePermission("Write", { file_path: "/a", content: "x" })).toMatchObject({ ask: "write", body: "/a\n\n+ x" });
	});
	it("names an unknown tool, and one whose input has another shape, with every field", () => {
		expect(describePermission("mcp__x__send", { to: "a", n: 1 })).toEqual({ ask: "tool", body: "mcp__x__send\nto: a\nn: 1", reason: null });
		expect(describePermission("Bash", { cmd: ["a"] })).toMatchObject({ ask: "tool", body: 'Bash\ncmd: ["a"]' });
		expect(describePermission("constructor", {}).ask).toBe("tool");
	});
	it("makes invisible characters visible", () => {
		expect(describePermission("Bash", { command: "a\u202Eb" }).body).toBe("a⟨U+202E⟩b");
	});
});

// Claude Code 2.1.358, captured from tmux.
const COMMAND = "O=/private/tmp/lab/tool-results/big.txt\nsed -n '1,$p' $O | tail -110";
const MENU = [
	"⏺ Bash(…)", "─".repeat(80), " Bash command", " Run shell command", "╌".repeat(80),
	" │ O=/private/tmp/lab/tool-res", " │ ults/big.txt", " │ sed -n '1,$p' $O | tail -110", "╌".repeat(80),
	" │ Claude requested permissions to edit /private/tmp/lab/tool-results/big.txt which is a sensitive file.",
	" Do you want to proceed?", " ❯ 1. Yes", "   2. No", "", " tab to amend · esc to cancel",
].join("\n");

describe("the menu on the screen", () => {
	it("is copied whole, wrapped lines and warning included", () => {
		const screen = readPromptScreen(MENU, COMMAND);
		expect(screen).toMatchObject({ kind: "menu", text: expect.stringContaining("which is a sensitive file.") });
		expect((screen as { text: string }).text).toMatch(/^Bash command\n.*2\. No/s);
	});
	it("is not shown when it is another request's, or nothing says whose it is", () => {
		expect(readPromptScreen(MENU, "rm -rf /")).toEqual({ kind: "unreadable" });
		expect(readPromptScreen(MENU, null)).toEqual({ kind: "unreadable" });
		expect(readPromptScreen(MENU.replace("─".repeat(80), ""), COMMAND)).toEqual({ kind: "unreadable" });
	});
	it("is told apart from a screen with no menu", () => {
		expect(readPromptScreen("❯ \n  ⏵⏵ auto mode on", COMMAND)).toEqual({ kind: "none" });
	});
});

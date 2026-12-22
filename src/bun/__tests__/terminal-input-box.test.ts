import { describe, expect, it } from "vitest";
import { readTerminalInputBox } from "../../shared/terminal-input-box";

const RULE = "─".repeat(60);
const claude = (line: string, below = "  ? for shortcuts") => `● Done. May I push?\n\n${RULE}\n${line}\n${RULE}\n${below}\n\n`;

describe("readTerminalInputBox", () => {
	it.each([
		["Claude's empty box", claude("❯\u00a0"), "empty"],
		["its faint suggestion under a drawn cursor", claude("❯ \u001b[7mT\u001b[27m\u001b[2mry \"fix lint\"\u001b[22m"), "empty"],
		["a draft in it", claude("❯ please do not"), "draft"],
		["the older framed box", `╭${RULE}╮\n│ > half a thought      │\n╰${RULE}╯`, "draft"],
		["an earlier message above an empty box", `❯ 1. do this\n  2. do that\n${claude("❯ ")}`, "empty"],
		["Codex's faint placeholder", "• Ready\n\n› \u001b[2mAsk Codex to do anything\u001b[0m\n\n  gpt · 80% left", "empty"],
		["a draft in Codex", "• Ready\n\n› wait\n\n  gpt · 80% left", "draft"],
		["a permission menu", "Bash command\n  git push\nDo you want to proceed?\n❯ 1. Yes\n  2. Yes, and don't ask again\n  3. No\n\nEsc to cancel", "prompt"],
		["a framed menu", "│ ❯ 1. Yes │\n│   2. No  │", "prompt"],
		["a yes/no question", "Overwrite config? (y/N)", "prompt"],
		["a shell or another agent", "~/repo main\n$ ", "unknown"],
		["an old message far above other output", `› hello\n${"line\n".repeat(20)}`, "unknown"],
		["nothing", "", "unknown"],
	])("reads %s", (_what, screen, box) => {
		expect(readTerminalInputBox(screen)).toBe(box);
	});
});

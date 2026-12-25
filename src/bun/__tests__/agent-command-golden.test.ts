import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	resolveAgentCommand,
	buildResumeCommand,
	DEV3_SYSTEM_PROMPT,
	DEV3_SYSTEM_PROMPT_CODEX,
	DEV3_SYSTEM_PROMPT_GENERIC,
	shellEscape,
	__setCodexProfileV2Override,
	type CommandOptions,
	type TemplateContext,
} from "../agents";
import type { AgentConfiguration, CodingAgent } from "../../shared/types";
import { setCurrentUiTheme } from "../theme-state";

// ---------------------------------------------------------------------------
// Golden / characterization test (Seam A) — decision 124 / AgentAdapter spec.
//
// Pins the *structure* of every launch command `resolveAgentCommand` produces
// across an (agent × config × options) matrix so the AgentAdapter refactor can
// be proved byte-identical. The three multi-KB skill bodies are redacted to
// stable sentinels (<CLAUDE_BODY_FILE>, <CODEX_DEV_INSTR>, <GENERIC_BODY>) so this
// test guards flags / quoting / delivery-channel / ordering — NOT the protocol
// prose (which changes often and is not load-bearing for command assembly).
// Claude reads its body from a file (#1734), so the path is the sentinel there.
// The wrapper around each body (e.g. `--append-system-prompt-file <CLAUDE_BODY_FILE>`
// vs `-c <CODEX_DEV_INSTR>`) stays visible, so a lost quote or a wrong delivery
// channel still fails the test.
// ---------------------------------------------------------------------------

/** Redact the three skill bodies to sentinels, matching how each is embedded. */
function redact(cmd: string): string {
	const claudeBody = shellEscape(DEV3_SYSTEM_PROMPT);
	const codexBody = shellEscape(`developer_instructions=${JSON.stringify(DEV3_SYSTEM_PROMPT_CODEX)}`);
	// The generic body is concatenated onto the prompt then shell-escaped as a
	// whole, so its apostrophes are rewritten ('→'\''). Redact the escaped inner.
	const genericEscapedInner = shellEscape(DEV3_SYSTEM_PROMPT_GENERIC).slice(1, -1);
	return cmd
		// Claude's body travels in a file whose path is machine specific. A Windows
		// path holds backslashes, so `quoteIfUnsafe` wraps it and the sentinel has to
		// swallow BOTH quotes — matching only the path left the closing one behind and
		// every claude case failed on the Windows runner alone (Seq 1917). The
		// backreference keeps the pair symmetric: a genuinely lost quote still fails.
		.replace(/(['"]?)[^\s'"]*[/\\]agent-prompts[/\\]claude\.md\1/g, "<CLAUDE_BODY_FILE>")
		.split(claudeBody).join("<CLAUDE_BODY>")
		.split(codexBody).join("<CODEX_DEV_INSTR>")
		.split(genericEscapedInner).join("<GENERIC_BODY>");
}

const CTX: TemplateContext = {
	taskTitle: "Fix bug",
	taskDescription: "Fix the login bug",
	projectName: "my-project",
	projectPath: "/path/to/project",
	worktreePath: "/path/to/worktree",
};

const agent = (baseCommand: string): CodingAgent => ({
	id: "a",
	name: "A",
	baseCommand,
	configurations: [],
	defaultConfigId: "d",
});
const cfg = (o?: Partial<AgentConfiguration>): AgentConfiguration => ({ id: "d", name: "D", model: "sonnet", ...o });

const SID = "11111111-1111-1111-1111-111111111111";

/** Per-agent model, matching the generator that produced EXPECTED below. */
function modelFor(base: string): string | undefined {
	if (base === "codex") return "gpt-5.6-sol";
	if (base === "opencode") return "anthropic/claude-opus-4-6";
	if (base === "gemini") return "gemini-3-pro";
	if (base === "agent") return undefined;
	return "sonnet";
}

const THROWS = "<THROWS>";

interface Case {
	name: string;
	base: string;
	config: AgentConfiguration;
	options?: CommandOptions;
	ctx?: TemplateContext;
}

/** One case per agent family, plus the Codex resume that must refuse `--last`. */
function buildCases(): Case[] {
	const c = (name: string, base: string, options?: CommandOptions): Case => ({ name, base, config: cfg({ model: modelFor(base) }), options });
	return [
		c("claude/fresh", "claude"),
		c("claude/resume-sid", "claude", { resume: true, sessionId: SID }),
		c("codex/fresh", "codex"),
		c("codex/resume-nosid", "codex", { resume: true }),
		c("gemini/fresh", "gemini"),
		c("agent/fresh", "agent"),
		c("opencode/fresh", "opencode"),
		c("aider/fresh", "aider"),
	];
}

// Captured against the pre-refactor code (reproduce-first). The AgentAdapter
// migration must reproduce every one of these strings verbatim.
const EXPECTED: Record<string, string> = {
	"claude/fresh": "claude --model sonnet --allow-dangerously-skip-permissions --append-system-prompt-file <CLAUDE_BODY_FILE> -- 'Fix the login bug'",
	"claude/resume-sid": "claude --resume 11111111-1111-1111-1111-111111111111 --model sonnet --allow-dangerously-skip-permissions --append-system-prompt-file <CLAUDE_BODY_FILE>",
	"codex/fresh": "codex --model gpt-5.6-sol -c 'default_permissions=\"dev3\"' --profile dev3-dark -c 'tui.theme=\"dracula\"' -c check_for_update_on_startup=false -c <CODEX_DEV_INSTR> -- 'Fix the login bug'",
	// Codex is never resumed without an id: `--last` is not task-scoped (#1847).
	"codex/resume-nosid": THROWS,
	"gemini/fresh": "gemini --model gemini-3-pro -- 'Fix the login bug'",
	"agent/fresh": "agent -- 'Fix the login bug\n\n<GENERIC_BODY>'",
	"opencode/fresh": "opencode --model anthropic/claude-opus-4-6 --prompt 'Fix the login bug\n\n<GENERIC_BODY>'",
	"aider/fresh": "aider --model sonnet -- 'Fix the login bug'",
};

// The expectations below are POSIX text, so the platform is pinned rather than
// inherited. Quoting follows the launch dialect (a `"` inside an argument is
// written `\"` on Windows), which would otherwise make this whole file fail on a
// Windows machine and say nothing about the structure it exists to guard. The
// Windows spelling has its own test: `agent-launch-args.test.ts`.
const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");

beforeEach(() => {
	Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
	setCurrentUiTheme("dark");
	// Force pre-0.131 profile semantics so codex theme cases are deterministic
	// regardless of the installed codex version.
	__setCodexProfileV2Override(false);
});

afterEach(() => {
	if (realPlatform) Object.defineProperty(process, "platform", realPlatform);
	__setCodexProfileV2Override(null);
});

describe("resolveAgentCommand — golden matrix (structural, byte-identical)", () => {
	const cases = buildCases();

	it.each(cases.map((c) => [c.name, c] as const))("%s", async (_name, c) => {
		if (EXPECTED[c.name] === THROWS) {
			await expect(resolveAgentCommand(agent(c.base), c.config, c.ctx ?? CTX, c.options)).rejects.toThrow(/never resumes Codex with --last/);
			return;
		}
		const out = await resolveAgentCommand(agent(c.base), c.config, c.ctx ?? CTX, c.options);
		expect(redact(out)).toBe(EXPECTED[c.name]);
	});
});

describe("buildResumeCommand — golden", () => {
	it.each([
		["claude", "sid-x", "claude --resume sid-x"],
		["codex", undefined, null],
		["codex", "sid-x", "codex resume sid-x -c check_for_update_on_startup=false"],
		["aider", "sid-x", null],
	] as const)("%s (sid=%s)", (base, sid, expected) => {
		expect(buildResumeCommand(base, sid ?? undefined)).toBe(expected);
	});
});

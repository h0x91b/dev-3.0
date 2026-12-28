import { describe, expect, it } from "vitest";
import { PANE_INPUT_LIMITS } from "../../shared/pane-input";
import { getAgentAdapter, hasAgentAdapter, agentKey, claudeAdapter, codexAdapter, geminiAdapter, cursorAdapter, opencodeAdapter, copilotAdapter, ompAdapter, piAdapter, agyAdapter, genericAdapter, shellEscape, type AdapterLaunchOptions, type TemplateContext } from "../../shared/agent-adapters";
import { DEV3_AUTO_APPROVED_SUBCOMMANDS } from "../../shared/agent-hooks";
import { CLAUDE_SKILL_BODY, CODEX_SKILL_BODY, GENERIC_SKILL_BODY, OMP_SKILL_BODY, PI_SKILL_BODY } from "../../shared/agent-skill-content";
import { type AgentConfiguration } from "../../shared/types";

// ---------------------------------------------------------------------------
// Seam B — per-adapter contract tests. Each adapter is a PURE descriptor, so
// these assert its launchArgs / buildResumeCommand / trustKinds / hooksSpec /
// capability flags in isolation, with no fs/PTY. Skill bodies are redacted to
// sentinels (the full-matrix byte-identity vs. the backend is guarded by the
// Seam A golden test once resolveAgentCommand delegates here).
// ---------------------------------------------------------------------------

function redact(cmd: string): string {
	const genericEscapedInner = shellEscape(GENERIC_SKILL_BODY).slice(1, -1);
	return cmd
		.split(shellEscape(CLAUDE_SKILL_BODY)).join("<CLAUDE_BODY>")
		.split(shellEscape(`developer_instructions=${JSON.stringify(CODEX_SKILL_BODY)}`)).join("<CODEX_DEV_INSTR>")
		.split(shellEscape(OMP_SKILL_BODY)).join("<OMP_BODY>")
		.split(shellEscape(PI_SKILL_BODY)).join("<PI_BODY>")
		.split(genericEscapedInner).join("<GENERIC_BODY>");
}

const CTX: TemplateContext = {
	taskTitle: "Fix bug",
	taskDescription: "Fix the login bug",
	projectName: "my-project",
	projectPath: "/path/to/project",
	worktreePath: "/path/to/worktree",
};
const cfg = (o?: Partial<AgentConfiguration>): AgentConfiguration => ({ id: "d", name: "D", ...o });
const CODEX_RT = { themedProfile: "dev3-dark", theme: "dracula", profileLaunchFlag: "--profile" } as const;

/** Run an adapter's launchArgs, join to a string, and redact skill bodies. */
function launch(base: string, config: AgentConfiguration | undefined, options?: AdapterLaunchOptions): string {
	return redact(getAgentAdapter(base).launchArgs(base, config, CTX, options).join(" "));
}

describe("registry", () => {
	it("resolves known base commands by last path segment, and falls back to the generic adapter", () => {
		expect(getAgentAdapter("claude")).toBe(claudeAdapter);
		expect(getAgentAdapter("/opt/homebrew/bin/codex")).toBe(codexAdapter);
		expect(getAgentAdapter("/usr/local/bin/gemini")).toBe(geminiAdapter);
		expect(getAgentAdapter("agent")).toBe(cursorAdapter);
		expect(getAgentAdapter("opencode")).toBe(opencodeAdapter);
		expect(getAgentAdapter("/Users/me/.local/bin/copilot")).toBe(copilotAdapter);
		expect(getAgentAdapter("omp")).toBe(ompAdapter);
		expect(getAgentAdapter("pi")).toBe(piAdapter);
		expect(getAgentAdapter("/home/u/.local/bin/pi")).toBe(piAdapter);
		expect(getAgentAdapter("/Users/me/.local/bin/agy")).toBe(agyAdapter);

		for (const unknown of ["aider", "bash", "/weird/path/my-agent", "my-claude"]) {
			expect(getAgentAdapter(unknown), unknown).toBe(genericAdapter);
		}
		expect(hasAgentAdapter("claude")).toBe(true);
		expect(hasAgentAdapter("aider")).toBe(false);
		expect(agentKey("/a/b/claude")).toBe("claude");
		expect(agentKey("codex")).toBe("codex");
	});
});

describe("a declared family overrides the command-name guess", () => {
	it("gives a declared wrapper the CLI's resume support, resuming rather than re-sending the prompt", () => {
		const adapter = getAgentAdapter("my-claude", "claude");
		expect(adapter.supportsResume).toBe(true);
		expect(adapter.supportsPreAssignedSessionId).toBe(true);
		expect(adapter.buildResumeCommand("my-claude", "abc")).toBe("my-claude --resume abc");
		expect(adapter.transcriptStore?.("/w", ["/home/.claude"])).toEqual(
			claudeAdapter.transcriptStore?.("/w", ["/home/.claude"]),
		);

		const ctx: TemplateContext = { taskTitle: "T", taskDescription: "ORIGINAL PROMPT", projectName: "p", projectPath: "/p", worktreePath: "/w" };
		const resume: AdapterLaunchOptions = { resume: true, sessionId: "sess-1" };
		const declared = adapter.launchArgs("my-claude", undefined, ctx, resume).join(" ");
		expect(declared).toContain("--resume sess-1");
		expect(declared).not.toContain("ORIGINAL PROMPT");
		// Without the declaration this is byte-identical to a fresh launch.
		expect(getAgentAdapter("my-claude").launchArgs("my-claude", undefined, ctx, resume).join(" ")).toContain("ORIGINAL PROMPT");
	});
});

describe("per-adapter descriptors", () => {
	it("exitProgram interrupts, types the quit command, then submits — inside the pane-input delay budget", () => {
		const rows = [
			[claudeAdapter, "/exit"],
			[codexAdapter, "/quit"],
			[geminiAdapter, "/quit"],
			[cursorAdapter, "/exit"],
			[opencodeAdapter, "/exit"],
			[copilotAdapter, "/exit"],
			[piAdapter, "/quit"],
			[agyAdapter, "/quit"],
		] as const;
		for (const [adapter, command] of rows) {
			const program = adapter.exitProgram();
			expect(program, adapter.command).not.toBeNull();
			expect(program!.map((stage) => stage.steps), adapter.command).toEqual([
				[{ kind: "key", key: "ctrl-c" }],
				[{ kind: "text", text: command }],
				[{ kind: "key", key: "enter" }],
			]);
			// The gaps are what let the CLI redraw before the command and see a discrete Enter.
			expect(program![0]!.delayBeforeMs).toBeUndefined();
			expect(program![1]!.delayBeforeMs).toBeGreaterThan(0);
			expect(program![2]!.delayBeforeMs).toBeGreaterThan(0);
			// Must stay inside the pane-input seam's in-band delay budget or the send is refused.
			const totalDelay = program!.reduce((sum, stage) => sum + (stage.delayBeforeMs ?? 0), 0);
			expect(totalDelay, adapter.command).toBeLessThanOrEqual(PANE_INPUT_LIMITS.maxTotalDelayMs);
		}
		expect(genericAdapter.exitProgram(), "an unknown CLI has no quit command").toBeNull();
	});
});

describe("launchArgs — Claude", () => {
	it("always adds --allow-dangerously-skip-permissions, but never duplicates a bypass flag", () => {
		// Auto/Plan (no bypass flag) → adapter injects the allow flag.
		expect(launch("claude", cfg({ model: "sonnet", permissionMode: "acceptEdits" })))
			.toBe("claude --model sonnet --permission-mode acceptEdits --allow-dangerously-skip-permissions --append-system-prompt <CLAUDE_BODY> -- 'Fix the login bug'");
		// Preset already carries the hard flag (via additionalArgs, appended after
		// the system prompt) → adapter does NOT inject --allow- on top of it.
		expect(launch("claude", cfg({ model: "sonnet", additionalArgs: ["--dangerously-skip-permissions"] })))
			.toBe("claude --model sonnet --append-system-prompt <CLAUDE_BODY> --dangerously-skip-permissions -- 'Fix the login bug'");
		// Preset already carries the allow flag → keep exactly one (no duplicate).
		expect(launch("claude", cfg({ model: "sonnet", additionalArgs: ["--allow-dangerously-skip-permissions"] })))
			.toBe("claude --model sonnet --append-system-prompt <CLAUDE_BODY> --allow-dangerously-skip-permissions -- 'Fix the login bug'");
	});
});

describe("launchArgs — Codex", () => {
	// A preset built by hand carries no flags at all. Codex's own default
	// permissions do not include ~/.dev3.0, so without this the agent runs but
	// `dev3 current` dies with EPERM and the task's status never moves.
	it("a preset that decides nothing still gets the dev3 permissions preset and profile (where the hook trust lives)", () => {
		for (const [label, model] of [["empty preset", undefined], ["model-roles preset", "openrouter/ds-flash-0731"]] as const) {
			const command = launch("codex", cfg({ model }), { codex: CODEX_RT });
			expect(command, label).toContain(`-c 'default_permissions="dev3"'`);
			expect(command, label).toContain("--profile dev3-dark");
		}
		// With the flag the installed codex actually accepts.
		expect(launch("codex", cfg({}), { codex: { ...CODEX_RT, profileLaunchFlag: "--profile-v2" } })).toContain("--profile-v2 dev3-dark");
	});

	// Codex exits at once on a repeated flag, so a second one would kill every launch.
	it("asks for the scrollback once, on resume too, and never over a preset's own screen mode", () => {
		const count = (additionalArgs: string[], options: AdapterLaunchOptions = {}) =>
			launch("codex", cfg({ additionalArgs }), { codex: { ...CODEX_RT, keepScrollback: true }, ...options }).split("--no-alt-screen").length - 1;
		expect(count([])).toBe(1);
		expect(count(["--no-alt-screen"], { resume: true, sessionId: "id" })).toBe(1);
		expect(count(["-c", 'tui.alternate_screen="always"'])).toBe(0);
		expect(launch("codex", cfg({}), { codex: CODEX_RT })).not.toContain("--no-alt-screen");
	});
});

describe("launchArgs — agy", () => {
	/** The one `--settings` argument, parsed back out of its shell quoting. */
	function sessionSettings(args: string[]): Record<string, any> {
		const raw = args[args.indexOf("--settings") + 1]!;
		return JSON.parse(raw.slice(1, -1).replaceAll("'\\''", "'"));
	}

	describe("the per-session --settings", () => {
		it("allows exactly the auto-approved dev3 metadata subcommands, in every spelling the agent types", () => {
			const { allow } = sessionSettings(agyAdapter.launchArgs("agy", cfg(), CTX)).permissions;
			expect(allow).toEqual(["dev3", "~/.dev3.0/bin/dev3"].flatMap((cli) => DEV3_AUTO_APPROVED_SUBCOMMANDS.map((sub) => `command(${cli} ${sub})`)));
			expect(allow).toContain("command(dev3 note)");
			expect(allow).toContain("command(dev3 projects list)");
			// The confirmation setting is the gate for closing an extra agent; the harness does not ask on top.
			expect(allow).toContain("command(dev3 agent exit)");
			// Whatever starts a process stays behind agy's own prompt.
			for (const rule of ["command(dev3 pane run)", "command(dev3 dev-server start)", "command(dev3 agent spawn)", "command(dev3 remote)"]) {
				expect(allow).not.toContain(rule);
			}

			// The account-home absolute spelling the agent types after reading a hook command.
			const home = sessionSettings(agyAdapter.launchArgs("agy", cfg(), CTX, { agy: { accountHome: "/Users/me/" } })).permissions.allow;
			expect(home).toContain("command(/Users/me/.dev3.0/bin/dev3 overview)");
			expect(home).toContain("command(dev3 overview)");
			expect(home).toContain("command(/Users/me/.dev3.0/bin/dev3 projects list)");
			expect(home).not.toContain("command(/Users/me/.dev3.0/bin/dev3 pane run)");
			// `~` points into a launcher's HOME once the account home is known.
			expect(home.some((rule: string) => rule.includes("~"))).toBe(false);
			expect(home).toHaveLength(DEV3_AUTO_APPROVED_SUBCOMMANDS.length * 2);
		});
	});
});

describe("launchArgs — provider routing args (registry promise)", () => {
	it("Codex places providerArgs BEFORE additionalArgs so a user -c override wins (last-wins)", () => {
		const cmd = launch(
			"codex",
			cfg({ model: undefined, additionalArgs: ["-c", 'model_provider="my-own"'] }),
			{ providerArgs: ["-c", 'model_provider="amazon-bedrock-runtime"'] },
		);
		const injected = cmd.indexOf('model_provider="amazon-bedrock-runtime"');
		const user = cmd.indexOf('model_provider="my-own"');
		expect(injected).toBeGreaterThan(-1);
		expect(user).toBeGreaterThan(injected);
	});
});


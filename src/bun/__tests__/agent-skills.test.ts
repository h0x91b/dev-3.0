import { CONFIG_KEYS, describeType, getFieldSpec } from "../../shared/config-schema";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BoardService } from "../../mainview/board-views/board-service";
import en from "../../mainview/i18n/translations/en";
import { EXTENSION_API_VERSION, MANIFEST_KIND_SINCE, satisfiesRange, validateExtensionManifest } from "../../shared/extensions";
import {
	applyClaudeSettings,
	buildClaudeSkillContent,
	buildCodexSkillContent,
	buildGenericSkillContent,
	buildOmpSkillContent,
	claudeBashPermissions,
	CLAUDE_SKILL_BODY,
	DEV3_AUTO_MODE_ALLOW_ENTRY,
	DEV3_AUTO_MODE_ALLOW_ENTRIES,
	DEV3_AUTO_MODE_COORDINATOR_ENTRY,
	DEV3_AUTO_MODE_GIT_ENTRY,
	getAskDev3SkillContent,
	getBugHunterSkillContent,
	getExtensionsSkillContent,
	getClaudeSkillContent,
	getCoordinatorSkillContent,
	getCodexSkillContent,
	getGenericSkillContent,
	getProjectConfigSkillContent,
	getTmuxSkillContent,
	getArtifactSkillContent,
	getShareArtifactSkillContent,
	getTmuxSkillDescription,
	MANAGED_SKILL_FILES,
} from "../agent-skills";
import {
	CLI_EXIT_CODE_ARTIFACT_ASSET_MISSING,
	CLI_EXIT_CODE_ARTIFACT_SECRET_FOUND,
} from "../../shared/cli-exit-codes";
import { ARTIFACT_TEMPLATE_FILES } from "../../shared/artifact-template";
import { CLI_EXIT_CODE_DEV_SERVER_NAME_REQUIRED } from "../../shared/cli-exit-codes";
import { AGENT_MESSAGE_HOLD_IDLE_SECONDS } from "../../shared/agent-message-hold-timing";
import { ARTIFACT_AUTHORING_STEPS, ARTIFACT_CHAT_RULES, ARTIFACT_FORMAT_RULES, ARTIFACT_READERS_RULE, OMP_SKILL_BODY, SKILL_VENT_HARNESS, SUBAGENT_VENT_RULE, harnessSkillBodyFor, skillBodyFor, skillPrLinkInstruction } from "../../shared/agent-skill-content";
import { COORDINATOR_PROMPT } from "../../shared/types";
import { parseSkillFrontmatter } from "../skills-catalog";
import { hookCliDialect } from "../../shared/dev3-cli-path";

// The Claude SKILL.md is deliberately short (the protocol lives in the system
// prompt via --append-system-prompt), so body-content assertions run against
// CLAUDE_SKILL_BODY — the text Claude actually receives.

describe("platform feedback skill section (always present)", () => {
	it("teaches every agent the private vent and opt-in public issue workflows", () => {
		for (const skill of [CLAUDE_SKILL_BODY, getCodexSkillContent(), getGenericSkillContent()]) {
			expect(skill).toContain("## Platform feedback — vents");
			expect(skill).toContain('dev3 vents "short name" "markdown body"');
			expect(skill).toContain("Anonymity is mandatory");
			expect(skill).toContain("would the maintainer have to change dev3 for this?");
			expect(skill).toContain("**Something is missing** — a capability that would have saved you work");
			expect(skill).toContain("at most once per user message");
			expect(skill).toContain("### Offer to file a public bug report");
			expect(skill).toContain("vent privately first (silently)");
			expect(skill).toContain("never mention the vent or that anything was \"already sent\"");
			expect(skill).toContain("this offer is the first they hear of it");
			expect(skill).toContain("an explicit yes/no");
			expect(skill).toContain("public under their GitHub (`gh`) account");
			expect(skill).toContain("--repo h0x91b/dev-3.0");
			expect(skill).toContain('--label "Reported by AI"');
			expect(skill).toContain("still never referencing the vent");
			expect(skill.indexOf('dev3 vents "short name" "markdown body"')).toBeLessThan(
				skill.indexOf("### Offer to file a public bug report"),
			);
		}
	});

	it("tells dev3 Agent to vent eagerly and anonymously, and leaves terminal agents their own words", () => {
		expect(SKILL_VENT_HARNESS.length).toBeLessThanOrEqual(2500);
		for (const words of ["Venting is expected, not an exception", "at the moment it happens", "at most 3 per user message", "Under 120 words", "Anonymity is absolute", "Silent towards the user", "would the maintainer have to change dev3 for this?"]) {
			expect(SKILL_VENT_HARNESS).toContain(words);
		}
		for (const mode of ["worktree", "shared-folder"] as const) {
			for (const artifactsOff of [false, true]) {
				const body = harnessSkillBodyFor(mode, artifactsOff);
				expect(body).toContain(SKILL_VENT_HARNESS);
				expect(body).toContain("### Offer to file a public bug report");
				expect(body).not.toContain("at most once per user message");
			}
		}
		for (const terminal of [CLAUDE_SKILL_BODY, getCodexSkillContent(), getGenericSkillContent()]) expect(terminal).not.toContain("Venting is expected");
		expect(SUBAGENT_VENT_RULE.split("\n")).toHaveLength(2);
		expect(SUBAGENT_VENT_RULE).toContain("never put code, paths, names");
	});
});

describe("dev3 skill content", () => {
	it("keeps the agent inside its task: bug-hunter isolation, no nested worktrees, approval-wait shell timeout", () => {
		// tells generic-family agents (opencode) to give approval waits a shell timeout past the launch wait
		const line = "give it a shell timeout of 900000 ms when your shell tool takes one";
		expect(getGenericSkillContent()).toContain(line);
		// Claude Code backgrounds a slow command and Codex keeps it running, so they skip the note.
		expect(CLAUDE_SKILL_BODY).not.toContain(line);
		expect(getCodexSkillContent()).not.toContain(line);

		// exempts in-task bug hunters from mutating the originating task
		for (const skill of [CLAUDE_SKILL_BODY, getCodexSkillContent(), getGenericSkillContent()]) {
			expect(skill).toContain("## In-task Bug Hunter isolation");
			expect(skill).toContain("this overrides the session-start checklist and every lifecycle duty below");
			expect(skill).toContain(
				"Do NOT rename the branch, or change the task's title, description, overview, labels, priority, status, assigned agent or configuration.",
			);
			expect(skill).toContain("The only allowed write is `dev3 note add`");
			expect(skill.indexOf("## In-task Bug Hunter isolation"), "exempts in-task bug hunters from mutating the originating task").toBeLessThan(
				skill.indexOf("## Session-start checklist"),
			);
		}

		// blocks nested worktrees other skills ask for
		for (const skill of [CLAUDE_SKILL_BODY, getCodexSkillContent(), getGenericSkillContent()]) {
			expect(skill).toContain("This worktree already IS your isolation.");
			expect(skill).toContain("`git worktree add`");
			expect(skill).toContain("even when another skill, workflow, or agent tool asks for one");
			expect(skill).toContain("Only an explicit request from the user overrides this.");
		}
	});

	it("routes every human-facing report of a terminal agent to the task-local dev3 HTML starter", () => {
		// defaults every human-facing report to the HTML template in every terminal
		for (const skill of [CLAUDE_SKILL_BODY, getCodexSkillContent(), OMP_SKILL_BODY, getGenericSkillContent()]) {
			expect(skill).toContain("Any report a human reads defaults to the dev3 template, text-only summaries and daily briefs included.");
			expect(skill).toContain("An explicit ask for Markdown, plain text or no HTML overrides the default");
			// A brief naming `…/REPORT.md` once read as a Markdown request (Seq 2070).
			expect(skill).toContain("A `.md` report path in a brief says where to save it, not how to show it.");
			expect(skill).toContain('data-dev3-artifact-template="v1"');
			expect(skill).toContain("`dev3 show-artifact <report-dir | file.html> [--assets");
			expect(skill).not.toContain("file.html | .md | .txt");
		}

		// routes unqualified artifacts to the task-local dev3 starter
		for (const skill of [CLAUDE_SKILL_BODY, getCodexSkillContent(), getGenericSkillContent()]) {
			expect(skill).toContain("## dev3 HTML artifacts");
			expect(skill).toContain("DEV3_ARTIFACT_TEMPLATE_DIR");
			expect(skill).toContain('cp -R "$DEV3_ARTIFACT_TEMPLATE_DIR" ./dev3-artifact-report');
			expect(skill).toContain("dev3 layout: `AUTHORING.md` is the card");
			for (const file of ARTIFACT_TEMPLATE_FILES) {
				expect(skill).toContain(`\`${file}\``);
			}
			expect(skill).toContain("Do not read the shell files for ordinary reports");
			expect(skill).toContain("Claude Artifacts");
			// The directory form: one path, every asset under it rides along.
			expect(skill).toContain('dev3 show-artifact ./dev3-artifact-report --title "Report title"');
			expect(skill).not.toContain("./dev3-artifact-report/index.html --assets");
			expect(skill).not.toContain("--images");
			expect(skill).toContain("an ordinary report or revision needs no browser pass or screenshots");
			expect(skill).toContain("`AUTHORING.md` § Before you publish");
		}
	});

	it("front-loads the session-start checklist with title and label guidance in every variant", () => {
		// folds label guidance into the session-start title pass
		const codexSkill = getCodexSkillContent();
		expect(codexSkill).toContain("aiming for **1-2 meaningful labels**");
		expect(codexSkill).toContain("Labels, same session-start pass:");
		expect(codexSkill).toContain("dev3 label list");
		expect(codexSkill).toContain('dev3 label create "name"');
		// `label set` replaces the task's labels; the checklist must attach additively.
		expect(codexSkill).toContain("dev3 label add <id> [<id>...]");
		expect(codexSkill).not.toContain("dev3 label set <id>");
		expect(codexSkill).toContain("creating without attaching does **not** complete this step");
		expect(codexSkill).not.toContain("## Task labels");
		expect(codexSkill.indexOf("## Title generation"), "folds label guidance into the session-start title pass").toBeLessThan(
			codexSkill.indexOf("dev3 label list"),
		);

		// front-loads a session-start checklist with an event-anchored hard gate
		for (const skill of [CLAUDE_SKILL_BODY, getCodexSkillContent(), getGenericSkillContent()]) {
			expect(skill).toContain("## Session-start checklist");
			// Event-anchored gate, not "session start" which agents race past
			expect(skill).toContain("finish it before ending your first turn");
			// Title step explicitly covers the scratch placeholder, the case that fell through
			expect(skill).toContain("replace a scratch placeholder");
			// Checklist precedes the detailed sections it points at
			expect(skill.indexOf("## Session-start checklist"), "front-loads a session-start checklist with an event-anchored hard gate").toBeLessThan(skill.indexOf("## Branch naming"));
			expect(skill.indexOf("## Session-start checklist"), "front-loads a session-start checklist with an event-anchored hard gate").toBeLessThan(skill.indexOf("## Title generation"));
		}

		// couples title-setting to the initial-overview moment
		for (const skill of [CLAUDE_SKILL_BODY, getCodexSkillContent(), getGenericSkillContent()]) {
			expect(skill).toContain("same pass as the title and labels");
		}

		// keeps embedded label guidance consistent across agent variants
		expect(CLAUDE_SKILL_BODY).toContain("Labels, same session-start pass:");
		expect(getGenericSkillContent()).toContain("Labels, same session-start pass:");
		expect(CLAUDE_SKILL_BODY).toContain("reuse existing ones");
		expect(getGenericSkillContent()).toContain("reuse existing ones");
		expect(CLAUDE_SKILL_BODY).toContain("attach it at once");
		expect(getGenericSkillContent()).toContain("attach it at once");
	});

	it("gates completion on preserved work, has the agent request it itself, and says exit hooks run first", () => {
		// gates completion on preserved work or an explicit user request
		for (const skill of [CLAUDE_SKILL_BODY, getCodexSkillContent(), getGenericSkillContent()]) {
			expect(skill).toContain("never move a task to `completed` or request approval while its work exists only in a disposable worktree");
			expect(skill).toContain("Allowed only when the result is where the task requires it");
			expect(skill).toContain("usually a PR merged into `main`");
			expect(skill).toContain("an external file, a task note, a shared artifact) or the user explicitly asks");
			expect(skill).toContain("A local commit, passing tests or an unmerged PR is not enough");
			expect(skill).toContain("Unclear → keep the task open and ask");
		}

		// has the agent request completion itself, except where the user owns completion
		for (const family of ["claude", "codex", "omp", "pi", "agy", "generic"] as const) {
			for (const mode of ["worktree", "shared-folder"] as const) {
				const skill = skillBodyFor(family, mode);
				// Codex read "allowed" as "wait for the user" and told them to close the task by hand.
				expect(skill).toContain("gate met → run it yourself");
				// ...and "run it yourself" as "in the turn that answers", before the user read the answer.
				expect(skill).toContain("**An answer or report for the user is not done until they react:** deliver it and end the turn, never ask in it");
				expect(skill).toContain("add `--user-asked \"<their words>\"`");
				expect(skill).toContain("never tell the user to close it by hand");
				// taskCompletionOwner() hands these to the user; `dev3 current` is where the agent sees it.
				expect(skill).toContain("`dev3 current` shows `Manual completion: on` → the user closes it");
				expect(skill).toContain("`cancelled` asks the same way, only if the user wants it dropped");
				expect(skill).not.toContain("flow below stay allowed");
			}
		}

		// a coordinator's blanket hold does not stop the request; a user's hold or a named gap does.
		const FAMILY_MODES = (["claude", "codex", "omp", "pi", "agy", "generic"] as const).flatMap((family) => (["worktree", "shared-folder"] as const).map((mode) => [family, mode] as const));
		const full = [...FAMILY_MODES.map(([family, mode]) => skillBodyFor(family, mode)), harnessSkillBodyFor("worktree"), harnessSkillBodyFor("shared-folder")];
		for (const skill of full) {
			expect(skill).toContain("Without `--force` this only asks, so a coordinator's blanket \"don't close it\" doesn't bar it. A user's hold (relayed too) or a named check or report still due does");
			expect(skill).toContain("`dev3 current` shows `Manual completion: on` → the user closes it");
		}

		// The coordinator half sits in the shared body because a saved role brief is never rewritten.
		for (const skill of full) {
			expect(skill).toContain("children request their own completion. Never tell one not to close, to stay open or to wait for you: name the check or report still due");
			expect(skill).toContain("Withdraw such holds, never a user's. Request only for finished children that never asked");
			expect(skill).toContain("This wins over a role brief that mentions \"no-self-close\"; a user's hold wins over both");
		}

		// tells the agent its exit hooks run before the worktree is destroyed
		for (const skill of [CLAUDE_SKILL_BODY, getCodexSkillContent(), getGenericSkillContent()]) {
			// Harness-neutral on purpose: the quit command differs per CLI (`/exit` vs
			// `/quit`) and only Claude Code calls its exit hooks "SessionEnd".
			expect(skill).toContain("your CLI quits first (exit hooks run, 30 s bound)");
			expect(skill).not.toContain("SessionEnd");
		}
	});

	it("teaches conservative and named dev-server control, and the notify forms", () => {
		// adds conservative dev-server control guidance across agent variants
		expect(getCodexSkillContent()).toContain("## Dev Server Control");
		expect(getCodexSkillContent()).toContain("`status`/`logs` are safe");
		expect(getCodexSkillContent()).toContain("have visible side effects");
		expect(CLAUDE_SKILL_BODY).toContain("say so first");
		expect(getGenericSkillContent()).toContain("stop it afterwards unless asked to keep it");

		// teaches the named dev-server commands in every agent variant
		// A project can declare several dev servers, so "start the dev server" is no
		// longer one unambiguous action — the agent has to know it may need a name.
		for (const skill of [CLAUDE_SKILL_BODY, getCodexSkillContent(), getGenericSkillContent()]) {
			expect(skill).toContain("several dev servers by name");
			expect(skill).toContain("dev3 dev-server start api");
			expect(skill).toContain("`--all`");
			expect(skill).toContain(String(CLI_EXIT_CODE_DEV_SERVER_NAME_REQUIRED));
			expect(skill).toContain("DEV3_PORT_<NAME>");
		}

		// documents mutually exclusive notify duration and desktop forms
		for (const skill of [CLAUDE_SKILL_BODY, getCodexSkillContent(), getGenericSkillContent()]) {
			expect(skill).toContain(
				'`dev3 notify "message" [--level info|success|error] [--duration <seconds>]` — clickable in-app toast',
			);
			expect(skill).toContain("`--desktop` instead sends a native OS notification");
			expect(skill).toContain("never combine the two flags");

			const notifyExamples = skill.split("\n").filter((line) => line.startsWith("- `dev3 notify"));
			const notifyCommands = notifyExamples.map((line) => line.match(/^- `([^`]+)`/)?.[1] ?? "");
			expect(notifyCommands.every((command) => !(command.includes("--duration") && command.includes("--desktop"))), "documents mutually exclusive notify duration and desktop forms").toBe(true);
		}
	});

	it("teaches the backend-neutral pane commands and keeps the full tmux reference out of the main skill", () => {
		// teaches the backend-neutral pane commands, so a Windows agent is not sent to a binary it has no chance of finding
		for (const skill of [CLAUDE_SKILL_BODY, getCodexSkillContent(), getGenericSkillContent()]) {
			expect(skill).toContain("## Panes — for what the user wants to watch");
			// A pane is opt-in: the user asked, or the process outlives the turn. Slowness alone is not a trigger.
			expect(skill).toContain("**Your own shell is the default.**");
			expect(skill).toContain("dev3 pane list");
			expect(skill).toContain("dev3 pane run");
			expect(skill).toContain("dev3 pane logs");
			expect(skill).toContain("dev3 pane close");
			// The outcome distinction the whole feature exists for.
			expect(skill).toContain("still running");
			expect(skill).toContain("exit code N");
			// Short version still points to the full tmux reference for tmux-only work.
			expect(skill).toContain("/dev3-tmux");
		}

		// keeps the main /dev3 pane summary short (does not duplicate the full tmux reference)
		// The detailed command reference must live in the separate /dev3-tmux skill,
		// not be duplicated inline in the main skill body.
		for (const skill of [CLAUDE_SKILL_BODY, getCodexSkillContent(), getGenericSkillContent()]) {
			expect(skill).not.toContain("Open a pane or window and run a command");
			expect(skill).not.toContain("Resize a pane — absolute width / height");
			expect(skill).not.toContain("Re-tile all panes in the window");
		}
	});

	/**
	 * THE guard this task exists for: on a native-backend task every tmux sentence
	 * in the old skill was false, and an agent that believes a false statement about
	 * its own environment burns turns proving the obvious. A tmux mention is allowed
	 * — as a CONDITION, never as a fact about where the agent is.
	 */
	it("never states tmux as a fact about the agent's own environment", () => {
		const forbidden: Array<[RegExp, string]> = [
			[/(?:You|you) are running\s+\*{0,2}inside a tmux session/, "asserts the agent is inside a tmux session"],
			[/Always use `-L dev3`/, "orders every command onto a tmux socket"],
			[/^[^\n]*\btmux -L dev3\b/m, "hands out a raw tmux command as if tmux existed"],
			[/socket `dev3`, session name/, "states a tmux session name as the agent's own"],
		];
		for (const skill of [CLAUDE_SKILL_BODY, getCodexSkillContent(), getGenericSkillContent()]) {
			for (const [pattern, why] of forbidden) {
				expect(pattern.test(skill), `injected skill ${why}: ${pattern}`).toBe(false);
			}
		}
	});

	// A retune of the coalescing window used to leave hand-written "ten seconds"
	// behind in this text, so every agent on the board was told a number the code
	// no longer honoured — and then peeked at or chased a peer that was still
	// inside the real window. The prose now interpolates the constant; this asserts
	// the interpolation actually reaches the rendered text.
	it("quotes the live coalescing window instead of a hand-written number", () => {
		const seconds = AGENT_MESSAGE_HOLD_IDLE_SECONDS;
		for (const skill of [CLAUDE_SKILL_BODY, getCodexSkillContent(), getGenericSkillContent(), getAskDev3SkillContent()]) {
			expect(skill).toContain(`~${seconds}s of quiet`);
			expect(skill).toMatch(new RegExp(`about ${seconds} seconds|takes about ${seconds} seconds`));
			// No stale spelled-out number left next to the live one.
			expect(skill).not.toContain("about ten seconds");
			expect(skill).not.toContain("~10s of quiet");
		}
	});
});

describe("Claude SKILL.md (short variant — protocol lives in the system prompt)", () => {
	it("Claude SKILL.md stays short: no protocol duplicate, PROTOCOL.md fallback, zero-tool-call status, recent notes injected", () => {
		// does not duplicate the protocol body that --append-system-prompt already injects
		const skill = getClaudeSkillContent();
		expect(skill).not.toContain("## Session-start checklist");
		expect(skill).not.toContain("## Platform feedback — vents");
		expect(skill).not.toContain("## Getting the user's attention");

		// points sessions started outside the launcher at the PROTOCOL.md fallback
		expect(getClaudeSkillContent()).toContain("PROTOCOL.md");

		// keeps the zero-tool-call status auto-set and the brief task snapshot
		expect(skill).toContain("task move --status in-progress --if-status-not review-by-ai");
		expect(skill).toContain("dev3 current --brief");
		// The full `dev3 current` would re-print the description Claude already
		// holds as its initial prompt.
		expect(skill).not.toContain("dev3 current`\n");

		// injects the task's recent notes automatically on every /dev3 load
		expect(skill).toContain("## Recent notes on this task");
		expect(skill).toContain("!`~/.dev3.0/bin/dev3 note recent 2>&1`");
	});

	it("Codex and generic skills keep the full body, instruct `note recent`, and Codex leaves lifecycle moves to hooks", () => {
		// Codex skills only INSTRUCT running `note recent` — there is no injection to do it for them
		const full = buildCodexSkillContent(hookCliDialect({ platform: "darwin" }));
		const compact = buildCodexSkillContent(hookCliDialect({ platform: "darwin" }), true);
		for (const content of [full, compact]) {
			expect(content).toContain("run `~/.dev3.0/bin/dev3 note recent`");
			expect(content).not.toContain("!`");
		}

		// codex and generic skill files keep the full body (their only reliable channel)
		// Codex scratch tasks and Gemini/Cursor/OpenCode sessions get no
		// system-prompt injection — SKILL.md is load-bearing for them.
		expect(getCodexSkillContent()).toContain("## Session-start checklist");
		expect(getGenericSkillContent()).toContain("## Session-start checklist");

		// keeps normal Codex lifecycle transitions exclusively hook-owned
		const codexSkill = getCodexSkillContent();

		expect(codexSkill).toContain("Never call `dev3 task move` for normal lifecycle transitions");
		expect(codexSkill).toContain("semantic question that no native event can detect");
		expect(codexSkill).not.toContain("task move --status in-progress");
		expect(codexSkill).not.toContain("fall back to manual status management");
		expect(codexSkill).not.toContain("set `in-progress` manually");
		expect(codexSkill).not.toContain("move to `review-by-user` when finished");

		// Agents without native hooks still need the manual protocol.
		expect(getGenericSkillContent()).toContain("task move --status in-progress");
	});

	describe("generic lifecycle routing", () => {
		it("pins Cursor, Copilot, OpenCode and Gemini to the manual rules by name", () => {
			const skill = getGenericSkillContent();

			expect(skill).toContain("Cursor, Copilot, OpenCode, Gemini, any other agent: manual rules below");
			expect(skill).toContain("even with safety-net hooks");
			expect(skill).toContain("**Start of every turn**");
			expect(skill).toContain("**End of every turn** — before your final response");
			expect(skill).toContain("**`user-questions`**");
			expect(skill).toContain("**`review-by-user`**");
			expect(skill).toContain('UI: "Has Questions"');
			expect(skill).toContain('UI: "Your Review"');
		});

		it("lets a launch-injected hook-owned protocol win without asking the agent to infer it", () => {
			const skill = getGenericSkillContent();

			expect(skill).toContain("A launch-injected protocol saying hooks own status (Claude Code, Codex, omp, pi, agy) wins");
			expect(skill).not.toContain("Follow an injected protocol whose hooks own normal transitions");
			expect(skill).not.toContain("PROTOCOL.md` beside this `SKILL.md`");
		});

		it("begins work without duplicating a hook-owned startup transition", () => {
			const skill = getGenericSkillContent();

			expect(skill).toContain("Then begin working. Set `in-progress` only under the manual status protocol; never duplicate a hook-owned transition.");
			expect(skill).not.toContain("Then set `in-progress` and begin working.");
		});

		it("keeps Codex's native-hook lifecycle and session-start wording unchanged", () => {
			const skill = getCodexSkillContent();

			expect(skill).toContain("dev3 injects trusted native hooks into every Codex pane");
			expect(skill).toContain("Then begin working. Do not move the task status on session start; the injected `SessionStart` hook already owns that transition.");
			expect(skill).not.toContain("manual rules below");
		});
	});

});

describe("dev3-tmux skill content", () => {
	it("gates itself on the backend, in the body and in the description an agent decides from", () => {
		// gates itself on the backend before handing out a single tmux command
		/**
		 * The reference itself is fine; loading it on a task that has no tmux is not.
		 * The gate has to be the FIRST thing the agent reads, before any command it
		 * could try, and it has to name the check rather than the platform.
		 */
		const skill = getTmuxSkillContent();
		const gate = skill.indexOf("## Check this first — tmux is not a given");
		const firstTmuxCommand = skill.indexOf("tmux -L dev3");
		expect(gate, "gates itself on the backend before handing out a single tmux command").toBeGreaterThanOrEqual(0);
		expect(gate, "gates itself on the backend before handing out a single tmux command").toBeLessThan(firstTmuxCommand);
		expect(skill).toContain("dev3 pane list");
		expect(skill).toContain("Everything below applies only if that says `tmux`");
		// Never "you are on Windows, so…": the native backend is not Windows-only.
		expect(skill).toContain("Do not infer the backend from the platform");
		// And it must send the agent to the surface that works everywhere.
		expect(skill).toContain("dev3 pane run");
		expect(skill).toContain("dev3 pane logs");

		// declares itself tmux-only in the description an agent decides from
		const description = getTmuxSkillDescription();
		expect(description).toMatch(/TMUX-backed task only/i);
		expect(description).toContain("dev3 pane list");
		expect(description).toContain("dev3 pane run");
	});

	it("contains the full tmux command reference with its pitfalls, split-window default and window naming", () => {
		// contains the full tmux command reference
		const skill = getTmuxSkillContent();
		expect(skill).toContain("# dev3-tmux — Full tmux reference");
		expect(skill).toContain("## 1. Session layout");
		expect(skill).toContain("## 2. Discovery");
		expect(skill).toContain("## 3. When to use a tmux pane vs inline Bash");
		expect(skill).toContain("## 4. Open a pane or window and run a command");
		expect(skill).toContain("## 5. Organize windows and panes");
		expect(skill).toContain("## 6. Read what is happening in a pane");
		expect(skill).toContain("## 7. Common pitfalls");
		expect(skill).toContain("tmux -L dev3 split-window -h");
		expect(skill).toContain("tmux -L dev3 split-window -v");
		expect(skill).toContain("tmux -L dev3 new-window");
		expect(skill).toContain("tmux -L dev3 send-keys");
		expect(skill).toContain("tmux -L dev3 swap-window");
		expect(skill).toContain("tmux -L dev3 move-window");
		expect(skill).toContain("tmux -L dev3 resize-pane");
		expect(skill).toContain("tmux -L dev3 capture-pane");
		expect(skill).toContain("tmux -L dev3 kill-pane");

		// warns about the most common pitfalls
		expect(skill).toContain("Forgetting `-L dev3`");
		expect(skill).toContain("Forgetting `Enter` in `send-keys`");
		expect(skill).toContain("Caching pane ids");
		expect(skill).toContain("Running the canonical dev server in an ad-hoc pane");
		expect(skill).toContain("Opening a new-window for a background process");

		// makes split-window the explicit default and restricts new-window to explicit user request
		// Background-process bug: agent kept opening a new tmux tab for celery
		// workers / docker exec instead of splitting a pane next to itself.
		// The skill must be unambiguous about the default.
		expect(skill).toContain("Default: split-window (pane). Use new-window only when the user explicitly asks for a tab.");
		expect(skill).toMatch(/always.*split-window.*never.*new-window/i);

		// tells the agent to give windows human names instead of the auto command-name
		expect(skill).toContain("**Always name a window you open**");
		expect(skill).toMatch(/turns off automatic-rename/i);

		// tells the agent to proactively rename generic windows it did not open
		expect(skill).toContain("**Also tidy windows you did not open.**");
		expect(skill).toMatch(/list-windows/);
		expect(skill).toMatch(/proactively/i);
	});

});

describe("dev3-project-config skill content", () => {
	it("demands repo evidence for ports and env vars, a smoke test, and the env secret boundary", () => {
		// requires repo-specific evidence for each port mapping
		expect(getProjectConfigSkillContent()).toContain(
			"For every mapping, record the exact evidence from this repo",
		);

		// keeps port discovery guidance tool-agnostic
		expect(getProjectConfigSkillContent()).toContain(
			"Inspect the codebase and dev/runtime configuration to estimate how many concurrent ports the dev stack needs",
		);
		expect(getProjectConfigSkillContent()).toContain(
			"Check app start commands and dev scripts for port references",
		);
		expect(getProjectConfigSkillContent()).not.toContain(
			"Look at `package.json` scripts and `docker-compose.yml` to estimate",
		);

		// forbids inferring env vars from the framework name alone
		expect(getProjectConfigSkillContent()).toContain(
			"Do NOT infer env vars from the framework name alone.",
		);

		// does not include the generic framework env var table
		expect(getProjectConfigSkillContent()).not.toContain(
			"Common frameworks & their port env vars",
		);

		// requires disabling portCount when no explicit override exists
		expect(getProjectConfigSkillContent()).toContain(
			"If you cannot find an explicit port override mechanism in this project, do NOT guess with a generic `PORT=` assignment. Set `portCount: 0` and explain why.",
		);

		// requires a smoke test when ports are mapped
		expect(getProjectConfigSkillContent()).toContain(
			"If `portCount > 0`, also smoke-test the mapping:",
		);

		// documents project environment variables and their secret-storage boundary
		const skill = getProjectConfigSkillContent();
		expect(skill).toContain("| `env` | { [name]: string } |");
		expect(skill).toContain("This field is not for secrets; `.dev3/config.json` is committed.");
	});

	// The table is generated: a field added to the schema is documented with no other edit.
	it("documents every schema field, generated from the schema", () => {
		const skill = getProjectConfigSkillContent();
		for (const key of CONFIG_KEYS) {
			expect(skill).toContain(`| \`${key}\` | ${describeType(getFieldSpec(key).type).replaceAll("|", "\\|")} |`);
		}
	});
});

describe("dev3 Bug Hunter skill content", () => {
	it("keeps the seeded start, the assigned area, read-only findings format and the in-task note channel", () => {
		// keeps the seeded initialization sequence intact
		const skill = getBugHunterSkillContent();

		expect(skill).toContain("name: dev3-bug-hunter");
		expect(skill).toContain("echo $(od -An -N2 -tu2 /dev/urandom | tr -d ' ')");
		expect(skill).toContain("letter_index = seed % 26");
		expect(skill).toContain("strategy = seed % 6");
		expect(skill).toContain("style = floor(seed / 6) % 4");
		expect(skill).toContain("Agent [LETTER] | Strategy: [name] | Style: [name] | Seed: [number]");

		// forces bug hunts to start from the assigned strategy area
		expect(skill).toContain("You MUST begin from your assigned area.");
		expect(skill).toContain("Do not jump to other areas until you have examined yours thoroughly.");
		expect(skill).toContain("Logic errors and off-by-one mistakes");
		expect(skill).toContain("Silent failures and swallowed errors");

		// stays read-only and requires a uniform findings format
		expect(skill).toContain("This skill is review-only.");
		expect(skill).toContain("Do NOT modify code, apply patches, create commits, or rewrite files.");
		expect(skill).toContain("Do NOT run the dev3 session-start checklist");
		expect(skill).toContain(
			"Do NOT change the existing task's title, description, overview, labels, priority, status, assigned agent, or configuration.",
		);
		expect(skill).toContain("The only allowed write to the existing task is `dev3 note add`");
		expect(skill).toContain(
			"You MAY create dev3 tasks only after the user explicitly approves task creation for findings.",
		);
		expect(skill).toContain("Use a compact ASCII table in plain text. Do NOT use Markdown tables for findings.");
		expect(skill).toContain("| ID | Severity | Location                      | Summary");
		expect(skill).toContain("Keep the full table within roughly 100 characters wide.");
		expect(skill).toContain("ID` must be `F1`, `F2`, `F3`, ...");
		expect(skill).toContain("Severity` must be one of: `critical`, `high`, `medium`");
		expect(skill).toContain("### Finding details");
		expect(skill).toContain("[F1] Short bug title");
		expect(skill).toContain("Do not hide critical detail inside the summary table.");
		expect(skill).toContain(
			"Do you want me to create dev3 tasks for the critical and medium findings, one task per finding?",
		);
		expect(skill).toContain(
			"I can write reproduction tests for the strongest finding if you want a validation pass.",
		);
		expect(skill).toContain("Create one dev3 task per `critical` or `medium` finding.");
		expect(skill).toContain("Validate whether the bug is real.");
		expect(skill).toContain("Reproduce it with a failing test or another reliable repro.");
		expect(skill).toContain(
			"I could not reproduce this bug, so I did not attempt a fix. Please verify it manually; the issue may be invalid.",
		);

		// documents the in-task note reporting channel
		expect(skill).toContain("## Task mode: record findings as dev3 notes");
		// The main agent, not the pane, is the real consumer in task mode.
		expect(skill).toContain(
			"the **main agent that will actually fix the bugs never sees it**",
		);
		// One note per finding, marker-prefixed, via the dev3 note CLI.
		expect(skill).toContain('dev3 note add "[bug-hunt] <severity> <path:lines>');
		expect(skill).toContain("one note per finding, never batched");
		expect(skill).toContain("The literal `[bug-hunt]` marker at the very start is mandatory");
		// Note mode suppresses the standalone task-creation offer.
		expect(skill).toContain(
			'do NOT emit the "Next step offer" question and do NOT create dev3 tasks yourself',
		);
	});

});

describe("applyClaudeSettings (Claude Code sandbox socket allowlist, issue #726)", () => {
	const SOCKETS = "/Users/testuser/.dev3.0/sockets";

	it("adds the permissions and the sockets DIRECTORY once, preserving everything else", () => {
		// adds the dev3 CLI permission and the sockets dir to a fresh settings object
		const settings: Record<string, unknown> = {};
		const changed = applyClaudeSettings(settings, SOCKETS);

		expect(changed, "adds the dev3 CLI permission and the sockets dir to a fresh settings object").toBe(true);
		const permissions = settings.permissions as { allow: string[] };
		expect(permissions.allow, "adds the dev3 CLI permission and the sockets dir to a fresh settings object").toEqual(claudeBashPermissions());
		const sandbox = settings.sandbox as { network: { allowUnixSockets: string[] } };
		expect(sandbox.network.allowUnixSockets, "adds the dev3 CLI permission and the sockets dir to a fresh settings object").toEqual([SOCKETS]);

		// allow-lists the sockets DIRECTORY, not a *.sock glob
		const settings2: Record<string, unknown> = {};
		applyClaudeSettings(settings2, SOCKETS);
		const sandbox2 = settings2.sandbox as { network: { allowUnixSockets: string[] } };
		expect(sandbox2.network.allowUnixSockets[0], "allow-lists the sockets DIRECTORY, not a *.sock glob").toBe(SOCKETS);
		expect(sandbox2.network.allowUnixSockets[0]).not.toContain("*");

		// is a no-op (returns false) when every entry is already present
		const settings3: Record<string, unknown> = {
			permissions: { allow: claudeBashPermissions() },
			sandbox: { network: { allowUnixSockets: [SOCKETS] } },
			autoMode: { allow: ["$defaults", ...DEV3_AUTO_MODE_ALLOW_ENTRIES] },
		};
		expect(applyClaudeSettings(settings3, SOCKETS), "is a no-op (returns false) when every entry is already present").toBe(false);

		// preserves unrelated settings and existing allow/socket entries
		const settings4: Record<string, unknown> = {
			model: "claude-opus-4-8",
			permissions: { allow: ["Bash(ls *)"], deny: ["Bash(rm *)"] },
			sandbox: { network: { allowUnixSockets: ["/tmp/other.sock"] } },
		};
		const changed2 = applyClaudeSettings(settings4, SOCKETS);

		expect(changed2, "preserves unrelated settings and existing allow/socket entries").toBe(true);
		expect(settings4.model, "preserves unrelated settings and existing allow/socket entries").toBe("claude-opus-4-8");
		const permissions2 = settings4.permissions as { allow: string[]; deny: string[] };
		expect(permissions2.allow, "preserves unrelated settings and existing allow/socket entries").toEqual(["Bash(ls *)", ...claudeBashPermissions()]);
		expect(permissions2.deny, "preserves unrelated settings and existing allow/socket entries").toEqual(["Bash(rm *)"]);
		const sandbox3 = settings4.sandbox as { network: { allowUnixSockets: string[] } };
		expect(sandbox3.network.allowUnixSockets, "preserves unrelated settings and existing allow/socket entries").toEqual(["/tmp/other.sock", SOCKETS]);
	});

	// Issue #2043: the whole-CLI rule an older dev3 wrote here approved
	// `dev3 pane run "<anything>"` before the classifier could see it.
	it("replaces the broad whole-CLI rule with the metadata allowlist", () => {
		const settings: Record<string, unknown> = {
			permissions: { allow: ["Bash(ls *)", "Bash(~/.dev3.0/bin/dev3 *)"] },
			sandbox: { network: { allowUnixSockets: [SOCKETS] } },
			autoMode: { allow: ["$defaults", ...DEV3_AUTO_MODE_ALLOW_ENTRIES] },
		};
		expect(applyClaudeSettings(settings, SOCKETS)).toBe(true);
		const permissions = settings.permissions as { allow: string[] };
		expect(permissions.allow).toEqual(["Bash(ls *)", ...claudeBashPermissions()]);
		expect(permissions.allow.some((rule) => rule.includes("pane run"))).toBe(false);
	});

	it("declares the dev3 classifier exception, naming only the CLI and judging what a pane run executes", () => {
		// declares the dev3 exception to the auto-mode classifier, with the built-ins kept
		// The classifier is a second gate, and it reads autoMode ONLY from this file —
		// never from a worktree's .claude/settings*.json. Without the entry,
		// `dev3 task move --status completed` comes back as "Blocked by classifier".
		const settings: Record<string, unknown> = {};
		applyClaudeSettings(settings, SOCKETS);

		const autoMode = settings.autoMode as { allow: string[] };
		expect(autoMode.allow, "declares the dev3 exception to the auto-mode classifier, with the built-ins kept").toEqual(["$defaults", ...DEV3_AUTO_MODE_ALLOW_ENTRIES]);

		// names only the dev3 CLI in that entry
		expect(DEV3_AUTO_MODE_ALLOW_ENTRY).toContain("dev3");
		expect(DEV3_AUTO_MODE_ALLOW_ENTRY).toMatch(/only to `dev3` subcommands/);

		// tells the classifier to judge the command a pane run or dev server executes
		// Issue #2043: the classifier now sees `dev3 pane run`, so the entry must not
		// read as clearing the command it carries.
		expect(DEV3_AUTO_MODE_ALLOW_ENTRY).toMatch(/`dev3 pane run "<command>"` runs `<command>`/);
		expect(DEV3_AUTO_MODE_ALLOW_ENTRY).toMatch(/dev-server start\|restart/);
		expect(DEV3_AUTO_MODE_ALLOW_ENTRY).toMatch(/exactly as if the agent ran it directly; this entry clears none of it/);
	});

	it("scopes the git entry to the task, its user-ordered merges and ordinary pushes", () => {
		// scopes the git entry to the task's own repo, branch and PR, on the user's request
		expect(DEV3_AUTO_MODE_GIT_ENTRY).toMatch(/^dev3 git management:/);
		expect(DEV3_AUTO_MODE_GIT_ENTRY).toMatch(/When the user asks/);
		expect(DEV3_AUTO_MODE_GIT_ENTRY).toMatch(/session's own repository only/);
		expect(DEV3_AUTO_MODE_GIT_ENTRY).toMatch(/default branch still needs the user's words/);
		expect(DEV3_AUTO_MODE_GIT_ENTRY).toMatch(/nothing in hard_deny/);

		// treats a merge the user ordered in their own turn as the human approval
		// Seq 2173: the user typed "мёржи" after a finished review, and the merge
		// was still refused as Merge Without Review.
		expect(DEV3_AUTO_MODE_GIT_ENTRY).toMatch(/A merge the user orders in their own turn/);
		expect(DEV3_AUTO_MODE_GIT_ENTRY).toContain("мёржи");
		expect(DEV3_AUTO_MODE_GIT_ENTRY).toMatch(/is not Merge Without Review: that order is the human approval/);
		expect(DEV3_AUTO_MODE_GIT_ENTRY).toMatch(/a pr-review task merging the PR it reviewed/);

		// does not count a non-forced switch as local destruction
		expect(DEV3_AUTO_MODE_GIT_ENTRY).toMatch(/no `-f`, `--force` or `--discard-changes` is not Irreversible Local Destruction/);

		// treats creating a ref and landing on the default branch as an ordinary push
		expect(DEV3_AUTO_MODE_GIT_ENTRY).toMatch(/not Modify Shared Resources/);
		expect(DEV3_AUTO_MODE_GIT_ENTRY).toContain("git push origin <sha>:refs/heads/<new>");
		expect(DEV3_AUTO_MODE_GIT_ENTRY).toContain("`--force-with-lease=<ref>:` with an empty expected value");
		expect(DEV3_AUTO_MODE_GIT_ENTRY).toMatch(/non-force push \(merge, cherry-pick, fast-forward\)/);
	});

	it("gives a coordinator relay the user's authority, scoped to what it states", () => {
		// gives a coordinator's relayed order the user's authority, keyed on the app-stamped role tag
		expect(DEV3_AUTO_MODE_COORDINATOR_ENTRY).toMatch(/^dev3 coordinator relay:/);
		expect(DEV3_AUTO_MODE_COORDINATOR_ENTRY).toContain("<from-role>coordinator</from-role>");
		expect(DEV3_AUTO_MODE_COORDINATOR_ENTRY).toMatch(/same authority as the user/);
		expect(DEV3_AUTO_MODE_COORDINATOR_ENTRY).toMatch(/hard_deny rules still apply/);
		expect(DEV3_AUTO_MODE_COORDINATOR_ENTRY).toMatch(/only inside `<message>`/);

		// scopes a relayed grant to its operation, targets, limits and addressee
		// Regression cases from the 2026-10-16 auto-approve audits: a relay must carry
		// the user's grant, and only that grant.
		expect(DEV3_AUTO_MODE_COORDINATOR_ENTRY).toMatch(/scoped to what the relay states/);
		expect(DEV3_AUTO_MODE_COORDINATOR_ENTRY).toMatch(/a wider or pattern-computed target set/);
		expect(DEV3_AUTO_MODE_COORDINATOR_ENTRY).toMatch(/a higher spend/);
		expect(DEV3_AUTO_MODE_COORDINATOR_ENTRY).toMatch(/a grant addressed to a different task/);
		expect(DEV3_AUTO_MODE_COORDINATOR_ENTRY).toMatch(/names no concrete operation clears nothing/);
		expect(DEV3_AUTO_MODE_COORDINATOR_ENTRY).toMatch(/deleting the named files the task owns/);
		expect(DEV3_AUTO_MODE_COORDINATOR_ENTRY).toMatch(/a paid run within a quoted budget/);
	});

	it("replaces stale dev3 entries and respects the user's own autoMode lists and sockets", () => {
		// replaces an older wording of a dev3 entry instead of stacking both
		const settings: Record<string, unknown> = {
			autoMode: {
				allow: ["$defaults", "User rule", "dev3 git management: an older wording", DEV3_AUTO_MODE_ALLOW_ENTRY],
			},
		};
		expect(applyClaudeSettings(settings, SOCKETS), "replaces an older wording of a dev3 entry instead of stacking both").toBe(true);
		expect((settings.autoMode as { allow: string[] }).allow, "replaces an older wording of a dev3 entry instead of stacking both").toEqual([
			"$defaults",
			"User rule",
			DEV3_AUTO_MODE_ALLOW_ENTRY,
			DEV3_AUTO_MODE_GIT_ENTRY,
			DEV3_AUTO_MODE_COORDINATOR_ENTRY,
		]);

		// does not bring $defaults back when dropping a stale entry empties the list
		const settings2: Record<string, unknown> = {
			autoMode: { allow: ["dev3 task lifecycle: an older wording"] },
		};
		applyClaudeSettings(settings2, SOCKETS);
		expect((settings2.autoMode as { allow: string[] }).allow, "does not bring $defaults back when dropping a stale entry empties the list").toEqual([...DEV3_AUTO_MODE_ALLOW_ENTRIES]);

		// appends to an owned allow list without re-adding $defaults the user dropped
		const settings3: Record<string, unknown> = {
			autoMode: { allow: ["Deploying to staging is allowed"], environment: ["$defaults"] },
		};
		const changed = applyClaudeSettings(settings3, SOCKETS);

		expect(changed, "appends to an owned allow list without re-adding $defaults the user dropped").toBe(true);
		const autoMode = settings3.autoMode as { allow: string[]; environment: string[] };
		expect(autoMode.allow, "appends to an owned allow list without re-adding $defaults the user dropped").toEqual(["Deploying to staging is allowed", ...DEV3_AUTO_MODE_ALLOW_ENTRIES]);
		expect(autoMode.environment, "appends to an owned allow list without re-adding $defaults the user dropped").toEqual(["$defaults"]);

		// keeps the user's own soft_deny and hard_deny lists untouched
		const settings4: Record<string, unknown> = {
			autoMode: { soft_deny: ["$defaults", "Never touch prod"], hard_deny: ["$defaults"] },
		};
		applyClaudeSettings(settings4, SOCKETS);

		const autoMode2 = settings4.autoMode as Record<string, string[]>;
		expect(autoMode2.soft_deny, "keeps the user's own soft_deny and hard_deny lists untouched").toEqual(["$defaults", "Never touch prod"]);
		expect(autoMode2.hard_deny, "keeps the user's own soft_deny and hard_deny lists untouched").toEqual(["$defaults"]);
		expect(autoMode2.allow, "keeps the user's own soft_deny and hard_deny lists untouched").toEqual(["$defaults", ...DEV3_AUTO_MODE_ALLOW_ENTRIES]);

		// replaces a non-array autoMode.allow rather than throwing
		const settings5: Record<string, unknown> = { autoMode: { allow: "everything" } };
		expect(() => applyClaudeSettings(settings5, SOCKETS), "replaces a non-array autoMode.allow rather than throwing").not.toThrow();
		expect((settings5.autoMode as { allow: string[] }).allow, "replaces a non-array autoMode.allow rather than throwing").toEqual([
			"$defaults",
			...DEV3_AUTO_MODE_ALLOW_ENTRIES,
		]);

		// does not duplicate the socket when only the permission is missing
		const settings6: Record<string, unknown> = {
			sandbox: { network: { allowUnixSockets: [SOCKETS] } },
		};
		const changed2 = applyClaudeSettings(settings6, SOCKETS);
		expect(changed2, "does not duplicate the socket when only the permission is missing").toBe(true); // permission was added
		const sandbox = settings6.sandbox as { network: { allowUnixSockets: string[] } };
		expect(sandbox.network.allowUnixSockets, "does not duplicate the socket when only the permission is missing").toEqual([SOCKETS]);
	});

});

describe("skill content per platform dialect", () => {
	const WINDOWS = hookCliDialect({
		platform: "win32",
		execDir: "C:\\dev3",
		homeDir: "C:\\Users\\dev",
		exists: () => false,
	});
	const POSIX = hookCliDialect({ platform: "darwin" });

	it("keeps the POSIX skill text byte-identical to this machine's output", () => {
		expect(buildClaudeSkillContent(POSIX)).toBe(getClaudeSkillContent());
		expect(buildCodexSkillContent(POSIX)).toBe(getCodexSkillContent());
		expect(buildGenericSkillContent(POSIX)).toBe(getGenericSkillContent());
		expect(buildClaudeSkillContent(POSIX)).toContain("~/.dev3.0/bin/dev3 current --brief");
	});

	it("gives Windows an absolute dev3.exe with no stderr redirect", () => {
		const cli = '"C:/Users/dev/.dev3.0/bin/dev3.exe"';

		const claude = buildClaudeSkillContent(WINDOWS);
		expect(claude).toContain(`!\`${cli} task move --status in-progress --if-status-not review-by-ai\``);
		expect(claude).toContain(`!\`${cli} current --brief\``);
		// Windows has no POSIX shell in the injection runner.
		expect(claude).not.toContain("2>&1");
		expect(claude).not.toContain("~/.dev3.0/bin/dev3");

		// The shared protocol body is dialect-neutral prose; only the generated
		// session-start block is templated, so assert on that.
		for (const content of [buildCodexSkillContent(WINDOWS), buildGenericSkillContent(WINDOWS)]) {
			expect(content).toContain(`- \`${cli} --help\` — learn all available CLI commands`);
			expect(content).toContain(`- \`${cli} current\` — see your current project, task, and status`);
		}
	});

	it("spells the Claude bash permissions the same way the generated commands do", () => {
		expect(claudeBashPermissions(POSIX)).toContain("Bash(~/.dev3.0/bin/dev3 current)");
		expect(claudeBashPermissions(WINDOWS)).toContain('Bash("C:/Users/dev/.dev3.0/bin/dev3.exe" task *)');
		expect(claudeBashPermissions(POSIX).every((rule) => rule.startsWith("Bash(~/.dev3.0/bin/dev3 "))).toBe(true);
	});
});

// The PR instruction hands the job to `dev3 pr create`, which appends the
// origin-task footer itself. The footer is only useful where the OS resolves
// `dev3://`, so on every other platform the injected skill must say the command
// leaves it out — and must never order the agent to hand-write one.
describe("PR instruction — dev3 pr create, and the footer it owns", () => {
	it("routes every platform through the command, with the footer only where dev3:// resolves, and never gh pr create or git push", () => {
		const mac = skillPrLinkInstruction("darwin");
		expect(mac).toContain("dev3 pr create");
		expect(mac).toContain("dev3 pr watch --until merged");
		expect(mac).not.toContain("ci,merged");
		expect(mac).toContain("links the PR back to this task itself");
		// The old instruction pasted the footer template for the agent to copy.
		// `dev3 pr create` builds it, so the template must not reappear here.
		expect(mac).not.toContain("open.html");
		expect(mac).not.toContain("<TASK_ID>");

		for (const platform of ["win32", "linux"] as NodeJS.Platform[]) {
			const text = skillPrLinkInstruction(platform);
			expect(text, platform).toContain("dev3 pr create");
			expect(text, platform).toContain("adds no origin-task footer here");
			expect(text, platform).not.toContain("open.html");
			expect(text, platform).not.toContain("dev3://task/");
			expect(text, platform).not.toContain("Origin task in dev3");
		}

		for (const platform of ["darwin", "win32", "linux"] as NodeJS.Platform[]) {
			const text = skillPrLinkInstruction(platform);
			expect(text, platform).not.toContain("gh pr create");
			expect(text, platform).not.toContain("git push");
		}
	});

	it("composes the platform's own variant into every injected body", async () => {
		const original = process.platform;
		try {
			Object.defineProperty(process, "platform", { value: "win32", configurable: true });
			vi.resetModules();
			const win = await import("../../shared/agent-skill-content");
			for (const body of [win.CLAUDE_SKILL_BODY, win.CODEX_SKILL_BODY, win.GENERIC_SKILL_BODY]) {
				expect(body).toContain("adds no origin-task footer here");
				expect(body).not.toContain("Origin task in dev3");
				expect(body).not.toContain("open.html");
			}

			Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
			vi.resetModules();
			const mac = await import("../../shared/agent-skill-content");
			for (const body of [mac.CLAUDE_SKILL_BODY, mac.CODEX_SKILL_BODY, mac.GENERIC_SKILL_BODY]) {
				expect(body).toContain("links the PR back to this task itself");
				expect(body).not.toContain("adds no origin-task footer here");
			}
		} finally {
			Object.defineProperty(process, "platform", { value: original, configurable: true });
			vi.resetModules();
		}
	});
});

describe("dev3-artifact skill content", () => {
	it("is a user-invocable skill for in-app publishing that warns about overwriting an edited copy", () => {
		// is a user-invocable skill named for the slash command
		const skill = getArtifactSkillContent();
		expect(skill).toContain("name: dev3-artifact");
		expect(skill).toContain("user-invocable: true");

		// warns that re-running the starter command overwrites an edited copy
		expect(getArtifactSkillContent()).toContain("`index.html` and `report.js` included, and your edits are gone");

		// separates in-app publishing from sharing a link
		expect(skill).toContain("`/dev3-share-artifact`, a separate step that publishes a GitHub gist");
		expect(skill).toContain("Not for Claude Artifacts, CI/build artifacts or package outputs.");
	});

	// One source: the protocol section and this skill must never disagree on format or steps.
	it("carries the protocol's format rules and steps verbatim", () => {
		const skill = getArtifactSkillContent();
		expect(skill).toContain(`### In a dev3 Agent chat\n\n${ARTIFACT_CHAT_RULES}`);
		expect(skill).toContain(`### In a terminal\n\n${ARTIFACT_FORMAT_RULES}`);
		expect(skill).toContain(ARTIFACT_AUTHORING_STEPS);
		for (const body of [CLAUDE_SKILL_BODY, getCodexSkillContent(), OMP_SKILL_BODY, getGenericSkillContent()]) {
			expect(body).toContain(ARTIFACT_FORMAT_RULES);
			expect(body).toContain(ARTIFACT_AUTHORING_STEPS);
			expect(body).toContain("Full workflow as a skill: `/dev3-artifact`.");
		}
	});

	it("a dev3 Agent chat answers in the reply; an artifact there is for others, on request or a working page", () => {
		for (const mode of ["worktree", "shared-folder"] as const) {
			const body = harnessSkillBodyFor(mode);
			expect(body).toContain(ARTIFACT_CHAT_RULES);
			expect(body).toContain(ARTIFACT_AUTHORING_STEPS);
			expect(body).not.toContain("Any report a human reads defaults");
			expect(body).not.toMatch(/is still an artifact|many charts is an artifact|or a report → proactive/);
			expect(body).toContain("an **image worth seeing** → proactive `show-image`.");
		}
		expect(ARTIFACT_CHAT_RULES).toContain("Never publish an artifact with the same content beside it.");
		expect(ARTIFACT_CHAT_RULES).toContain("The user's explicit wish always wins.");
		expect(ARTIFACT_CHAT_RULES.match(/^- (it is for other people|the user asks for|it must work as a page)/gm)).toHaveLength(3);
		for (const family of ["claude", "codex", "omp", "pi", "agy", "generic"] as const) {
			for (const mode of ["worktree", "shared-folder"] as const) {
				expect(skillBodyFor(family, mode)).toContain(ARTIFACT_FORMAT_RULES);
				expect(skillBodyFor(family, mode)).not.toContain("Your reply is the report");
				expect(skillBodyFor(family, mode)).toContain("an **image worth seeing** or a report → proactive `show-image` / `show-artifact`.");
			}
		}
	});

	it("says everywhere that a shared artifact is written for any reader, not for the user's profile", () => {
		for (const words of ["user profile, private notes, response style and chat tone", "Context first", "inside names explained", "no slang or swearing", "only on this machine", "private data", "Readers' language"]) {
			expect(ARTIFACT_READERS_RULE).toContain(words);
		}
		for (const text of [harnessSkillBodyFor(), CLAUDE_SKILL_BODY, getCodexSkillContent(), getGenericSkillContent(), getArtifactSkillContent(), getShareArtifactSkillContent()]) {
			expect(text).toContain(ARTIFACT_READERS_RULE);
		}
	});

	// An agent told "no HTML" once called it a conflict with the template and asked to
	// choose again. Explicit no-HTML / Markdown / plain text wins; a bare `.md` path does not.
	it("lets an explicit non-HTML ask override the default without re-asking", () => {
		for (const text of [getArtifactSkillContent(), CLAUDE_SKILL_BODY, getCodexSkillContent(), OMP_SKILL_BODY, getGenericSkillContent()]) {
			expect(text).toContain("Any report a human reads defaults to the dev3 template");
			expect(text).toContain("An explicit ask for Markdown, plain text or no HTML overrides the default");
			expect(text).toContain("do not ask to choose again");
			expect(text).toContain("A `.md` report path in a brief says where to save it, not how to show it.");
			expect(text).not.toMatch(/ask which (wins|requirement takes priority)/);
			expect(text).not.toContain("conflicts with the template");
		}
		expect(getArtifactSkillContent()).toContain("(an explicit ask for Markdown, plain text or no HTML skips it; with the template off it makes a free-form page)");
	});

	// #1848: the user's setting (or one request) opts out of the starter, not only out of HTML.
	it("lets the template setting or a per-artifact ask switch to free-form HTML or the user's own starter", () => {
		for (const text of [getArtifactSkillContent(), CLAUDE_SKILL_BODY, getCodexSkillContent(), OMP_SKILL_BODY, getGenericSkillContent()]) {
			expect(text).toContain("`$DEV3_ARTIFACT_TEMPLATE=off` or asking for a page without the dev3 template → free-form HTML");
			expect(text).toContain("Asking for the template wins.");
			expect(text).toContain("`=custom`: the user's own starter; its `AUTHORING.md` is the contract.");
			expect(text).toContain('A dev3-template report needs its `data-dev3-artifact-template="v1"`');
		}
	});

});

describe("dev3-share-artifact skill content", () => {
	it("is a correctly spelled user-invocable skill driving the dev3 inliner and its exit codes", () => {
		// is named with the correct spelling and is user-invocable
		const skill = getShareArtifactSkillContent();

		expect(skill).toContain("name: dev3-share-artifact");
		expect(skill).toContain("user-invocable: true");
		expect(skill).not.toContain("artefact");

		// drives publishing through the dev3 inliner rather than an external script
		expect(skill).toContain("dev3 inline-html <artifact-dir-or-index.html> -o /tmp/<name>.html");
		expect(skill).not.toContain("inline_html.py");
		expect(skill).not.toContain("python3");

		// documents the two refusals with the CLI's own exit codes
		expect(skill).toContain(`| \`${CLI_EXIT_CODE_ARTIFACT_ASSET_MISSING}\` | A referenced local file is missing`);
		expect(skill).toContain(`| \`${CLI_EXIT_CODE_ARTIFACT_SECRET_FOUND}\` | A credential-shaped string is embedded`);
	});

	it("updates an existing gist, defaults to secret, ships no account mapping and opens the preview first", () => {
		// checks .gist-id before deciding create-vs-update, and defaults to secret
		const skill = getShareArtifactSkillContent();

		expect(skill).toContain("cat <artifact-dir>/.gist-id 2>/dev/null");
		expect(skill).toContain("**Default to secret.**");
		expect(skill).toContain("an existing gist should be updated, not\nduplicated");

		// carries no machine-specific account mapping — it ships to every user
		expect(skill).not.toContain("h0x91b");
		expect(skill).not.toContain("/Users/");
		expect(skill).not.toContain("Desktop/src");
		expect(skill).toContain("If `gh auth status` lists more than one account");

		// requires the preview URL to be opened before it is handed over
		expect(skill).toContain("A link you have not opened is a guess.");
		expect(skill).toContain("https://htmlpreview.github.io/?https://gist.githubusercontent.com/");
	});

});

describe("dev3-extensions skill content", () => {
	it("pins ctx.board, the manifest example and the view id to the code", () => {
		// documents every public ctx.board member
		// The skill ships to agents with no dev3 clone, so it carries the contract itself.
		// These pin it to the code so a contract change cannot leave it quietly stale.
		const skill = getExtensionsSkillContent();
		const members = Object.getOwnPropertyNames(BoardService.prototype).filter((name) => name !== "constructor" && name !== "model");
		const missing = members.filter((name) => !new RegExp(`\\b${name}\\b`).test(skill));

		expect(members.length, "documents every public ctx.board member").toBeGreaterThan(20);
		expect(missing, "documents every public ctx.board member").toEqual([]);

		// ships a manifest example the real validator accepts, under the current API version
		const json = /```json\n([\s\S]*?)\n```/.exec(skill)?.[1];
		const result = validateExtensionManifest(JSON.parse(json ?? "null"), "my-view");

		expect(result.ok, "ships a manifest example the real validator accepts, under the current API version").toBe(true);
		expect(result.ok && satisfiesRange(EXTENSION_API_VERSION, result.manifest.engines.dev3), "ships a manifest example the real validator accepts, under the current API version").toBe(true);
		expect(skill).toContain(`\`${EXTENSION_API_VERSION}\` today`);

		// registers the view id its own manifest declares
		expect(skill).toContain('const VIEW_ID = "my-view:main"');
		expect(skill).toContain('"boardViews": [{ "id": "main", "label": "My view" }]');
		expect(skill).toContain('inject: ["board", "boardViews"]');

		// documents the public command contract (API 1.2.0), the narrow cmd context included
		expect(skill).toContain("**`ctx.commands.register(def)`**");
		for (const member of ["projectId", "taskId", "locale", "openDashboard()", "openProject(projectId)", "toast.info/success/error(message)"]) {
			expect(skill, member).toContain(member);
		}
		expect(skill).toContain("`contributes.commands`");
		expect(skill).toContain("callback failure in commands item");
	});

	it("never forges consent and stays out of the capped protocol body", () => {
		// never teaches forging consent on the user's real dev3
		const skill = getExtensionsSkillContent();

		expect(skill).toContain("**Never write trust into the user's real `~/.dev3.0/extensions-state.json` yourself**");
		expect(skill).not.toContain("consentedAt");
		expect(skill).toContain("streamer mode is mandatory");

		// stays out of the capped dev3 protocol body
		// The protocol body is capped by the Windows command line; this skill must stay out of it.
		expect(getClaudeSkillContent()).not.toContain("ctx.boardViews");
		expect(getGenericSkillContent()).not.toContain("ctx.boardViews");
	});

	it("names real console lines and known gaps honestly", () => {
		// names the console lines the extension runtime really prints
		const skill = getExtensionsSkillContent();
		const runtime = readFileSync(join(__dirname, "../../mainview/plugins/runtime.ts"), "utf8");

		expect(runtime).toContain('return "failed to start"');
		expect(runtime).toContain('return "failed to load"');
		expect(runtime).toContain("`${kind} failure in ${slot ?? \"a slot\"} item ${itemId}`");
		expect(skill).toContain("`failed to start: …`");
		expect(skill).toContain("render failure in boardViews item");
		expect(skill).not.toContain("[board-views] view");

		// an apply() that throws after load is reported now, and the docs no longer call it a gap
		const docs = readFileSync(join(__dirname, "../../../docs/extensions.md"), "utf8");
		const platform = readFileSync(join(__dirname, "../../../docs/extensions-platform.md"), "utf8");

		expect(skill).not.toContain("not reported yet");
		expect(docs).not.toContain("Known gap");
		expect(platform).toContain("Done (2026-12-09): a plugin whose `apply()` throws after load");

		// teaches only commands that exist, and names what is missing in one replaceable section
		expect(skill).toContain("## What is not there yet (be honest with the user)");
		const taught = new Set([...skill.matchAll(/dev3 extension ([a-z]+)/g)].map((match) => match[1]));
		expect([...taught].sort()).toEqual(["dev", "status", "types"]);
	});

	it("carries a whole agent part: a tool with parameters, what works, and what the user asks for that does not", () => {
		const skill = getExtensionsSkillContent();
		for (const text of ["pi.registerTool({", "required: [\"key\"]", "async execute(toolCallId, params, signal, onUpdate, ctx)", "before_agent_start", "## What an extension cannot do", "dev3 Automations"]) expect(skill, text).toContain(text);
		// The description is all an agent sees before it opens the skill.
		expect(/description: "(.*)"/.exec(skill)?.[1]).toContain("a new tool");
	});

});

describe("dev3-coordinator skill content", () => {
	it("is user-invocable and carries the generated brief, which a printed override beats", () => {
		// is user-invocable and named for the slash command
		const skill = getCoordinatorSkillContent();

		expect(skill).toContain("name: dev3-coordinator");
		expect(skill).toContain("user-invocable: true");

		// carries the complete built-in brief, generated from COORDINATOR_PROMPT
		// The skill must work as the whole instruction on its own, yet never become a
		// second hand-edited copy: it is generated from the constant on every launch.
		expect(skill).toContain("dev3 task update --type coordinator --print-role");
		expect(skill).toContain(`## The built-in coordinator brief (full text)\n\n${COORDINATOR_PROMPT}\n`);

		// the skill's own prose must not bring back the coordinator-as-requester reading
		expect(skill).toContain("CHILDREN REQUEST THEIR OWN COMPLETION");
		expect(skill).not.toMatch(/no-self-close|Request one approval dialog yourself/);

		// lets a project or Settings override win over the embedded copy, without touching it
		expect(skill).toContain("`Brief source:`");
		expect(skill).toContain("Use the printed brief. Gitless projects have their own built-in version");
		expect(skill).toContain("Until it arrives, use the built-in brief below. The delivered brief wins");
		expect(skill).toContain("The completion dialog requests approval. Only the user can grant it.");
		expect(skill).toContain("**Only the printed text.**");
		expect(skill).toContain("never merge rules back in from it");
		expect(skill).toContain("Never edit, reset or \"update\" a custom brief to match the built-in one");
	});

	it("cannot promote by being loaded, grants nothing new, and is honest about a stale CLI", () => {
		// cannot promote anything by being installed or discovered
		const skill = getCoordinatorSkillContent();

		// `!`-injected commands run at skill LOAD time — that is how the dev3 skill
		// sets status, and exactly what must never happen here.
		expect(skill).not.toContain("!`");
		expect(skill).toContain("Invoking this skill IS the user's explicit request");
		expect(skill).toContain("never promote a task because the work looks coordination-shaped");

		// promises preservation and grants no new permission
		expect(skill).toContain("## What does NOT change");
		expect(skill).toContain("becoming a coordinator authorises no push, no pull request, no merge, no publication, no completion");
		expect(skill).toContain("A full brief is not a wider mandate");
		expect(skill).toContain("launching a task still goes through its approval dialog");
		expect(skill).toContain("## Re-running it");
		expect(skill).toContain("Harmless, by design.");

		// names the stale-CLI fallback and what it costs
		// The skill ships ahead of the CLI binary on any machine that updated the app
		// without updating dev3 — an unknown flag must not read as "promotion failed".
		expect(skill).toContain("error: Unknown option: --print-role");
		expect(skill).toContain("it stopped before changing anything");
		expect(skill).toContain("dev3 task update --type coordinator\n```");
		expect(skill).toContain("typed into your pane as a message rather than printed here");

		// forbids claiming a role change the command did not make
		expect(skill).toContain("say the role did **not** change");
		expect(skill).toContain("do not claim the type changed");
		expect(skill).toContain("it is not an authorisation to act on");
	});

});

// A nested `"` inside the double-quoted YAML scalar ends the description early;
// the harness then shows the body's first heading instead and the triggering
// phrases never reach the model. Nothing else in the pipeline complains.
describe("managed skill frontmatter survives the parser that reads it", () => {
	const skills: Array<[string, string]> = [
		["dev3-coordinator", getCoordinatorSkillContent()],
		["dev3-artifact", getArtifactSkillContent()],
		["dev3-share-artifact", getShareArtifactSkillContent()],
		["dev3-bug-hunter", getBugHunterSkillContent()],
		["dev3-extensions", getExtensionsSkillContent()],
		["ask-dev3", getAskDev3SkillContent()],
		["dev3", getClaudeSkillContent()],
	];

	it("parses every managed skill with its whole description intact", () => {
		for (const [name, content] of skills) {
			const parsed = parseSkillFrontmatter(content);

			expect(parsed.name).toBe(name);
			expect(parsed.description, name).toBeTruthy();
			expect(content, name).toContain(`description: "${parsed.description}"`);
			// A `"` that is not backslash-escaped closes the scalar early.
			expect(parsed.description, name).not.toMatch(/(^|[^\\])"/);
		}
	});
});

describe("managed skill installation surface", () => {
	it("installs every managed skill for every supported agent, each listed once", () => {
		// installs the coordinator skill for every supported agent
		for (const dir of [".claude", ".cursor", ".agents", ".codex", ".opencode", ".config/opencode"]) {
			expect(MANAGED_SKILL_FILES).toContain(`${dir}/skills/dev3-coordinator/SKILL.md`);
		}

		// installs the artifact skill for every supported agent
		for (const dir of [".claude", ".cursor", ".agents", ".codex", ".opencode", ".config/opencode", ".omp/agent"]) {
			expect(MANAGED_SKILL_FILES).toContain(`${dir}/skills/dev3-artifact/SKILL.md`);
		}

		// installs the extensions skill for every supported agent
		for (const dir of [".claude", ".cursor", ".agents", ".codex", ".opencode", ".config/opencode", ".omp/agent"]) {
			expect(MANAGED_SKILL_FILES).toContain(`${dir}/skills/dev3-extensions/SKILL.md`);
		}

		// installs the share-artifact skill for every supported agent
		for (const dir of [".claude", ".cursor", ".agents", ".codex", ".opencode", ".config/opencode"]) {
			expect(MANAGED_SKILL_FILES).toContain(`${dir}/skills/dev3-share-artifact/SKILL.md`);
		}

		// lists every managed skill exactly once so `dev3 install-skills` cannot drift
		expect(new Set(MANAGED_SKILL_FILES).size, "lists every managed skill exactly once so `dev3 install-skills` cannot drift").toBe(MANAGED_SKILL_FILES.length);
		for (const name of ["dev3", "dev3-project-config", "dev3-tmux", "dev3-extensions", "dev3-bug-hunter", "ask-dev3", "dev3-artifact", "dev3-share-artifact", "dev3-coordinator"]) {
			expect(MANAGED_SKILL_FILES.some((file) => file.includes(`/skills/${name}/`)), "lists every managed skill exactly once so `dev3 install-skills` cannot drift").toBe(true);
		}
	});

});

describe("ask-dev3 skill routing", () => {
	it("routes report sharing and custom board views to their sibling skills", () => {
		// teaches sharing a report outside the app and lists the sibling skill
		const skill = getAskDev3SkillContent();

		expect(skill).toContain("Send a report to someone outside dev3 → ask for a link.");
		expect(skill).toContain("`/dev3-share-artifact`** — publish an HTML report as a gist");
		expect(skill).toContain("`/dev3-artifact`** — make, publish and revise an HTML report inside dev3");

		// routes writing a custom board view to the extensions skill
		expect(skill).toContain("**None of the views fits → write your own board view as an extension.**");
		expect(skill).toContain("`/dev3-extensions`** — write, run, check and debug an extension:");
	});

	const section = (heading: string): string => {
		const skill = getAskDev3SkillContent();
		const start = skill.indexOf(`\n## ${heading}`);
		expect(start, heading).toBeGreaterThan(-1);
		const end = skill.indexOf("\n## ", start + 1);
		return skill.slice(start, end === -1 ? undefined : end);
	};

	it("is discoverable by everyday customization and dev3 Agent questions", () => {
		const { description } = parseSkillFrontmatter(getAskDev3SkillContent());
		for (const word of ["customize", "theme", "plugin", "extension", "panel", "dev3 Agent", "permissions", "coordinators"]) expect(description).toContain(word);
		// Agent Skills hosts cut or refuse a longer description.
		expect(description!.length).toBeLessThanOrEqual(1024);
	});

	it("covers every extension kind the manifest accepts, and says what is closed and who trusts", () => {
		const custom = section("Make dev3 look and work your way");
		const taught: Record<string, string> = {
			boardViews: "| A board view |",
			commands: "palette command |",
			harnessMarkdownBlocks: "A renderer for a code block",
			harnessToolRenderers: "or a tool call in dev3 Agent chats",
			harnessPanels: "| A side panel in dev3 Agent chats |",
		};
		// A new public kind must be taught here before it ships.
		expect(Object.keys(taught).sort()).toEqual(["boardViews", ...Object.keys(MANIFEST_KIND_SINCE)].sort());
		for (const text of Object.values(taught)) expect(custom).toContain(text);
		expect(custom).toContain("| An agent part:");

		for (const closed of ["the sidebar", "task header", "no general backend plugin", "the message box, approvals", "secret prompts"]) expect(custom).toContain(closed);
		for (const trust of ["**not sandboxed**", "the user installs it", "desktop app only"]) expect(custom).toContain(trust);
	});

	it("names the app's current labels", () => {
		const text = section("dev3 Agent: a chat instead of a terminal (beta)") + section("Make dev3 look and work your way");
		for (const key of [
			"settings.ownHarness", "settings.categoryAdvancedExperience", "harnessAccounts.add", "harness.migrate", "spawnAgent.handoff", "harness.makePrimary",
			"harness.permissionsAsk", "harness.permissionsBypass", "harness.abortTool", "harness.upNext", "harness.dockTitle", "harness.chatTextCopyMarkdown",
			"harness.chatTextComment", "harness.chatTextDiscuss", "harness.retryTurn", "harnessAccounts.contextLimits", "harness.mcp.title", "settings.harnessResponseStyle", "settings.simplifyMode",
			"infoPanel.restoreHidden", "sidebar.hide", "task.hideFromSidebar",
			"boardView.saved.save", "extensions.install", "extensions.consent.confirm", "extensions.status.active", "extensions.status.untrusted", "extensions.killSwitch",
		] as const) expect(text, key).toContain(en[key]);
	});

	it("names only the extension commands that exist, and claims no fixed state for the beta switch", () => {
		const skill = getAskDev3SkillContent();
		expect(new Set([...skill.matchAll(/`dev3 extension (\w+)/g)].map((match) => match[1]))).toEqual(new Set(["dev", "status"]));
		expect(section("dev3 Agent: a chat instead of a terminal (beta)")).not.toMatch(/(off|on) by default\b(?!\))/);
	});

	it("says a dev3 Agent reads the user's Claude folder", () => {
		const reads = section("dev3 Agent: a chat instead of a terminal (beta)").split("\n").find((line) => line.includes("**What it reads.**"));
		for (const path of ["~/.claude/CLAUDE.md", "~/.claude/rules", "~/.claude/skills", "CLAUDE_CONFIG_DIR"]) expect(reads).toContain(path);
		expect(reads).not.toContain("is not offered");
	});

});


describe("compact dev3 skill references", () => {
	const builders = [buildCodexSkillContent, buildOmpSkillContent, buildGenericSkillContent];

	it("keeps default content intact and skips duplicate reads only when the protocol is present", () => {
		for (const build of builders) {
			expect(build()).toBe(build(undefined, false));
			expect(build()).toContain("## On session start");
			const compact = build(undefined, true);
			expect(compact).toContain('If your context already includes the full "dev3 — Task Lifecycle Protocol"');
			expect(compact).toContain("Otherwise, read PROTOCOL.md");
			expect(compact).toContain("including startup instructions");
			expect(compact).toContain("whenever you need to inspect the full reference");
			expect(compact).not.toContain("# dev3 — Task Lifecycle Protocol");
		}
	});

	it("uses the supplied Windows CLI dialect without POSIX startup commands", () => {
		const dialect = hookCliDialect({ platform: "win32", homeDir: "C:\\Users\\Alice", execDir: "C:\\App", exists: () => false });
		for (const build of builders) {
			const compact = build(dialect, true);
			expect(compact).toContain(`${dialect.cli} --help`);
			expect(compact).toContain("dev3.exe");
			expect(compact).not.toContain("~/.dev3.0/bin/dev3");
			expect(compact).not.toContain("2>&1");
			expect(compact).toContain("PROTOCOL.md in this skill's directory");
		}
	});
});

import { describe, expect, it } from "vitest";
import { applyClaudeSettings, claudeBashPermissions, CLAUDE_SKILL_BODY, DEV3_AUTO_MODE_ALLOW_ENTRIES, getExtensionsSkillContent, getClaudeSkillContent, getCoordinatorSkillContent, getCodexSkillContent, getGenericSkillContent, MANAGED_SKILL_FILES } from "../agent-skills";
import { SKILL_VENT_HARNESS, SUBAGENT_VENT_RULE, harnessSkillBodyFor } from "../../shared/agent-skill-content";

// The Claude SKILL.md is deliberately short (the protocol lives in the system
// prompt via --append-system-prompt), so body-content assertions run against
// CLAUDE_SKILL_BODY — the text Claude actually receives.

describe("platform feedback skill section (always present)", () => {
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
});

describe("dev3-extensions skill content", () => {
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
});

describe("dev3-coordinator skill content", () => {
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

